const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const officialUrl = 'https://github.com/LevyDeng/ai-team.git';

async function noGit(root) {
  try { await fs.lstat(path.join(root, '.git')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error('此目录已有 Git 配置，未做任何修改。');
}

// Stage only Git metadata on the same volume. The installed source files and
// ignored local data are never checkout targets, including on error.
async function connectSourceGit(directory, { url = officialUrl } = {}) {
  const root = await fs.realpath(directory);
  await noGit(root);
  let version;
  try {
    version = JSON.parse(await fs.readFile(path.join(root, 'desktop/package.json'), 'utf8')).version;
    await fs.access(path.join(root, 'ai-team.command'));
  } catch { throw new Error('找不到 AI 小队源码，请选择含有 ai-team.command 的解压目录。'); }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无法识别此源码的正式版本，未接入 Git。');

  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_COUNT',
    'GIT_CONFIG_PARAMETERS', 'GIT_TEMPLATE_DIR']) delete env[key];
  const run = async (args, timeout = 30000) =>
    (await exec('git', args, { cwd: root, env, encoding: 'utf8', timeout, windowsHide: true })).stdout.trim();
  try { await run(['--version']); }
  catch { throw new Error('未能运行 Git。请先安装 Git，然后重试。'); }
  const parent = await run(['rev-parse', '--show-toplevel']).catch(() => '');
  if (parent) throw new Error('此目录已位于另一个 Git 仓库内，未接入 Git。');

  const stage = await fs.mkdtemp(path.join(root, '.ai-team-git-'));
  const prefix = ['--git-dir=' + stage, '--work-tree=' + root, '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never'];
  const git = (...args) => run([...prefix, ...args]);
  let installed = false;
  try {
    await run(['init', '--bare', '--template=', stage]);
    await git('symbolic-ref', 'HEAD', 'refs/heads/main');
    await git('config', 'core.bare', 'false');
    // Archive tools may omit the Unix executable bit. Do not change existing
    // permissions or make them look like source edits after the conversion.
    await git('config', 'core.filemode', 'false');
    await git('remote', 'add', 'origin', url);
    if (await git('remote', 'get-url', 'origin') !== url) throw new Error('Git 重写了官方仓库地址，已停止接入。');
    const tag = 'refs/tags/v' + version;
    try {
      await run([...prefix, 'fetch', '--atomic', '--no-tags', '--no-recurse-submodules',
        'origin', 'refs/heads/main:refs/remotes/origin/main', tag + ':' + tag], 90000);
    } catch (error) {
      if (/couldn.t find remote ref|remote ref .* not found/i.test(error.stderr || '')) {
        throw new Error('没有找到与当前源码对应的正式版本标签，未接入 Git。');
      }
      throw new Error('无法获取官方 Git 历史，请检查网络或目录权限后重试。');
    }
    const target = await git('rev-parse', '--verify', tag + '^{commit}');
    let validRelease = false;
    try {
      validRelease = JSON.parse(await git('show', target + ':desktop/package.json')).version === version;
      await git('merge-base', '--is-ancestor', target, 'refs/remotes/origin/main');
    } catch { validRelease = false; }
    if (!validRelease) throw new Error('此版本无法与官方主分支匹配，未接入 Git。');

    await git('update-ref', 'refs/heads/main', target);
    await git('branch', '--set-upstream-to=origin/main', 'main');
    await git('read-tree', target);
    const [changed, extra] = await Promise.all([
      git('status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules=none'),
      git('ls-files', '--others', '--exclude-standard', '--exclude=/' + path.basename(stage) + '/'),
    ]);
    if (changed || extra) throw new Error('本地源码与正式版 v' + version + ' 不一致，可能有改动、缺失或额外文件。未接入 Git，现有文件没有被覆盖。');

    await noGit(root);
    await fs.rename(stage, path.join(root, '.git'));
    installed = true;
    return { version };
  } finally {
    // stage was created by this call under the selected root. After a
    // successful rename this path no longer exists.
    if (!installed && path.dirname(stage) === root && path.basename(stage).startsWith('.ai-team-git-')) {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
}

if (require.main === module) {
  connectSourceGit(process.argv[2] || process.cwd()).then(({ version }) => {
    console.log('已原地接入官方 Git 仓库（v' + version + '）。现在可运行 git pull --ff-only，再打开 ai-team.command。');
  }, error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { connectSourceGit };
