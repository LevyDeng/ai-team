const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { shellQuote } = require('../config.cjs');
const { hasUpdate, npmLatest, stableVersion, versionFromOutput } = require('./cli-release.cjs');
const agy = require('./antigravity.cjs');
const vendors = require('./vendor-agents.cjs');

const run = promisify(execFile);
const entries = {
  codex: ['codex'],
  claude: ['claude'],
  opencode: ['opencode'],
  antigravity: ['agy'],
  kimi: ['kimi'],
  cursor: ['cursor-agent', 'grok'],
  codebuddy: ['codebuddy'],
  dsh: ['dsh'],
  zcode: ['zcode'],
  mcode: ['mcode'],
};
const remoteRunnable = new Set(['codex', 'claude', 'opencode', 'antigravity']);
const packages = { codex: '@openai/codex', claude: '@anthropic-ai/claude-code', opencode: 'opencode-ai', ...vendors.packages };
const versionEnv = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true', DISABLE_AUTOUPDATER: '1', OPENCODE_DISABLE_AUTOUPDATE: 'true' };
const lookupMarker = 'AI_TEAM_CLI_SCAN';
const supportsScan = location => location && (location.type === 'local' || (location.type === 'ssh' && location.os === 'linux'));

function lookup(command, engine, role) {
  if (engine === 'antigravity' && role?.executable && !/^(?:\/|~\/)[^\0\r\n]+$/.test(command)) return "entry=''";
  if (command.startsWith('/')) return 'entry=' + shellQuote(command);
  if (engine === 'antigravity' && command.startsWith('~/')) return 'entry="$HOME"/' + shellQuote(command.slice(2));
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(command)) return "entry=''";
  return 'entry="$(command -v ' + shellQuote(command) + ' 2>/dev/null || :)";' +
    (command === 'agy' || (command === 'claude' && !role)
      ? ' if [ ! -f "$entry" ] || [ ! -x "$entry" ]; then entry="$HOME/.local/bin/' + command + '"; fi;'
      : '');
}

function readResult(output, count) {
  const found = new Map();
  let platform = '', complete = false;
  for (const line of output.split('\n')) {
    const [prefix, index, value, extra] = line.split('\t');
    if (prefix !== lookupMarker || extra !== undefined) continue;
    if (index === 'complete' && value === '1') complete = true;
    if (index === 'platform' && /^linux_(amd64|arm64)(_musl)?$/.test(value)) platform = value;
    if (/^(0|[1-9]\d*)$/.test(index) && Number(index) < count && /^\/[^\x00-\x1f\x7f]{1,2047}$/.test(value)) {
      found.set(Number(index), value);
    }
  }
  if (!complete) throw new Error('Incomplete CLI discovery response.');
  return { found, platform };
}

function lookupScript(specs) {
  return [
    'case "$(uname -m 2>/dev/null)" in x86_64|amd64) arch=amd64;; aarch64|arm64) arch=arm64;; *) arch=;; esac',
    'if [ -n "$arch" ]; then suffix=; if [ -f /lib/libc.musl-x86_64.so.1 ] || [ -f /lib/libc.musl-aarch64.so.1 ] || ldd /bin/ls 2>&1 | grep -q musl; then suffix=_musl; fi; printf "' + lookupMarker + '\\tplatform\\tlinux_%s%s\\n" "$arch" "$suffix"; fi',
    ...specs.map(({ command, engine, role }, i) => lookup(command, engine, role) +
      '\ncase "$entry" in /*) if [ -f "$entry" ] && [ -x "$entry" ]; then printf "' + lookupMarker + '\\t' + i + '\\t%s\\n" "$entry"; fi;; esac'),
    'printf "' + lookupMarker + '\\tcomplete\\t1\\n"',
  ].join('\n');
}

async function localVersion(file) {
  if (!path.isAbsolute(file) || /\.(?:cmd|bat|ps1)$/i.test(file)) return '';
  const options = { encoding: 'utf8', windowsHide: true, timeout: 6000, maxBuffer: 16384,
    env: { ...process.env, ...versionEnv } };
  const isScript = /\.[cm]?js$/i.test(file);
  if (isScript) options.env.ELECTRON_RUN_AS_NODE = '1';
  const { stdout, stderr } = await run(isScript ? process.execPath : file, isScript ? [file, '--version'] : ['--version'], options);
  return stdout + '\n' + stderr;
}

function versionFromProbe(output) {
  return String(output ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    .map(line => /^(?:[\w ()./-]+[ :])?v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\s+\([\w .-]+\))?$/.test(line)
      ? versionFromOutput(line.replace(/\bv(?=\d)/, '')) : '').find(Boolean) || '';
}

class CliLocationScan {
  constructor({ store, locations, resolveLocal, fetchLocal, changed, probeLocal = localVersion }) {
    Object.assign(this, { store, locations, resolveLocal, fetchLocal, changed, probeLocal });
    this.results = new Map();
  }

  snapshot() {
    return Object.fromEntries([...this.results].filter(([id, saved]) =>
      this.store.state.locations.some(location => location.id === id && saved.key === this.key(location)))
      .map(([id, { key, ...value }]) => [id, value]));
  }

  roles(id) {
    return this.store.state.roles.filter(role => role.locationId === id &&
      (Object.hasOwn(entries, role.engine) || (role.engine === 'custom-acp' && /(?:^|[\\/])mcode(?:\.exe)?$/i.test(role.executable))));
  }

  key(location) {
    return JSON.stringify([location.host, location.port, location.username, location.keyPath, location.os, location.control,
      this.roles(location.id).map(r => [r.id, r.name, r.engine, r.executable, r.provider, r.enabled !== false])]);
  }

  async check(id, engine) {
    if (engine !== undefined && !Object.hasOwn(entries, engine)) throw new Error('此 Agent 不支持版本检查。');
    const location = this.store.state.locations.find(item => item.id === id);
    if (!supportsScan(location)) throw new Error('此位置不支持 CLI 检查。');
    const key = this.key(location);
    if (this.results.get(id)?.status === 'checking') return;
    const previous = this.results.get(id);
    const previousRows = previous?.key === key ? previous.rows || [] : [];
    this.results.set(id, { key, status: 'checking', rows: previousRows, checkingEngine: engine });
    this.changed();
    try {
      const result = await this.scan(location, this.roles(id), engine);
      if (engine !== undefined) result.rows.push(...previousRows.filter(row => row.engine !== engine));
      else {
        const prior = new Map(previousRows.filter(row => row.disabled && row.file)
          .map(row => [JSON.stringify([row.engine, row.file]), row]));
        result.rows = result.rows.map(row => {
          const old = row.disabled && prior.get(JSON.stringify([row.engine, row.file]));
          return old ? { ...row, installed: old.installed, latest: old.latest, available: old.available, status: old.status } : row;
        });
      }
      result.rows.sort((a, b) => Number(a.disabled) - Number(b.disabled));
      this.results.set(id, { ...result, key, status: 'complete' });
    } catch {
      this.results.set(id, { key, status: 'failed', rows: previousRows });
    } finally { this.changed(); }
  }

  async scan(location, roles, onlyEngine) {
    const local = location.type === 'local';
    const specs = [];
    const disabledEngines = new Set();
    for (const [engine, commands] of Object.entries(entries)) {
      if (onlyEngine !== undefined && onlyEngine !== engine) continue;
      const group = roles.filter(role => (role.engine === 'custom-acp' ? 'mcode' : role.engine) === engine);
      if (group.length && group.every(role => role.enabled === false)) disabledEngines.add(engine);
      for (const role of group) {
        // Legacy Relay containers are checked by their own updater, not the SSH host's PATH.
        if (location.managed && ['codex', 'claude'].includes(engine)) continue;
        specs.push({ engine, command: role.executable || commands[0], role });
      }
      for (const command of commands) specs.push({ engine, command });
    }
    let found, platform;
    if (local) {
      found = new Map();
      specs.forEach(({ engine, role, command }, index) => {
        const config = role || { engine, locationId: location.id };
        const alternate = !role && (engine === 'mcode' || command !== entries[engine][0]);
        const file = alternate ? this.resolveLocal({ ...config, engine: 'custom-acp', executable: command }) : this.resolveLocal(config);
        if (file) found.set(index, file);
      });
    } else {
      ({ found, platform } = readResult(await this.locations.exec(location.id, lookupScript(specs), 12000), specs.length));
    }

    const rows = new Map();
    specs.forEach(({ engine, role, command }, index) => {
      const file = found.get(index);
      if (!file && !role) return;
      const compare = local && process.platform === 'win32' ? file?.toLowerCase() : file;
      const key = JSON.stringify([engine, compare || '', file ? '' : command]);
      const row = rows.get(key) || { engine, file: file || '', roles: [], enabledRoles: 0, standalone: false,
        supported: local || (remoteRunnable.has(engine) && (engine !== 'antigravity' || location.control === 'ssh')) };
      if (role) {
        row.roles.push(role.name);
        if (role.enabled !== false) row.enabledRoles++;
      } else row.standalone = true;
      rows.set(key, row);
    });

    let fetcher;
    const newest = new Map();
    const getLatest = engine => {
      if (!newest.has(engine)) newest.set(engine, (async () => {
        if (!Object.hasOwn(packages, engine) && !(engine === 'antigravity' && (local || platform))) return '';
        fetcher ||= this.fetchLocal();
        const request = await fetcher;
        const release = engine === 'antigravity' ? await agy.latest(request, platform) : await npmLatest(packages[engine], request);
        return stableVersion.test(release) ? release : '';
      })().catch(() => ''));
      return newest.get(engine);
    };
    const queue = [...rows.values()];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let index; (index = next++) < queue.length;) {
        const row = queue[index];
        row.status = row.file ? 'detected' : 'missing';
        row.disabled = disabledEngines.has(row.engine) || (row.roles.length > 0 && row.enabledRoles === 0);
        if (!row.file || !row.supported || (row.disabled && onlyEngine === undefined)) continue;
        const vars = Object.entries(versionEnv).map(([key, value]) => key + '=' + shellQuote(value)).join(' ');
        try {
          const output = local ? await this.probeLocal(row.file) :
            await this.locations.exec(location.id, 'env ' + vars + ' ' + shellQuote(row.file) + ' --version 2>&1', 8000);
          row.installed = versionFromProbe(output);
        } catch {}
        if (!row.installed) { row.status = 'version_unknown'; continue; }
        row.latest = await getLatest(row.engine);
        row.available = hasUpdate(row.installed, row.latest);
      }
    }));
    return { rows: queue.map(({ standalone, enabledRoles, ...row }) => ({ ...row, unconfigured: standalone && !row.roles.length })) };
  }
}

module.exports = { CliLocationScan, supportsScan };
