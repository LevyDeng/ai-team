const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {setTimeout:delay} = require('node:timers/promises');
const {Store} = require('../workbench/store.cjs');
const {Agents} = require('../workbench/agents.cjs');
const {createTools} = require('../workbench/mcp-tools.cjs');
const {createResourceTools} = require('../workbench/resource-tools.cjs');
const {ResourceCenter} = require('../workbench/resource-center.cjs');
const {readOverview,readWorktreeScope} = require('../workbench/workspace-db.cjs');

function fixture(t) {
  const root=path.resolve(__dirname,'../../.tmp');
  fs.mkdirSync(root,{recursive:true});
  const directory=fs.mkdtempSync(path.join(root,'resource-test-'));
  const store=new Store(directory,directory);
  const [role,other]=store.state.roles;
  role.name='Builder';
  other.name='Private member';
  const home=store.state.projects[0];
  const project=store.saveProject({name:'Private project',directories:home.directories,overviewPrivate:true,roleIds:[other.id]});
  const chat=store.createChat({projectId:home.id,name:'Source',roleIds:[role.id]});
  const target=store.createChat({projectId:project.id,name:'Private discussion',roleIds:[other.id]});
  store.save();
  const sensors=[];
  const center=new ResourceCenter({store,locations:{},timers:false,probe:async l=>{
    sensors.push(l.id);
    return {host:l.host || 'machine',close(){},sample:async()=>({now:Date.now(),rows:[],devices:[],cpu:5,
      disk:10,totalMiB:16000,availableMiB:12000,ports:[8010]})};
  }});
  const ids=new AbortController();
  const tools=(which=chat,member=role,s=store)=>createResourceTools({center,store:s,projectId:which.projectId,
    chatId:which.id,role:member,signal:ids.signal});
  t.after(async()=>{
    center.close();
    store.close();
    // Let the Windows process handle close before removing the fixture cwd.
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  });
  return {store,home,project,chat,target,center,role,other,tools,ids,sensors};
}

test('a shared RPC endpoint exposes live metadata, never private identities, commands, ports or foreign grants',async t=>{
  const {store,center,tools,target,other,project,ids}=fixture(t);
  const source=tools(),peer=tools(target,other);
  const grant=await peer.call('resource_request',{type:'desktop',reason:'HIDDEN_REASON'});
  const bridge=await createTools({directories:[]},store,{}, {resources:source});
  t.after(()=>bridge.close());
  async function rpc(method,name,args) {
    const response=await fetch(bridge.url,{method:'POST',headers:{Authorization:'Bearer '+bridge.token},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{name,arguments:args}})});
    return (await response.json()).result;
  }
  const listed=await rpc('tools/list');
  assert.equal(listed.tools.length,10);
  assert.equal(listed.tools.find(c=>c.name==='resource_request').annotations.readOnlyHint,false);
  const overview=await rpc('tools/call','resource_overview',{});
  assert.doesNotMatch(overview.content[0].text,/8010|ports|pid|groups/);
  for(const name of ['resource_activity','resource_queue']) {
    const {content}=await rpc('tools/call',name,{});
    assert.match(content[0].text,/anonymous/);
    for (const hidden of ['Private',target.id,grant.id,'HIDDEN_REASON',project.id]) assert.ok(!content[0].text.includes(hidden),hidden);
  }
  assert.equal((await rpc('tools/call','resource_release',{id:grant.id})).isError,true);
  store.saveProject({...project,overviewPrivate:false});
  assert.match(JSON.stringify(await source.call('resource_activity')),/Private discussion/);
  const open=await source.call('resource_queue');
  assert.equal(open.active[0].roleName,other.name);
  assert.equal(open.active[0].id,undefined);
  assert.doesNotMatch(JSON.stringify(open),/HIDDEN_REASON/);
  store.state.settings.workspaceOverview='off';
  assert.doesNotMatch(JSON.stringify(await source.call('resource_queue')),/Private/);
  assert.equal((await center.rpc()).active[0].reason,'HIDDEN_REASON');
  ids.abort();
  assert.equal((await rpc('tools/list')).tools.length,0);
  assert.equal((await rpc('tools/call','resource_activity',{})).isError,true);
  assert.equal(center.ledger.read().claims.length,0);
});

test('a queued tool call wakes without model polling; the user can prioritize, start safely, or cancel',async t=>{
  const {tools,center,chat,target,other}=fixture(t);
  const a=tools(),b=tools(target,other);
  const active=await a.call('resource_request',{type:'desktop'});
  const queued=await b.call('resource_request',{type:'custom',resources:['mouse'],waitSeconds:0});
  assert.equal(queued.status,'waiting');
  const pending=b.call('resource_wait',{id:queued.id,waitSeconds:4});
  const delayInfo=await center.rpc({action:'badge',chatId:target.id});
  assert.equal(delayInfo.delay.roleName,other.name);
  assert.equal((await center.rpc({action:'badge',chatId:chat.id})).delay,undefined);
  await assert.rejects(center.rpc({action:'cancel',id:queued.id}),/确认/);
  await center.rpc({action:'priority',id:queued.id,confirm:true});
  await assert.rejects(center.rpc({action:'start',id:queued.id,confirm:true}),/独占/);
  await a.call('resource_release',{id:active.id});
  assert.equal((await pending).status,'active');
  const cancelled=a.call('resource_request',{type:'desktop',waitSeconds:5});
  await delay(50);
  const waiting=(await center.rpc()).waiting[0];
  await center.rpc({action:'cancel',id:waiting.id,confirm:true});
  assert.equal((await cancelled).status,'cancelled');
  b.session.endTurn();
  assert.equal((await center.rpc()).active.length,0);
  assert.equal((await b.call('resource_request',{type:'desktop'})).status,'active');
  b.session.close();
  assert.equal((await center.rpc()).active.length,0);
});

test('detached task snapshots recheck membership, location access and privacy in the live workspace',async t=>{
  const {tools,store,project,role,chat,other,target}=fixture(t);
  const snapshot={state:structuredClone(store.state),readOverview:action=>store.database.use(db=>readOverview(db,action)),
    readResourceScope:(id,roleId,locationId)=>store.database.use(db=>({...readWorktreeScope(db,id,roleId),
      location:store.get('locations',locationId)}))};
  const source=tools(chat,role,snapshot);
  const remote=tools(target,other);
  await remote.call('resource_request',{type:'editor',editor:'Blender'});
  assert.doesNotMatch(JSON.stringify(await source.call('resource_activity')),/Private/);
  store.saveProject({...project,overviewPrivate:false});
  assert.match(JSON.stringify(await source.call('resource_activity')),/Private/);
  store.setRoleEnabled(role.id,false);
  await assert.rejects(source.call('resource_activity'),/无权/);
  assert.deepEqual(source.list(),[]);
  store.setRoleEnabled(role.id,true);
  store.saveChat({...chat,roleIds:[other.id]});
  await assert.rejects(source.call('resource_request',{type:'game'}),/无权/);
});

test('benchmarks retain measured metrics but never borrow another role’s report',async t=>{
  const {tools,center,target,other}=fixture(t);
  const source=tools(),peer=tools(target,other);
  const lease=await source.call('resource_request',{type:'benchmark',durationSeconds:20});
  assert.equal(lease.status,'active');
  assert.equal((await source.call('resource_renew',{id:lease.id,durationSeconds:40})).expires>=lease.expires,true);
  await source.call('benchmark_start',{id:lease.id});
  const result=await source.call('resource_release',{id:lease.id,metrics:{fps:59.1,low1Fps:33}});
  assert.equal(result.report.grade,'unknown');
  assert.equal((await source.call('benchmark_report',{})).report.metrics.fps,59.1);
  assert.equal((await peer.call('benchmark_report',{})).report,null);
  await assert.rejects(peer.call('benchmark_report',{id:lease.id}),/未找到/);
  assert.equal((await center.rpc()).reports[0].metrics.low1Fps,33);
  assert.equal((await source.call('resource_history',{seconds:100})).items.length,1);
});

test('a detached executor obtains a fresh port reading from the elected sampler; a second probe is not started',async t=>{
  const {store,center,sensors}=fixture(t);
  const host=await center.ensure('local');
  const executor=new ResourceCenter({store,locations:{},foreground:false,timers:false,probe:async()=>assert.fail('duplicate sampler')});
  t.after(()=>executor.close());
  await delay(10);
  const stamp=center.ledger.read().samples[host].at;
  const updated=executor.ensure('local',{fresh:true});
  await delay(40);
  assert.equal(center.ledger.read().samplers[host].requested,true);
  center.tick();
  assert.equal(await updated,host);
  assert.ok(center.ledger.read().samples[host].at>stamp);
  assert.deepEqual(sensors,['local']);
  executor.close();
});

test('a live session can request again after sleep without reviving a lost lease or an ended task',async t=>{
  const {center,tools,target,other}=fixture(t);
  let now=Date.now();
  center.ledger.clock=()=>now;
  const source=tools(),peer=tools(target,other);
  const first=await source.call('resource_request',{type:'desktop',durationSeconds:60});
  peer.session.close();
  now+=90000;
  center.tick();
  assert.equal(center.ledger.read().workers.length,1);
  assert.equal(center.ledger.past(first.id).status,'abandoned');
  const next=await source.call('resource_request',{type:'desktop'});
  assert.notEqual(first.id,next.id);
  assert.equal(next.status,'active');
  assert.equal((await center.rpc()).tasks.length,1);
});

test('an interactive turn ending during probe startup cannot leave a late reservation',async t=>{
  const {tools,center}=fixture(t);
  const member=tools();
  const previous=member.call('resource_request',{type:'desktop'});
  member.session.endTurn();
  await assert.rejects(previous,/无权/);
  assert.equal(center.ledger.read().claims.length,0);
  assert.equal((await member.call('resource_request',{type:'desktop'})).status,'active');
});

test('unknown arguments, fabricated ownership, restricted targets and unsafe instances never reach a probe',async t=>{
  const {tools,role,store,home,sensors}=fixture(t);
  const source=tools();
  for (const args of [null,[],{type:'port',port:70000},{type:'custom',resources:['gpu','gpu']},
    {type:'desktop',resources:['INVALID']},{type:'editor',editor:'a\nb'},{type:'game',reason:' '},
    {type:'render',owner:'self'},{type:'game',pid:1000},{type:'benchmark',waitSeconds:-1},
    {type:'benchmark',durationSeconds:99999},{type:'game',priority:true}]) {
    await assert.rejects(source.call('resource_request',args),/参数无效/);
  }
  await assert.rejects(source.call('resource_overview',{locationId:'other'}),/无权/);
  assert.ok(!sensors.includes('other'));
  store.state.locations.push({id:'other',name:'Other',type:'ssh',host:'remote',os:'linux',control:'ssh'});
  home.directories.push({locationId:'other',path:'/tmp'});
  const connected=tools();
  role.allowLocationTools=false;
  await assert.rejects(connected.call('resource_overview',{locationId:'other'}),/无权/);
  role.allowLocationTools=true;
  assert.equal((await connected.call('resource_overview',{locationId:'other'})).locationId,'other');
  store.state.locations.at(-1).host='replacement';
  await assert.rejects(connected.call('resource_overview',{locationId:'other'}),/无权/);
  assert.equal((await source.call('resource_request',{type:'port',port:8010,waitSeconds:0})).status,'waiting');
});

test('revocation during a wait cancels only that claim; other hosts remain reserved',async t=>{
  const {store,center,home,tools,other,target,role}=fixture(t);
  store.state.locations.push({id:'remote',name:'Other',type:'ssh',host:'server',os:'linux',control:'ssh'});
  home.directories.push({locationId:'remote',path:'/home'});
  const member=tools(),peer=tools(target,other);
  const remote=await member.call('resource_request',{locationId:'remote',type:'desktop'});
  await peer.call('resource_request',{type:'desktop'});
  const queued=await member.call('resource_request',{type:'desktop',waitSeconds:0});
  const done=member.call('resource_wait',{id:queued.id,waitSeconds:3});
  role.enabled=false;
  await assert.rejects(done,/无权/);
  assert.equal(center.ledger.past(queued.id).status,'cancelled');
  assert.ok(center.ledger.read().claims.some(c=>c.id===remote.id));
  role.enabled=true;
  assert.equal((await member.call('resource_wait',{id:queued.id})).status,'cancelled');
});

test('a bounded history keeps a brief load spike and never includes private process metadata',async t=>{
  const {tools,center}=fixture(t);
  const member=tools();
  const host=await center.ensure('local');
  let now=Date.now();
  center.ledger.clock=()=>now;
  for (let i=0;i<16;i++) {
    now+=500;
    center.ledger.sample(host,{now,rows:[],devices:[],cpu:i===4?99:10,ports:[8023]});
  }
  const history=await member.call('resource_history',{seconds:10,limit:5});
  assert.equal(history.aggregation,'peak');
  assert.ok(history.items.length<=5 && history.items.some(p=>p.cpu===99));
  assert.doesNotMatch(JSON.stringify(history),/ports|groups|members/);
});

test('the ACP adapter passes the resource tools and releases the worker at the end of the turn',async t=>{
  const {store,home,chat,role,center}=fixture(t);
  const member=store.saveRole({...role,id:undefined,name:'Fixture',engine:'codebuddy',provider:'native',
    executable:path.join(__dirname,'fixtures/acp-agent.cjs'),model:'fixture-model',permission:'read-only',
    codexLoginSource:'isolated',allowLocationTools:false});
  store.saveChat({...chat,roleIds:[member.id]});
  const user=store.message(chat.id,{kind:'user',status:'accepted',text:'RESOURCE_TOOLS_FIXTURE'});
  const agents=new Agents(store,{get:()=>''},{},()=>{});
  agents.resources=center;
  const result=await agents.run(chat.id,member,home,new AbortController().signal,false,{taskId:user.id})
    .finally(()=>agents.close());
  assert.equal(result.status,'complete',result.note);
  assert.equal(result.text,'active / true / 1 / released');
  assert.equal(center.ledger.read().workers.length,0);
});

test('an interactive agent receives coordination instructions, releases each turn and can request the next one',async t=>{
  const {store,center,role,chat}=fixture(t);
  const {InteractiveAgents}=require('../workbench/interactive-agent.cjs');
  role.engine='claude';
  role.provider='native';
  role.model='fixture-model';
  let tools,stop;
  const manager=new InteractiveAgents({store,vault:{get:()=>''},locations:{},busy:()=>false,count:()=>0,emit:()=>{},
    agents:{resources:center,prepareLocal:async (_role,home,...args)=>{
      tools=args.at(-1).resources;
      const context=fs.readFileSync(path.join(home,'context.txt'),'utf8');
      assert.match(context,/resource_request/);
      assert.match(context,/benchmark_report/);
      return {executable:'fixture',env:{CLAUDE_CONFIG_DIR:home},extra:[]};
    }},spawn:()=>({onData(){},onExit(fn){stop=fn;},write(){},kill(){stop();}})});
  try {
    const id=await manager.open(chat.id,role.id);
    const entry=manager.entries.get(id);
    manager.sync(entry,{type:'user',uuid:'test-user',sessionId:id,message:{content:'First'}},'fixture-user');
    const first=await tools.call('resource_request',{type:'desktop'});
    assert.equal(first.status,'active');
    manager.sync(entry,{type:'assistant',uuid:'reply',sessionId:id,
      message:{id:'response',content:[{type:'text',text:'Done'}],stop_reason:'end_turn'}},'fixture-reply');
    assert.equal(center.ledger.read().claims.length,0);
    assert.equal(center.ledger.past(first.id).status,'ended');
    assert.equal((await tools.call('resource_request',{type:'desktop'})).status,'active');
  } finally {await manager.closeAll();}
  assert.equal(center.ledger.read().claims.length,0);
  assert.equal(center.ledger.read().workers.length,0);
  await assert.rejects(tools.call('resource_overview'),/无权/);
});
