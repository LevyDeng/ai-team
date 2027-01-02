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
test('Only the current role session exposes its latest measured cache window', t => {
  const { store, chat, roles, make } = fixture(t);
  const role = { ...roles[0], model: 'configured-model' };
  const session = make(role);
  session.identify('cache-thread');
  session.submit();
  const estimate = { estimatedTtlMinutes: 30, estimatedExpiresAt: Date.now() + 1800000,
    expiryBound: 'minimum', expiryScope: 'write' };
  const reply = { id: 'reply', kind: 'assistant', roleId: role.id, status: 'complete', text: 'Done' };
  session.finish({ ...reply, cacheRequests: [
    { ...estimate, estimatedTtlMinutes: 5 }, { ...estimate, inputTokens: 1200 }, {},
  ] });
  const summary = () => store.summary().chats.find(c => c.id === chat.id).nativeSessions;
  assert.deepEqual(summary()[role.id].cacheWindow, { ...estimate, model: role.model });
  assert.equal(make(roles[1]).record.cacheWindow, undefined);
  const next = make(role);
  next.submit();
  next.finish({ ...reply, id: 'unmeasured', cacheRequests: [{ inputTokens: 40 }] });
  assert.equal(summary()[role.id].cacheWindow, undefined);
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
  const role={engine:'codex',provider:'native',permission:'read-only',model:'fixture-model',effort:'high'},fresh=argumentsFor(role,{resumed:false,id:''}),resume=argumentsFor(role,{resumed:true,id:'exact-thread'});assert(!fresh.includes('--ephemeral'));assert(resume.includes('resume'));assert.equal(resume[resume.indexOf('resume')+1],'exact-thread');assert(!resume.includes('--last'));assert(!resume.includes('--sandbox'));assert(resume.includes('sandbox_mode="read-only"'));assert(resume.includes('approval_policy="never"')&&resume.indexOf('approval_policy="never"')>resume.indexOf('resume'));assert(resume.includes('fixture-model'));
  const claude=argumentsFor({...role,engine:'claude'},{resumed:true,id:'exact-claude'});assert(!claude.includes('--no-session-persistence'));assert.equal(claude[claude.indexOf('--resume')+1],'exact-claude');assert(argumentsFor({...role,engine:'claude'}).includes('--no-session-persistence'));
  assert(!resume.includes('features.enable_request_compression=false'));
  const compatible=argumentsFor(role,{resumed:true,id:'exact-thread',disableRequestCompression:true});assert(compatible.includes('features.enable_request_compression=false'));assert.equal(compatible[compatible.indexOf('resume')+1],'exact-thread');assert(compatible.includes('fixture-model'));
  assert(argumentsFor(role,{resumed:true,id:'exact-thread',record:{disableRequestCompression:true}}).includes('features.enable_request_compression=false'));
});
test('Real Codex CLI resumes a persistent API role across adapter restarts without a paid model request',{timeout:90000},async t=>{
  const {directory,store,project,chat,roles}=fixture(t),role=store.saveRole({...roles[0],provider:'gemini',model:'fixture-model',baseUrl:'https://fixture.invalid',permission:'read-only',allowLocationTools:false});chat.roleIds=[role.id];let requests=0;const upstream=async()=>{requests++;return new Response('data: '+JSON.stringify({choices:[{delta:{content:'FIXTURE_PERSISTENT_REPLY_'+requests},finish_reason:'stop'}],usage:{prompt_tokens:220,completion_tokens:15}})+'\n\ndata: [DONE]\n\n');};
  let agents=new Agents(store,{get:()=> 'fixture-only-key'},{},()=>{},{fetch:upstream});t.after(()=>agents.close());store.message(chat.id,{kind:'user',text:'FIRST_TASK_PERSISTENT',status:'accepted'});const first=await agents.run(chat.id,role,project,AbortSignal.timeout(45000));assert.equal(first.status,'complete',first.note);assert(first.agentSessionId);const id=first.agentSessionId;agents.close();agents=new Agents(store,{get:()=> 'fixture-only-key'},{},()=>{},{fetch:upstream});store.message(chat.id,{kind:'user',text:'SECOND_TASK_PERSISTENT',status:'accepted'});const second=await agents.run(chat.id,role,project,AbortSignal.timeout(45000));assert.equal(second.status,'complete',second.note);assert.equal(second.agentSessionId,id);assert.equal(second.nativeSession.mode,'resumed');assert(second.text.startsWith('FIXTURE_PERSISTENT_REPLY_'));assert(!fs.readFileSync(store.file,'utf8').includes('fixture-only-key'));assert(fs.existsSync(path.join(directory,'native-sessions')));
  const restored=new Store(directory,directory);
  const usage=require('../workbench/role-usage.cjs').roleUsageStats(restored.state,{range:'week',roleId:role.id});
  assert.equal(usage.total.recorded,2);
  assert.equal(usage.total.inputTokens,440);
  assert.equal(usage.total.outputTokens,30);
});
test('Codex sends fast then standard speed to OpenAI on the same native session', {timeout:45000}, async t => {
  const { store, project, chat, roles } = fixture(t);
  const role = store.saveRole({
    ...roles[0], provider:'openai', model:'fixture-model', baseUrl:'https://fixture.invalid',
    permission:'read-only', allowLocationTools:false,
  });
  const tiers = [];
  const upstream = async (_url, init) => {
    const index = tiers.push(JSON.parse(init.body).service_tier);
    const item = {id:'msg_'+index,type:'message',role:'assistant',status:'completed',
      content:[{type:'output_text',text:'Fixture response',annotations:[]}]};
    const response = {id:'resp_'+index,object:'response',status:'completed',output:[item],
      usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
    const events = [{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
      {headers:{'content-type':'text/event-stream'}});
  };
  const agents = new Agents(store, {get:()=> 'fixture-key'}, {}, () => {}, {fetch:upstream});
  t.after(() => agents.close());
  const { effectiveRole } = require('../workbench/chat-settings.js');
  let session;
  for (const speed of ['fast', 'default']) {
    store.saveChatRole(chat.id, role.id, {model:role.model, effort:'', codexSpeed:speed});
    store.saveChatRole(chat.id, role.id, {model:role.model, effort:'low'});
    store.message(chat.id, {kind:'user',text:'Fixture request '+speed,status:'accepted'});
    const result = await agents.run(chat.id, effectiveRole(chat, role), project, AbortSignal.timeout(20000));
    assert.equal(result.status, 'complete', result.note);
    assert.ok(result.agentSessionId);
    if (session) assert.equal(result.agentSessionId, session);
    session = result.agentSessionId;
  }
  assert.deepEqual(tiers, ['priority', 'default']);
});
test('Persistent reasoning targets only the official local Astra adapter', () => {
  const {supportsPersistent} = require('../workbench/chat-settings.js');
  const role = {engine:'codex', provider:'openai', locationId:'local', model:'gpt-6.3-astra'};
  assert(supportsPersistent(role));
  for (const change of [{provider:'native'}, {engine:'claude'}, {locationId:'remote'},
    {model:'gpt-6.2-astra'}, {baseUrl:'https://fixture.invalid/v1'}]) {
    assert(!supportsPersistent({...role,...change}));
  }
});
test('Persistent API turn replays clock items after tool calls and returns to ordinary effort on resume', {timeout:45000}, async t => {
  const {store,project,chat,roles}=fixture(t);
  const role=store.saveRole({...roles[0],provider:'openai',model:'gpt-6.3-astra',permission:'read-only',allowLocationTools:false});
  const requests=[];
  const timing=[
    {type:'reasoning_deadline',deadline:'2027-01-01T01:00:00Z',reason:'activated'},
    {type:'clock_call',call_id:'clock_fixture'},
    {type:'clock_call_output',call_id:'clock_fixture',output:'2026-12-31T01:00:00Z'},
  ];
  const upstream=async(_url,init)=>{
    const index=requests.push(JSON.parse(init.body));
    const output=index===1
      ? [...timing,{type:'function_call',id:'fc_fixture',call_id:'call_fixture',name:'unavailable_fixture_tool',arguments:'{}',status:'completed'}]
      : [{type:'message',id:'msg_'+index,role:'assistant',status:'completed',content:[{type:'output_text',text:'Done',annotations:[]}]}];
    const response={id:'resp_'+index,model:role.model,status:'completed',output,usage:{input_tokens:30,output_tokens:10,total_tokens:40}};
    const events=output.map((item,output_index)=>({type:'response.output_item.done',output_index,item}));
    events.push({type:'response.completed',response});
    return new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  };
  const agents=new Agents(store,{get:()=> 'fixture-key'},{},()=>{},{fetch:upstream});
  t.after(()=>agents.close());
  for(const persistent of [true,false]){
    store.message(chat.id,{kind:'user',text:'Task fixture',status:'accepted'});
    const reply=await agents.run(chat.id,{...role,persistent,effort:persistent?'':'high'},project,AbortSignal.timeout(20000));
    assert.equal(reply.status,'complete',reply.note);
  }
  assert.equal(requests.length,3);
  for (const request of requests.slice(0,2)) {
    assert.equal(request.reasoning.experimental.persistent.deadline,'24h');
    assert.equal(request.reasoning.effort,undefined);
    assert.equal(request.tools.filter(item=>item.type==='clock').length,1);
    assert(request.include.includes('reasoning.encrypted_content'));
    assert.equal(request.store,false);
  }
  const call=requests[1].input.findIndex(item=>item.type==='function_call');
  assert.deepEqual(requests[1].input.slice(call-timing.length,call),timing);
  assert.equal(requests[2].reasoning.effort,'high');
  assert.equal(requests[2].reasoning.experimental,undefined);
  assert(!requests[2].tools?.some(item=>item.type==='clock'));
});
test('One multi-request Codex reply preserves distinct cache readings through storage', {timeout:45000}, async t => {
  const {store,project,chat,roles}=fixture(t);
  const role=store.saveRole({...roles[0],provider:'openai',model:'gpt-6.2-sol',permission:'read-only',allowLocationTools:false});
  let requests=0;
  const upstream=async()=>{
    requests++;
    const item=requests===1
      ? {type:'function_call',id:'fc_fixture',call_id:'call_fixture',name:'unavailable_fixture_tool',arguments:'{}',status:'completed'}
      : {type:'message',id:'msg_fixture',role:'assistant',status:'completed',content:[{type:'output_text',text:'Finished fixture',annotations:[]}]};
    const response={id:'resp_'+requests,model:role.model,status:'completed',output:[item],
      usage:{input_tokens:requests*1000,total_tokens:requests*1000+10,input_tokens_details:{cached_tokens:requests===1?0:1500,cache_write_tokens:500},output_tokens:10}};
    const frames=[{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}];
    return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  };
  const agents=new Agents(store,{get:()=> 'fixture-key'},{},()=>{},{fetch:upstream});
  t.after(()=>agents.close());
  store.message(chat.id,{kind:'user',text:'Complete the fixture.',status:'accepted'});
  const started=Date.now(),reply=await agents.run(chat.id,role,project,AbortSignal.timeout(35000));
  assert.equal(reply.status,'complete',reply.note);
  assert.equal(requests,2);
  const saved=store.persisted().chats.find(item=>item.id===chat.id).messages.at(-1);
  assert.deepEqual(saved.cacheRequests.map(item=>item.cachedInputTokens/item.inputTokens),[0,0.75]);
  assert.equal(saved.cacheUsage.hitRate,0.5);
  assert.equal(chat.nativeSessions[role.id].lastContextTokens,2000);
  assert.equal(chat.nativeSessions[role.id].lastTurnRequests,2);
  assert(saved.cacheRequests.every(item=>item.estimatedExpiresAt>=started+1800000 && item.expiryBound==='minimum'));
});
test('ACP role resumes after Store reload, applies the new model, transfers peer deltas and safely rebuilds a missing session',async t=>{
  const f=fixture(t),backend=path.join(f.directory,'fixture-backend'),role=f.store.saveRole({...f.roles[0],engine:'codebuddy',provider:'native',model:'fixture-model',permission:'read-only',allowLocationTools:false,executable:path.join(__dirname,'fixtures/acp-session-agent.cjs')});
  const create=store=>{const agents=new Agents(store,{get:()=>''},{},()=>{}),prepare=agents.prepareLocal.bind(agents);agents.prepareLocal=async(...args)=>{const prepared=await prepare(...args);prepared.env.RELAY_NATIVE_SESSION_FIXTURE_DIR=backend;prepared.env.RELAY_NATIVE_SESSION_FIXTURE_REPORT_CONTEXT='1';return prepared;};t.after(()=>agents.close());return agents;};
  f.store.message(f.chat.id,{kind:'user',text:'FIRST_NATIVE_TASK_MARKER',status:'accepted'});const first=await create(f.store).run(f.chat.id,role,f.project,AbortSignal.timeout(30000));assert.equal(first.status,'complete',first.note);const id=first.agentSessionId;assert(id);
  assert.equal(f.chat.nativeSessions[role.id].lastContextTokens,70000);
  assert.equal(f.chat.nativeSessions[role.id].contextKind,'acp_window');
  assert.equal(f.chat.nativeSessions[role.id].contextWindowTokens,100000);
  assert.equal(first.tokenUsage,undefined,'Context readings are never billed token totals');
  const store=new Store(f.directory,f.directory),chat=store.get('chats',f.chat.id);store.saveChatRole(chat.id,role.id,{model:'fixture-model-v2',effort:'high'});store.message(chat.id,{kind:'assistant',roleId:f.roles[1].id,roleName:'Peer',text:'NEW_PEER_DELTA_MARKER',status:'complete'});store.message(chat.id,{kind:'user',text:'SECOND_NATIVE_TASK_MARKER',status:'accepted'});const nextRole=require('../workbench/conversations.cjs').effectiveRole(chat,role),agents=create(store);
  const second=await agents.run(chat.id,nextRole,f.project,AbortSignal.timeout(30000));assert.equal(second.status,'complete',second.note);assert.equal(second.agentSessionId,id);assert.equal(second.nativeSession.mode,'resumed');assert(second.text.includes('fixture-model-v2'));const saved=JSON.parse(fs.readFileSync(path.join(backend,id+'.json'),'utf8'));assert.equal(saved.inputs.length,2);assert(saved.inputs[1].includes('NEW_PEER_DELTA_MARKER'));assert(saved.inputs[1].includes('SECOND_NATIVE_TASK_MARKER'));assert(!saved.inputs[1].includes('FIRST_NATIVE_TASK_MARKER'));assert(!saved.inputs[1].includes('SESSION_REUSE_FIXTURE_REPLY 1'));
  fs.unlinkSync(path.join(backend,id+'.json'));store.message(chat.id,{kind:'user',text:'THIRD_NATIVE_TASK_MARKER',status:'accepted'});const third=await agents.run(chat.id,nextRole,f.project,AbortSignal.timeout(30000));assert.equal(third.status,'complete',third.note);assert.notEqual(third.agentSessionId,id);assert.equal(third.nativeSession.reason,'session_missing');const replacement=JSON.parse(fs.readFileSync(path.join(backend,third.agentSessionId+'.json'),'utf8'));assert.equal(replacement.inputs.length,1);assert(replacement.inputs[0].includes('THIRD_NATIVE_TASK_MARKER'));assert(replacement.inputs[0].includes('FIRST_NATIVE_TASK_MARKER'));
});
test('Group workflows share the role session across runs and transfer only unseen in-scope messages',async t=>{
  const workflows=require('../workbench/group-workflows.cjs');
  const f=fixture(t),chatId=f.chat.id,backend=path.join(f.directory,'workflow-session-fixture');
  const participant=f.store.saveRole({...f.roles[0],engine:'codebuddy',provider:'native',model:'fixture-model',
    permission:'read-only',allowLocationTools:false,executable:path.join(__dirname,'fixtures/acp-session-agent.cjs')});
  const peer=f.roles[1];
  const adapter=store=>{
    const agents=new Agents(store,{get:()=>''},{},()=>{}),prepare=agents.prepareLocal.bind(agents);
    agents.prepareLocal=async(...args)=>{
      const prepared=await prepare(...args);
      prepared.env.RELAY_NATIVE_SESSION_FIXTURE_DIR=backend;
      return prepared;
    };
    t.after(()=>agents.close());
    return agents;
  };
  let store=f.store,chat=f.chat,agents=adapter(store);
  const message=fields=>store.message(chatId,fields);
  const run=async (context={})=>{
    const receipt=await agents.run(chatId,participant,store.get('projects',chat.projectId),AbortSignal.timeout(30000),false,context);
    assert.equal(receipt.status,'complete',receipt.note);
    return receipt;
  };
  const reply=text=>message({kind:'assistant',roleId:peer.id,roleName:peer.name,text,status:'complete'});
  reply('PEER_ALREADY_SEEN');
  message({kind:'user',text:'BEFORE_WORKFLOW',status:'accepted'});
  const ordinary=await run();
  const graph={id:'graph-run',type:'graph',baseSnapshot:workflows.freeze(chat,Date.now()),attempts:[]};
  for(const item of graph.baseSnapshot.messages) delete item.roleId;
  chat.workflowRuns=[graph];
  const step=async (flow,attemptId,text)=>{
    message({kind:'user',text,status:'accepted',workflowRunId:flow.id,workflowAttemptId:attemptId,workflowInstruction:true});
    return run({workflowContextRunId:flow.id,workflowAttemptId:attemptId,relayReplies:true,ignoreModeratorMemory:true,
      messages:workflows.context(chat,flow,attemptId)});
  };
  const first=await step(graph,'graph-step-one','GRAPH_FIRST_STEP');
  const peerStep=message({kind:'assistant',roleId:peer.id,roleName:peer.name,text:'PEER_WORKFLOW_RECEIPT',status:'complete',
    workflowRunId:graph.id,workflowAttemptId:'graph-peer-step'});
  reply('OUTSIDE_FROZEN_GRAPH_CONTEXT');
  const second=await step(graph,'graph-step-two','GRAPH_SECOND_STEP');
  assert.equal(graph.nativeSessions,undefined);
  graph.publishedAt=Date.now();
  store.save();
  store=new Store(f.directory,f.directory);chat=store.get('chats',chatId);agents=adapter(store);
  const goal={id:'goal-run',type:'goal',baseSnapshot:workflows.freeze(chat,Date.now()),attempts:[]};
  chat.workflowRuns.push(goal);
  const third=await step(goal,'goal-step-one','GOAL_FIRST_STEP');
  goal.publishedAt=Date.now();
  message({kind:'user',text:'RETURN_TO_CHAT',status:'accepted'});
  const after=await run();
  for(const receipt of [first,second,third,after]) {
    assert.equal(receipt.agentSessionId,ordinary.agentSessionId);
    assert.equal(receipt.nativeSession.mode,'resumed');
  }
  const {inputs}=JSON.parse(fs.readFileSync(path.join(backend,ordinary.agentSessionId+'.json'),'utf8'));
  assert.equal(inputs.length,5);
  assert.match(inputs[1],/GRAPH_FIRST_STEP/);
  assert.doesNotMatch(inputs[1],/PEER_ALREADY_SEEN|BEFORE_WORKFLOW|SESSION_REUSE_FIXTURE_REPLY 1/);
  assert.match(inputs[2],/PEER_WORKFLOW_RECEIPT.*GRAPH_SECOND_STEP/);
  assert.doesNotMatch(inputs[2],/GRAPH_FIRST_STEP|OUTSIDE_FROZEN_GRAPH_CONTEXT/);
  assert.match(inputs[3],/OUTSIDE_FROZEN_GRAPH_CONTEXT.*GOAL_FIRST_STEP/);
  assert.doesNotMatch(inputs[3],/PEER_WORKFLOW_RECEIPT|GRAPH_SECOND_STEP/);
  assert.match(inputs[4],/RETURN_TO_CHAT/);
  assert.doesNotMatch(inputs[4],/GOAL_FIRST_STEP|OUTSIDE_FROZEN_GRAPH_CONTEXT|SESSION_REUSE_FIXTURE_REPLY 4/);
  assert.equal(chat.nativeSessions[participant.id].seen[peerStep.id],sessions.messageHash(peerStep));
});
test('Workflow session scope preserves explicit modes and keeps context from other chats separate',()=>{
  const chat={id:'group-chat',roleIds:['member'],relayReplies:true};
  const scope=(workflow,roleId='member',embedded=true,current=chat)=>sessions.workflowSessionScope(current,workflow,roleId,embedded);
  assert.equal(scope({}),'chat');
  assert.equal(scope({roleSessionMode:'step'}),'step');
  assert.equal(scope({roleSessionMode:'run'}),'run');
  assert.equal(scope({reuseRoleSessions:true}),'run');
  assert.equal(scope({roleSessionMode:'chat'},'member',false),'step');
  assert.equal(scope({reuseRoleSessions:true},'member',false),'run');
  assert.equal(scope({nativeSessions:{member:{id:'existing-run-session'}}}),'run');
  assert.equal(scope({sourceSnapshots:{'group-chat':{}}}),'chat');
  assert.equal(scope({sourceSnapshots:{'another-chat':{}}}),'run');
  assert.equal(scope({},'guest'),'run');
  assert.equal(scope({},'member',true,{...chat,relayReplies:false}),'run');
  assert.deepEqual(sessions.workflowReuse({roleSessionMode:'step'}),{roleSessionMode:'step'});
  assert.throws(()=>sessions.workflowReuse({roleSessionMode:'unknown'}));
});
test('New independent runs keep separate bindings and only resubmit changed observations',t=>{
  const {make,roles,store,chat,directory}=fixture(t),role=roles[0];
  const settings=require('../workbench/group-workflows.cjs').deliveryOptions;
  assert.deepEqual(settings({}),{roleSessionMode:'run',groupDelivery:'summary'});
  assert.deepEqual(settings({roleSessionMode:'chat'}),{roleSessionMode:'chat',groupDelivery:'summary'});
  assert.deepEqual(settings({reuseRoleSessions:false}),{roleSessionMode:'run',groupDelivery:'summary'});
  assert.deepEqual(settings({},{}),{});
  assert.throws(()=>settings({groupDelivery:null}));
  const group=make();group.identify('group-session');
  const first={id:'run-one',...settings({})}, second={id:'run-two',...settings({})};
  chat.workflowRuns=[first,second];
  const reply={id:'receipt-1',kind:'assistant',text:'Checked',status:'complete'};
  const independent=make(role,{sessionRun:first});
  independent.identify('workflow-session-one');
  assert.equal(independent.includeLessons('source receipt A'),true);
  independent.submit();independent.finish(reply);
  const resumed=make(role,{sessionRun:first});
  assert.equal(resumed.id,'workflow-session-one');
  assert.equal(resumed.includeLessons('source receipt A'),false);
  assert.equal(resumed.includeLessons('source receipts A and B'),true);
  resumed.submit();resumed.finish(reply,{contextCompacted:true});
  assert.equal(make(role,{sessionRun:first}).includeLessons('source receipts A and B'),true);
  const subsequent=make(role,{sessionRun:second});
  assert.equal(subsequent.resumed,false);
  subsequent.identify('workflow-session-two');
  assert.equal(make().id,'group-session');
  const reopened=new Store(directory,directory);
  assert.equal(reopened.get('chats',chat.id).workflowRuns[1].nativeSessions[role.id].id,'workflow-session-two');
});
test('Native batch sessions keep corrections and reviewer findings while isolating the next batch and the group',async t=>{
  const graph=require('../workbench/graph-workflow.cjs');
  const structured=require('../workbench/structured-workflow.cjs');
  const groups=require('../workbench/group-workflows.cjs');
  const f=fixture(t),backend=path.join(f.directory,'batch-backend');
  const role=f.store.saveRole({...f.roles[0],engine:'codebuddy',provider:'native',model:'fixture-model',permission:'read-only',
    allowLocationTools:false,executable:path.join(__dirname,'fixtures/acp-session-agent.cjs')});
  const agents=new Agents(f.store,{get:()=>''},{},()=>{});
  t.after(()=>agents.close());
  const prepare=agents.prepareLocal.bind(agents);
  agents.prepareLocal=async(...args)=>{
    const result=await prepare(...args);
    result.env.RELAY_NATIVE_SESSION_FIXTURE_DIR=backend;
    return result;
  };
  const send=(context={})=>agents.run(f.chat.id,role,f.project,AbortSignal.timeout(30000),false,context);
  const message=fields=>f.store.message(f.chat.id,fields);
  message({kind:'user',status:'accepted',text:'Start from the approved spec'});
  const original=await send();
  assert.equal(original.status,'complete',original.note);
  const worker=(id,title,exits,more={})=>({id,kind:'role',title,roleId:role.id,instruction:title,exits,...more});
  const flow=graph.configure({structured:true,title:'Production batches',goal:'Produce audited items',entry:'n1',
    nodes:[{id:'n1',kind:'loop',title:'Batch',rounds:2,mode:'fixed',iterationContext:'batch',batchBrief:'Style guide v1',
      exits:[{label:'Finished',to:'complete'}],body:{entry:'n1',nodes:[
        {id:'n1',kind:'loop',title:'Corrections',rounds:2,mode:'until',
          exits:[{label:'Accepted',to:'iteration_end'},{label:'Exhausted',to:'loop_break'}],
          body:{entry:'n1',nodes:[
            worker('n1','Make asset',[{label:'Report artifacts',to:'n2'}]),
            worker('n2','Review asset',[{label:'Verified',to:'loop_break'},{label:'Revise',to:'iteration_end'}],{inputContext:'handoff'}),
          ]}},
      ]}},
    ]},[role]);
  Object.assign(flow,{id:'batch-run',...groups.deliveryOptions({}),handoffNote:'Keep the approved item dimensions',baseSnapshot:groups.freeze(f.chat,Date.now())});
  f.chat.workflowRuns=[flow];
  const calls=[];
  await graph.run({...f.chat,workflow:flow},{signal:AbortSignal.timeout(90000),save:()=>f.store.save(),
    async turn(attempt,prompt){
      const metadata={workflowRunId:flow.id,workflowAttemptId:attempt.id,workflowBatchKeys:attempt.batchKeys};
      message({...metadata,kind:'user',text:prompt,workflowInstruction:true,status:'accepted'});
      const path=structured.current(flow);
      const scope=groups.batchContext(f.chat,flow,attempt,path);
      const reply=await send({...scope,workflowContextRunId:flow.id,workflowAttemptId:attempt.id,workflowBatchKeys:attempt.batchKeys,
        ignoreModeratorMemory:true,relayReplies:true});
      assert.equal(reply.status,'complete',reply.note);
      const reviewing=attempt.inputContext==='handoff';
      const reject=reviewing&&path[1].round===1&&path[2].round===1;
      reply.text=reviewing
        ? (reject?'FINDING_TRAIL needs repair\nWORKFLOW: EXIT 2':'Approved effects/test.asset\nWORKFLOW_LESSONS:\n- Verify the original dimensions\nWORKFLOW: EXIT 1')
        : 'Produced effects/test.asset';
      calls.push(reply);
      return reply;
    }});
  assert.equal(flow.status,'complete');
  const ids=calls.map(item=>item.agentSessionId);
  assert.equal(ids.length,6);
  assert.equal(ids[0],ids[2]);
  assert.equal(ids[1],ids[3]);
  assert.equal(new Set([original.agentSessionId,ids[0],ids[1],ids[4],ids[5]]).size,5);
  assert.deepEqual(Object.keys(flow.batchSessions),[]);
  const input=id=>JSON.parse(fs.readFileSync(path.join(backend,id+'.json'),'utf8')).inputs;
  assert.match(input(ids[0])[1],/FINDING_TRAIL/);
  assert.match(input(ids[1])[1],/Review asset/);
  assert.match(input(ids[4])[0],/Style guide v1/);
  assert.match(input(ids[4])[0],/Keep the approved item dimensions/);
  assert.match(input(ids[4])[0],/Prior observations with receipt provenance/);
  assert.equal(input(ids[4])[0].split('Verify the original dimensions').length-1,1);
  assert.doesNotMatch(input(ids[4])[0],/FINDING_TRAIL/);
  t.diagnostic(JSON.stringify({group:original.agentSessionId,run:flow.id,batch1:ids[0],batch2:ids[4],
    batch1Bytes:Buffer.byteLength(input(ids[0])[0]),batch2Bytes:Buffer.byteLength(input(ids[4])[0])}));
  assert(groups.publish(f.store,f.chat,flow));
  message({kind:'user',status:'accepted',text:'Continue in the group'});
  const after=await send();
  assert.equal(after.status,'complete',after.note);
  assert.equal(after.agentSessionId,original.agentSessionId);
  assert.match(input(after.agentSessionId)[1],/Continue in the group/);
  assert.doesNotMatch(input(after.agentSessionId)[1],/FINDING_TRAIL/);
});
for (const type of ['goal','graph']) test(`A project guest resumes the same ${type} run after reload and keeps its ordinary chat session`,async t=>{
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
  const flow={id:'session-run',type,baseSnapshot:workflows.freeze(f.chat,Date.now()),attempts:[],
    ...(type==='graph'&&{reuseRoleSessions:true})};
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

test('Single-request context survives reload, never guesses from totals, and clears on fallback',t=>{
  const {make,store,chat,roles,directory}=fixture(t);
  const {latestContext}=require('../workbench/prompt-cache.cjs');
  const session=make(),reply={id:'observed-reply',kind:'assistant',status:'complete',text:'Done'};
  session.identify('observed-thread');session.submit();
  assert.equal(latestContext([]),undefined);
  assert.equal(latestContext([{}, {inputTokens:0}, {inputTokens:1.5}]),undefined);
  session.finish(reply,{contextMetrics:latestContext([{inputTokens:70000},{inputTokens:165000},{}]),contextCompacted:true});
  const summary=new Store(directory,directory).summary().chats.find(c=>c.id===chat.id).nativeSessions[roles[0].id];
  assert.equal(summary.lastContextTokens,165000);assert.equal(summary.lastTurnRequests,3);
  assert.equal(summary.contextCompacted,true);assert(Number.isSafeInteger(summary.contextUpdatedAt));
  const next=make();next.submit();next.finish({...reply,id:'unmeasured',cacheUsage:{inputTokens:35000000}});
  assert.equal(next.record.lastContextTokens,165000);assert.equal(next.record.contextUpdatedAt,summary.contextUpdatedAt);
  next.record.codexTotal={inputTokens:35000000};next.record.contextMeter={estimated:true};
  next.fallback('fixture');
  for(const field of ['lastContextTokens','lastTurnRequests','contextCompacted','contextUpdatedAt','codexTotal','contextMeter'])
    assert.equal(store.get('chats',chat.id).nativeSessions[roles[0].id][field],undefined);
});
