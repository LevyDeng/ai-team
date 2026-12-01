const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');

function resolveElectronBinary() {
  const pkgPath = path.join(__dirname, 'node_modules', 'electron');
  const executable = process.platform === 'win32' ? 'electron.exe'
    : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
  const fallback = path.join(pkgPath, 'dist', executable);
  // Electron's resolver can download files. Let npm install first on a fresh checkout.
  if (!fs.existsSync(fallback) && !process.env.ELECTRON_OVERRIDE_DIST_PATH) return fallback;
  try {
    const resolved = require(pkgPath);
    if (typeof resolved === 'string' && fs.existsSync(resolved) &&
        (process.env.ELECTRON_OVERRIDE_DIST_PATH || resolved === fallback)) return resolved;
  } catch {}
  return fallback;
}

function runNpmCi(cache) {
  const args = ['ci', '--cache', cache, '--no-audit', '--no-fund', '--omit=optional'];
  const options = { cwd: __dirname, stdio: 'inherit', windowsHide: true };
  if (process.platform !== 'win32') return spawnSync('npm', args, options);

  const nodeDir = path.dirname(process.execPath);
  const directories = [nodeDir, ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)];
  const npmCli = directories.map(dir => path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'))
    .find(file => fs.existsSync(file));
  if (!npmCli) return { error: new Error('Install Node.js with npm and try again.') };
  return spawnSync(process.execPath, [npmCli, ...args], options);
}

let binary = resolveElectronBinary();
if (!fs.existsSync(binary) || ['node-pty', 'yaml', '@langchain/langgraph'].some(name => !fs.existsSync(path.join(__dirname, 'node_modules', name, 'package.json')))) {
  console.log('Preparing ai-team for first use...');
  const cache = path.join(root, '.runtime', 'npm-cache');
  const install = runNpmCi(cache);
  if (install.error || install.status !== 0) { console.error(install.error?.message || 'Dependency installation failed.'); process.exit(install.status || 1); }
  binary = resolveElectronBinary();
  if (!fs.existsSync(binary)) {
    const runtime = spawnSync(process.execPath, [path.join(__dirname, 'node_modules', 'electron', 'install.js')], { cwd: __dirname, stdio: 'inherit', windowsHide: true, env: { ...process.env, electron_config_cache: path.join(root, '.runtime', 'electron-cache') } });
    if (runtime.error || runtime.status !== 0) { console.error(runtime.error?.message || 'Electron installation failed.'); process.exit(runtime.status || 1); }
    binary = resolveElectronBinary();
  }
}
if (process.argv.includes('--prepare-only')) {
  const script = `
    require('node-pty');
    require('node:sqlite');
    require('ssh2');
    require('yaml');
    if (process.platform === 'darwin') {
      const pty = require('./pty.cjs').spawn('/bin/sh', ['-c', 'exit 0'], {});
      pty.onExit(({ exitCode, signal }) => { process.exitCode = signal ? 1 : exitCode; });
    }
  `;
  const check = spawnSync(binary, ['-e', script], {
    cwd: __dirname, stdio: 'inherit', windowsHide: true,
    timeout: 15000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  if (check.error || check.status !== 0) {
    console.error(check.error?.message || 'Electron dependency loading failed.');
    process.exit(check.status || 1);
  }
  console.log('ai-team runtime is ready.');
  process.exit(0);
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(binary, [__dirname, ...process.argv.slice(2)], { cwd: root, detached: true, windowsHide: false, stdio: 'ignore', env });
child.once('spawn', () => child.unref());
child.once('error', error => {
  console.error(`Could not launch Electron: ${error.message}`);
  process.exitCode = 1;
});
