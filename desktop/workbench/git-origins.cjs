const git = require('./git-repository.cjs');

function repositoryKey({location,repo,common}) {
  return git.hash(JSON.stringify([location.id,location.host,location.port,location.username,repo.key(common)]));
}

function records(store,ctx) {
  return store.state.gitWorktreeOrigins?.[repositoryKey(ctx)] || [];
}

function replace(store,ctx,root,id,record) {
  const previous = store.state.gitWorktreeOrigins;
  const key = repositoryKey(ctx);
  const before = records(store,ctx);
  const after = before.filter(item => id && item.id ? item.id !== id : ctx.repo.key(item.root) !== ctx.repo.key(root));
  if (record) after.push(record);
  else if (after.length === before.length) return;
  const next = {...previous};
  if (after.length) next[key] = after;
  else delete next[key];
  store.state.gitWorktreeOrigins = next;
  try { store.save(); }
  catch (error) {
    store.state.gitWorktreeOrigins = previous;
    throw new Error((record ? '无法保存工作树来源' : '工作树已移除，但来源记录未能更新') + '，请检查工作台数据目录。\n' + error.message);
  }
}

async function remember(store,ctx,record) {
  const {repo} = ctx;
  const {root,sourceRoot} = record;
  const ids = await repo.worktreeIds([root,sourceRoot].filter(Boolean)).catch(() => new Map());
  const id = ids.get(repo.key(root));
  replace(store,ctx,root,id,{...record,id,sourceId:sourceRoot && ids.get(repo.key(sourceRoot))});
}

// A path is enough for historical context on a server without stat, never a merge target.
async function recorded(store,ctx,entries,knownIds) {
  const {repo} = ctx;
  const saved = records(store,ctx);
  const matches = new Map();
  if (!saved.length) return matches;
  const ids = knownIds || await repo.worktreeIds(entries.map(item => item.root)).catch(() => new Map());
  const byId = new Map(), byRoot = new Map();
  for (const entry of entries) {
    const key = repo.key(entry.root), id = ids.get(key);
    byRoot.set(key,entry);
    if (id) byId.set(id,byId.has(id) ? null : entry);
  }
  for (const record of saved) {
    const key = repo.key(record.root);
    const verified = record.id && byId.get(record.id);
    const tree = verified || (!record.id || !ids.has(key)) && byRoot.get(key);
    if (!tree || tree.main) continue;
    const source = verified && record.sourceId && byId.get(record.sourceId);
    const parent = source && source !== tree && !source.prunable && !source.bare && !source.unavailable ? source : undefined;
    const {branch,baseBranch,baseHead,createdAt,sourceRoot,existing,remote} = record;
    matches.set(tree,{kind:parent ? 'recorded' : sourceRoot ? 'history' : existing ? 'unknown' : 'branch',
      branch,baseBranch,baseHead,createdAt,sourceRoot,existing,remote,parentRoot:parent?.root});
  }
  return matches;
}

// Use one bounded history walk for all trees, including repositories accessed over SSH.
// Missing objects, shallow history or disabled reflogs must never prevent listing a checkout.
async function history(repo,entries) {
  const commits = new Map(), creation = new Map(), tips = new Map(), upstreams = new Map();
  const result = {commits,creation,tips,upstreams};
  const heads = [...new Set(entries.map(tree => tree.head).filter(head => git.oid.test(head)))];
  const infer = entries.some(tree => !tree.main && (!tree.origin || tree.origin.existing));
  const names = infer ? entries.filter(tree => tree.branch).map(tree => 'refs/heads/' + tree.branch) : [];
  if (!heads.length || entries.length > 128) return result;
  const [graph,logs] = await Promise.all([
    repo.read(['rev-list','--parents','--max-count=2048',...heads,'--']).catch(() => ''),
    names.length && names.join(' ').length < 16000 ?
      repo.read(['reflog','show','--max-count=1024','--date=unix','--format=%gD%x00%H%x00%gs','-z',...names,'--']).catch(() => '') : '',
  ]);
  for (const line of graph.trim().split(/\r?\n/)) {
    const [head,...parents] = line.split(' ');
    if (git.oid.test(head)) commits.set(head,parents);
  }
  const fields = logs.split('\0');
  for (let i = 0; i+2 < fields.length; i += 3) {
    const [,name,at] = fields[i].match(/^refs\/heads\/(.+)@\{(\d+)\}$/) || [];
    const head = fields[i+1];
    if (!name || !git.oid.test(head)) continue;
    const from = fields[i+2].match(/^branch: Created from (.+)$/)?.[1];
    if (from) creation.set(name,{from,head,at:Number(at)});
    else {
      if (!tips.has(name)) tips.set(name,new Set());
      tips.get(name).add(head);
    }
  }
  if ([...creation.values()].some(start => start.from.includes('/') && !start.from.startsWith('refs/heads/'))) {
    const raw = await repo.read(['for-each-ref','--format=%(refname)%00%(upstream)',...names]).catch(() => '');
    for (const row of raw.trim().split(/\r?\n/)) {
      const [name,remote] = row.split('\0');
      if (remote?.startsWith('refs/remotes/')) upstreams.set(name.slice('refs/heads/'.length),remote.slice('refs/remotes/'.length));
    }
  }
  return result;
}

function firstParents(commits,head) {
  const line = new Set();
  while (head && !line.has(head)) {
    line.add(head);
    head = commits.get(head)?.[0];
  }
  return line;
}

function includesCommit(commits,tip,head) {
  const stack = [tip], visited = new Set();
  let complete = true;
  while (stack.length) {
    const sha = stack.pop();
    if (sha === head) return true;
    if (visited.has(sha)) continue;
    visited.add(sha);
    if (!commits.has(sha)) complete = false;
    else stack.push(...commits.get(sha));
  }
  return complete ? false : undefined;
}

function legacyBases(store,ctx) {
  const bases = new Map();
  for (const chat of store.state.chats) {
    for (const item of chat.gitWorktrees || []) {
      if (item.locationId !== ctx.location.id || !item.root || !item.baseBranch || !git.oid.test(item.baseHead)) continue;
      bases.set(ctx.repo.key(item.root),{head:item.baseHead,from:item.baseBranch});
    }
  }
  return bases;
}

function infer(tree,entries,lines,start,{tips,creation,upstreams}) {
  const line = lines.get(tree);
  if (!line) return;
  const candidates = entries.filter(item => item !== tree && item.branch && lines.has(item) &&
    !(start?.at && creation.get(item.branch)?.at > start.at));
  const match = (parents,baseHead) => {
    if (parents.length !== 1) return;
    const [parent] = parents;
    return {kind:'inferred',parentRoot:parent.root,baseHead,baseBranch:parent.branch};
  };
  // A historical detached snapshot needs evidence that a particular branch actually
  // held that commit. A shared ancestor alone cannot distinguish sibling branches.
  if (!tree.branch) {
    if (candidates.some(item => item.head === tree.head)) return;
    return match(candidates.filter(item => tips.get(item.branch)?.has(tree.head) && lines.get(item).has(tree.head)),tree.head);
  }
  if (start) {
    if (!line.has(start.head)) return;
    const from = start.from.replace(/^refs\/heads\//,'');
    const possible = candidates.filter(item => lines.get(item).has(start.head));
    if (from !== 'HEAD' && !git.oid.test(from)) {
      const remote = from.replace(/^refs\/remotes\//,'');
      return match(possible.filter(item => item.branch === from || upstreams.get(item.branch) === remote),start.head);
    }
    return match(possible,start.head);
  }
  // Without a creation record only a distinct, unique tip on the first-parent path is useful.
  for (const head of line) {
    if (head === tree.head) continue;
    const parents = candidates.filter(item => item.head === head);
    if (parents.length) return match(parents,head);
  }
}

function removeCycles(entries) {
  const roots = new Map(entries.map(tree => [tree.root,tree]));
  const done = new Set();
  for (const tree of entries) {
    let node = tree;
    const chain = new Set();
    while (node && !done.has(node)) {
      if (chain.has(node)) {
        const cycle = [...chain].slice([...chain].indexOf(node));
        const guesses = cycle.filter(item => item.origin?.kind === 'inferred');
        for (const item of guesses.length ? guesses : cycle) {
          item.origin = item.origin.kind === 'inferred' ? {kind:'unknown',createdAt:item.origin.createdAt} :
            {...item.origin,kind:'history',parentRoot:undefined};
        }
        break;
      }
      chain.add(node);
      node = roots.get(node.origin?.parentRoot);
    }
    for (const item of chain) done.add(item);
  }
}

async function annotate(store,ctx,entries,ids) {
  if (entries.length < 2) return;
  const saved = await recorded(store,ctx,entries,ids);
  for (const [tree,origin] of saved) tree.origin = origin;
  const live = entries.filter(tree => !tree.bare && !tree.prunable && !tree.unavailable && git.oid.test(tree.head));
  const graph = await history(ctx.repo,live);
  const {commits,creation} = graph;
  const lines = new Map(live.map(tree => [tree,firstParents(commits,tree.head)]));
  const legacy = legacyBases(store,ctx);
  for (const tree of entries) {
    if (tree.main || (tree.origin && !tree.origin.existing)) continue;
    const start = legacy.get(ctx.repo.key(tree.root)) || creation.get(tree.branch);
    const guess = live.length <= 128 && infer(tree,live,lines,start,graph);
    tree.origin = {kind:'unknown',...tree.origin,...guess};
  }
  removeCycles(entries);
  const roots = new Map(entries.map(tree => [tree.root,tree]));
  for (const tree of entries) {
    const origin = tree.origin, parent = roots.get(origin?.parentRoot);
    if (!parent) continue;
    origin.changed = origin.baseBranch !== parent.branch || !parent.branch && origin.baseHead !== parent.head ||
      !!origin.branch && origin.branch !== tree.branch;
    if (!origin.changed && tree.head && tree.head !== origin.baseHead) {
      const merged = includesCommit(commits,parent.head,tree.head);
      if (merged) origin.merged = true;
      else if (merged === false && origin.kind === 'recorded' && lines.get(tree)?.has(origin.baseHead) &&
          lines.get(parent)?.has(origin.baseHead)) origin.pending = true;
    }
  }
}

module.exports = { repositoryKey, remember, recorded, annotate, forget:(store,ctx,root,id) => replace(store,ctx,root,id) };
