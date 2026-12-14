const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {prepare} = require('../workbench/chat-context.cjs');
const {buildPrompt,parseEvent} = require('../workbench/agents.cjs');
const {plan} = require('../workbench/native-sessions.cjs');
const moderator = require('../workbench/moderator.cjs');
const {effectiveRole} = require('../workbench/chat-settings.js');
const cache = require('../workbench/prompt-cache.cjs');
const {startBridge} = require('../workbench/api/bridge.cjs');

const user = (id, text) => ({id,kind:'user',status:'accepted',text});
function conversation() {
  const role = {id:'one',name:'Builder',engine:'codex',provider:'native',locationId:'local',persona:'Review the benchmark independently.'};
  const location = {id:'local',type:'local'};
  const directory = {locationId:'local',path:'D:/Fixture'};
  const project = {name:'Fixture project',directories:[directory]};
  const chat = {id:'fixture',relayReplies:true,messages:[user('first','Run the benchmark.')]};
  const store = {directory:'D:/Fixture',state:{},get:()=>chat,save(){}};
  return {role,project,chat,make:options=>plan({store,chatId:chat.id,role,project,location,directory,...options})};
}

test('Fresh and resumed chat turns expose the same history tool without rewriting the first prompt', () => {
  const {role,project,chat,make} = conversation();
  const first = make();
  const a = prepare(role,project,chat,false,buildPrompt);
  assert.equal(a.prompt,buildPrompt(role,project,chat,false));
  first.identify('fixture-session');first.submit();first.finish({id:'a',status:'complete'});
  chat.messages.push(user('next','Compare the results.'));
  const b = prepare(role,project,make().context(chat),false,buildPrompt);
  assert.deepEqual(a.history.tool,b.history.tool);
  assert.match(b.history.read().text,/Run the benchmark/);
  assert.equal(prepare(role,project,chat,true,buildPrompt).history,undefined);
});

test('An unchanged preamble is omitted after success and restored on change, compaction or fallback', () => {
  const {role,project,chat,make} = conversation();
  const render = session => buildPrompt(role,project,{...session.context(chat),promptSession:session});
  const first=make();
  assert(render(first).includes(role.persona));
  first.identify('fixture-session');first.submit();first.finish({id:'a',status:'complete'});
  chat.messages.push(user('next','Compare the results.'));
  const second=make();
  const prompt=render(second);
  assert(!prompt.includes(role.persona));
  assert(prompt.includes('Compare the results.'));
  second.submit();second.finish({id:'b',status:'complete'},{contextCompacted:true});
  assert(render(make()).includes(role.persona));
  const changed=make();
  role.persona='Use the ARM benchmark.';
  assert(render(changed).includes(role.persona));
  changed.fallback('session_missing');
  assert(render(changed).includes(role.persona));
});

test('Moderator compaction stays out of incremental replay without hiding unseen messages', () => {
  const {role,project,chat,make} = conversation();
  chat.moderatorRoleId=role.id;
  for(let i=0;i<16;i++) chat.messages.push(user('old'+i,'Old benchmark detail '+i+' '+'.'.repeat(4000)));
  const task=moderator.plan('compact',role,chat);
  moderator.commit(chat,task,{summary:'Old benchmark overview'},role.id);
  const first=make();
  assert.match(buildPrompt(role,project,first.context(chat)),/Old benchmark overview/);
  first.identify('fixture-session');first.submit();first.finish({id:'a',status:'complete'});
  for(let i=0;i<16;i++) chat.messages.push(user('new'+i,'New benchmark detail '+i+' '+'.'.repeat(4000)));
  const update=moderator.plan('compact',role,chat);
  moderator.commit(chat,update,{summary:'Updated benchmark overview'},role.id);
  const next=make();
  const messages=next.context(chat).messages;
  assert.deepEqual(messages.map(m=>m.id),Array.from({length:16},(_,i)=>'new'+i));
  next.fallback('session_missing');
  assert.match(buildPrompt(role,project,next.context(chat)),/Updated benchmark overview/);
  const review=moderator.plan('review',role,{...chat,messages:[user('short','Stable background')]});
  assert(review.prompt.indexOf('Stable background') < review.prompt.indexOf('Round 1'));
  assert(review.prompt.indexOf('Round 1') < review.prompt.indexOf(review.token));
});

test('Cache metrics distinguish missing usage and anchor retention to each observed request', () => {
  const codex={},claude={text:''};
  parseEvent('codex',{type:'turn.completed',usage:{input_tokens:10000,cached_input_tokens:2000,output_tokens:150}},codex,()=>{});
  parseEvent('claude',{type:'result',usage:{input_tokens:1000,cache_read_input_tokens:5000,cache_creation_input_tokens:4000,output_tokens:150}},claude,()=>{});
  assert.equal(cache.usage('codex',{input_tokens:1000}),undefined);
  assert.deepEqual(claude.cacheUsage,{inputTokens:10000,cachedInputTokens:5000,cacheCreationTokens:4000,outputTokens:150});
  const raw={input_tokens:10000,input_tokens_details:{cached_tokens:100,cache_write_tokens:8000}};
  const role={engine:'codex',provider:'openai'};
  const request={at:12345,model:'gpt-6.2-sol',ttl:'30m'};
  const first=cache.requestUsage(role,raw,request);
  const second=cache.requestUsage(role,raw,{...request,at:67890,ttl:'12h'});
  assert.equal(first.estimatedExpiresAt,12345+1800000);
  assert.equal(second.estimatedExpiresAt,67890+43200000);
  assert.equal(first.estimatedTtlMinutes,30);
  assert.equal(second.estimatedTtlMinutes,720);
  assert.equal(first.expiryBound,'minimum');
  assert.equal(cache.requestUsage(role,raw,{...request,model:'gpt-5.4',retention:'24h'}).expiryBound,'maximum');
  assert.equal(cache.requestUsage({...role,baseUrl:'https://example.invalid'},raw,request).estimatedExpiresAt,undefined);
  assert.deepEqual(cache.total([first,second]),{inputTokens:20000,cachedInputTokens:200,cacheCreationTokens:16000,outputTokens:0});
  assert.equal(cache.total([first,{}]),undefined);
  const message={id:'m1',usage:{input_tokens:100,cache_read_input_tokens:0,cache_creation_input_tokens:900,cache_creation:{ephemeral_5m_input_tokens:900}}};
  parseEvent('claude',{type:'stream_event',event:{type:'message_start',message}},claude,()=>{});
  const started=claude.stepRequests.get('m1').at;
  parseEvent('claude',{type:'assistant',message:{...message,usage:{...message.usage,output_tokens:22}}},claude,()=>{});
  parseEvent('claude',{type:'assistant',message:{...message,id:'m2'}},claude,()=>{});
  assert.equal(claude.stepRequests.size,2);
  assert.equal(claude.stepRequests.get('m1').entry.estimatedExpiresAt,started+300000);
  assert.equal(claude.stepRequests.get('m1').entry.estimatedTtlMinutes,5);
  assert.equal(claude.stepRequests.get('m1').entry.outputTokens,22);
  assert.equal(claude.stepRequests.get('m2').entry.estimatedExpiresAt,undefined);
  const step={type:'step_finish',part:{id:'step',tokens:{input:500,cache:{read:350,write:150},output:35,reasoning:30}}};
  const opencode={};
  parseEvent('opencode',step,opencode,()=>{});
  parseEvent('opencode',step,opencode,()=>{});
  assert.deepEqual([...opencode.stepRequests.values()], [{entry:{inputTokens:1000,cachedInputTokens:350,cacheCreationTokens:150,outputTokens:65}}]);
});

test('Cache retention follows the role or explicit chat choice and uses the installed Claude environment controls', () => {
  const role={id:'one',engine:'claude',provider:'native',promptCacheTtl:'5m'};
  const mode=effectiveRole({roleSettings:{one:{promptCacheTtl:'1h'}}},role);
  assert.equal(effectiveRole({},role).promptCacheTtl,'5m');
  assert.deepEqual(cache.claudeCacheEnv(mode),{CLAUDE_CODE_PROMPT_CACHE_TTL:'1h',FORCE_PROMPT_CACHING_5M:'0',ENABLE_PROMPT_CACHING_1H:'1'});
  assert.deepEqual(cache.claudeCacheEnv(role),{CLAUDE_CODE_PROMPT_CACHE_TTL:'5m',FORCE_PROMPT_CACHING_5M:'1',ENABLE_PROMPT_CACHING_1H:'0'});
  assert.deepEqual(cache.claudeCacheEnv({engine:'claude'}),{});
  const usage={input_tokens:50,cache_read_input_tokens:0,cache_creation_input_tokens:900};
  assert.equal(cache.requestUsage(mode,usage,{at:1000}).estimatedTtlMinutes,60);
  assert.equal(cache.requestUsage(role,usage,{at:1000}).estimatedTtlMinutes,5);
  assert.equal(cache.requestUsage(mode,{...usage,cache_creation:{ephemeral_5m_input_tokens:900}},{at:1000}).estimatedTtlMinutes,5);
  assert.equal(cache.requestUsage(mode,{...usage,cache_creation_input_tokens:0},{at:1000}).estimatedTtlMinutes,undefined);
});

test('API bridges report provider cache usage and only extend official supported OpenAI models', async t => {
  async function call(settings, requestModel) {
    let request, observed, observation;
    const providerUsage = settings.mode === 'chat'
      ? {prompt_tokens:100,prompt_tokens_details:{cached_tokens:64},completion_tokens:5,total_tokens:105}
      : {input_tokens:100,input_tokens_details:{cached_tokens:64,cache_write_tokens:16},output_tokens:5};
    const frames = settings.mode === 'chat'
      ? [{choices:[{delta:{content:'Reply'},finish_reason:'stop'}],usage:providerUsage}]
      : [{type:'response.completed',response:{usage:providerUsage}}];
    const bridge=await startBridge({settings,apiKey:'fixture-key',onUsage:(value,info)=>{observed=value;observation=info;},upstreamFetch:async(_url,init)=>{
      request=JSON.parse(init.body);
      return new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
    }});
    t.after(()=>bridge.close());
    const response=await fetch(bridge.url+'/responses',{method:'POST',headers:{Authorization:'Bearer '+bridge.token},
      body:JSON.stringify({model:requestModel,stream:true,input:'Fixture',prompt_cache_options:requestModel==='gpt-6.2-sol'?{mode:'implicit'}:undefined})});
    const body=await response.text();
    const role={engine:'codex',provider:settings.id,baseUrl:settings.baseUrl};
    return {request,body,observed,estimate:cache.requestUsage(role,observed,observation)};
  }
  const settings={id:'openai',mode:'responses',baseUrl:'https://api.openai.com/v1',promptCacheTtl:'extended'};
  const modern=await call(settings,'gpt-6.2-sol');
  assert.deepEqual(modern.request.prompt_cache_options,{mode:'implicit',ttl:'12h'});
  assert.equal(modern.estimate.estimatedTtlMinutes,720);
  assert.equal((await call({...settings,promptCacheTtl:'default'},'gpt-6.3-astra')).estimate.estimatedTtlMinutes,30);
  assert.equal(cache.usage('codex',modern.observed).cacheCreationTokens,16);
  assert.equal((await call(settings,'gpt-5.4')).request.prompt_cache_retention,'24h');
  assert.equal((await call({...settings,baseUrl:'https://endpoint.invalid'},'gpt-5.4')).request.prompt_cache_retention,undefined);
  assert.equal((await call({...settings,promptCacheTtl:'default'},'gpt-5.4')).request.prompt_cache_retention,undefined);
  const converted=await call({id:'gemini',mode:'chat',baseUrl:'https://endpoint.invalid'},'fixture');
  assert.match(converted.body,/"cached_tokens":64/);
  assert.equal(cache.usage('codex',converted.observed).inputTokens,100);
});

test('The same role resumes within one workflow run and starts fresh in another or in the chat', () => {
  const {chat,make} = conversation();
  const sessionRun = {id:randomUUID(),reuseRoleSessions:true};
  const first=make({sessionRun,historyContext:{messages:[user('step1','First step.')]}});
  first.identify('fixture-workflow-session');first.submit();first.finish({id:'completed',status:'complete'});
  const second=make({sessionRun,historyContext:{messages:[user('step1','First step.'),user('step2','Second step.')]}});
  assert.equal(second.id,'fixture-workflow-session');
  assert.deepEqual(second.context(chat).messages.map(message=>message.id),['step2']);
  assert.equal(make().resumed,false);
  assert.equal(make({sessionRun:{id:randomUUID(),reuseRoleSessions:true}}).resumed,false);
});
