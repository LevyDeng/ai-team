const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Store}=require('../workbench/store.cjs'),{Agents,argumentsFor}=require('../workbench/agents.cjs'),sessions=require('../workbench/native-sessions.cjs');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
function fixture(t){const directory=fs.mkdtempSync(path.join(os.tmpdir(),'relay-native-session-'));t.after(()=>fs.promises.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}));const store=new Store(directory,directory),project=store.state.projects[0],roles=store.state.roles,chat=store.createChat({projectId:project.id,roleIds:roles.map(r=>r.id)});const make=(role=roles[0],extra={})=>sessions.plan({store,chatId:chat.id,role,project,location:store.get('locations',role.locationId),directory:project.directories[0],...extra});return {directory,store,project,roles,chat,make};}
test('Each chat and role gets its own durable binding and only unseen peer/user messages are transferred',t=>{
  const {store,chat,roles,make,project,directory}=fixture(t);const user=store.message(chat.id,{kind:'user',text:'FIRST_USER_EXACT',status:'accepted'}),first=make();assert.equal(first.resumed,false);first.identify('fixture-thread');first.submit();const reply=store.message(chat.id,{kind:'assistant',roleId:roles[0].id,roleName:roles[0].name,text:'OWN_REPLY_EXACT',status:'complete'});first.finish(reply);
  const peer=store.message(chat.id,{kind:'assistant',roleId:roles[1].id,roleName:roles[1].name,text:'NEW_PEER_EXACT',status:'complete'}),nextUser=store.message(chat.id,{kind:'user',text:'SECOND_USER_EXACT',status:'accepted'});const second=make();assert.equal(second.resumed,true);assert.equal(second.id,'fixture-thread');assert.deepEqual(second.context(chat).messages.map(m=>m.id),[peer.id,nextUser.id]);assert(!second.context(chat).messages.some(m=>m.id===user.id||m.id===reply.id));
  assert.equal(make(roles[1]).resumed,false);const other=store.createChat({projectId:project.id,roleIds:[roles[0].id]});const separate=sessions.plan({store,chatId:other.id,role:roles[0],project,location:store.state.locations[0],directory:project.directories[0]});assert.equal(separate.id,'');assert.notEqual(separate.runtime,first.runtime);
  store.save();const loaded=new Store(directory,directory);const restored=sessions.plan({store:loaded,chatId:chat.id,role:roles[0],project,location:store.state.locations[0],directory:project.directories[0]});assert.equal(restored.id,'fixture-thread');assert.equal(restored.resumed,true);
});
test('Model changes preserve the binding while account/key/location/permission/privacy changes isolate it',t=>{
  const {make,roles,store}=fixture(t),role=roles[0],first=make();first.identify('bound-thread');first.submit();first.finish({id:'first-reply',kind:'assistant',roleId:role.id,text:'Done',status:'complete'});
  assert.equal(make({...role,model:'another-model',effort:'high'}).id,'bound-thread');assert.equal(make({...role,permission:'read-only'}).resumed,false);
  const api={...role,provider:'deepseek',model:'fixture-model'},keyed=make(api,{apiKey:'fixture-key-a'});keyed.identify('api-thread');keyed.submit();keyed.finish({id:'api-reply',kind:'assistant',text:'Done',status:'complete'});assert.equal(make(api,{apiKey:'fixture-key-a'}).resumed,true);assert.equal(make(api,{apiKey:'fixture-key-b'}).resumed,false);assert(!fs.readFileSync(store.file,'utf8').includes('fixture-key'));
});
test('A recovered transport preference survives reload and stays isolated to its native binding',t=>{
  const {make,roles,store,chat,directory,project}=fixture(t),first=make();first.identify('compatible-thread');first.record.disableRequestCompression=true;first.submit();first.finish({id:'compatible-reply',kind:'assistant',roleId:roles[0].id,text:'Complete',status:'complete'});
  const loaded=new Store(directory,directory),role=loaded.get('roles',roles[0].id),restored=sessions.plan({store:loaded,chatId:chat.id,role,project,location:loaded.get('locations',role.locationId),directory:project.directories[0]});assert.equal(restored.id,'compatible-thread');assert.equal(restored.record.disableRequestCompression,true);
  const changed=sessions.plan({store:loaded,chatId:chat.id,role:{...role,permission:'read-only'},project,location:loaded.get('locations',role.locationId),directory:project.directories[0]});assert.equal(changed.resumed,false);assert.equal(changed.record.disableRequestCompression,undefined);
});
test('Interrupted submissions are not automatically retransmitted and a reset preserves the public transcript',t=>{
  const {make,store,chat,roles}=fixture(t);const old=store.message(chat.id,{kind:'user',text:'OLD_TASK_NOT_TO_REPLAY',status:'accepted'}),first=make();first.identify('uncertain-thread');first.submit();first.finish(store.message(chat.id,{kind:'assistant',roleId:roles[0].id,text:'Partial output',status:'failed'}));const current=store.message(chat.id,{kind:'user',text:'Inspect state before continuing',status:'accepted'}),next=make();assert.equal(next.resumed,true);assert.equal(next.info().uncertainPrevious,true);assert(!next.context(chat).messages.some(m=>m.id===old.id));assert(next.context(chat).messages.some(m=>m.id===current.id));assert(next.instructions().includes('do not automatically replay'));
  const before=JSON.stringify(chat.messages);delete chat.nativeSessions[roles[0].id];assert.equal(make().resumed,false);assert.equal(JSON.stringify(chat.messages),before);
});
test('CLI arguments use exact IDs, persist new sessions and retain permission/model overrides',()=>{
  const role={engine:'codex',provider:'native',permission:'read-only',model:'fixture-model',effort:'high'},fresh=argumentsFor(role,{resumed:false,id:''}),resume=argumentsFor(role,{resumed:true,id:'exact-thread'});assert(!fresh.includes('--ephemeral'));assert(resume.includes('resume'));assert.equal(resume[resume.indexOf('resume')+1],'exact-thread');assert(!resume.includes('--last'));assert(!resume.includes('--sandbox'));assert(resume.includes('sandbox_mode="read-only"'));assert(resume.includes('fixture-model'));
  const claude=argumentsFor({...role,engine:'claude'},{resumed:true,id:'exact-claude'});assert(!claude.includes('--no-session-persistence'));assert.equal(claude[claude.indexOf('--resume')+1],'exact-claude');assert(argumentsFor({...role,engine:'claude'}).includes('--no-session-persistence'));
  assert(!resume.includes('features.enable_request_compression=false'));
  const compatible=argumentsFor(role,{resumed:true,id:'exact-thread',disableRequestCompression:true});assert(compatible.includes('features.enable_request_compression=false'));assert.equal(compatible[compatible.indexOf('resume')+1],'exact-thread');assert(compatible.includes('fixture-model'));
  assert(argumentsFor(role,{resumed:true,id:'exact-thread',record:{disableRequestCompression:true}}).includes('features.enable_request_compression=false'));
});
test('Real Codex CLI resumes a persistent API role across adapter restarts without a paid model request',{timeout:90000},async t=>{
  const {directory,store,project,chat,roles}=fixture(t),role=store.saveRole({...roles[0],provider:'gemini',model:'fixture-model',baseUrl:'https://fixture.invalid',permission:'read-only',allowLocationTools:false});chat.roleIds=[role.id];let requests=0;const upstream=async()=>{requests++;return new Response('data: '+JSON.stringify({choices:[{delta:{content:'FIXTURE_PERSISTENT_REPLY_'+requests},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');};
  let agents=new Agents(store,{get:()=> 'fixture-only-key'},{},()=>{},{fetch:upstream});t.after(()=>agents.close());store.message(chat.id,{kind:'user',text:'FIRST_TASK_PERSISTENT',status:'accepted'});const first=await agents.run(chat.id,role,project,AbortSignal.timeout(45000));assert.equal(first.status,'complete',first.note);assert(first.agentSessionId);const id=first.agentSessionId;agents.close();agents=new Agents(store,{get:()=> 'fixture-only-key'},{},()=>{},{fetch:upstream});store.message(chat.id,{kind:'user',text:'SECOND_TASK_PERSISTENT',status:'accepted'});const second=await agents.run(chat.id,role,project,AbortSignal.timeout(45000));assert.equal(second.status,'complete',second.note);assert.equal(second.agentSessionId,id);assert.equal(second.nativeSession.mode,'resumed');assert(second.text.startsWith('FIXTURE_PERSISTENT_REPLY_'));assert(!fs.readFileSync(store.file,'utf8').includes('fixture-only-key'));assert(fs.existsSync(path.join(directory,'native-sessions')));
});
test('ACP role resumes after Store reload, applies the new model, transfers peer deltas and safely rebuilds a missing session',async t=>{
  const f=fixture(t),backend=path.join(f.directory,'fixture-backend'),role=f.store.saveRole({...f.roles[0],engine:'codebuddy',provider:'native',model:'fixture-model',permission:'read-only',allowLocationTools:false,executable:path.join(__dirname,'fixtures/acp-session-agent.cjs')});
  const create=store=>{const agents=new Agents(store,{get:()=>''},{},()=>{}),prepare=agents.prepareLocal.bind(agents);agents.prepareLocal=async(...args)=>{const prepared=await prepare(...args);prepared.env.RELAY_NATIVE_SESSION_FIXTURE_DIR=backend;return prepared;};t.after(()=>agents.close());return agents;};
  f.store.message(f.chat.id,{kind:'user',text:'FIRST_NATIVE_TASK_MARKER',status:'accepted'});const first=await create(f.store).run(f.chat.id,role,f.project,AbortSignal.timeout(30000));assert.equal(first.status,'complete',first.note);const id=first.agentSessionId;assert(id);
  const store=new Store(f.directory,f.directory),chat=store.get('chats',f.chat.id);store.saveChatRole(chat.id,role.id,{model:'fixture-model-v2',effort:'high'});store.message(chat.id,{kind:'assistant',roleId:f.roles[1].id,roleName:'Peer',text:'NEW_PEER_DELTA_MARKER',status:'complete'});store.message(chat.id,{kind:'user',text:'SECOND_NATIVE_TASK_MARKER',status:'accepted'});const nextRole=require('../workbench/conversations.cjs').effectiveRole(chat,role),agents=create(store);
  const second=await agents.run(chat.id,nextRole,f.project,AbortSignal.timeout(30000));assert.equal(second.status,'complete',second.note);assert.equal(second.agentSessionId,id);assert.equal(second.nativeSession.mode,'resumed');assert(second.text.includes('fixture-model-v2'));const saved=JSON.parse(fs.readFileSync(path.join(backend,id+'.json'),'utf8'));assert.equal(saved.inputs.length,2);assert(saved.inputs[1].includes('NEW_PEER_DELTA_MARKER'));assert(saved.inputs[1].includes('SECOND_NATIVE_TASK_MARKER'));assert(!saved.inputs[1].includes('FIRST_NATIVE_TASK_MARKER'));assert(!saved.inputs[1].includes('SESSION_REUSE_FIXTURE_REPLY 1'));
  fs.unlinkSync(path.join(backend,id+'.json'));store.message(chat.id,{kind:'user',text:'THIRD_NATIVE_TASK_MARKER',status:'accepted'});const third=await agents.run(chat.id,nextRole,f.project,AbortSignal.timeout(30000));assert.equal(third.status,'complete',third.note);assert.notEqual(third.agentSessionId,id);assert.equal(third.nativeSession.reason,'session_missing');const replacement=JSON.parse(fs.readFileSync(path.join(backend,third.agentSessionId+'.json'),'utf8'));assert.equal(replacement.inputs.length,1);assert(replacement.inputs[0].includes('THIRD_NATIVE_TASK_MARKER'));assert(replacement.inputs[0].includes('FIRST_NATIVE_TASK_MARKER'));
});
test('A project guest resumes the same goal after reload with scoped history and keeps its ordinary chat session',async t=>{
  const workflows=require('../workbench/group-workflows.cjs');
  const f=fixture(t),backend=path.join(f.directory,'goal-session-fixture'),chatId=f.chat.id;
  const guest=f.store.saveRole({...f.roles[0],id:undefined,name:'Goal project guest',engine:'codebuddy',provider:'native',
    permission:'read-only',allowLocationTools:false,executable:path.join(__dirname,'fixtures/acp-session-agent.cjs')});
  f.project.roleIds.push(guest.id);
  const create=store=>{
    const agents=new Agents(store,{get:()=>''},{},()=>{}),prepare=agents.prepareLocal.bind(agents);
    agents.prepareLocal=async(...args)=>{
      const prepared=await prepare(...args);
      prepared.env.RELAY_NATIVE_SESSION_FIXTURE_DIR=backend;
      return prepared;
    };
    t.after(()=>agents.close());
    return agents;
  };
  const run=(agents,project,context)=>agents.run(chatId,guest,project,AbortSignal.timeout(30000),false,context);
  f.store.message(chatId,{kind:'user',text:'PUBLIC_BEFORE_GOAL',status:'accepted'});
  const agents=create(f.store), ordinary=await run(agents,f.project);
  assert.equal(ordinary.status,'complete',ordinary.note);
  const flow={id:'session-goal',type:'goal',baseSnapshot:workflows.freeze(f.chat,Date.now()),attempts:[]};
  f.chat.workflowRuns=[flow];
  async function assign(store,agents,chat,flow,id,text) {
    store.message(chatId,{kind:'user',text,status:'accepted',workflowRunId:flow.id,workflowAttemptId:id,workflowInstruction:true});
    return run(agents,store.get('projects',chat.projectId),{workflowContextRunId:flow.id,workflowAttemptId:id,
      messages:workflows.context(chat,flow,id),relayReplies:true,ignoreModeratorMemory:true});
  }
  const first=await assign(f.store,agents,f.chat,flow,'goal-attempt-one','FIRST_GOAL_ASSIGNMENT');
  assert.equal(first.status,'complete',first.note);
  assert.notEqual(first.agentSessionId,ordinary.agentSessionId);
  flow.attempts.push({status:'complete',receiptId:first.id});
  f.store.save();
  const store=new Store(f.directory,f.directory),chat=store.get('chats',chatId),restored=chat.workflowRuns[0];
  const next=create(store),second=await assign(store,next,chat,restored,'goal-attempt-two','SECOND_GOAL_ASSIGNMENT');
  assert.equal(second.status,'complete',second.note);
  assert.equal(second.agentSessionId,first.agentSessionId);
  assert.equal(second.nativeSession.mode,'resumed');
  assert(!chat.roleIds.includes(guest.id));
  const inputs=id=>JSON.parse(fs.readFileSync(path.join(backend,id+'.json'),'utf8')).inputs;
  assert.match(inputs(first.agentSessionId)[1],/SECOND_GOAL_ASSIGNMENT/);
  assert.doesNotMatch(inputs(first.agentSessionId)[1],/FIRST_GOAL_ASSIGNMENT|PUBLIC_BEFORE_GOAL/);
  store.message(chatId,{kind:'user',text:'PUBLIC_WHILE_GOAL_UNPUBLISHED',status:'accepted'});
  const before=await run(next,store.get('projects',chat.projectId));
  assert.equal(before.agentSessionId,ordinary.agentSessionId);
  assert.doesNotMatch(inputs(ordinary.agentSessionId)[1],/GOAL_ASSIGNMENT|SESSION_REUSE_FIXTURE_REPLY 2/);
  restored.publishedAt=Date.now();
  store.message(chatId,{kind:'user',text:'PUBLIC_AFTER_GOAL',status:'accepted'});
  const after=await run(next,store.get('projects',chat.projectId));
  assert.equal(after.agentSessionId,ordinary.agentSessionId);
  assert.match(inputs(ordinary.agentSessionId)[2],/SESSION_REUSE_FIXTURE_REPLY 2/);
  assert.doesNotMatch(inputs(ordinary.agentSessionId)[2],/GOAL_ASSIGNMENT/);
});
test('Remote Claude requests keep their exact persistent ID and use incremental input on the next SSH job',async t=>{
  const f=fixture(t),location={id:'remote-fixture',type:'ssh',control:'ssh',os:'linux',host:'example.test',port:22,username:'fixture'};f.store.state.locations.push(location);f.project.directories.push({locationId:location.id,path:'/tmp/fixture-project'});
  const role=f.store.saveRole({...f.roles[1],engine:'claude',provider:'native',locationId:location.id,model:'fixture-model',effort:'high',allowLocationTools:false}),requests=[];
  const locations={async runner(){return {file:'/tmp/fixture-runner.py',client:{forwardIn(_host,_port,callback){callback(null,38999);},unforwardIn(_host,_port,callback){callback();},exec(_command,callback){const stream=new EventEmitter();stream.stderr=new PassThrough();stream.write=line=>{const request=JSON.parse(line);requests.push(request);const args=request.command,id=args[args.indexOf(args.includes('--resume')?'--resume':'--session-id')+1];queueMicrotask(()=>{for(const row of [{type:'system',subtype:'init',session_id:id},{type:'assistant',session_id:id,message:{content:[{type:'text',text:'REMOTE_NATIVE_REPLY_'+requests.length}]}},{type:'result',session_id:id,is_error:false}])stream.emit('data',Buffer.from(JSON.stringify(row)+'\n'));stream.emit('exit',0);stream.emit('close');});};stream.close=()=>{};callback(null,stream);}}};}};
  const agents=new Agents(f.store,{get:()=>''},locations,()=>{});t.after(()=>agents.close());f.store.message(f.chat.id,{kind:'user',text:'REMOTE_FIRST_MARKER',status:'accepted'});const first=await agents.run(f.chat.id,role,f.project,new AbortController().signal);assert.equal(first.status,'complete',first.note);f.store.message(f.chat.id,{kind:'user',text:'REMOTE_SECOND_MARKER',status:'accepted'});const second=await agents.run(f.chat.id,role,f.project,new AbortController().signal);assert.equal(second.status,'complete',second.note);assert.equal(second.agentSessionId,first.agentSessionId);assert(requests[1].command.includes('--resume'));assert(!requests[1].command.includes('--no-session-persistence'));assert(requests[1].input.includes('REMOTE_SECOND_MARKER'));assert(!requests[1].input.includes('REMOTE_FIRST_MARKER'));
});
test('Remote interruption and force stop require a confirmed runner exit',async t=>{
  for(const mode of ['confirmed','forced','lost-channel','cancel-during-open']){
    const f=fixture(t),controller=new AbortController(),location={id:'cancel-fixture',type:'ssh',control:'ssh',os:'linux',host:'example.test',port:22,username:'fixture'};
    f.store.state.locations.push(location);f.project.directories.push({locationId:location.id,path:'/tmp/cancel-fixture'});
    const role=f.store.saveRole({...f.roles[1],engine:'claude',provider:'native',locationId:location.id,model:'fixture-model',allowLocationTools:false}),writes=[];
    const locations={async runner(){return {file:'/tmp/fixture-runner.py',client:{exec(_command,callback){
      const stream=new EventEmitter();stream.stderr=new PassThrough();stream.close=()=>{};
      stream.write=line=>{writes.push(line);if(line==='cancel\n'||line==='force\n'){queueMicrotask(()=>{if(mode!=='lost-channel')stream.emit('exit',130);stream.emit('close');});return;}
        JSON.parse(line);
        if(mode!=='cancel-during-open')queueMicrotask(()=>{
          if(mode==='forced')agents.forceStop(f.chat.id);
          controller.abort();
        });
      };
      if(mode==='cancel-during-open'){controller.abort();setImmediate(()=>callback(null,stream));}else callback(null,stream);
    }}};}};
    const agents=new Agents(f.store,{get:()=>''},locations,()=>{});t.after(()=>agents.close());f.store.message(f.chat.id,{kind:'user',text:'REMOTE_CANCEL_FIXTURE',status:'accepted'});
    const result=await agents.run(f.chat.id,role,f.project,controller.signal);
    assert.equal(result.status,'cancelled');assert.equal(result.stopConfirmed,mode!=='lost-channel');
    if(mode==='cancel-during-open')assert.deepEqual(writes,[]);
    else {assert.equal(writes.length,2);assert.equal(writes[1],mode==='forced'?'force\n':'cancel\n');}
    if(mode==='lost-channel')assert.equal(result.errorCode,'REMOTE_CHANNEL_CLOSED');
  }
});
