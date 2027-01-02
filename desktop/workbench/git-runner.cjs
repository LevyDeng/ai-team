const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { stat } = require('node:fs/promises');
const path = require('node:path');
const { shellQuote } = require('../config.cjs');

const inherited = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
  'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'];
const environment = { GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'never', GIT_PAGER:'cat', GIT_MERGE_AUTOEDIT:'no', LC_ALL:'C' };
const flags = ['--no-pager', '--no-optional-locks', '-c', 'color.ui=false',
  '-c', 'core.quotePath=false', '-c', 'protocol.ext.allow=never', '-c', 'log.showSignature=false'];

function diagnostic(value) {
  return String(value).replace(/(\w+:\/\/)[^\s/]*@/g, '$1***@')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(-1600);
}

function failure(error) {
  const detail = diagnostic(error.stderr || error.message || error);
  let message = 'Git 操作失败，请检查仓库状态和操作权限。';
  if (error.code === 'ENOENT' || /git: (command )?not found/.test(detail)) message = '找不到 Git 或项目目录，请检查 Git 安装和目录设置。';
  else if (/not a git repository|cannot change to/.test(detail)) message = '当前目录不是可用的 Git 工作区，请检查项目路径。';
  else if (/index\.lock|another git process/i.test(detail)) message = '仓库正在被其他 Git 操作占用，请稍后刷新重试。';
  else if (/authentication failed|could not read|permission denied|publickey/i.test(detail)) message = '无法访问仓库，请在终端检查登录、凭据和权限。';
  else if (/would be overwritten|local changes/i.test(detail)) message = '操作可能覆盖本地修改，请先提交或贮藏。';
  else if (/non-fast-forward|not possible to fast-forward|fetch first/i.test(detail)) message = '无法快进，请先获取远程更新并检查分支差异。';
  else if (/author identity unknown/i.test(detail)) message = '请在终端配置 Git 用户名和邮箱后再提交。';
  else if (/conflict|unmerged/i.test(detail)) message = '存在合并冲突，请在变更列表检查并处理冲突文件。';
  return new Error(message + (detail ? '\n' + detail : ''), { cause:error });
}

// Keep stdout and stderr separate. Porcelain output contains NULs and can span multiple SSH packets.
function collect(proc, remote, { timeout = 20000, maxBytes = 4 * 1024 * 1024, preview = false, accept = [0], input }) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const digest = preview ? createHash('sha256') : null;
    const stdout = remote ? proc : proc.stdout;
    let size = 0, stderr = '', truncated = false, settled = false;
    function stop(reason) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(reason);
      if (remote) proc.close();
      else proc.kill();
    }
    const timer = setTimeout(() => stop(new Error('Git 操作超时，请刷新状态并在终端确认结果。')), timeout);
    proc.once('error', error => stop(failure(error)));
    proc.stderr.on('data', data => { stderr = (stderr + data.toString('utf8')).slice(-4096); });
    stdout.on('data', data => {
      digest?.update(data);
      if (size < maxBytes) chunks.push(data.subarray(0, maxBytes - size));
      size += data.length;
      if (size > maxBytes) {
        truncated = true;
        if (!preview) stop(new Error('Git 输出过大，请在终端查看或缩小范围后重试。'));
      }
    });
    proc.once('close', code => {
      if (settled) return;
      clearTimeout(timer);
      settled = true;
      const output = Buffer.concat(chunks).toString('utf8');
      if (!accept.includes(code)) reject(failure({code, stderr:stderr || output || 'exit ' + code}));
      else resolve({ output, truncated, code, digest:digest?.digest('hex') });
    });
    if (remote) proc.end(input);
    else if (input !== undefined) {
      proc.stdin.on('error', error => {
        // When Git rejects a patch early, preserve the diagnostic on stderr.
        if (error.code !== 'EPIPE') stop(failure(error));
      });
      proc.stdin.end(input);
    }
  });
}

function localGit(args, options = {}) {
  const env = { ...process.env, ...environment };
  for (const name of inherited) delete env[name];
  const stdin = options.input === undefined ? 'ignore' : 'pipe';
  return collect(spawn('git', args, { env, windowsHide:true, stdio:[stdin, 'pipe', 'pipe'] }), false, options);
}

async function remoteGit(locations, id, args, options) {
  const client = await locations.connect(id);
  const command = 'unset ' + inherited.join(' ') + '; ' + Object.entries(environment).map(([key,value]) =>
    key + '=' + shellQuote(value)).join(' ') + ' git ' + args.map(shellQuote).join(' ');
  const stream = await new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => { expired = true; reject(new Error('SSH 命令连接超时，请检查连接。')); }, 15000);
    client.exec(command, (error, channel) => {
      clearTimeout(timer);
      if (expired) channel?.close();
      else if (error) reject(failure(error));
      else resolve(channel);
    });
  });
  return collect(stream, true, options);
}

async function gitRunner(location, locations) {
  const remote = location.type !== 'local';
  if (remote && (location.type !== 'ssh' || location.os !== 'linux')) throw new Error('远程 Git 操作目前支持 Linux SSH 位置。');
  const paths = remote ? path.posix : path;
  let home;
  async function absolute(folder) {
    if (remote && folder.startsWith('~/')) {
      home ??= await locations.exec(location.id, 'printf %s "$HOME"');
      if (!home.startsWith('/') || /[\0\r\n]/.test(home)) throw new Error('无法解析远程主目录，请填写绝对路径。');
      folder = paths.join(home, folder.slice(2));
    }
    if (!paths.isAbsolute(folder) || /[\0\r\n]/.test(folder)) throw new Error('请使用有效的绝对目录。');
    return paths.normalize(folder);
  }
  function key(folder) {
    const name = paths.normalize(folder).replace(/[\/\\]+$/, '');
    return paths === path.win32 ? name.toLowerCase() : name;
  }
  function inside(root, folder) {
    const rest = paths.relative(root, folder);
    return !paths.isAbsolute(rest) && rest !== '..' && !rest.startsWith('..' + paths.sep);
  }
  // A branch, a commit and even a directory name can all be reused after worktree removal.
  // Fingerprint the .git entry, never HEAD or the index, which change during normal use.
  async function worktreeIds(roots) {
    const files = roots.map(root => paths.join(root,'.git'));
    const ids = new Map();
    if (remote) {
      for (let i = 0; i < files.length; i += 64) {
        const batch = files.slice(i,i+64);
        const script = 'for file in ' + batch.map(shellQuote).join(' ') +
          '; do TZ=UTC0 stat -c "%i:%w" -- "$file" 2>/dev/null || echo -; done';
        const lines = (await locations.exec(location.id,script,10000)).trimEnd().split('\n');
        if (lines.length === batch.length) lines.forEach((line,n) => {
          if (/^\d+:/.test(line)) ids.set(key(roots[i+n]),line);
        });
      }
    } else {
      await Promise.all(files.map(async (file,i) => {
        const info = await stat(file,{bigint:true}).catch(() => null);
        if (info) ids.set(key(roots[i]),info.ino + ':' + info.birthtimeNs);
      }));
    }
    return ids;
  }
  function at(folder) {
    const exec = async (args, options = {}) => {
      // Stash invokes git clean with its own pathspecs. A global literal override leaves untracked files behind.
      const literal = ['diff','add','restore','rm'].includes(args[0]) ? ['--literal-pathspecs'] : [];
      const argv = [...flags, ...literal, '-C', await absolute(folder), ...args];
      return remote ? remoteGit(locations, location.id, argv, options) : localGit(argv, options);
    };
    const read = async (args, options) => (await exec(args, options)).output;
    return { exec, read, folder, at, key, paths, inside, absolute, remote, worktreeIds };
  }
  return at;
}

module.exports = { gitRunner, diagnostic };
