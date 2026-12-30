const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {projectGit}=require('../workbench/project-git.cjs');

test('commit only selected paths, preserve staged work and push exact SHA to tracked branch',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'git-panel-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'work');
  fs.mkdirSync(cwd);
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-b','work');git('config','user.email','test@example.invalid');git('config','user.name','Fixture');
  git('config','commit.gpgsign','false');
  git('init','--bare','../remote');git('remote','add','origin','../remote');
  const run=(action,params={})=>projectGit({loc:{kind:'local',path:cwd}},{action,...params});
  const write=(name,text)=>fs.writeFileSync(path.join(cwd,name),text);
  write('old','old');write('other','other');
  let state=await run('status');
  await run('commit',{version:state.version,message:'base',selected:['old','other']});
  git('push','-u','origin','work:review');
  write('other','staged');git('add','other');write('old','updated');
  const file="test ' [x].ts";
  write(file,'new');
  state=await run('status');
  const remoteQuery=(action,params={})=>projectGit({loc:{kind:'remote',path:cwd},
    facade:{exec:command=>execFileSync('/bin/sh',['-c',command],{encoding:'utf8'})}},{action,...params});
  if (process.platform!=='win32') assert.equal((await remoteQuery('status')).version,state.version);
  for (const query of process.platform==='win32'?[run]:[run,remoteQuery]) {
    assert.match(await query('diff',{version:state.version,path:file}),/\+new/);
    assert.match(await query('diff',{version:state.version,path:'other'}),/\+staged/);
  }
  assert.equal(state.destination,'origin/review');
  assert.match(await run('diff',{version:state.version,path:'old'}),/\+updated/);
  await assert.rejects(run('commit',{version:state.version,message:'wrong',selected:['../outside']}));
  await run('commit',{version:state.version,message:'selected',selected:['old',file]});
  assert.equal(git('diff','--cached','--name-only'),'other');
  await assert.rejects(run('push',state));
  state=await run('status');
  assert.equal(state.ahead,1);
  assert.match(await run('history',{version:state.version,commit:state.head}),/\+new/);
  await run('push',state);
  assert.equal(git('rev-parse','origin/review'),state.head);
});
