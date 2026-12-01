const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');

function resolveElectronBinary() {
  const pkgPath = path.join(__dirname, 'node_modules', 'electron');
  try {
    const resolved = require(pkgPath);
    if (typeof resolved === 'string' && fs.existsSync(resolved)) return resolved;
  } catch {}
  if (process.platform === 'win32') {
    return path.join(pkgPath, 'dist', 'electron.exe');
  }
  if (process.platform === 'darwin') {
    return path.join(pkgPath, 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  }
  return path.join(pkgPath, 'dist', 'electron');
}

function runNpmCi(cache) {
  const args = ['ci', '--cache', cache, '--no-audit', '--no-fund', '--omit=optional'];
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  const npmCli = candidates.find(file => fs.existsSync(file));
  if (npmCli) {
    return spawnSync(process.execPath, [npmCli, ...args], { cwd: __dirname, stdio: 'inherit', windowsHide: true });
  }
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return spawnSync(npmCmd, args, { cwd: __dirname, stdio: 'inherit', windowsHide: true });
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
  const check = spawnSync(binary, ['-e', "require('node-pty'); require('ssh2'); require('yaml');"], {
    cwd: __dirname, stdio: 'inherit', windowsHide: true,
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
child.unref();
