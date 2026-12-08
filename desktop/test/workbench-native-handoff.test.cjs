const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../workbench/store.cjs');
const {effectiveRole,historyFor}=require('../workbench/conversations.cjs');
const handoff=require('../workbench/native-handoff.cjs'),sessions=require('../workbench/native-sessions.cjs');
const {buildPrompt}=require('../workbench/agents.cjs'),{prepare}=require('../workbench/chat-context.cjs');

function fixture(t,{relay=false}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'relay-auto-handoff-'));
  const store=new Store(directory,directory);
  t.after(()=>{store.close();fs.rmSync(directory,{recursive:true,force:true});});
  const project=store.state.projects[0],base=store.state.roles[0],peer=store.state.roles[1];
  const role=store.saveRole({...base,engine:'codex',provider:'native',contextRolloverTokens:80000});
  const chat=store.createChat({projectId:project.id,roleIds:[role.id,peer.id]});chat.relayReplies=relay;
  const make=()=>sessions.plan({store,chatId:chat.id,role,project,location:store.get('locations',role.locationId),directory:project.directories[0]});
  const put=fields=>store.message(chat.id,{status:'complete',...fields});
  const secret=put({kind:'assistant',roleId:peer.id,text:'PEER_PRIVATE_MARKER'});
  const early=put({kind:'user',text:'EARLY_CONSTRAINT keep data local'});
  const old=make();old.identify('old-thread');old.submit();
  old.finish(put({kind:'assistant',roleId:role.id,text:'Verified output saved at report.txt'}),{contextMetrics:{lastContextTokens:90000,lastTurnRequests:2}});
  const current=put({kind:'user',text:'CURRENT_REQUEST read saved report'});
  return {store,chat,role,peer,project,make,old,early,secret,current};
}
function reply(task){return JSON.stringify({kind:'compact',token:task.token,sourceHash:task.sourceHash,summary:'EARLY_CONSTRAINT keep data local. Verified output: report.txt.'});}
function run(f,handle,signal=new AbortController().signal){
  const agents={emit(){},run:(_chat,_role,_project,_signal,_summary,{moderatorTask:task})=>handle(task)};
  return handoff.rotate({...f,agents,signal,taskId:'fixture'});
}
test('Role threshold inherits, supports a per-chat disable, and rejects invalid values',t=>{
  const {store,chat,role}=fixture(t);
  const save=n=>store.saveChatRole(chat.id,role.id,{model:'',effort:'',contextRolloverTokens:n});
  assert.equal(effectiveRole(chat,role).contextRolloverTokens,80000);
  save(0);assert.equal(effectiveRole(chat,role).contextRolloverTokens,0);assert(!handoff.due(chat,effectiveRole(chat,role)));
  save(150000);assert.equal(effectiveRole(chat,role).contextRolloverTokens,150000);
  assert.throws(()=>save(1),/16000/);assert.equal(effectiveRole(chat,role).contextRolloverTokens,150000);
  save('');assert.equal(effectiveRole(chat,role).contextRolloverTokens,80000);
  assert(!handoff.due(chat,{...role,contextRolloverTokens:100000}));
  assert(!handoff.due(chat,{...role,engine:'slack-chat'}));
});
test('Rollover replaces only one binding and transfers scoped summary plus current request',async t=>{
  const f=fixture(t),{store,chat,role,peer,project,make,old,early,secret,current}=f;
  chat.nativeSessions[peer.id]={id:'peer-thread'};
  assert.equal(await run(f,async task=>{
    assert(task.prompt.includes('EARLY_CONSTRAINT'));
    assert(!task.prompt.includes('PEER_PRIVATE_MARKER'));
    assert(!task.prompt.includes('CURRENT_REQUEST'));
    return store.message(chat.id,{kind:'assistant',moderatorTask:'compact',status:'complete',text:reply(task)});
  }),true);
  assert.equal(chat.nativeSessions[role.id],undefined);assert.equal(chat.nativeSessions[peer.id].id,'peer-thread');
  assert.equal(store.summary().chats.find(row=>row.id===chat.id).nativeHandoffs,undefined);
  assert(chat.messages.includes(early)&&chat.messages.includes(secret)&&chat.messages.includes(current));
  const fresh=make();assert.equal(fresh.resumed,false);
  const transfer=prepare(role,project,{...fresh.context(chat),promptSession:fresh},false,buildPrompt);
  assert.match(transfer.prompt,/EARLY_CONSTRAINT.*report\.txt/s);
  assert(transfer.prompt.includes('CURRENT_REQUEST'));assert(!transfer.prompt.includes('PEER_PRIVATE_MARKER'));
  const original=transfer.history.read({}).text;assert(original.includes('EARLY_CONSTRAINT'));assert(!original.includes('PEER_PRIVATE_MARKER'));
  fresh.identify('new-thread');fresh.submit();assert(fresh.record.seen[early.id]);
  fresh.finish({id:'fresh-reply',kind:'assistant',text:'Done',status:'complete'},{contextMetrics:{lastContextTokens:95000}});
  assert.equal(handoff.due(chat,role),undefined,'Do not churn when a new session starts above the threshold');
  assert.equal(old.id,'old-thread');
});
test('Uncertain bindings, absent measurements, summary failure and tightened scope do not replace a session',async t=>{
  for(const invalid of ['uncertain','missing','failure','scope','disabled']){
    const f=fixture(t),{store,chat,role,old}=f;let calls=0;
    if(invalid==='uncertain')old.record.status='uncertain';
    if(invalid==='missing')delete old.record.lastContextTokens;
    assert.equal(await run(f,async task=>{
      calls++;
      if(invalid==='scope')chat.relayReplies=!chat.relayReplies;
      if(invalid==='disabled')store.saveChatRole(chat.id,role.id,{model:'',effort:'',contextRolloverTokens:0});
      return store.message(chat.id,{kind:'assistant',moderatorTask:'compact',status:'complete',text:invalid==='failure'?'invalid':reply(task)});
    }),false);
    assert.equal(calls,['uncertain','missing'].includes(invalid)?0:1);
    assert.equal(chat.nativeSessions[role.id],old.record);
    assert.equal(chat.nativeHandoffs,undefined);
    if(calls)assert(!handoff.due(chat,role),'Do not retry against the same observation');
  }
});

test('A current group summary can seed the replacement without paying for a second summary',async t=>{
  const f=fixture(t,{relay:true}),{chat,store,role,peer}=f;
  store.saveChat({...chat,moderatorRoleId:peer.id});
  const moderator=require('../workbench/moderator.cjs');
  const task=moderator.plan('compact',peer,chat,{force:true,retain:2});
  assert.equal(task.messageCount,2);
  moderator.commit(chat,task,task.decode(reply(task)),peer.id);
  const existing=chat.moderatorMemory;
  assert.equal(await run(f,()=>assert.fail('No summary call is required')),true);
  assert.equal(chat.moderatorMemory,existing);
  assert.equal(chat.nativeHandoffs[role.id].sourceHash,existing.sourceHash);
});

test('OpenCode and reporting ACP roles use only an eligible group moderator for new shared summaries',async t=>{
  for (const engine of ['opencode','codebuddy','custom-acp']){
    const f=fixture(t,{relay:true}),{chat,store,role,peer,old}=f;
    f.role=store.saveRole({...role,engine,provider:'native',...(engine==='custom-acp'?{executable:'node'}:{})});
    const host=store.saveRole({...peer,engine:'claude',locationId:'local',provider:'native'});
    // An appointed but unsupported host does not receive the transcript.
    store.saveChat({...chat,moderatorRoleId:''});
    assert.equal(await run(f,()=>assert.fail('Do not call an unselected role')),false);
    assert.equal(chat.nativeSessions[role.id],old.record);
    store.saveChat({...chat,moderatorRoleId:host.id});
    chat.relayReplies=false;
    assert.equal(await run(f,()=>assert.fail('Independent context cannot go to the host')),false);
    chat.relayReplies=true;
    let authorId;
    const agents={emit(){},async run(_chat,author,_project,_signal,_summary,{moderatorTask:task}){
      authorId=author.id;assert.equal(author.workflowRouting,true);
      return store.message(chat.id,{kind:'assistant',moderatorTask:'compact',status:'complete',text:reply(task)});
    }};
    assert.equal(await handoff.rotate({...f,agents,signal:new AbortController().signal,taskId:'fixture'}),true);
    assert.equal(authorId,host.id);
    assert.equal(chat.nativeSessions[role.id],undefined);
    assert.equal(chat.moderatorMemory.roleId,host.id);
    assert.equal(chat.nativeHandoffs[role.id].sourceHash,chat.moderatorMemory.sourceHash);
  }
});

test('A Codex role prefers the appointed moderator in a shared group, and the next role reuses that summary',async t=>{
  const f=fixture(t,{relay:true}),{chat,store,role,peer}=f;
  const host=store.saveRole({...peer,engine:'claude',locationId:'local',provider:'native'});
  const next=store.saveRole({...store.state.roles[2],engine:'opencode',contextRolloverTokens:80000});
  store.saveChat({...chat,roleIds:[role.id,host.id,next.id],moderatorRoleId:host.id});
  chat.nativeSessions[next.id]={id:'next-fixture',confirmed:true,status:'ready',contextUpdatedAt:Date.now(),lastContextTokens:95000};
  let count=0;
  const agents={emit(){},async run(_chat,author,_project,_signal,_summary,{moderatorTask:task}){
    count++;assert.equal(author.id,host.id);
    return store.message(chat.id,{kind:'assistant',moderatorTask:'compact',status:'complete',text:reply(task)});
  }};
  const signal=new AbortController().signal;
  assert.equal(await handoff.rotate({...f,agents,signal,taskId:'fixture'}),true);
  assert.equal(await handoff.rotate({...f,role:next,agents,signal,taskId:'fixture'}),true);
  assert.equal(count,1);
});
