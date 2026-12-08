const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../workbench/store.cjs');
const {effectiveRole,nativeCompactionRange,nativeContextProgress}=require('../workbench/chat-settings.js');
const {argumentsFor,Agents}=require('../workbench/agents.cjs');
const {interactiveArgs}=require('../workbench/interactive-agent.cjs');
const compact=require('../workbench/native-compaction.cjs');

test('CLI-native compaction options are per role and conversation and never change the bound session',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-native-compact-'));
  const store=new Store(dir,dir);t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const role=store.saveRole({...store.state.roles[0],engine:'codex',provider:'native',nativeCompactTokens:150000});
  const chat=store.createChat({projectId:store.state.projects[0].id,roleIds:[role.id]});
  chat.nativeSessions={[role.id]:{id:'keep-native-thread',confirmed:true,status:'ready'}};
  assert.equal(effectiveRole(chat,role).nativeCompactTokens,150000);
  assert.equal(effectiveRole(chat,{...role,nativeCompactTokens:undefined,contextRolloverTokens:75000}).nativeCompactTokens,0);
  const save=n=>store.saveChatRole(chat.id,role.id,{model:'',effort:'',nativeCompactTokens:n});
  save(120000);assert.equal(effectiveRole(chat,role).nativeCompactTokens,120000);
  save(undefined);assert.equal(effectiveRole(chat,role).nativeCompactTokens,120000);
  for(const unset of [0, '', null]){
    save(120000);save(unset);
    assert.equal(chat.roleSettings[role.id].nativeCompactTokens,undefined);
    assert.equal(effectiveRole(chat,role).nativeCompactTokens,150000);
  }
  // Older rows may still contain a zero or null; resolve them without requiring a resave.
  for(const unset of [0,'',null,undefined]){
    chat.roleSettings[role.id].nativeCompactTokens=unset;
    assert.equal(effectiveRole(chat,role).nativeCompactTokens,150000);
  }
  assert.throws(()=>save(1),/CLI/);
  assert.equal(chat.nativeSessions[role.id].id,'keep-native-thread');
  assert.equal(nativeCompactionRange({...role,provider:'gemini'}),null);
  assert.equal(nativeCompactionRange({...role,engine:'custom-acp'}),null);
  assert.throws(()=>store.saveRole({...role,engine:'claude',nativeCompactTokens:99999}),/CLI/);
});
test('avatar progress distinguishes configured triggers from configured and reported windows',()=>{
  const role={id:'agent',engine:'codex',provider:'native',nativeCompactTokens:200000};
  const record={id:'session',lastContextTokens:100000,contextCompacted:true};
  assert.deepEqual(nativeContextProgress(effectiveRole({},role),record),{limit:200000,basis:'threshold',percent:50,fill:50});
  const override=effectiveRole({roleSettings:{agent:{nativeCompactTokens:80000}}},role);
  assert.deepEqual(nativeContextProgress(override,record),{limit:80000,basis:'threshold',percent:125,fill:100});
  const disabled=effectiveRole({roleSettings:{agent:{nativeCompactTokens:0}}},role);
  assert.deepEqual(nativeContextProgress(disabled,record),{limit:200000,basis:'threshold',percent:50,fill:50});
  assert.equal(nativeContextProgress(role,{id:'session',contextCompacted:true}),null);
  const claude={...role,engine:'claude'};
  assert.deepEqual(nativeContextProgress(claude,record),{limit:200000,basis:'configured_window',percent:50,fill:50});
  const reported={...record,contextKind:'acp_window',contextWindowTokens:200000};
  for(const engine of ['opencode','custom-acp','codebuddy','kimi','antigravity']){
    const profile={...role,engine,nativeCompactTokens:engine==='antigravity'?0:50000};
    assert.equal(nativeContextProgress(profile,{...reported,contextKind:undefined}),null);
    assert.equal(nativeContextProgress(profile,{...reported,contextWindowTokens:0}),null);
    assert.deepEqual(nativeContextProgress(profile,reported),{limit:200000,basis:'reported_window',percent:50,fill:50});
  }
  assert.equal(nativeContextProgress({...claude,nativeCompactTokens:0},record),null);
  const agy={...role,engine:'antigravity'};
  assert.deepEqual(nativeContextProgress(agy,{...reported,contextWindowTokens:300000,lastContextTokens:0}),{limit:200000,basis:'threshold',percent:0,fill:0});
  assert.equal(nativeContextProgress(agy,{...record,engine:'codex'}),null);
});

test('Codex passes the real option through both CLI entry points without adding a fresh session',()=>{
  const role={engine:'codex',provider:'native',nativeCompactTokens:150000},session={id:'keep-native-thread',resumed:true};
  const normal=argumentsFor(role,session),interactive=interactiveArgs(role,'context.txt',session);
  for(const args of [normal,interactive]){
    assert(args.includes('model_auto_compact_token_limit=150000'));
    assert.equal(args[args.indexOf('resume')+1],session.id);
    assert(!args.includes('--ephemeral'));
  }
  for(const settings of [{nativeCompactTokens:0},{provider:'openai'},{moderatorTask:true}]){
    assert(!argumentsFor({...role,...settings},session).some(arg=>arg.startsWith('model_auto_compact_token_limit=')));
  }
});
test('Claude uses its native launch window; OpenCode uses reserved room, not a fabricated context limit',()=>{
  const claude={engine:'claude',provider:'native',nativeCompactTokens:150000},env={};
  compact.environment(claude,env);assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW,'150000');
  const noEnv={};compact.environment({...claude,nativeCompactTokens:99999},noEnv);assert.deepEqual(noEnv,{});
  const openCode={engine:'opencode',provider:'native',nativeCompactTokens:24000};
  const ocEnv={OPENCODE_CONFIG_CONTENT:JSON.stringify({compaction:{auto:false,buffer:'20%',keep:{tokens:9000}},mcp:{existing:{enabled:false}}})};
  compact.environment(openCode,ocEnv,{fixture:{enabled:true}});
  assert.deepEqual(JSON.parse(ocEnv.OPENCODE_CONFIG_CONTENT),{
    compaction:{auto:false,reserved:24000,keep:{tokens:9000}},mcp:{existing:{enabled:false},fixture:{enabled:true}}
  });
  assert.throws(()=>compact.environment(openCode,{OPENCODE_CONFIG_CONTENT:'unparseable'}),/OpenCode/);
  const none={};compact.environment({engine:'cursor',provider:'native',nativeCompactTokens:150000},none);assert.deepEqual(none,{});
});
test('The Claude CLI launch builder actually receives the per-role auto-compact window',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-claude-native-compact-'));
  const store=new Store(dir,dir);t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const role={...store.state.roles[1],engine:'claude',executable:process.execPath,provider:'native',nativeCompactTokens:150000,allowLocationTools:false};
  const agents=new Agents(store,{get:()=>''},{},()=>{});t.after(()=>agents.close());
  const prepared=await agents.prepareLocal(role,dir,store.state.projects[0]);
  assert.equal(prepared.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW,'150000');
  const moderator=await agents.prepareLocal({...role,moderatorTask:true},dir,store.state.projects[0]);
  assert.equal(moderator.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW,undefined);
});

test('Antigravity passes the documented threshold to its local ACP process only for regular turns',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-agy-native-compact-'));
  const store=new Store(dir,dir);t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const role=store.saveRole({...store.state.roles[0],engine:'antigravity',executable:process.execPath,
    provider:'native',nativeCompactTokens:150000,allowLocationTools:false});
  const project=store.state.projects[0],agents=new Agents(store,{get:()=>''},{},()=>{});
  t.after(()=>agents.close());
  assert.equal((await agents.prepareLocal(role,dir,project)).env.AGY_CLI_AUTO_COMPACT_OVERRIDE,'150000');
  assert.equal((await agents.prepareLocal({...role,nativeCompactTokens:0},dir,project)).env.AGY_CLI_AUTO_COMPACT_OVERRIDE,undefined);
  assert.equal((await agents.prepareLocal({...role,moderatorTask:true},dir,project)).env.AGY_CLI_AUTO_COMPACT_OVERRIDE,undefined);
  assert.deepEqual(argumentsFor(role),['acp','--process-per-session']);
});
