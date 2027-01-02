const assert = require('node:assert/strict');
const {test} = require('node:test');
const {once} = require('node:events');
const {spawn,execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {Client,Server,utils} = require('ssh2');
const {gitRunner} = require('../workbench/git-runner.cjs');
const {execOn} = require('../workbench/locations.cjs');
const repository = require('../workbench/git-repository.cjs');
const {GitService} = require('../workbench/git-service.cjs');
const {projectForChat} = require('../workbench/project-directories.cjs');

function shell() {
  if (process.platform !== 'win32') return ['/bin/sh',[]];
  if (process.env.AI_TEAM_GIT_WSL) return ['wsl.exe',['-d',process.env.AI_TEAM_GIT_WSL,'--exec','/bin/sh']];
  const gitRoot = execFileSync('git',['--exec-path'],{encoding:'utf8'}).trim();
  return [path.resolve(gitRoot,'../../../bin/bash.exe'),['--noprofile','--norc']];
}

// Only the commands recorded by the fixture client can start processes on the loopback test server.
async function loopback(t, run) {
  const password = randomUUID();
  const expected = new Set();
  const server = new Server({hostKeys:[utils.generateKeyPairSync('ed25519').private]}, connection => {
    connection.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.password === password) ctx.accept();
      else ctx.reject();
    }).on('session', accept => {
      accept().on('exec',(accept,reject,info) => {
        if (!expected.delete(info.command)) return reject();
        const channel = accept();
        const child = run(info.command);
        channel.pipe(child.stdin);
        child.stdout.pipe(channel,{end:false});
        child.stderr.pipe(channel.stderr,{end:false});
        channel.on('close',()=>{ if (child.exitCode === null) child.kill(); });
        child.on('close',code=>{channel.exit(code || 0);channel.end();});
      });
    });
  });
  server.listen(Number(process.env.AI_TEAM_TEST_SSH_PORT) || 0,'127.0.0.1');
  await once(server,'listening');
  const client = new Client();
  t.after(()=>{client.end();server.close();});
  const ready = once(client,'ready');
  client.connect({host:'127.0.0.1',port:server.address().port,username:'fixture',password,readyTimeout:8000});
  await ready;
  const transport = {exec(command,callback){expected.add(command);client.exec(command,callback);}};
  return {
    async connect(id) {assert.equal(id,'ssh');return transport;},
    async exec(id,command) {return execOn(await this.connect(id),command,10000);},
    status() {return {ssh:'ready'};},
  };
}

test('Linux SSH uses literal arguments, preserves NUL records, and isolates chat bindings by location', {timeout:90000},async t=>{
  const [bin,args] = shell();
  const root = path.resolve(__dirname,'../../.tmp');
  fs.mkdirSync(root,{recursive:true});
  const base = fs.mkdtempSync(path.join(root,'ssh-git-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:4,retryDelay:80}));
  const cwd = base;
  const run = command => spawn(bin,[...args,'-c',command],{cwd,windowsHide:true,stdio:'pipe'});
  const direct = command => execFileSync(bin,[...args,'-c',command],{cwd,windowsHide:true,encoding:'utf8',stdio:'pipe'}).trim();
  const remoteDir = direct('pwd');
  const nativeWindows = process.platform === 'win32' && !process.env.AI_TEAM_GIT_WSL;
  const name = nativeWindows ? 'project A' : "project 'A'";
  fs.mkdirSync(path.join(base,name));
  direct('git init -b main "' + name + '" && cd "' + name + '" && git config user.name Test && git config user.email test@example.invalid && git config commit.gpgSign false');
  const file = "space ' filename $(echo bad) [1].txt";
  fs.writeFileSync(path.join(base,name,file),'one\n');
  const locations = await loopback(t,run);
  const location = {type:'ssh',id:'ssh',os:'linux'};
  const at = await gitRunner(location,locations);
  const folder = remoteDir + '/' + name;
  const repo = at(folder);
  const state = await repository.status(repo);
  assert.equal(state.files[0].path,file);
  const patch = await repository.diff(repo,state,{scope:'untracked',path:file});
  assert.match(patch.text,/\+one/);
  fs.writeFileSync(path.join(base,name,file),'two\n');
  await assert.rejects(repository.mutate(repo,state,{action:'stage',path:file,token:state.token,digest:patch.digest}),/文件内容已变化/);
  const updated = await repository.diff(repo,state,{scope:'untracked',path:file});
  await repository.mutate(repo,state,{action:'stage',path:file,token:state.token,digest:updated.digest});
  assert.equal((await repo.read(['show',':'+file])).trim(),'two');
  const staged = await repository.status(repo);
  const message = "feat: quote ' and $(echo literal)";
  await repository.mutate(repo,staged,{action:'commit',message,token:staged.token});
  assert.equal((await repository.log(repo)).commits[0].subject,message);
  await assert.rejects(repo.read(['rev-parse','--verify','refs/heads/missing']),/Git 操作失败/);
  await assert.rejects(gitRunner({...location,os:'windows'},locations),/Linux SSH/);
  if (nativeWindows) return;
  const project = {id:'test',name:'Project',directories:[{locationId:'local',path:base},{locationId:'ssh',path:folder}]};
  const chat = {id:'chat',name:'Chat',projectId:'test',roleIds:['remote'],messages:[]};
  const data = {locations:[{id:'local',type:'local'},location],projects:[project],chats:[chat],roles:[{id:'remote',locationId:'ssh'}]};
  const store = {state:data,get(key,id){return data[key].find(row=>row.id===id);},save(){}};
  const service = new GitService({store,locations});
  const target = {projectId:project.id,chatId:chat.id,directory:1};
  const {binding} = await service.rpc({...target,action:'worktree-add',name:'test/ssh',confirm:true,bind:true});
  assert.equal(binding.path,folder + '-worktrees/test-ssh');
  assert.equal((await service.directory('test',0,'chat')).path,base);
  assert.equal((await service.directory('test',1,'chat')).path,binding.path);
  assert.equal((await service.rpc({...target,action:'status'})).branch,'test/ssh');
  const [,child] = (await service.rpc({...target,action:'trees'})).entries;
  assert.equal(child.chats[0].id,'chat');
  assert.equal(child.origin.kind,'recorded');
  assert.equal(child.origin.parentRoot,folder);
  assert.equal(child.origin.baseBranch,'main');
  assert.ok(Object.values(data.gitWorktreeOrigins)[0][0].sourceId);
  await service.validate(chat);
  assert.deepEqual(projectForChat(project,chat).directories[1].gitWorktree,{root:binding.root,source:folder});
  if (process.env.AI_TEAM_GIT_WSL) {
    fs.copyFileSync(path.join(__dirname,'../workbench/run-agent.py'),path.join(base,'run-agent.py'));
    const script = [
      'import runpy, json, sys',
      'mounts = runpy.run_path("run-agent.py")["worktree_mounts"]',
      'data = json.loads(sys.stdin.read())',
      'print(json.dumps(mounts(data, data["gitWorktree"]["root"])))',
    ].join('\n');
    fs.writeFileSync(path.join(base,'mounts.py'),script);
    const result = execFileSync(bin,[...args,'-c','python3 -B mounts.py'],{cwd,windowsHide:true,encoding:'utf8',stdio:'pipe',
      input:JSON.stringify({gitWorktree:projectForChat(project,chat).directories[1].gitWorktree,gitReadOnly:true})});
    assert.deepEqual(JSON.parse(result),['--mount','type=bind,source=' + folder + '/.git,target=' + folder + '/.git,readonly']);
  }
  const tools = require('../workbench/worktree-tools.cjs').createWorktreeTools({store,locations,...target,roleId:'remote'});
  const current = await tools.call('worktree_current');
  assert.equal(current.directory,1);
  assert.equal(current.root,binding.root);
  assert.equal((await tools.call('worktree_history')).items[0].root,folder);
  await assert.rejects(tools.call('worktree_current',{directory:0}),/无法查询/);
  await service.rpc({...target,action:'bind',confirm:true});
  const previous = (await service.rpc({...target,action:'trees'})).history[0];
  assert.equal(previous.status,'available');
  assert.equal(previous.currentRoot,binding.root);
  await service.rpc({...target,action:'bind',confirm:true,historyId:previous.id,root:previous.currentRoot});
  assert.equal((await service.directory('test',1,'chat')).path,binding.path);
  assert.equal((await service.directory('test',0,'chat')).path,base);
  assert.equal(chat.messages.filter(message=>message.worktreeSwitch).length,3);
});
