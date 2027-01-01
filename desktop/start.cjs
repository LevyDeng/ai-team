const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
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

function runNpm(args, cwd = __dirname) {
  const options = { cwd, stdio: 'inherit', windowsHide: true };
  if (process.platform !== 'win32') return spawnSync('npm', args, options);

  const nodeDir = path.dirname(process.execPath);
  const directories = [nodeDir, ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)];
  const npmCli = directories.map(dir => path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'))
    .find(file => fs.existsSync(file));
  if (!npmCli) return { error: new Error('Install Node.js with npm and try again.') };
  return spawnSync(process.execPath, [npmCli, ...args], options);
}

// Git updates can change the runtime lockfile without removing old packages.
const macLockStamp = process.platform === 'darwin' ? path.join(__dirname, 'node_modules', '.ai-team-runtime-lock') : '';
const macLockHash = macLockStamp && createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'package-lock.json'))).digest('hex');
let macLockMatches = !macLockStamp;
if (macLockStamp) {
  try { macLockMatches = fs.readFileSync(macLockStamp, 'utf8') === macLockHash; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
let binary = resolveElectronBinary();
if (!macLockMatches || !fs.existsSync(binary) || ['node-pty', 'yaml', '@langchain/langgraph'].some(name => !fs.existsSync(path.join(__dirname, 'node_modules', name, 'package.json')))) {
  console.log('Preparing ai-team for first use...');
  const cache = path.join(root, '.runtime', 'npm-cache');
  const install = runNpm(['ci', '--cache', cache, '--no-audit', '--no-fund', '--omit=optional']);
  if (install.error || install.status !== 0) { console.error(install.error?.message || 'Dependency installation failed.'); process.exit(install.status || 1); }
  binary = resolveElectronBinary();
  if (!fs.existsSync(binary)) {
    const runtime = spawnSync(process.execPath, [path.join(__dirname, 'node_modules', 'electron', 'install.js')], { cwd: __dirname, stdio: 'inherit', windowsHide: true, env: { ...process.env, electron_config_cache: path.join(root, '.runtime', 'electron-cache') } });
    if (runtime.error || runtime.status !== 0) { console.error(runtime.error?.message || 'Electron installation failed.'); process.exit(runtime.status || 1); }
    binary = resolveElectronBinary();
  }
  if (macLockStamp) fs.writeFileSync(macLockStamp, macLockHash);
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
let v2Unavailable = false;
if (process.argv.findLast(arg => arg.startsWith('--ui=')) !== '--ui=legacy') {
  try {
    const ui = path.join(__dirname, 'ui');
    const index = path.join(__dirname, 'workbench', 'ui-dist', 'index.html');
    const stamp = fs.statSync(index, { throwIfNoEntry: false })?.mtimeMs || 0;
    const lock = path.join(ui, 'package-lock.json');
    const sourceFiles = fs.existsSync(lock)
      ? ['index.html', 'vite.config.ts', 'package.json', 'package-lock.json', '../workbench/graph-workflow-ui.js', '../workbench/icons/app-mark.png', '../workbench/quota-view.js', '../workbench/chat-settings.js', '../workbench/collaboration.js', '../workbench/model-picker.js', '../workbench/mentions.js', '../workbench/usage-center.js', '../workbench/cache-usage-view.js', '../workbench/workflow-ratings.js', '../workbench/workflow-ui.js', '../terminal-ui.js',
        '../workbench/resource-ui.js', '../workbench/resource-ui.css',
        ...fs.readdirSync(path.join(ui, 'src'), { recursive: true, withFileTypes: true })
          .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name))]
      : [];
    if (sourceFiles.some(file => fs.statSync(path.resolve(ui, file)).mtimeMs > stamp)) {
      const installedLock = fs.statSync(path.join(ui, 'node_modules', '.package-lock.json'), { throwIfNoEntry: false });
      if (!installedLock || installedLock.mtimeMs < fs.statSync(lock).mtimeMs) {
        const install = runNpm(['ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], ui);
        if (install.status !== 0) {
          throw new Error(install.error?.message || 'UI dependency installation exited: '+install.status);
        }
      }
      const build = runNpm(['run', 'build'], ui);
      if (build.status !== 0) {
        throw new Error(build.error?.message || 'UI build exited: '+build.status);
      }
    }
  } catch (error) {
    v2Unavailable = true;
    console.warn('新版界面构建未完成，改用旧版界面。', error.message);
  }
}
// An ad-hoc re-sign can change macOS Keychain access. Keep the original Electron
// binary by default; the contributed branded wrapper is an explicit opt-in.
if (process.platform === 'darwin' && process.env.AI_TEAM_MAC_BRANDED_APP === '1') {
  try { binary = require('./macos-app.cjs').prepareMacApp(binary, path.join(root, '.runtime')); }
  catch (error) {
    console.warn('无法准备 AI 小队应用外壳，继续使用 Electron 启动。', error.message);
  }
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const args = process.argv.slice(2);
if (v2Unavailable) args.push('--ui=legacy');
const foreground = args.includes('--foreground');
const child = spawn(binary, [__dirname, ...args.filter(arg => arg !== '--foreground')], {
  cwd: root, detached: !foreground, windowsHide: false, stdio: foreground ? 'inherit' : 'ignore', env,
});
if (foreground) child.once('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
else child.once('spawn', () => child.unref());
child.once('error', error => {
  console.error(`Could not launch Electron: ${error.message}`);
  process.exitCode = 1;
});
