const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {findExecutable,cleanEnv}=require('../workbench/agents.cjs');
const {startBridge}=require('../workbench/api/bridge.cjs');
const {NativeHistory,displayEvent,codexUsageReader,codexLastContext}=require('../workbench/native-history.cjs');
test('Installed Codex writes an owned native transcript that the bubble synchronizer can read without desktop credentials',{timeout:50000},async t=>{
  let executable;try{executable=findExecutable({engine:'codex'});}catch{t.skip('No native Codex installed.');return;}
  const directory=require('./fixtures/runtime-directory.cjs').createRuntimeDirectory('relay-owned-rollout-');t.after(()=>{try{fs.rmSync(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}catch{}});
  let requests=0;const bridge=await startBridge({settings:{mode:'chat',baseUrl:'https://fixture.invalid',label:'Fixture'},apiKey:'fixture-only',upstreamFetch:async()=>{requests++;return new Response('data: '+JSON.stringify({choices:[{delta:{content:'OWNED_NATIVE_REPLY'},finish_reason:'stop'}],usage:{prompt_tokens:4800,prompt_tokens_details:{cached_tokens:3600},completion_tokens:20,total_tokens:4820}})+'\n\ndata: [DONE]\n\n');}});t.after(()=>bridge.close());
  const home=path.join(directory,'home');fs.mkdirSync(home);
  fs.writeFileSync(path.join(home,'config.toml'),'model="fixture-model"\nmodel_provider="fixture"\nweb_search="disabled"\ncheck_for_update_on_startup=false\n[features]\nplugins=false\nremote_plugin=false\n[model_providers.fixture]\nname="Fixture"\nbase_url='+JSON.stringify(bridge.url)+'\nwire_api="responses"\nenv_key="FIXTURE_KEY"\nrequires_openai_auth=false\nsupports_websockets=false\n');
  const originator='relay_desk_fixture_'+Date.now(),events=[],tail=new NativeHistory({engine:'codex',root:home,originator,event:row=>{const e=displayEvent('codex',row);if(e)events.push(e);}});
  const result=await new Promise((resolve,reject)=>{
    const child=spawn(executable,['exec','--skip-git-repo-check','--json','-s','read-only','Fixture transcript request'],{cwd:directory,env:{...cleanEnv(directory),CODEX_HOME:home,CODEX_INTERNAL_ORIGINATOR_OVERRIDE:originator,FIXTURE_KEY:bridge.token},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let error='';child.stdout.resume();child.stderr.on('data',data=>error=(error+data.toString()).slice(-3000));const timeout=setTimeout(()=>{child.kill();reject(new Error('Native transcript fixture timed out.'));},40000);
    child.once('error',e=>{clearTimeout(timeout);reject(e);});child.once('close',code=>{clearTimeout(timeout);resolve({code,error});});
  });
  assert.equal(result.code,0,result.error.split(bridge.token).join('[redacted]'));tail.poll();assert(tail.file,'The exact originator must identify the native rollout.');assert(events.some(e=>e.kind==='user'&&e.text==='Fixture transcript request'));assert(events.some(e=>e.kind==='assistant'&&e.text.includes('OWNED_NATIVE_REPLY')));assert(requests>0);
  const sessionId=JSON.parse(fs.readFileSync(tail.file,'utf8').split('\n')[0]).payload.id;
  const initial=await codexUsageReader(home,'',tail.start)(sessionId);
  assert.deepEqual(initial,[{inputTokens:4800,cachedInputTokens:3600,cacheCreationTokens:0,outputTokens:20}]);
  const next=codexUsageReader(home,sessionId,tail.start);
  assert.deepEqual(await next(sessionId),[]);
  const resume=require('node:util').promisify(require('node:child_process').execFile)(executable,
    ['exec','resume',sessionId,'--skip-git-repo-check','--json','Next fixture request'],
    {cwd:directory,env:{...cleanEnv(directory),CODEX_HOME:home,FIXTURE_KEY:bridge.token},windowsHide:true,timeout:20000});
  // The prompt is already in argv. Recent CLIs also wait for EOF on the piped input.
  resume.child.stdin.end();
  const nextTurn=await resume;
  assert.deepEqual(await next(sessionId),initial);
  const usage=nextTurn.stdout.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.type==='turn.completed').usage;
  const cache=require('../workbench/prompt-cache.cjs');
  assert.equal(usage.input_tokens,9600);
  assert.deepEqual(cache.since(initial[0],cache.usage('codex',usage)),initial[0]);
});

test('Native usage reader finds an exact older rollout and reads only new per-request entries',async t=>{
  const home=require('./fixtures/runtime-directory.cjs').createRuntimeDirectory('relay-old-rollout-');
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const date=new Date(2024,1,8,12),id='old-fixture-session',root=path.join(home,'sessions','2024','02','08');
  fs.mkdirSync(root,{recursive:true});
  const file=path.join(root,'rollout-2024-02-08-'+id+'.jsonl');
  const line=(type,payload)=>JSON.stringify({type,payload})+'\n';
  const event=(type,props)=>line('event_msg',{type,...props});
  const usage=(total,input)=>event('token_count',{info:{total_token_usage:{total_tokens:total},last_token_usage:{input_tokens:input,cached_input_tokens:0,output_tokens:1}}});
  fs.writeFileSync(file,line('session_meta',{id})+event('task_started')+usage(1000,950));
  const read=codexUsageReader(home,id,date.getTime());
  assert(read);
  assert.deepEqual(await read(id),[]);
  fs.appendFileSync(file,event('task_started')+usage(71000,70000)+usage(236000,165000)+usage(236000,165000));
  assert.deepEqual((await read(id)).map(request=>request.inputTokens),[70000,165000]);
  assert.deepEqual(await read('another-session'),[]);
  fs.appendFileSync(file,event('token_count',{info:{total_token_usage:{input_tokens:900000},
    last_token_usage:{input_tokens:113180},model_context_window:475000}}));
  assert.deepEqual(await codexLastContext(home,id,date.getTime()),{inputTokens:113180,modelContextWindow:475000});
  assert.equal(await codexLastContext(home,'another-session',date.getTime()),undefined);
});
