const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {GitService} = require('../workbench/git-service.cjs');
const {projectForChat} = require('../workbench/project-directories.cjs');
const {parseStatus,parseStats} = require('../workbench/git-repository.cjs');

function fixture(t, {empty = false, sub = ''} = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'ai-team git-'));
  t.after(() => fs.rmSync(base,{recursive:true,force:true,maxRetries:5,retryDelay:50}));
  const root = path.join(base,"项目 'one'");
  fs.mkdirSync(root);
  const run = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:'pipe'}).trimEnd();
  const git = (...args) => run(root,...args);
  git('init','-b','main');
  git('config','user.email','test@example.invalid');
  git('config','user.name','Workspace Example');
  git('config','commit.gpgsign','false');
  git('config','core.autocrlf','false');
  git('config','core.hooksPath',path.join(base,'empty-hooks'));
  const folder = path.join(root,sub);
  fs.mkdirSync(folder,{recursive:true});
  const write = (file, contents = 'test\n') => fs.writeFileSync(path.join(folder,file),contents);
  if (!empty) {
    write('one.txt');
    write('.gitignore','ignored.tmp\n');
    git('add','-A'); git('commit','-m','initial');
  }
  const project = {id:'p',name:'Project',directories:[{locationId:'local',path:folder}]};
  const chat = {id:'c',name:'First',projectId:'p',messages:[]};
  const peer = {id:'other',name:'Other',projectId:'p',messages:[]};
  const state = {projects:[project],chats:[chat,peer],locations:[{id:'local',type:'local'}]};
  const store = {state, get(type,id) {const item = state[type].find(row=>row.id===id); assert.ok(item);return item;},save() {}};
  const busy = new Set(), terminals = [];
  const api = new GitService({store, busy:id => busy.has(id), terminals:()=>terminals});
  const rpc = (action,values = {}) => api.rpc({projectId:'p',chatId:'c',directory:0,action,...values});
  const status = () => rpc('status');
  const change = async (action,values = {}) => rpc(action,{token:(await status()).token,confirm:true,...values});
  const ref = async name => {
    const branch = (await rpc('refs')).branches.find(item => item.name === name);
    return {ref:branch.ref,refHead:branch.head};
  };
  return {base,folder,root,run,git,write,project,chat,peer,api,rpc,status,change,ref,busy,terminals,state,store};
}

test('Git porcelain v2 keeps spaces, tabs, newlines, rename sources, detached heads and unresolved paths', () => {
  const raw = ['# branch.head (detached)','# branch.ab +2 -4','1 M. N... 1 2 3 a b  x\ny.txt',
    '2 R. N... 1 2 3 a b R100 new name','old\tname','u UU N... 1 2 3 4 a b c merged file','? 未跟踪.txt',''].join('\0');
  const info = parseStatus(raw);
  assert.equal(info.branch,'');
  assert.equal(info.ahead,2);
  assert.equal(info.behind,4);
  assert.equal(info.files[0].path,' x\ny.txt');
  assert.equal(info.files[1].original,'old\tname');
  assert.equal(info.files[2].path,'merged file');
  assert.ok(info.files[2].conflict);
  assert.ok(info.files[3].untracked);
  assert.deepEqual(parseStats('1\t2\t\0old name\0new name\0').files,
    [{path:'new name',original:'old name',added:1,removed:2}]);
  assert.deepEqual(parseStats('4\t2\tname\twith tabs\0-\t-\timage.png\0'),{added:4,removed:2,
    files:[{path:'name\twith tabs',added:4,removed:2},{path:'image.png',added:0,removed:0,binary:true}]});
});

test('Git stages literal untracked files before the first commit, refreshes and previews staged and unstaged changes', async t => {
  const {write,change,rpc,status,git} = fixture(t,{empty:true});
  const file = '-你好 [0].txt';
  write(file,'original\n');
  const state = await status();
  assert.equal(state.head,'');
  assert.equal((await rpc('log')).commits.length,0);
  assert.match((await rpc('diff',{scope:'untracked',path:file})).text,/\+original/);
  await change('stage',{path:file});
  assert.match((await rpc('diff',{scope:'staged',path:file})).text,/\+original/);
  await change('unstage',{path:file});
  await change('stage',{path:file});
  await change('commit',{message:'feat: first\n\nMore details'});
  const {commits} = await rpc('log');
  assert.equal(commits.length,1);
  assert.equal(commits[0].subject,'feat: first');
  const detail = await rpc('diff',{scope:'commit',commit:commits[0].id});
  assert.match(detail.message,/More details/);
  assert.match(detail.text,/original/);
  write(file,'second\n');
  await change('stage',{path:file});
  write(file,'third\n');
  const patch = await rpc('diff',{scope:'working',path:file});
  assert.match(patch.text,/-second[\r\n]+\+third/);
  assert.equal((await status()).files[0].y,'M');
  await assert.rejects(change('discard',{path:file,confirm:false,digest:patch.digest}),/确认/);
  write(file,'fourth\n');
  await assert.rejects(change('discard',{path:file,digest:patch.digest}),/变化/);
  await change('discard',{path:file,digest:(await rpc('diff',{scope:'working',path:file})).digest});
  assert.equal((await status()).files[0].y,'.');
  await change('unstage',{path:file});
  git('mv','--',file,'new name.txt');
  const renamed = (await status()).files[0];
  assert.equal(renamed.original,file);
  assert.match((await rpc('diff',{scope:'staged',path:renamed.path})).text,/rename from/);
  await change('unstage',{path:'new name.txt'});
  assert.equal(git('diff','--cached'),'');
  await assert.rejects(change('stage',{path:'../other'}),/状态已改变/);
  await assert.rejects(change('commit',{message:'changed',token:state.token}),/状态已改变/);
});

test('Staging a reviewed diff rejects later edits even with the same status and keeps the original index', async t => {
  const {write,git,rpc,status} = fixture(t);
  const path = 'one.txt';
  write(path,'already staged\n');
  git('add','--',path);
  write(path,'first change\n');
  const patch = await rpc('diff',{scope:'working',path});
  assert.equal(patch.token,(await status()).token);
  write(path,'later change\n');
  assert.equal(patch.token,(await status()).token);
  await assert.rejects(rpc('stage',{path,token:patch.token,digest:patch.digest}),/文件内容已变化/);
  assert.equal(git('show',':one.txt'),'already staged');
  assert.match(git('diff'),/later change/);
  const updated = await rpc('diff',{scope:'working',path});
  assert.match(updated.text,/later change/);
  await rpc('stage',{path,token:updated.token,digest:updated.digest});
  assert.equal(git('show',':one.txt'),'later change');
  await assert.rejects(rpc('diff',{scope:'working',path}),/刷新/);
});

test('A save during staging stays in the working tree without replacing the reviewed text', async t => {
  const {root,write,git} = fixture(t);
  const at = await require('../workbench/git-runner.cjs').gitRunner({type:'local'});
  const repo = at(root);
  const repository = require('../workbench/git-repository.cjs');
  git('config','diff.noprefix','true');
  git('config','core.autocrlf','true');
  for (const [file,scope] of [['one.txt','working'],['-new [1].txt','untracked'],['-','untracked']]) {
    write(file,'reviewed\r\n');
    const state = await repository.status(repo);
    const patch = await repository.diff(repo,state,{scope,path:file});
    const concurrent = {...repo,read(args,options) {
      if (args[0] === 'apply' || args[0] === 'add') write(file,'late save\r\n');
      return repo.read(args,options);
    }};
    await repository.mutate(concurrent,state,{action:'stage',path:file,token:state.token,digest:patch.digest,text:'ignored'});
    assert.equal(git('show',':'+file),'reviewed');
    assert.match(git('diff','--',file),/late save/);
  }
});

test('Untracked, binary and truncated previews check the full file before staging', async t => {
  const {write,git,rpc,status} = fixture(t);
  const path = '-[new file].txt';
  const large = 'x'.repeat(400*1024);
  for (const [prefix,scope] of [[large,'untracked'],['\0binary','untracked'],['\0binary2','working']]) {
    write(path,prefix+'a');
    const patch = await rpc('diff',{scope,path});
    if (prefix === large) assert.ok(patch.truncated);
    write(path,prefix+'b');
    assert.equal((await status()).token,patch.token);
    await assert.rejects(rpc('stage',{path,token:patch.token,digest:patch.digest}),/文件内容已变化/);
    assert.equal(git('diff','--cached'),'');
    if (prefix !== large) {
      const fresh = await rpc('diff',{scope,path});
      await rpc('stage',{path,token:fresh.token,digest:fresh.digest});
      assert.equal(git('show',':'+path),prefix+'b');
      git('commit','-m','save binary');
    }
  }
});

test('Branch creation does not track main, compares history, preflights conflicts and deletes only merged branches', async t => {
  const {write,git,change,rpc,status,ref} = fixture(t);
  await assert.rejects(change('branch-create',{name:'--orphan'}),/分支名/);
  await change('branch-create',{name:'feat/chat'});
  assert.equal((await status()).upstream,'');
  write('one.txt','new\n');
  git('commit','-am','new');
  const comparison = await rpc('diff',{scope:'compare',...await ref('main')});
  assert.equal(comparison.added,1);assert.equal(comparison.count,1);
  await change('switch',await ref('main'));
  const branch = await ref('feat/chat');
  await assert.rejects(change('branch-delete',branch),/已合并/);
  await change('merge',branch);
  await change('branch-delete',branch);
  await change('branch-create',{name:'conflict'});
  write('one.txt','change a\n');git('commit','-am','change a');
  await change('switch',await ref('main'));
  write('one.txt','change b\n');git('commit','-am','change b');
  const before = await status();
  assert.deepEqual((await change('merge',await ref('conflict'))).conflicts,['one.txt']);
  assert.deepEqual(await status(),before);
  assert.throws(()=>git('merge','--no-edit','conflict'));
  assert.ok((await status()).files[0].conflict);
  assert.match((await rpc('diff',{scope:'working',path:'one.txt'})).text,/change a/);
  await assert.rejects(change('stage',{path:'one.txt',confirm:false}),/确认/);
  write('one.txt','change b\n');
  const ours = await rpc('diff',{scope:'working',path:'one.txt'});
  write('one.txt','change a\n');
  const theirs = await rpc('diff',{scope:'working',path:'one.txt'});
  assert.notEqual(ours.digest,theirs.digest);
  await assert.rejects(change('stage',{path:'one.txt',digest:ours.digest}),/文件内容已变化/);
  assert.ok((await status()).files[0].conflict);
  await change('stage',{path:'one.txt',digest:theirs.digest});
  assert.equal(git('show',':one.txt'),'change a');
});

test('Stash includes new files, restores the index, keeps a copy and checks the selected object before deletion', async t => {
  const {write,change,rpc,status} = fixture(t);
  write('one.txt','edit\n');write('untracked.txt');
  await change('stage',{path:'one.txt'});
  await change('stash-save',{message:'work in progress'});
  assert.equal((await status()).files.length,0);
  const stash = (await rpc('stashes'))[0].id;
  assert.match((await rpc('diff',{scope:'stash',stash})).text,/untracked\.txt/);
  await change('stash-apply',{stash});
  assert.equal((await status()).files.find(item => item.path === 'one.txt').x,'M');
  assert.equal((await rpc('stashes')).length,1);
  await change('stash-drop',{stash});
  await assert.rejects(change('stash-drop',{stash}),/已变更/);
});

test('Bound subdirectories isolate conversations, enforce activity guards and protect ignored files and open terminals', async t => {
  const {folder,root,run,project,chat,peer,api,rpc,status,change,busy,terminals} = fixture(t,{sub:'app'});
  chat.nativeSessions = {role:{id:'session'}};
  const {binding} = await change('worktree-add',{name:'feat/isolation',bind:true});
  assert.equal(binding.root,root + '-worktrees' + path.sep + 'feat-isolation');
  assert.equal(binding.path,path.join(binding.root,'app'));
  assert.equal(chat.nativeSessions,undefined);
  assert.equal(projectForChat(project,chat).directories[0].path,binding.path);
  assert.equal(projectForChat(project,peer).directories[0].path,folder);
  assert.equal((await api.directory('p',0,chat.id)).path,binding.path);
  await api.validate(chat);
  assert.equal((await status()).branch,'feat/isolation');
  const tree = async () => (await rpc('trees')).entries.find(item => item.root === binding.root);
  assert.deepEqual((await tree()).chats.map(c=>c.id),['c']);
  const action = async (name) => rpc('worktree-' + name,{root:binding.root,confirm:true,targetToken:(await tree()).token});
  await assert.rejects(action('remove'),/占用/);
  busy.add(chat.id);
  await assert.rejects(rpc('bind',{confirm:true}),/结束当前任务/);
  await assert.rejects(change('commit',{message:'busy'}),/正在运行/);
  busy.clear();
  fs.writeFileSync(path.join(binding.path,'one.txt'),'from linked\n');
  assert.equal((await status()).files[0].path,'app/one.txt');
  assert.equal(fs.readFileSync(path.join(folder,'one.txt'),'utf8'),'test\n');
  await change('stage',{path:'app/one.txt'});
  await change('commit',{message:'worktree file'});
  const main = (await rpc('trees')).entries.find(item => item.main);
  await change('integrate',{root:main.root,targetToken:main.token});
  assert.equal(fs.readFileSync(path.join(folder,'one.txt'),'utf8'),'from linked\n');
  await rpc('bind',{confirm:true});
  await assert.rejects(rpc('bind',{root:path.dirname(root),confirm:true}),/不存在/);
  await action('lock');
  await assert.rejects(action('remove'),/解锁/);
  await action('unlock');
  terminals.push({state:'ready',cwd:binding.path});
  await assert.rejects(action('remove'),/占用/);
  terminals.length = 0;
  fs.writeFileSync(path.join(binding.path,'one.txt'),'dirty');
  await assert.rejects(action('remove'),/未提交/);
  run(binding.root,'restore','--','app/one.txt');
  fs.writeFileSync(path.join(binding.path,'ignored.tmp'),'private');
  await assert.rejects(action('remove'),/忽略/);
  const target = {root:binding.root,targetToken:(await tree()).token};
  const info = await rpc('removal-info',target);
  assert.deepEqual(info.ignored,['app/ignored.tmp']);
  await assert.rejects(rpc('worktree-remove',{...target,confirm:true,ignoredToken:'old'}),/忽略/);
  await rpc('worktree-remove',{...target,confirm:true,ignoredToken:info.ignoredToken});
  assert.ok(!fs.existsSync(binding.root));
  await assert.rejects(rpc('worktree-remove',{root,confirm:true}),/主工作树/);
  assert.equal(run(root,'branch','--list','feat/isolation').trim(),'feat/isolation');
});

test('Switches preserve dirty files, record visits once per checkout and never occupy historical trees',async t=>{
  const {root,chat,peer,api,busy,rpc,change,write,store} = fixture(t);
  write('one.txt','main edits');
  const {binding} = await change('worktree-add',{name:'feat/history',bind:true});
  const trees = () => rpc('trees');
  assert.equal(chat.messages.length,1);
  assert.equal(chat.messages[0].kind,'system');
  assert.equal(chat.messages[0].worktreeSwitch,true);
  assert.ok(chat.messages[0].text.includes(binding.head.slice(0,8)));
  assert.ok(chat.messages[0].text.includes('main') && chat.messages[0].text.includes('feat/history'));
  assert.equal(require('../workbench/conversations.cjs').historyFor(chat,{},true).length,0);
  let result = await trees();
  assert.equal(result.history.length,1);
  assert.equal(result.history[0].root,root);
  const main = result.entries.find(tree=>tree.main);
  assert.deepEqual(main.chats.map(item=>item.id),[peer.id]);
  assert.deepEqual(main.previousChats.map(item=>item.id),[chat.id]);
  const back = {root,historyId:result.history[0].id,targetToken:main.token};
  const childFile = path.join(binding.path,'one.txt');
  fs.writeFileSync(childFile,'child edits');
  chat.nativeSessions = {actor:{id:'native'}};
  await change('bind',{root:binding.root});
  assert.equal(chat.messages.length,1);
  assert.equal(chat.nativeSessions.actor.id,'native');
  busy.add(chat.id);
  assert.match((await trees()).switchBlocked,/结束当前任务/);
  await assert.rejects(change('bind',back),/结束当前任务/);
  busy.clear();
  chat.inputQueue = [{state:'pending'}];
  await assert.rejects(change('bind',back),/排队消息/);
  chat.inputQueue = [];
  chat.scheduledTasks = [{kind:'message'}];
  await assert.rejects(change('bind',back),/定时任务/);
  chat.scheduledTasks = [];
  await assert.rejects(change('bind',{...back,historyId:'forged'}),/历史工作树/);
  await assert.rejects(change('bind',{...back,targetToken:'stale'}),/刷新/);
  await assert.rejects(change('bind',{...back,token:'stale'}),/刷新/);
  const old = structuredClone(chat);
  const save = store.save;
  store.save = () => { throw new Error('write failed'); };
  await assert.rejects(change('bind',back),/write failed/);
  assert.deepEqual(chat,old);
  store.save = save;
  await change('bind',back);
  assert.equal(chat.nativeSessions,undefined);
  assert.equal((await api.directory('p',0,chat.id)).path,root);
  assert.equal(fs.readFileSync(path.join(root,'one.txt'),'utf8'),'main edits');
  assert.equal(fs.readFileSync(childFile,'utf8'),'child edits');
  result = await trees();
  assert.deepEqual(result.history.map(item=>item.branch),['feat/history']);
  assert.equal(result.entries[1].chats.length,0);
  assert.deepEqual(result.entries[1].previousChats.map(item=>item.id),[chat.id]);
  assert.deepEqual((await rpc('trees',{chatId:peer.id})).history,[]);
  await change('bind',{root:binding.root,historyId:result.history[0].id});
  await change('bind');
  assert.equal(chat.messages.length,4);
  assert.deepEqual((await trees()).history.map(item=>item.branch),['feat/history']);
});

test('Historical return follows a moved checkout, refuses a reused path, and retains a removed entry',async t=>{
  const {base,chat,git,rpc,change} = fixture(t);
  const {binding} = await change('worktree-add',{name:'history/one',bind:true});
  await change('bind');
  const historyId = (await rpc('trees')).history[0].id;
  const moved = path.join(base,'moved');
  git('worktree','move',binding.root,moved);
  assert.equal((await rpc('trees')).history[0].currentRoot,moved);
  await change('bind',{root:moved,historyId});
  assert.equal(chat.gitWorktrees[0].root,moved);
  await change('bind');
  const target = (await rpc('trees')).entries[1];
  const before = (await rpc('trees')).history[0];
  await change('worktree-remove',{root:moved,targetToken:target.token});
  assert.equal((await rpc('trees')).history[0].status,'removed');
  git('worktree','add',moved,'history/one');
  const replacement = await rpc('trees');
  assert.equal(replacement.history[0].status,'replaced');
  assert.equal(replacement.entries[1].previousChats,undefined);
  await assert.rejects(change('bind',{root:moved,historyId:before.id}),/历史工作树/);
  assert.deepEqual(chat.gitWorktrees,[]);
  assert.equal(chat.messages.length,4);
});

test('Active checkout replacement cannot redirect a role, and recovery preserves historical identity',async t=>{
  const {base,root,api,chat,git,change,rpc} = fixture(t);
  const {binding} = await change('worktree-add',{name:'active',bind:true});
  git('worktree','remove',binding.root);
  git('worktree','add',binding.root,'active');
  await assert.rejects(api.validate(chat),/身份/);
  await assert.rejects(api.directory('p',0,chat.id),/身份/);
  await rpc('bind',{confirm:true});
  assert.equal((await rpc('trees')).history[0].status,'replaced');
  await change('bind',{root:binding.root});
  const away = path.join(base,'temporarily-offline');
  fs.renameSync(root,away);
  try { await rpc('bind',{confirm:true}); }
  finally { fs.renameSync(away,root); }
  assert.deepEqual(chat.gitWorktrees,[]);
  const restored = await rpc('trees');
  assert.equal(restored.history[0].status,'available');
  assert.equal(restored.history[1].status,'replaced');
  assert.equal(restored.entries[1].previousChats.length,1);
});

test('All directories of one repository move together, while other repositories retain their own active tree',async t=>{
  const {root,base,chat,project,api,git,run,rpc,change} = fixture(t,{sub:'client'});
  fs.mkdirSync(path.join(root,'server'));
  fs.writeFileSync(path.join(root,'server','index'),'server');
  git('add','server');git('commit','-m','add server');
  const other = path.join(base,'other');
  fs.mkdirSync(other);
  run(other,'init','-b','main');
  run(other,'-c','user.name=Tester','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-m','init');
  project.directories.push({locationId:'local',path:path.join(root,'server')},{locationId:'local',path:other});
  await assert.rejects(api.createChat('p',[{directory:0,mode:'new',name:'first'},{directory:1,mode:'new',name:'second'}],
    null,()=>assert.fail()),/一个工作树/);
  assert.equal(git('branch','--list','first'),'');
  const {binding} = await change('worktree-add',{name:'client-task',bind:true});
  assert.equal(chat.gitWorktrees.length,2);
  assert.equal((await api.directory('p',1,chat.id)).path,path.join(binding.root,'server'));
  assert.equal((await rpc('trees',{directory:1})).history.length,1);
  assert.equal((await rpc('trees',{directory:1})).entries[0].chats.some(item=>item.id===chat.id),false);
  const {binding:otherTree} = await rpc('worktree-add',{directory:2,name:'other-task',bind:true,confirm:true});
  assert.equal(chat.gitWorktrees.length,3);
  await api.validate(chat);
  await rpc('bind',{directory:1,confirm:true});
  assert.equal(chat.gitWorktrees.length,1);
  assert.equal((await api.directory('p',2,chat.id)).path,otherTree.root);
  assert.deepEqual((await rpc('trees',{directory:2})).history.map(item=>item.root),[other]);
  const [past] = (await rpc('trees',{directory:1})).history;
  await rpc('bind',{directory:1,root:binding.root,historyId:past.id,confirm:true});
  assert.equal((await api.directory('p',0,chat.id)).path,binding.path);
  const fresh = await api.createChat('p',[{directory:1,mode:'bind',root:binding.root}],null,items=>items);
  assert.equal(fresh.length,2);
  chat.gitWorktrees = [fresh[0]];
  await assert.rejects(api.validate(chat),/不同工作树/);
  assert.equal((await rpc('trees')).mixed,true);
  await change('bind',{root:binding.root});
  await api.validate(chat);
  assert.equal((await rpc('trees')).mixed,false);
});

test('A missing sibling directory prevents a partial switch but never prevents releasing a broken binding',async t=>{
  const {root,base,chat,project,git,change,rpc} = fixture(t,{sub:'client'});
  const {binding:older} = await change('worktree-add',{name:'without-server'});
  const server = path.join(root,'server');
  fs.mkdirSync(server);
  fs.writeFileSync(path.join(server,'worker'),'source');
  git('add','server');git('commit','-m','server');
  project.directories.push({locationId:'local',path:server});
  await assert.rejects(change('bind',{root:older.root}),/对应子目录/);
  assert.equal(chat.gitWorktrees,undefined);
  assert.equal(chat.messages.length,0);
  const {binding:active} = await change('worktree-add',{name:'with-server',bind:true});
  assert.equal(chat.gitWorktrees.length,2);
  assert.equal(chat.gitWorktreeHistory.length,1);
  const moved = path.join(base,'outside');
  fs.renameSync(server,moved);
  try {
    await assert.rejects(change('bind',{root:older.root}),/项目目录已失效/);
    assert.equal(chat.gitWorktrees[0].root,active.root);
    await rpc('bind',{confirm:true});
    assert.deepEqual(chat.gitWorktrees,[]);
  } finally { fs.renameSync(moved,server); }
  assert.equal((await rpc('trees')).history[0].branch,'with-server');
});

test('Worktree MCP exposes only the current chat and location and rechecks permissions on every call',async t=>{
  const {chat,root,project,store,state,rpc,change} = fixture(t);
  const role = {id:'member',locationId:'local'};
  state.roles = [role];
  chat.roleIds = [role.id];
  const controller = new AbortController();
  const {createWorktreeTools} = require('../workbench/worktree-tools.cjs');
  const worktrees = createWorktreeTools({store,locations:{},projectId:project.id,chatId:chat.id,roleId:role.id,signal:controller.signal});
  const bridge = await require('../workbench/mcp-tools.cjs').createTools({directories:[]},store,{},{worktrees});
  t.after(()=>bridge.close());
  const call = async (name,args={}) => {
    const response = await fetch(bridge.url,{method:'POST',headers:{authorization:'Bearer '+bridge.token},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:name?'tools/call':'tools/list',params:{name,arguments:args}})});
    const {result} = await response.json();
    assert.ok(!result.isError,result.content?.[0]?.text);
    return name ? JSON.parse(result.content[0].text) : result.tools;
  };
  const listing = await call();
  assert.deepEqual(listing.map(t=>t.name),['worktree_current','worktree_history']);
  assert.ok(listing.every(t=>t.annotations.readOnlyHint && !t.inputSchema.additionalProperties));
  assert.equal((await call('worktree_current')).root,root);
  const first = await change('worktree-add',{name:'first',bind:true});
  const second = await change('worktree-add',{name:'second',bind:true});
  const current = await call('worktree_current');
  assert.equal(current.bound,true);
  assert.equal(current.path,second.binding.path);
  assert.equal(current.branch,'second');
  const page = await call('worktree_history',{limit:1});
  assert.equal(page.total,2);
  assert.equal(page.nextOffset,1);
  assert.equal(page.items[0].root,first.binding.root);
  assert.equal(page.items[0].id,undefined);
  assert.equal((await call('worktree_history',{offset:1})).items[0].branch,'main');
  assert.doesNotMatch(JSON.stringify([current,page]),/previousChats|gitWorktreeHistory|treeId|token|messages|Other/);
  project.directories.push({locationId:'ssh',path:'/server'});
  await assert.rejects(worktrees.call('worktree_current',{directory:1}),/无法查询/);
  for (const args of [{chatId:'other'},{projectId:'p'},{root},{limit:21},{offset:-1},{directory:0.5},[],null]) {
    await assert.rejects(worktrees.call('worktree_history',args),/参数无效/);
  }
  await assert.rejects(worktrees.call('bind',{}),/参数无效/);
  await assert.rejects(worktrees.call('worktree_current',{limit:1}),/参数无效/);
  role.enabled = false;
  assert.deepEqual(await call(),[]);
  role.enabled = true;
  chat.roleIds = [];
  await assert.rejects(worktrees.call('worktree_current'),/无法查询/);
  chat.roleIds = [role.id];chat.disbandedAt = 1;
  assert.deepEqual(await call(),[]);
  delete chat.disbandedAt;
  controller.abort();
  await assert.rejects(worktrees.call('worktree_history'),/无法查询/);
  assert.equal((await rpc('status')).root,second.binding.root);
});

test('A real ACP participant can query worktree state and detached tasks lose access on revocation',async t=>{
  let store;
  t.after(()=>store?.close());
  const {base,root} = fixture(t);
  const {Store} = require('../workbench/store.cjs');
  const {Agents} = require('../workbench/agents.cjs');
  const {createWorktreeTools} = require('../workbench/worktree-tools.cjs');
  const {readWorktreeScope} = require('../workbench/workspace-db.cjs');
  store = new Store(path.join(base,'data'),root);
  const role = store.saveRole({...store.state.roles[0],id:undefined,name:'Reader',engine:'codebuddy',provider:'native',
    executable:path.join(__dirname,'fixtures/acp-agent.cjs'),model:'fixture-model',permission:'read-only',
    codexLoginSource:'isolated',allowLocationTools:false});
  const project = store.saveProject({name:'Workspace',roleIds:[role.id],directories:[{locationId:'local',path:root}]});
  const chat = store.createChat({projectId:project.id,name:'Task',roleIds:[role.id]});
  const target = {chatId:chat.id,projectId:project.id};
  await new GitService({store}).rpc({...target,action:'worktree-add',name:'active',bind:true,confirm:true});
  const user = store.message(chat.id,{kind:'user',status:'accepted',text:'WORKTREE_TOOLS_FIXTURE'});
  const agents = new Agents(store,{get:()=>''},{},()=>{});
  try {
    const result = await agents.run(chat.id,role,projectForChat(project,chat),new AbortController().signal,false,{taskId:user.id});
    assert.equal(result.status,'complete',result.note);
    assert.equal(result.text,'active / main');
  } finally { agents.close(); }
  const worker = {state:structuredClone(store.state),get:store.get,readWorktreeScope:(...args)=>store.database.use(db=>readWorktreeScope(db,...args))};
  const tools = createWorktreeTools({store:worker,locations:{},...target,roleId:role.id});
  assert.equal((await tools.call('worktree_current')).branch,'active');
  chat.roleIds = [];
  store.save();
  assert.deepEqual(tools.list(),[]);
  await assert.rejects(tools.call('worktree_history'),/无法查询/);
});

test('Recorded origins follow nested checkouts without binding, compare and merge only into the verified parent', async t => {
  const {root,run,chat,rpc,change,ref,busy,peer} = fixture(t);
  const trees = async () => (await rpc('trees')).entries;
  const {binding:a} = await change('worktree-add',{name:'feat/parent',bind:true});
  await rpc('bind',{confirm:true});
  assert.deepEqual(chat.gitWorktrees,[]);
  const [main,parent] = await trees();
  assert.equal(parent.origin.kind,'recorded');
  assert.equal(parent.origin.parentRoot,root);
  assert.equal(parent.origin.baseHead,main.head);
  assert.ok(parent.origin.createdAt > 0);
  const at = {sourceRoot:parent.root,sourceToken:parent.token};
  await assert.rejects(change('worktree-add',{name:'bad-root',...at,sourceRoot:path.dirname(root)}),/不存在/);
  await assert.rejects(change('worktree-add',{name:'bad-base',...at,...await ref('main')}),/起始分支/);
  await assert.rejects(change('worktree-add',{name:'stale',...at,sourceToken:'wrong'}),/刷新/);
  const {binding:b} = await change('worktree-add',{name:'fix/child',...at});
  assert.equal(b.baseBranch,'feat/parent');
  assert.deepEqual(chat.gitWorktrees,[]);
  fs.writeFileSync(path.join(b.root,'one.txt'),'new work\n');
  run(b.root,'commit','-am','child change');
  const child = (await trees()).find(item => item.root === b.root);
  assert.equal(child.origin.parentRoot,a.root);
  assert.equal(child.origin.kind,'recorded');
  assert.equal(child.origin.pending,true);
  assert.equal(child.origin.baseHead,parent.head);
  const compare = {scope:'worktree',sourceRoot:b.root,sourceHead:child.head,root:a.root,targetHead:parent.head};
  const patch = await rpc('diff',compare);
  assert.equal(patch.count,1);
  assert.match(patch.text,/\+new work/);
  await assert.rejects(rpc('diff',{...compare,targetHead:child.head}),/刷新/);
  const action = {sourceRoot:b.root,sourceToken:child.token,baseHead:child.origin.baseHead,root:a.root,targetToken:parent.token};
  await assert.rejects(rpc('integrate-parent',action),/确认/);
  await assert.rejects(change('integrate-parent',{...action,root,targetToken:main.token}),/父工作树/);
  await assert.rejects(change('integrate-parent',{...action,sourceToken:'wrong'}),/刷新/);
  await assert.rejects(change('integrate-parent',{...action,targetToken:'wrong'}),/刷新/);
  peer.gitWorktrees = [b];
  busy.add(peer.id);
  await assert.rejects(change('integrate-parent',action),/源工作树/);
  peer.gitWorktrees = [a];
  await assert.rejects(change('integrate-parent',action),/目标工作树/);
  busy.clear();
  peer.gitWorktrees = [];
  run(a.root,'switch','--no-track','-c','other');
  const switched = await trees();
  assert.ok(switched.find(tree => tree.root === b.root).origin.changed);
  await assert.rejects(change('integrate-parent',{...action,targetToken:switched.find(tree => tree.root === a.root).token}),/父工作树/);
  run(a.root,'switch','feat/parent');
  busy.add(chat.id);
  await change('integrate-parent',action);
  busy.clear();
  assert.equal(run(root,'rev-parse','HEAD'),main.head);
  assert.equal(run(a.root,'rev-parse','HEAD'),child.head);
  assert.equal((await trees()).find(tree => tree.root === b.root).origin.merged,true);
});

test('Parent merge preflights conflicts and refuses dirty checkouts or rewritten history', async t => {
  const {root,run,git,write,rpc,change} = fixture(t);
  const initial = git('rev-parse','HEAD');
  write('one.txt','base\n');
  git('commit','-am','base');
  const {binding} = await change('worktree-add',{name:'topic'});
  const sourceRoot = binding.root;
  const merge = async () => {
    const [parent,child] = (await rpc('trees')).entries;
    return change('integrate-parent',{root,sourceRoot,baseHead:binding.baseHead,sourceToken:child.token,targetToken:parent.token});
  };
  fs.writeFileSync(path.join(sourceRoot,'one.txt'),'child\n');
  await assert.rejects(merge(),/源工作树的修改/);
  run(sourceRoot,'commit','-am','child');
  write('one.txt','parent\n');
  await assert.rejects(merge(),/未提交的修改/);
  git('commit','-am','parent');
  const before = git('rev-parse','HEAD');
  const blocked = await merge();
  assert.deepEqual(blocked.conflicts,['one.txt']);
  assert.equal(git('rev-parse','HEAD'),before);
  assert.equal(git('status','--porcelain'),'');
  assert.equal(run(sourceRoot,'status','--porcelain'),'');
  run(sourceRoot,'reset','--keep',initial);
  await assert.rejects(merge(),/分支历史已改变/);
  assert.equal(git('rev-parse','HEAD'),before);
});

test('A removed or reused parent retains its historical source and can never receive a parent merge', async t => {
  const {root,git,rpc,change,ref} = fixture(t);
  const {binding:a} = await change('worktree-add',{name:'first'});
  const {binding:b} = await change('worktree-add',{name:'second',...await ref('first')});
  const trees = async () => (await rpc('trees')).entries;
  const [main,first,second] = await trees();
  assert.equal(main.root,root);
  assert.equal(second.origin.parentRoot,a.root);
  await change('worktree-remove',{root:first.root,targetToken:first.token});
  const [,orphan] = await trees();
  assert.equal(orphan.origin.kind,'history');
  assert.equal(orphan.origin.sourceRoot,a.root);
  assert.equal(orphan.origin.baseBranch,'first');
  assert.equal(orphan.origin.parentRoot,undefined);
  const patch = await rpc('diff',{scope:'worktree',sourceRoot:b.root,sourceHead:orphan.head,targetHead:orphan.origin.baseHead});
  assert.equal(patch.count,0);
  git('worktree','add',a.root,'first');
  const [,replacement,child] = await trees();
  assert.notEqual(replacement.origin.kind,'recorded');
  assert.equal(child.origin.kind,'history');
  await assert.rejects(change('integrate-parent',{sourceRoot:b.root,sourceToken:child.token,baseHead:child.origin.baseHead,
    root:a.root,targetToken:replacement.token}),/父工作树/);
});

test('Moving a checkout and reusing its old path cannot steal its origin or children', async t => {
  const {base,root,git,rpc,change,state,ref} = fixture(t);
  const {binding:parent} = await change('worktree-add',{name:'first'});
  const {binding:child} = await change('worktree-add',{name:'second',...await ref('first')});
  const moved = path.join(base,'moved');
  git('worktree','move',parent.root,moved);
  const {binding:replacement} = await change('worktree-add',{name:'third',folder:'first'});
  assert.equal(replacement.root,parent.root);
  const {entries} = await rpc('trees');
  const active = entries.find(item=>item.root===moved);
  assert.equal(active.origin.kind,'recorded');
  assert.equal(active.origin.parentRoot,root);
  assert.equal(entries.find(item=>item.root===child.root).origin.parentRoot,moved);
  assert.equal(entries.find(item=>item.root===replacement.root).origin.branch,'third');
  await change('worktree-remove',{root:moved,targetToken:active.token});
  assert.deepEqual(Object.values(state.gitWorktreeOrigins)[0].map(record=>record.branch),['second','third']);
  const fresh = (await rpc('trees')).entries.find(item=>item.root===child.root);
  assert.equal(fresh.origin.kind,'history');
  assert.equal(fresh.origin.baseBranch,'first');
});

test('External source hints are conservative, untrusted, and independent of the selected chat', async t => {
  const {base,git,run,root,rpc,change,ref} = fixture(t);
  const external = path.join(base,'external');
  git('worktree','add','--no-track','-b','external',external,'main');
  const detached = path.join(base,'detached');
  git('worktree','add','--detach',detached,'HEAD');
  git('branch','--no-track','idle','main');
  await change('worktree-add',{name:'starting-elsewhere',...await ref('idle')});
  await change('worktree-add',{existing:true,...await ref('idle')});
  const items = (await rpc('trees')).entries;
  const origin = items.find(t => t.root === external).origin;
  assert.equal(origin.kind,'inferred');
  assert.equal(origin.parentRoot,root);
  assert.equal(origin.baseHead,run(external,'rev-parse','HEAD'));
  assert.equal(items.find(t => t.root === detached).origin.kind,'unknown');
  const branchOnly = items.find(t => t.branch === 'starting-elsewhere').origin;
  assert.equal(branchOnly.kind,'branch');
  assert.equal(branchOnly.baseBranch,'idle');
  assert.equal(branchOnly.parentRoot,undefined);
  const checkout = items.find(t => t.branch === 'idle');
  assert.equal(checkout.origin.existing,true);
  assert.notEqual(checkout.origin.kind,'recorded');
  await assert.rejects(change('integrate-parent',{sourceRoot:external,sourceToken:items.find(t => t.root === external).token,
    root,targetToken:items[0].token,baseHead:origin.baseHead}),/父工作树/);
});

test('Chat creation can inherit, detach, or select a verified checkout, with no fallback if the checkout disappears', async t => {
  const {base,root,git,chat,project,api,rpc,ref} = fixture(t);
  project.directories[0].worktreeRoot = path.join(base,'shared worktrees');
  git('branch','--no-track','existing','main');
  const create = (choice, source = undefined) => api.createChat('p',choice,source,bindings => bindings);
  const [binding] = await create([{directory:0,mode:'new',existing:true,...await ref('existing')}]);
  assert.equal(binding.root,path.join(project.directories[0].worktreeRoot,'existing'));
  chat.gitWorktrees = [binding];
  const inherited = await create(undefined,chat);
  assert.deepEqual(inherited,[binding]);assert.notEqual(inherited[0],binding);
  assert.deepEqual(await create([{directory:0,mode:'default'}],chat),[]);
  assert.equal((await create([{directory:0,mode:'bind',root:binding.root}]))[0].path,binding.path);
  await assert.rejects(create([{directory:0,mode:'new',name:'feat/new',folder:'../bad'}]),/目录名无效/);
  git('worktree','remove',binding.root);
  await assert.rejects(api.validate(chat),/不存在/);
  await assert.rejects(api.directory('p',0,chat.id),/不存在/);
  await rpc('bind',{confirm:true});
  assert.equal((await api.directory('p',0,chat.id)).path,root);
});

test('Push sets a same-named upstream, fetch reports tracking distance and pull fast-forwards from a local bare remote', async t => {
  const {base,root,run,git,write,change,status} = fixture(t);
  const remote = path.join(base,'remote.git');
  const second = path.join(base,'other');
  git('init','--bare','-b','main',remote);
  git('remote','add','origin',remote);
  await assert.rejects(change('push',{remote:'--all'}),/请选择/);
  await assert.rejects(change('push',{remote:'origin',confirm:false}),/确认/);
  await change('push',{remote:'origin'});
  assert.equal((await status()).upstream,'origin/main');
  run(root,'clone',remote,second);
  const advance = () => {
    fs.writeFileSync(path.join(second,'one.txt'),String(Date.now()) + '\n');
    run(second,'-c','user.email=dev@example.invalid','-c','user.name=Dev','-c','commit.gpgsign=false','commit','-am','advance');
    run(second,'push','origin','main');
  };
  advance();
  await change('fetch',{remote:'origin'});
  assert.equal((await status()).behind,1);
  await change('pull',{remote:'origin'});
  assert.equal((await status()).behind,0);
  write('ignored.tmp','private local data');
  fs.writeFileSync(path.join(second,'ignored.tmp'),'tracked elsewhere');
  run(second,'add','--force','--','ignored.tmp');
  run(second,'-c','user.email=dev@example.invalid','-c','user.name=Dev','-c','commit.gpgsign=false','commit','-m','track file');
  run(second,'push','origin','main');
  await assert.rejects(change('pull',{remote:'origin'}),/覆盖/);
  assert.equal(fs.readFileSync(path.join(root,'ignored.tmp'),'utf8'),'private local data');
  fs.unlinkSync(path.join(root,'ignored.tmp'));
  await change('pull',{remote:'origin'});
  advance();
  write('one.txt','local\n');
  git('commit','-am','diverge');
  const before = git('rev-parse','HEAD');
  await assert.rejects(change('pull',{remote:'origin'}),/快进/);
  assert.equal(git('rev-parse','HEAD'),before);
  await change('branch-create',{name:'feature/remote'});
  assert.equal((await status()).upstream,'');
  await change('push',{remote:'origin'});
  assert.equal((await status()).upstream,'origin/feature/remote');
});

test('Task changes use the baseline commit and never attribute newer workspace edits to older replies', async t => {
  const {write,rpc,git,api,chat,state} = fixture(t);
  state.roles = [{id:'actor',engine:'codex',locationId:'local'}];
  const tracker = new (require('../workbench/git-task.cjs').TaskChanges)(api);
  const message = {id:'reply'};chat.messages.push(message);
  const begin = await tracker.begin(chat,['actor']);
  assert.deepEqual(await tracker.finish(chat,begin),[]);
  write('one.txt','committed\n');
  git('commit','-am','committed');
  write('one.txt','committed\npending\n');write('another.txt','untracked\n');
  message.gitChanges = await tracker.finish(chat,begin);
  const [summary] = message.gitChanges;
  assert.equal(summary.count,1);
  assert.equal(summary.added,2);
  assert.equal(summary.removed,1);
  assert.equal(summary.untracked,1);
  assert.equal(JSON.stringify(summary).includes('pending'),false);
  const task = () => rpc('task',{messageId:message.id});
  const first = await task();
  assert.equal(first.commits[0].subject,'committed');
  assert.match(first.text,/pending/);
  write('one.txt','committed\nanother edit\n');
  const earlier = await task();
  assert.equal(earlier.committedOnly,true);
  assert.doesNotMatch(earlier.text,/another edit|pending/);
  assert.match(earlier.text,/committed/);
  const next = await tracker.begin(chat,['actor']);
  assert.deepEqual(await tracker.finish(chat,next),[]);
  await assert.rejects(rpc('task',{messageId:'unknown'}),/不一致/);
});

test('Repository operations reject stale project scopes, unverified arguments and concurrent writers', async t => {
  const {rpc,chat,api,store,project,state} = fixture(t);
  state.chats.push({id:'outside',projectId:'another'});
  await assert.rejects(rpc('status',{chatId:'outside'}),/不属于/);
  await assert.rejects(rpc('status',{directory:-1}),/项目目录/);
  await assert.rejects(rpc('diff',{scope:'commit',commit:'--output=path'}),/有效的提交/);
  await api.exclusive('p',async () => {
    await assert.rejects(rpc('bind',{confirm:true}),/稍后重试/);
  });
  chat.gitWorktrees = [{locationId:'local',projectPath:'bogus'}];
  assert.throws(()=>projectForChat(project,chat),/不匹配/);
  chat.gitWorktrees = [];
  chat.nativeSessions = {role:{id:'session'}};
  store.save = () => {throw new Error('save failed');};
  await assert.rejects(rpc('bind',{confirm:true}),/save failed/);
  assert.equal(chat.nativeSessions.role.id,'session');
});

test('Committed task patches remain available after unbinding, and newer working files never leak into them', async t => {
  const {change,chat,api,state,rpc,run,write} = fixture(t);
  state.roles = [{id:'actor',engine:'claude',locationId:'local'}];
  const {binding} = await change('worktree-add',{name:'review/old',bind:true});
  const tracker = new (require('../workbench/git-task.cjs').TaskChanges)(api);
  const message = {id:'old-reply'};chat.messages.push(message);
  const start = await tracker.begin(chat,['actor']);
  fs.writeFileSync(path.join(binding.root,'one.txt'),'from worktree\n');
  run(binding.root,'commit','-am','task result');
  message.gitChanges = await tracker.finish(chat,start);
  await rpc('bind',{confirm:true});
  write('one.txt','later edit in main\n');
  const patch = await rpc('task',{messageId:message.id});
  assert.match(patch.text,/from worktree/);
  assert.doesNotMatch(patch.text,/later edit in main/);
  assert.equal(patch.commits[0].subject,'task result');
});

test('Changes after the preview cutoff invalidate a task patch', async t => {
  const {chat,api,state,rpc,write} = fixture(t);
  state.roles = [{id:'actor',engine:'codex',locationId:'local'}];
  const tracker = new (require('../workbench/git-task.cjs').TaskChanges)(api);
  const start = await tracker.begin(chat,['actor']);
  const message = {id:'long-reply'};chat.messages.push(message);
  const lines = 'repeated line\n'.repeat(32000);
  write('one.txt',lines + 'before\n');
  message.gitChanges = await tracker.finish(chat,start);
  assert.ok((await rpc('task',{messageId:message.id})).truncated);
  write('one.txt',lines + 'after\n');
  const history = await rpc('task',{messageId:message.id});
  assert.equal(history.committedOnly,true);
  assert.equal(history.text,'');
  await assert.rejects(rpc('diff',{scope:'working',path:'../bad'}),/刷新/);
});

test('Mixed repositories reject a stale worktree registration, even if another Git project now exists at its path', async t => {
  const {api,chat,change,run,base} = fixture(t);
  const {binding} = await change('worktree-add',{name:'test/replace',bind:true});
  fs.renameSync(binding.root,path.join(base,'original'));
  fs.mkdirSync(binding.root);
  run(binding.root,'init','-b','unrelated');
  await assert.rejects(api.validate(chat),/不属于|失效/);
  await assert.rejects(api.directory('p',0,chat.id),/不属于|失效/);
});

test('SQLite preserves verified chat bindings and task summaries and guards changes to the bound project location', async t => {
  let store;
  t.after(()=>store?.close());
  const {base,root} = fixture(t);
  const {Store} = require('../workbench/store.cjs');
  const directory = path.join(base,'data');
  store = new Store(directory,root);
  const role = store.state.roles[0];
  const config = {locationId:'local',path:root,worktreeSetup:'npm ci',worktreeRoot:path.join(base,'trees')};
  const project = store.saveProject({name:'Git project',roleIds:[role.id],directories:[config]});
  assert.throws(()=>store.saveProject({...project,directories:[{...config,worktreeRoot:'relative'}]}),/绝对路径/);
  assert.throws(()=>store.saveProject({...project,directories:[{...config,worktreeSetup:'one\ntwo'}]}),/单行/);
  const api = new GitService({store});
  const chat = await api.createChat(project.id,[{directory:0,mode:'new',name:'feat/persist'}],undefined,
    gitWorktrees=>store.createChat({projectId:project.id,name:'Task',roleIds:[role.id]},{gitWorktrees}));
  const working = projectForChat(project,chat);
  assert.equal(working.directories[0].path,path.join(base,'trees','feat-persist'));
  assert.equal(working.directories[0].worktreeSetup,undefined);
  const tracker = new (require('../workbench/git-task.cjs').TaskChanges)(api);
  const start = await tracker.begin(chat,[role.id]);
  fs.writeFileSync(path.join(working.directories[0].path,'one.txt'),'persist\n');
  const message = store.message(chat.id,{kind:'assistant',status:'complete',roleId:role.id,text:'Done'});
  message.gitChanges = await tracker.finish(chat,start);
  store.save();
  store.close();
  store = new Store(directory,root);
  const reloaded = store.get('chats',chat.id);
  const reopened = new GitService({store});
  const scope = {projectId:project.id,chatId:chat.id,directory:0};
  await reopened.validate(reloaded);
  assert.equal((await reopened.rpc({...scope,action:'status'})).branch,'feat/persist');
  assert.deepEqual(store.summary().chats.find(c => c.id === chat.id).gitWorktrees,chat.gitWorktrees);
  assert.equal(store.get('projects',project.id).directories[0].worktreeSetup,'npm ci');
  assert.equal(reloaded.messages[0].gitChanges[0].added,1);
  assert.match((await reopened.rpc({...scope,action:'task',messageId:message.id})).text,/persist/);
  assert.throws(()=>store.saveProject({...project,directories:[{locationId:'local',path:base}]}),/解除绑定/);
  await reopened.rpc({...scope,action:'bind',confirm:true});
  assert.equal('gitWorktreeOrigins' in store.summary(),false);
  store.close();
  store = new Store(directory,root);
  const trees = await new GitService({store}).rpc({...scope,action:'trees'});
  assert.equal(trees.entries[1].origin.kind,'recorded');
  assert.equal(trees.entries[1].origin.parentRoot,root);
  assert.equal(trees.entries[1].origin.baseHead,chat.gitWorktrees[0].baseHead);
  assert.deepEqual(trees.entries[1].chats,[]);
  assert.equal(trees.history[0].branch,'feat/persist');
  assert.equal(trees.history[0].status,'available');
  assert.equal(store.get('chats',chat.id).messages.at(-1).worktreeSwitch,true);
  assert.equal(store.summary().chats.find(item=>item.id===chat.id).gitWorktreeHistory,undefined);
  store.saveProject({...project,directories:[{locationId:'local',path:base}]});
  assert.ok(fs.existsSync(working.directories[0].path));
});
