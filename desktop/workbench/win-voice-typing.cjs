const { spawn } = require('node:child_process');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

const PS_SCRIPT_PATH = path.join(__dirname, 'win-voice-typing.ps1');

function powershellBinary() {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR;
  if (sysRoot) return path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return 'powershell.exe';
}

class WinVoiceTyping {
  constructor({ platform = process.platform, focusWindow = () => {}, onStateChange = () => {}, runner = null, scriptPath = PS_SCRIPT_PATH } = {}) {
    this.platform = platform;
    this.focusWindow = focusWindow;
    this.onStateChange = onStateChange;
    this.runner = runner;
    this.scriptPath = scriptPath;
    this.worker = null;
    this.workerReady = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.queue = Promise.resolve();
    this.waiter = null;
    this.trackedOpen = false;
    this.disposed = false;
  }

  get supported() {
    return this.platform === 'win32';
  }

  shouldAutoClose() {
    return this.supported && (this.trackedOpen || Boolean(this.worker));
  }

  _ensureWorker() {
    if (this.workerReady) return this.workerReady;
    this.workerReady = new Promise((resolve, reject) => {
      const child = spawn(powershellBinary(), [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', this.scriptPath,
      ], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.worker = child;
      this.buffer = '';
      this.decoder = new StringDecoder('utf8');
      let stderr = '';
      let settled = false;

      const failAll = err => {
        if (this.worker === child) {
          this.worker = null;
          this.workerReady = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(readyTimer);
          reject(err);
        }
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = null;
          clearTimeout(w.timer);
          w.reject(err);
        }
      };

      const readyTimer = setTimeout(() => {
        try { child.kill(); } catch {}
        failAll(new Error('Windows 语音输入助手启动超时。'));
      }, 10000);
      readyTimer.unref();

      child.stdout.on('data', chunk => {
        this.buffer += this.decoder.write(chunk);
        let nl;
        while ((nl = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, nl).trim();
          this.buffer = this.buffer.slice(nl + 1);
          if (!line) continue;
          let parsed;
          try { parsed = JSON.parse(line); } catch { continue; }
          if (!settled && parsed.ready) {
            settled = true;
            clearTimeout(readyTimer);
            resolve(child);
            continue;
          }
          if (this.waiter) {
            const w = this.waiter;
            this.waiter = null;
            clearTimeout(w.timer);
            w.resolve(parsed);
          }
        }
      });

      child.stderr.on('data', chunk => {
        stderr = (stderr + chunk.toString('utf8')).slice(-2000);
      });
      child.stdin.on('error', () => {});
      child.once('error', err => failAll(err));
      child.once('exit', code => {
        failAll(new Error(stderr.trim() || `Windows 语音输入助手已退出（代码 ${code}）。`));
      });
    });
    return this.workerReady;
  }

  _sendCommand(cmd, timeoutMs = 4000) {
    if (this.runner) return Promise.resolve(this.runner(cmd));
    const task = this.queue.then(async () => {
      const child = await this._ensureWorker();
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.waiter) this.waiter = null;
          reject(new Error('Windows 语音输入操作超时。'));
        }, timeoutMs);
        timer.unref();
        this.waiter = { resolve, reject, timer };
        try {
          child.stdin.write(cmd + '\n');
        } catch (err) {
          this.waiter = null;
          clearTimeout(timer);
          reject(err);
        }
      });
    });
    this.queue = task.catch(() => {});
    return task;
  }

  async invoke(action) {
    if (action === 'info') {
      return { supported: this.supported, open: this.trackedOpen };
    }
    if (!this.supported) {
      return { supported: false, open: false, ok: false };
    }
    if (!['status', 'start', 'stop', 'toggle'].includes(action)) {
      throw new Error('不支持的语音输入操作。');
    }
    if (action === 'status' && !this.worker && !this.runner) {
      return { supported: true, ok: true, open: false };
    }
    if (action === 'stop' && !this.trackedOpen && !this.worker && !this.runner) {
      return { supported: true, ok: true, open: false, closed: false, state: 'already_closed' };
    }
    if (action === 'start' || action === 'toggle') {
      this.focusWindow();
    }
    const res = await this._sendCommand(action, action === 'stop' ? 2500 : 5000);
    const active = Boolean(res.open || res.triggered);
    if (action === 'start' || (action === 'toggle' && res.action === 'start')) {
      this.trackedOpen = active;
    } else if (action === 'stop' || (action === 'toggle' && res.action === 'stop')) {
      this.trackedOpen = Boolean(res.open);
    } else if (action === 'status') {
      this.trackedOpen = Boolean(res.open);
    }
    return { supported: true, ...res };
  }

  async stopIfActive(reason = 'auto') {
    if (!this.supported || !this.shouldAutoClose()) return null;
    try {
      const res = await this._sendCommand('stop', 1800);
      this.trackedOpen = Boolean(res.open);
      const state = { supported: true, open: this.trackedOpen, closed: Boolean(res.closed), reason };
      this.onStateChange(state);
      return state;
    } catch {
      this.trackedOpen = false;
      const state = { supported: true, open: false, closed: false, reason };
      this.onStateChange(state);
      return state;
    }
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.shouldAutoClose()) {
      await this.stopIfActive('quit');
    }
    const child = this.worker;
    this.worker = null;
    this.workerReady = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.stdin.write('exit\n'); } catch {}
      try { child.stdin.end(); } catch {}
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          try { child.kill(); } catch {}
          resolve();
        }, 400);
        timer.unref();
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  }
}

module.exports = { WinVoiceTyping, PS_SCRIPT_PATH };
