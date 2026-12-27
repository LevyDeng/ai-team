const {test} = require('node:test');
const assert = require('node:assert/strict');
const {annotate,remember,recorded} = require('../workbench/git-origins.cjs');

const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40), d = 'd'.repeat(40);
const tree = (branch,head) => ({root:'/' + (branch || 'snapshot'),main:branch === 'main',branch,head});
const log = (name,time,head,message) => ['refs/heads/' + name + '@{' + time + '}',head,message,''].join('\0');

function fixture({graph,logs,upstreams,ids} = {}) {
  const commands = [];
  const repo = {
    key:root=>root,
    async worktreeIds(roots) { return new Map(roots.map(root => [root, ids?.get(root) || root])); },
    async read(args) {
      commands.push(args);
      if (args[0] === 'rev-list' && graph) return graph;
      if (args[0] === 'reflog' && logs) return logs;
      if (args[0] === 'for-each-ref' && upstreams) return upstreams;
      throw new Error('History unavailable');
    },
  };
  const ctx = {repo,common:'/main/.git',location:{id:'local'}};
  const store = {state:{chats:[]},save() {}};
  const list = async entries => { await annotate(store,ctx,entries);return entries; };
  return {ctx,store,list,commands};
}

test('A creation record excludes later branches and an old detached snapshot requires a unique past tip', async () => {
  const {list,commands} = fixture({
    graph:[d + ' ' + b,c + ' ' + b,b + ' ' + a,a].join('\n'),
    logs: log('main',30,b,'commit: parent') + log('main',15,a,'commit: initial') +
      log('fix',20,a,'branch: Created from HEAD') + log('other',40,b,'branch: Created from main'),
  });
  const [,child,sibling,snapshot] = await list([tree('main',b),tree('fix',c),tree('other',d),tree('',a)]);
  for (const entry of [child,sibling,snapshot]) {
    assert.equal(entry.origin.kind,'inferred');
    assert.equal(entry.origin.parentRoot,'/main');
  }
  assert.equal(child.origin.baseHead,a);
  assert.equal(sibling.origin.baseHead,b);
  assert.equal(commands.length,2);
});

test('Remote start points require a matching tracked branch and multiple possible parents are left unknown', async () => {
  const {list} = fixture({
    graph:[d + ' ' + b,c + ' ' + b,b + ' ' + a,a].join('\n'),
    logs:log('fix',60,b,'branch: Created from origin/main') + log('other',65,b,'branch: Created from HEAD'),
    upstreams:'refs/heads/main\0refs/remotes/origin/main\n',
  });
  const [,child,sibling] = await list([tree('main',b),tree('fix',c),tree('other',d)]);
  assert.equal(child.origin.parentRoot,'/main');
  assert.equal(sibling.origin.kind,'unknown');
  assert.equal(sibling.origin.parentRoot,undefined);
});

test('Cyclic reflog hints, missing history and a shared tip never create a fictional tree', async () => {
  const {list} = fixture({graph:a,logs:log('s1',20,a,'branch: Created from s2') + log('s2',20,a,'branch: Created from s1')});
  const items = await list([tree('main',a),tree('s1',a),tree('s2',a),tree('',a)]);
  assert.deepEqual(items.slice(1).map(item=>item.origin.kind),['unknown','unknown','unknown']);
  const [,ambiguous] = await fixture().list([tree('main',b),tree('external',b)]);
  assert.equal(ambiguous.origin.kind,'unknown');
});

test('Recorded links survive checkout moves and outrank inferred cycles, but never cross locations', async () => {
  const ids = new Map([['/source','source-id'],['/child','child-id']]);
  const {store,ctx,list} = fixture({ids,graph:a,logs:log('source',8,a,'branch: Created from child')});
  await remember(store,ctx,{root:'/child',sourceRoot:'/source',baseBranch:'source',baseHead:a,branch:'child',createdAt:10});
  ids.set('/moved','source-id');
  const parent = {...tree('source',a),root:'/moved'};
  const entries = await list([tree('main',a),parent,tree('child',a)]);
  assert.equal(parent.origin.kind,'unknown');
  assert.equal(entries[2].origin.kind,'recorded');
  assert.equal(entries[2].origin.parentRoot,'/moved');
  assert.equal((await recorded(store,{...ctx,location:{id:'other'}},entries)).size,0);
  const before = structuredClone(store.state);
  store.save = () => { throw new Error('Disk full'); };
  await assert.rejects(remember(store,ctx,{root:'/another',sourceRoot:'/moved'}),/无法保存工作树来源/);
  assert.deepEqual(store.state,before);
});

test('Missing file identities keep the recorded source visible without authorizing a merge target', async () => {
  const {store,ctx,list} = fixture({graph:a});
  await remember(store,ctx,{root:'/child',sourceRoot:'/main',baseBranch:'main',baseHead:a,branch:'child',createdAt:10});
  ctx.repo.worktreeIds = async () => { throw new Error('No stat'); };
  const [,child] = await list([tree('main',a),tree('child',a)]);
  assert.equal(child.origin.kind,'history');
  assert.equal(child.origin.baseBranch,'main');
  assert.equal(child.origin.parentRoot,undefined);
});

test('Truncated ancestry never claims a branch is pending when merge status is uncertain', async () => {
  const {store,ctx,list} = fixture({graph:[d + ' ' + c + ' ' + b,c + ' ' + a,a].join('\n')});
  await remember(store,ctx,{root:'/child',sourceRoot:'/main',baseBranch:'main',baseHead:a,branch:'child',createdAt:10});
  const [,child] = await list([tree('main',d),tree('child',c)]);
  assert.equal(child.origin.merged,true);
  const [,unknown] = await list([tree('main',b),tree('child',c)]);
  assert.equal(unknown.origin.merged,undefined);
  assert.equal(unknown.origin.pending,undefined);
});
