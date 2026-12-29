const { randomUUID } = require('node:crypto');
const { hash, oid, worktrees } = require('./git-repository.cjs');
const { repositoryKey } = require('./git-origins.cjs');

function identity(ids,repo,root) {
  const value = ids.get(repo.key(root));
  return value && hash(value);
}

async function catalog(ctx,entries) {
  const {repo} = ctx;
  entries ||= await worktrees(repo);
  const ids = await repo.worktreeIds(entries.map(tree => tree.root)).catch(() => new Map());
  const byRoot = new Map(), byId = new Map();
  for (const tree of entries) {
    byRoot.set(repo.key(tree.root),tree);
    const id = identity(ids,repo,tree.root);
    if (id) byId.set(id,byId.has(id) ? null : tree);
  }
  const find = root => byRoot.get(repo.key(root));
  const snapshot = tree => ({
    repository:repositoryKey(ctx), locationId:ctx.location.id, treeId:identity(ids,repo,tree.root),
    root:tree.root, branch:tree.branch || '', head:oid.test(tree.head) && !/^0+$/.test(tree.head) ? tree.head : '',
  });
  // History never supplies a path to Git. A switch must resolve to a live registered
  // checkout with a matching identity, even if the old name is now in use again.
  function resolve(record) {
    const atPath = find(record.root);
    const tree = byId.get(record.treeId);
    if (tree && !tree.prunable && !tree.bare && !tree.unavailable) return {tree,status:'available'};
    if (tree || atPath?.unavailable || byId.has(record.treeId)) return {status:'unavailable'};
    if (!atPath || atPath.prunable) return {status:'removed'};
    return {status:record.treeId && identity(ids,repo,record.root) ? 'replaced' : 'unavailable'};
  }
  function previous(root,binding) {
    const tree = find(root);
    const savedId = binding?.treeId;
    if (tree && (!savedId || savedId === identity(ids,repo,root))) return snapshot(tree);
    return {repository:binding?.repository || repositoryKey(ctx), locationId:ctx.location.id, treeId:savedId,
      root, branch:binding?.branch || '', head:binding?.head || ''};
  }
  return {ids,find,resolve,snapshot,previous};
}

function sameTree(key,left,right) {
  if (left.repository !== right.repository || left.locationId !== right.locationId) return false;
  return left.treeId && right.treeId ? left.treeId === right.treeId : key(left.root) === key(right.root);
}

function history(ctx,index,chat = ctx.chat) {
  const key = repositoryKey(ctx);
  return (chat?.gitWorktreeHistory || []).filter(item => item.repository === key).flatMap(item => {
    const {tree,status} = index.resolve(item);
    if (tree?.current || tree && ctx.repo.key(tree.root) === ctx.repo.key(ctx.repo.folder)) return [];
    return [{id:item.id, root:item.root, branch:item.branch, head:item.head, at:item.at, status,
      currentRoot:tree?.root,currentBranch:tree?.branch,currentHead:tree?.head}];
  });
}

function annotate(store,ctx,index,entries) {
  const key = repositoryKey(ctx);
  for (const chat of store.state.chats) {
    if (chat.disbandedAt || !chat.gitWorktreeHistory?.length) continue;
    for (const item of chat.gitWorktreeHistory) {
      if (item.repository !== key) continue;
      const {tree} = index.resolve(item);
      if (!tree || tree.chats.some(active => active.id === chat.id)) continue;
      tree.previousChats ||= [];
      tree.previousChats.push({id:chat.id,projectId:chat.projectId,name:chat.name,at:item.at});
    }
  }
  for (const tree of entries) tree.previousChats?.sort((a,b) => b.at-a.at);
  return history(ctx,index);
}

function label(tree) {
  return tree.branch || (tree.head ? '分离头指针 · ' + tree.head.slice(0,8) : tree.root);
}

// Save the binding, recent checkouts and timeline event as one database transaction.
function save(store,chat,bindings,key,departures,target,locationName) {
  const at = Date.now();
  const before = {gitWorktrees:chat.gitWorktrees,gitWorktreeHistory:chat.gitWorktreeHistory,
    nativeSessions:chat.nativeSessions,updatedAt:chat.updatedAt,messages:chat.messages};
  const past = departures.filter((item,i,all) => (!target || !sameTree(key,item,target)) &&
    all.findIndex(other => sameTree(key,item,other)) === i);
  const changed = past.length > 0;
  const length = chat.messages?.length || 0;
  try {
    chat.gitWorktrees = bindings;
    if (changed) {
      const rest = (chat.gitWorktreeHistory || []).filter(record =>
        !(target && sameTree(key,record,target)) && !past.some(item => sameTree(key,item,record)));
      chat.gitWorktreeHistory = [...past.map(item => ({...item,id:randomUUID(),at})),...rest];
      const from = past.map(item => '「' + label(item) + '」').join('、');
      const to = target ? '「' + label(target) + '」' : '项目默认目录';
      const commit = target?.head ? ' · 起始提交 ' + target.head.slice(0,8) : '';
      const time = new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
      const prefix = locationName ? locationName + ' · ' : '';
      chat.messages ||= [];
      chat.messages.push({id:randomUUID(),at,kind:'system',status:'complete',worktreeSwitch:true,
        text:prefix + '工作树已从' + from + '切换到' + to + commit + ' · ' + time});
      chat.updatedAt = at;
    }
    if (changed || departures.some(item => item.root !== target?.root)) delete chat.nativeSessions;
    store.save();
  } catch (error) {
    if (chat.messages) chat.messages.length = length;
    Object.assign(chat,before);
    throw error;
  }
}

module.exports = { identity, catalog, history, annotate, save };
