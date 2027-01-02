const { createHash } = require('node:crypto');

const hash = value => createHash('sha256').update(value).digest('hex');
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const diffOptions = ['--no-color', '--no-ext-diff', '--no-textconv', '--find-renames'];
const previewOptions = { preview:true, maxBytes:384 * 1024 };
const statusOptions = ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--ignore-submodules=none'];
const conflictCodes = ['DD','AU','UD','UA','DU','AA','UU'];
const stale = '仓库状态已改变，请刷新后重新确认。';

function parseStatus(raw) {
  const state = { head:'', branch:'', upstream:'', ahead:0, behind:0, files:[] };
  const rows = raw.split('\0');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    if (row.startsWith('# ')) {
      const [key, value, second] = row.slice(2).split(' ');
      if (key === 'branch.oid' && oid.test(value)) state.head = value;
      if (key === 'branch.head' && value !== '(detached)') state.branch = value;
      if (key === 'branch.upstream') state.upstream = value;
      if (key === 'branch.ab') { state.ahead = Number(value) || 0; state.behind = -Number(second) || 0; }
      continue;
    }
    if (row.startsWith('? ')) {
      state.files.push({ path:row.slice(2), x:'?', y:'?', untracked:true });
      continue;
    }
    if (row.startsWith('! ')) continue;
    const count = { '1':8, '2':9, 'u':10 }[row[0]];
    if (!count) throw new Error('无法解析 Git 状态，请检查 Git 版本。');
    const fields = row.split(' ', count);
    const [x,y] = fields[1];
    const file = { path:row.slice(fields.join(' ').length + 1), x, y };
    if (row[0] === '2') file.original = rows[++i];
    if (row[0] === 'u' || conflictCodes.includes(x + y)) file.conflict = true;
    if (fields[2]?.startsWith('S')) file.submodule = true;
    state.files.push(file);
  }
  return state;
}

async function status(repo) {
  const raw = await repo.read(statusOptions);
  return { ...parseStatus(raw), root:repo.folder, token:hash(repo.folder + '\0' + raw) };
}

async function checkout(repo) {
  const raw = await repo.read(['rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir','--show-prefix']);
  const [root,common,prefix,...rest] = raw.split(/\r?\n/);
  if (!root || !common || prefix === undefined || rest.length !== 1 || rest[0]) {
    throw new Error('无法解析仓库目录，请检查 Git 版本和目录名称。');
  }
  return {root:await repo.absolute(root),common:await repo.absolute(common),relative:prefix.split('/').filter(Boolean).join(repo.paths.sep)};
}

async function worktrees(repo) {
  const raw = await repo.read(['worktree', 'list', '--porcelain', '-z']);
  return raw.split('\0\0').filter(Boolean).map((block, index) => {
    const entry = { main:index === 0, branch:'', head:'' };
    for (const field of block.split('\0')) {
      const [key] = field.split(' ', 1);
      const value = field.slice(key.length + 1);
      if (key === 'worktree') entry.root = repo.paths.normalize(value);
      if (key === 'branch') entry.branch = value.replace(/^refs\/heads\//, '');
      if (key === 'HEAD') entry.head = value;
      if (['locked','bare','prunable'].includes(key)) entry[key] = value || true;
    }
    if (!entry.root) throw new Error('无法解析 Git 工作树列表，请检查 Git 版本。');
    return entry;
  });
}

async function branches(repo) {
  const fields = ['refname','objectname','symref','upstream:short','upstream:remotename','upstream:remoteref','upstream'];
  const raw = await repo.read(['for-each-ref', '--sort=-committerdate', '--format=' + fields.map(key => '%(' + key + ')').join('%00'),
    'refs/heads/', 'refs/remotes/']);
  return raw.split(/\r?\n/).filter(Boolean).flatMap(line => {
    const [ref, head, symbolic, upstream, remoteName, remoteRef, upstreamRef] = line.split('\0');
    if (symbolic) return [];
    const remote = ref.startsWith('refs/remotes/');
    const name = ref.replace(/^refs\/(?:heads|remotes)\//, '');
    return [{ name, ref, head, remote, upstream, remoteName, remoteRef, upstreamRef }];
  });
}

async function refs(repo) {
  const [items, names] = await Promise.all([branches(repo), repo.read(['remote'])]);
  return { branches:items, remotes:names.split(/\r?\n/).filter(name => name && !name.startsWith('-')) };
}

async function branchRef(repo, ref, expected, local = false) {
  const branch = (await branches(repo)).find(item => item.ref === ref && (!local || !item.remote));
  if (!branch || (expected !== undefined && expected !== branch.head)) throw new Error(stale);
  return branch;
}

async function newBranch(repo, name) {
  if (typeof name !== 'string' || !name || name.length > 220 || name.startsWith('-') ||
      ['HEAD','@'].includes(name) || /[\0\r\n]/.test(name) ||
      (await repo.exec(['check-ref-format','refs/heads/' + name], {accept:[0,1]})).code) {
    throw new Error('分支名无效，请使用有效名称，例如 feat/chat-tools。');
  }
  return name;
}

async function verifyNoUpstream(repo, name) {
  const result = await repo.exec(['rev-parse', '--abbrev-ref', '--symbolic-full-name', name + '@{upstream}'], {accept:[0,128]});
  if (result.code === 0) throw new Error('新分支意外关联了上游，请在终端检查分支设置。');
}

function parseStats(raw) {
  const files = [];
  let added = 0, removed = 0;
  const rows = raw.split('\0');
  for (let i=0;i<rows.length;i++) {
    const row = rows[i];
    if (!row) continue;
    const [plus,minus] = row.split('\t', 2);
    const file = { path:row.slice(plus.length + minus.length + 2), added:Number(plus) || 0, removed:Number(minus) || 0 };
    if (!file.path) {
      file.original = rows[++i];
      file.path = rows[++i];
    }
    if (plus === '-') file.binary = true;
    files.push(file); added += file.added; removed += file.removed;
  }
  return { added, removed, files };
}

function fileFrom(state, name) {
  const file = state.files.find(row => row.path === name);
  if (!file) throw new Error(stale);
  return file;
}

function ensureHash(value) {
  if (typeof value !== 'string' || !oid.test(value)) throw new Error('请选择有效的提交。');
  return value;
}

async function log(repo, { skip = 0, range } = {}) {
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1000000) throw new Error('提交记录页码无效。');
  const format = '%H%x00%P%x00%an%x00%at%x00%s%x00%D';
  const raw = await repo.read(['log','-z','--topo-order','--format=' + format,'-n','41','--skip=' + skip, ...(range ? [range] : []),'--']);
  const rows = raw.split('\0'), commits = [];
  for (let i = 0; i + 5 < rows.length; i += 6) {
    const [id, parents, author, at, subject, labels] = rows.slice(i, i+6);
    commits.push({ id, parents:parents.split(' ').filter(Boolean), author, at:Number(at) * 1000, subject, labels });
  }
  return { commits:commits.slice(0,40), more:commits.length > 40 };
}

async function stashes(repo) {
  const raw = await repo.read(['stash','list','-z','--format=%H%x00%at%x00%gs']);
  const rows = raw.split('\0'), items = [];
  for (let i = 0; i + 2 < rows.length; i += 3) {
    items.push({ id:rows[i], at:Number(rows[i+1]) * 1000, subject:rows[i+2], name:'stash@{' + items.length + '}' });
  }
  return items;
}

async function stashRef(repo, id) {
  const item = (await stashes(repo)).find(entry => entry.id === id);
  if (!item) throw new Error('贮藏记录已变更，请刷新后重试。');
  return item.name;
}

function diffPaths(file) {
  return file ? [file.path, ...(file.original ? [file.original] : [])] : [];
}

async function preview(repo, args, options = {}) {
  const result = await repo.exec(args, { ...previewOptions, ...options });
  return { text:result.output, truncated:result.truncated, digest:result.digest };
}

async function diff(repo, state, input) {
  const { scope, path } = input;
  if (scope === 'commit') {
    const id = ensureHash(input.commit);
    const [patch, message] = await Promise.all([
      preview(repo, ['show', '--format=', '--first-parent', ...diffOptions, '--patch', id, '--']),
      preview(repo, ['show','-s','--format=%B',id,'--'], {maxBytes:8192}),
    ]);
    return { ...patch, message:message.text };
  }
  if (scope === 'stash') {
    const name = await stashRef(repo, input.stash);
    return preview(repo, ['stash','show','-p','--include-untracked',...diffOptions,name]);
  }
  if (scope === 'compare') {
    const base = await branchRef(repo, input.ref, input.refHead);
    const tip = input.tipRef ? await branchRef(repo, input.tipRef, input.tipHead) : {head:ensureHash(state.head)};
    return compare(repo, base.head, tip.head);
  }
  if (!['staged','working','untracked'].includes(scope)) throw new Error('请选择要查看的变更。');
  const file = path === undefined ? null : fileFrom(state, path);
  // The status token describes the index and file states, not the contents of
  // an already dirty file. Keep a separate digest of the full, uncut diff.
  const options = [...diffOptions,'--full-index','--src-prefix=a/','--dst-prefix=b/','--unified=3'];
  let patch;
  if (scope === 'untracked') {
    if (!file?.untracked) throw new Error(stale);
    // Even after "--", diff --no-index interprets a lone dash as stdin.
    const filename = file.path === '-' ? './-' : file.path;
    patch = await preview(repo, ['diff','--no-index', ...options,'--','/dev/null',filename], {accept:[0,1]});
  } else {
    const staged = scope === 'staged';
    if (file && (file.untracked || (staged ? file.x === '.' || file.conflict : file.y === '.' && !file.conflict))) throw new Error(stale);
    // A combined conflict diff can be identical for either parent's resolution.
    // Compare with HEAD so the preview shows the actual result to be committed.
    const base = staged ? ['--cached'] : file?.conflict && state.head ? [state.head] : [];
    const paths = !staged && file ? [file.path] : diffPaths(file);
    patch = await preview(repo, ['diff', ...options, ...base,'--', ...paths]);
  }
  return {...patch, token:state.token};
}

async function compare(repo, base, head, direct = false) {
  const range = ensureHash(base) + (direct ? '..' : '...') + ensureHash(head);
  const [patch, stats, count] = await Promise.all([
    preview(repo, ['diff',...diffOptions,range,'--']),
    repo.read(['diff',...diffOptions,'--numstat','-z',range,'--']),
    repo.read(['rev-list','--count',base + '..' + head,'--']),
  ]);
  return {...patch, ...parseStats(stats), count:Number(count), base, head};
}

function requireClean(state) {
  if (state.files.length) throw new Error('工作区有未提交的修改，请先提交或贮藏后再操作。');
}

function confirmed(input) {
  if (input.confirm !== true) throw new Error('请先确认此次操作。');
}

async function merge(repo, state, source) {
  requireClean(state);
  if (!state.branch || !state.head || source.head === state.head) throw new Error('请确认目标分支已检出且有新的提交可合并。');
  const check = await repo.exec(['merge-tree','--write-tree','--name-only','-z',state.head,source.head], {accept:[0,1]});
  if (check.code === 1) {
    const conflicts = check.output.split('\0\0')[0].split('\0').slice(1).filter(Boolean);
    return { conflicts, blocked:true };
  }
  const current = await status(repo);
  if (current.token !== state.token) throw new Error(stale);
  await repo.read(['merge','--no-edit','--no-autostash','--no-overwrite-ignore',source.head]);
  return { branch:state.branch };
}

async function mutate(repo, state, input) {
  const { action } = input;
  if (input.token !== state.token) throw new Error(stale);
  if (['stage','unstage','discard'].includes(action)) {
    const file = fileFrom(state, input.path);
    if (action === 'stage') {
      if (file.conflict) confirmed(input);
      if (input.digest !== undefined) {
        const patch = await diff(repo, state, {scope:file.untracked ? 'untracked' : 'working',path:file.path});
        if (patch.digest !== input.digest) {
          throw new Error('文件内容已变化，未暂存。请刷新并重新查看差异后再暂存。');
        }
        // Apply only the bytes produced by Git here, never a client-supplied patch.
        // A concurrent save after validation stays unstaged. Conflict resolution,
        // gitlinks and patches that cannot round-trip as text need native git add.
        if (!file.conflict && !file.submodule && !patch.truncated && patch.text &&
            !/^Binary files .* differ$/m.test(patch.text) && hash(patch.text) === patch.digest) {
          const strip = file.untracked && file.path === '-' ? '-p2' : '-p1';
          await repo.read(['apply','--cached','--whitespace=nowarn',strip,'-'],{input:patch.text});
          return {ok:true};
        }
      }
      await repo.read(['add','--',file.path]);
    } else if (action === 'unstage') {
      if (file.x === '.' || file.untracked || file.conflict) throw new Error('请选择已暂存的文件。');
      const args = state.head ? ['restore','--staged'] : ['rm','--cached'];
      await repo.read([...args,'--',...diffPaths(file)]);
    } else {
      confirmed(input);
      if (file.conflict || file.untracked || file.y === '.' || file.submodule) throw new Error('只能还原已跟踪文件的未暂存修改。');
      const patch = await diff(repo, state, {scope:'working',path:file.path});
      if (patch.truncated || !patch.text || patch.digest !== input.digest || /Binary files .* differ/.test(patch.text)) {
        throw new Error('差异无法完整核对或内容已变化，请重新查看，二进制或超长文件请在终端处理。');
      }
      await repo.read(['restore','--worktree','--',file.path]);
    }
  } else if (action === 'commit') {
    if (typeof input.message !== 'string' || !input.message.trim() || input.message.length > 8000 || input.message.includes('\0')) {
      throw new Error('请填写不超过 8000 个字符的提交说明。');
    }
    if (!state.files.some(f => !f.untracked && f.x !== '.') || state.files.some(f => f.conflict)) {
      throw new Error('请先暂存要提交的修改并解决所有冲突。');
    }
    await repo.read(['commit','-m',input.message.trim()], {timeout:90000});
  } else if (action === 'switch' || action === 'branch-create') {
    confirmed(input);
    requireClean(state);
    if (action === 'switch') {
      const branch = await branchRef(repo, input.ref, input.refHead, true);
      await repo.read(['switch','--no-guess','--no-overwrite-ignore','--',branch.name]);
    } else {
      const name = await newBranch(repo, input.name);
      const start = input.ref ? (await branchRef(repo, input.ref, input.refHead)).head : ensureHash(state.head);
      await repo.read(['switch','--no-track','--no-overwrite-ignore','-c',name,start]);
      await verifyNoUpstream(repo, name);
    }
  } else if (action === 'branch-delete') {
    confirmed(input);
    const branch = await branchRef(repo, input.ref, input.refHead, true);
    if (branch.name === state.branch || !state.head ||
        (await repo.exec(['merge-base','--is-ancestor',branch.head,state.head], {accept:[0,1]})).code) {
      throw new Error('只能删除已合并到当前分支且未被工作树占用的其他本地分支。');
    }
    await repo.read(['branch','-d','--',branch.name]);
  } else if (action === 'merge') {
    confirmed(input);
    return merge(repo, state, await branchRef(repo, input.ref, input.refHead));
  } else if (action === 'stash-save') {
    confirmed(input);
    if (!state.files.length || state.files.some(file => file.conflict)) throw new Error('当前没有可贮藏的修改，或仍有未解决的冲突。');
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (message.length > 500 || message.includes('\0')) throw new Error('请输入不超过 500 个字符的贮藏说明。');
    await repo.read(['stash','push','--include-untracked',...(message ? ['-m',message] : [])]);
  } else if (action === 'stash-apply' || action === 'stash-drop') {
    confirmed(input);
    const name = await stashRef(repo, input.stash);
    if (action === 'stash-apply') {
      requireClean(state);
      await repo.read(['stash','apply','--index',name]);
    } else await repo.read(['stash','drop',name]);
  } else if (['fetch','pull','push'].includes(action)) {
    confirmed(input);
    const {branches,remotes} = await refs(repo);
    const branch = branches.find(item => !item.remote && item.name === state.branch);
    const remote = input.remote;
    if (!remotes.includes(remote)) throw new Error('请选择有效的远程仓库。');
    const network = {timeout:120000};
    if (action === 'fetch') await repo.read(['fetch','--no-recurse-submodules','--',remote], network);
    else {
      if (!branch || !state.head) throw new Error('请先检出本地分支。');
      if (branch.remoteName && (branch.remoteName !== remote || !branch.remoteRef.startsWith('refs/heads/'))) {
        throw new Error('请使用当前分支关联的远程仓库。');
      }
      if (action === 'pull') {
        requireClean(state);
        if (!branch.remoteRef || !branch.upstreamRef.startsWith('refs/remotes/')) throw new Error('请先配置上游分支或首次推送。');
        // Fetch and fast-forward separately so we can refuse overwriting local ignored files.
        await repo.read(['fetch','--no-tags','--no-write-fetch-head','--no-recurse-submodules','--',remote,branch.remoteRef], network);
        const current = await status(repo);
        if (current.branch !== state.branch || current.head !== state.head || current.upstream !== state.upstream) throw new Error(stale);
        requireClean(current);
        const upstream = await branchRef(repo,branch.upstreamRef);
        await repo.read(['merge','--ff-only','--no-autostash','--no-overwrite-ignore',upstream.head]);
      } else {
        if (branch.remoteRef && branch.remoteRef !== branch.ref) throw new Error('上游与本地分支名称不同，请在终端确认推送目标。');
        await repo.read(['push','--no-follow-tags','--recurse-submodules=no',...(branch.remoteName ? [] : ['--set-upstream']),
          '--',remote,branch.ref + ':' + branch.ref], network);
      }
    }
  } else throw new Error('不支持此 Git 操作。');
  return {ok:true};
}

module.exports = { hash, oid, parseStatus, status, checkout, worktrees, refs, branchRef, newBranch, verifyNoUpstream,
  parseStats, log, stashes, diff, preview, compare, diffOptions, confirmed, merge, mutate, stale };
