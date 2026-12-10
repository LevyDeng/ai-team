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

let binary = resolveElectronBinary();
if (!fs.existsSync(binary) || ['node-pty', 'yaml', '@langchain/langgraph'].some(name => !fs.existsSync(path.join(__dirname, 'node_modules', name, 'package.json')))) {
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
if (process.argv.findLast(arg => arg.startsWith('--ui=')) !== '--ui=legacy') {
  const ui = path.join(__dirname, 'ui');
  const index = path.join(__dirname, 'workbench', 'ui-dist', 'index.html');
  const stamp = fs.statSync(index, { throwIfNoEntry: false })?.mtimeMs || 0;
  const lock = path.join(ui, 'package-lock.json');
  const sourceFiles = fs.existsSync(lock)
    ? ['index.html', 'vite.config.ts', 'package.json', 'package-lock.json', '../workbench/graph-workflow-ui.js', '../workbench/icons/app-mark.png',
      ...fs.readdirSync(path.join(ui, 'src'), { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name))]
    : [];
  if (sourceFiles.some(file => fs.statSync(path.resolve(ui, file)).mtimeMs > stamp)) {
    const installedLock = fs.statSync(path.join(ui, 'node_modules', '.package-lock.json'), { throwIfNoEntry: false });
    if (!installedLock || installedLock.mtimeMs < fs.statSync(lock).mtimeMs) {
      const install = runNpm(['ci', '--include=dev', '--no-audit', '--no-fund'], ui);
      if (install.status !== 0) {
        console.error('Unable to install UI dependencies:', install.error?.message || install.status);
        process.exit(install.status || 1);
      }
    }
    const build = runNpm(['run', 'build'], ui);
    if (build.status !== 0) {
      console.error('Unable to build the workbench:', build.error?.message || build.status);
      process.exit(build.status || 1);
    }
  }
}
if (process.platform === 'darwin') {
  try { binary = require('./macos-app.cjs').prepareMacApp(binary, path.join(root, '.runtime')); }
  catch (error) {
    console.error('无法准备 AI 小队应用外壳，请检查磁盘空间和项目目录权限。', error.message);
    process.exit(1);
  }
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const args = process.argv.slice(2);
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
