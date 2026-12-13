const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

function npmLaunch(minimum) {
  let node = 'node';
  let command = 'npm';
  let prefix = [];
  if (process.platform === 'win32') {
    const nodes = execFileSync('where.exe', ['node.exe'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/);
    const npmPath = file => path.join(path.dirname(file), 'node_modules/npm/bin/npm-cli.js');
    node = nodes.find(file => fs.existsSync(npmPath(file)));
    if (!node) throw new Error('Install Node.js with npm first.');
    command = node;
    prefix = [npmPath(node)];
  }
  if (minimum) {
    const [major, minor] = execFileSync(node, ['--version'], { encoding: 'utf8', windowsHide: true }).trim().slice(1).split('.').map(Number);
    if (major < minimum[0] || (major === minimum[0] && minor < minimum[1])) {
      throw new Error('Node.js ' + minimum.join('.') + ' or newer is required.');
    }
  }
  return { command, prefix };
}

function npmInstall({ directory, cache, pkg, env, minimum, offline = false, signal }) {
  const { command, prefix } = npmLaunch(minimum);
  const installEnv = { ...env };
  delete installEnv.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const args = [...prefix, 'install', '--prefix', directory, '--cache', cache, '--registry', 'https://registry.npmjs.org',
      '--no-audit', '--no-fund', '--save-exact', ...(offline ? ['--offline', '--ignore-scripts'] : []), pkg];
    const child = spawn(command, args, { windowsHide: true, env: installEnv, stdio: 'ignore', signal });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 600000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (!timedOut && code === 0) resolve();
      else reject(new Error(timedOut ? 'CLI installation timed out.' : 'npm installation failed.'));
    });
  });
}

async function remove(directory) {
  try { await fs.promises.rm(directory, { recursive: true, force: true }); }
  catch (error) { console.warn('Could not remove temporary CLI directory %s: %s', directory, error.message); }
}

async function replacePackage({ target, cache, name, version, minimum, env, verify, publish, packageFile, canActivate, signal }, install = npmInstall) {
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, path.basename(target) + '-staging-'));
  const backup = target + '-previous-' + randomUUID();
  try {
    await install({ directory: staging, cache, pkg: packageFile || name + '@' + version, env, minimum, ...(packageFile ? { offline: true, signal } : {}) });
    const relative = path.relative(staging, await verify(staging));
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Installed CLI executable is outside the package directory.');
    }
    const executable = path.join(target, relative);
    const retryDelays = [100, 250, 500, 1000, 2000, 4000];
    let hadTarget;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      if (canActivate && !canActivate()) {
        throw Object.assign(new Error('CLI activation is waiting for running sessions.'), { code: 'CLI_ACTIVATION_DEFERRED' });
      }
      hadTarget = fs.existsSync(target);
      let movedOld = false;
      let movedNew = false;
      try {
        if (hadTarget) {
          fs.renameSync(target, backup);
          movedOld = true;
        }
        fs.renameSync(staging, target);
        movedNew = true;
        publish?.(executable);
        break;
      } catch (error) {
        if (movedNew) fs.renameSync(target, staging);
        if (movedOld) fs.renameSync(backup, target);
        // On Windows the freshly verified executable can still hold a short-lived
        // directory lock. Restore the previous install before yielding to retry.
        if (movedNew || !packageFile || error.syscall !== 'rename' ||
            !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        if (attempt >= retryDelays.length) {
          throw Object.assign(new Error(error.message, { cause: error }), { code: 'CLI_REPLACEMENT_BLOCKED' });
        }
        await delay(retryDelays[attempt], undefined, { signal });
      }
    }
    if (hadTarget) await remove(backup);
    return executable;
  } finally { await remove(staging); }
}

module.exports = { replacePackage };
