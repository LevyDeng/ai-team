const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter,once} = require('node:events');
const {PassThrough} = require('node:stream');
const {spawn} = require('node:child_process');
const {appArgs,connect,Approvals} = require('../workbench/codex-app-server.cjs');
const {parseActivity} = require('../workbench/activity.cjs');

function fixture() {
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
  const sent=[], events=[], approvals=new Approvals(), controller=new AbortController();
  child.stdin.on('data',chunk=>sent.push(JSON.parse(chunk)));
  const recv=data=>child.stdout.write(JSON.stringify(data)+'\n');
  connect(child,{role:{name:'Test'},session:{resumed:true,id:'t'},cwd:'/cwd',prompt:'hello',event:x=>events.push(x),
    approvals,chatId:'chat',redact:x=>x,signal:controller.signal,submitted(){}});
  recv({id:1,result:{}});
  assert.equal(sent.at(-1).method,'thread/resume');
  assert.equal(sent.at(-1).params.approvalPolicy,'on-request');
  recv({id:2,result:{thread:{id:'t'}}});
  recv({id:3,result:{turn:{id:'r'}}});
  const send=(id,method,params)=>recv({id,method,params:{threadId:'t',turnId:'r',...params}});
  return {send,events,sent,approvals,controller};
}

test('isolates approvals and rejects stale or duplicate decisions',()=>{
  const {send,approvals,sent,controller}=fixture();
  send(4,'item/commandExecution/requestApproval',{command:'echo test'});
  const [card]=approvals.list('chat');
  assert.equal(approvals.decide('other',card.id,true),false);
  assert.equal(approvals.decide('chat',card.id,true),true);
  assert.deepEqual(sent.at(-1),{id:4,result:{decision:'accept'}});
  assert.equal(approvals.decide('chat',card.id,true),false);
  send(5,'item/commandExecution/requestApproval',{command:'echo test',turnId:'wrong'});
  assert.equal(sent.at(-1).result.decision,'decline');
  send(6,'item/permissions/requestApproval',{permissions:{network:{enabled:true}}});
  controller.abort();
  assert.deepEqual(approvals.list('chat'),[]);
});

test('MCP confirmation resumes the original turn, forms fail closed',()=>{
  const {send,approvals,sent,events}=fixture();
  const params={serverName:'fixture',message:'Continue?',mode:'form',requestedSchema:{type:'object',properties:{}}};
  send(4,'mcpServer/elicitation/request',params);
  approvals.decide('chat',approvals.list('chat')[0].id,true);
  assert.equal(sent.at(-1).result.action,'accept');
  send(5,'mcpServer/elicitation/request',{...params,mode:'url'});
  assert.equal(sent.at(-1).result.action,'decline');
  send(undefined,'item/completed',{item:{id:'i',type:'agentMessage',text:'done'}});
  send(undefined,'turn/completed',{turn:{id:'r',status:'completed'}});
  assert.equal(events.at(-2).item.text,'done');
  assert.equal(events.at(-1).type,'turn.completed');
});

test('requestUserInput exposes interactive questions, validates answers, and handles skip/abort',()=>{
  const {send,approvals,sent,controller}=fixture();
  send(7,'item/tool/requestUserInput',{
    itemId:'call_q1',
    isBlocking:true,
    questions:[
      {
        id:'status',
        header:'键盘状态',
        question:'现在键盘处于哪种状态？',
        isOther:true,
        isSecret:false,
        options:[
          {label:'还卡着',description:'当前仍无法输入'},
          {label:'已恢复',description:'已经恢复正常'},
        ],
      },
      {
        id:'note',
        header:'补充',
        question:'有其他说明吗？',
        isOther:false,
        isSecret:false,
        options:null,
      },
    ],
  });
  const [card]=approvals.list('chat');
  assert.equal(card.kind,'question');
  assert.equal(card.questions.length,2);
  assert.equal(card.questions[0].options.length,2);
  // Reject unknown question IDs or invalid decision payloads.
  assert.equal(approvals.decide('chat',card.id,true),false);
  assert.equal(approvals.decide('chat',card.id,{answers:{unknown:['x']}}),false);
  assert.equal(approvals.decide('other',card.id,{answers:{status:['还卡着']}}),false);
  // Submit valid structured answers.
  assert.equal(approvals.decide('chat',card.id,{answers:{status:['还卡着'],note:['切到截图软件后恢复']}}),true);
  assert.deepEqual(sent.at(-1),{
    id:7,
    result:{
      answers:{
        status:{answers:['还卡着']},
        note:{answers:['切到截图软件后恢复']},
      },
    },
  });
  // Skip / decline returns empty answers map.
  send(8,'item/tool/requestUserInput',{
    itemId:'call_q2',
    isBlocking:true,
    questions:[{id:'q2',header:'确认',question:'继续吗？',options:[{label:'继续',description:''}]}],
  });
  const [card2]=approvals.list('chat');
  assert.equal(approvals.decide('chat',card2.id,false),true);
  assert.deepEqual(sent.at(-1),{id:8,result:{answers:{}}});
  // Stale turnId fails closed immediately without queuing a card.
  send(9,'item/tool/requestUserInput',{
    itemId:'call_q3',
    turnId:'wrong',
    isBlocking:true,
    questions:[{id:'q3',header:'旧轮次',question:'测试',options:null}],
  });
  assert.deepEqual(sent.at(-1),{id:9,result:{answers:{}}});
  assert.deepEqual(approvals.list('chat'),[]);
  // Abort clears pending question cards cleanly without emitting resolved interaction.
  send(10,'item/tool/requestUserInput',{
    itemId:'call_q4',
    isBlocking:true,
    questions:[{id:'q4',header:'中断',question:'测试',options:null}],
  });
  assert.equal(approvals.list('chat').length,1);
  controller.abort();
  assert.deepEqual(approvals.list('chat'),[]);
});

test('resolved requestUserInput emits interaction events and masks secret answers in activity state',()=>{
  const {send,approvals,events,controller}=fixture();
  send(30,'item/tool/requestUserInput',{
    itemId:'call_secret',
    isBlocking:true,
    questions:[
      {id:'mode',header:'部署模式',question:'选择发布方式',options:[{label:'灰度',description:''},{label:'全量',description:''}]},
      {id:'token',header:'凭证',question:'输入部署密钥',isSecret:true,options:null},
    ],
  });
  const [card]=approvals.list('chat');
  assert.equal(approvals.decide('chat',card.id,{answers:{mode:['灰度'],token:['super-secret-value']}}),true);

  send(31,'item/tool/requestUserInput',{
    itemId:'call_skip',
    isBlocking:false,
    questions:[{id:'opt',header:'附加',question:'需要顺带清理缓存吗？',options:[{label:'需要',description:''}]}],
  });
  const [card2]=approvals.list('chat');
  assert.equal(approvals.decide('chat',card2.id,false),true);

  send(32,'item/tool/requestUserInput',{
    itemId:'call_abort',
    isBlocking:true,
    questions:[{id:'aborted',header:'取消',question:'不会记录',options:null}],
  });
  controller.abort();

  const state={};
  const resolved=events.filter(ev=>ev.type==='user.input.resolved');
  assert.equal(resolved.length,2);
  for (const ev of resolved) assert.equal(parseActivity('codex',ev,state),true);
  assert.deepEqual(state.interactions,[
    {
      title:'交互提问',
      status:'answered',
      items:[
        {header:'部署模式',question:'选择发布方式',answers:['灰度']},
        {header:'凭证',question:'输入部署密钥',answers:['••••••'],secret:true},
      ],
    },
    {
      title:'快捷提问',
      status:'skipped',
      items:[
        {header:'附加',question:'需要顺带清理缓存吗？',answers:[]},
      ],
    },
  ]);
  assert.ok(!JSON.stringify(state.interactions).includes('super-secret-value'));
});

test('non-blocking requestUserInput preserves blocking priority and allows turn streaming to continue',()=>{
  const {send,approvals,sent,events,controller}=fixture();
  send(20,'item/tool/requestUserInput',{
    itemId:'call_async',
    isBlocking:false,
    questions:[{id:'pref',header:'偏好',question:'顺便选一下默认主题？',options:[{label:'深色',description:''},{label:'浅色',description:''}]}],
  });
  const [asyncCard]=approvals.list('chat');
  assert.equal(asyncCard.blocking,false);
  assert.equal(asyncCard.title,'快捷提问');
  // Streaming output continues arriving while non-blocking question stays open.
  send(undefined,'item/agentMessage/delta',{itemId:'m1',delta:'后台仍在继续执行'});
  assert.equal(events.at(-1).delta,'后台仍在继续执行');
  // A subsequent blocking approval takes priority ahead of the non-blocking question.
  send(21,'item/commandExecution/requestApproval',{command:'npm test'});
  const ordered=approvals.list('chat');
  assert.equal(ordered.length,2);
  assert.equal(ordered[0].kind,'approval');
  assert.equal(ordered[0].blocking,true);
  assert.equal(ordered[1].id,asyncCard.id);
  // Answering blocking approval leaves non-blocking question visible until answered or resolved.
  assert.equal(approvals.decide('chat',ordered[0].id,true),true);
  assert.equal(sent.at(-1).id,21);
  assert.equal(approvals.list('chat')[0].id,asyncCard.id);
  assert.equal(approvals.decide('chat',asyncCard.id,{answers:{pref:['深色']}}),true);
  assert.deepEqual(sent.at(-1),{id:20,result:{answers:{pref:{answers:['深色']}}}});
  send(undefined,'turn/plan/updated',{plan:[{step:'检查协议',status:'completed'},{step:'实现步骤栏',status:'inProgress'}]});
  assert.equal(events.at(-1).type,'turn.plan.updated');
  assert.equal(events.at(-1).plan.length,2);
  controller.abort();
});

test('installed CLI starts and resumes against loopback Responses fixture',{skip:!process.env.TEST_APP_SERVER},async t=>{
  const fs=require('node:fs'), path=require('node:path');
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'app-test-'));
  let calls=0, reviewed=false;
  const approvals=new Approvals();
  const poll=setInterval(()=>{
    const card=approvals.list('chat')[0];
    if(card) {
      reviewed=card.detail.includes('test-approval');
      approvals.decide('chat',card.id,false);
    }
  },20);
  t.after(()=>clearInterval(poll));
  const server=require('node:http').createServer((req,res)=>{
    req.resume();
    const item=++calls===1 ? {id:'fc_1',type:'function_call',call_id:'call_1',name:'exec_command',
      arguments:JSON.stringify({cmd:'echo test-approval',sandbox_permissions:'require_escalated',justification:'Run test-approval?'})}
      : {id:'msg_1',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Fixture response',annotations:[]}]};
    const response={id:'resp_1',object:'response',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end([{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}].map(x=>'data: '+JSON.stringify(x)+'\n\n').join(''));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.close();fs.rmSync(cwd,{recursive:true,force:true});});
  let id;
  for(const resumed of [false,true]){
    const args=appArgs(['-a','never','exec','--json','-c','model_provider="fixture"','-c','model_providers.fixture.name="Test"',
      '-c','model_providers.fixture.base_url="http://127.0.0.1:'+server.address().port+'/v1"','-c','model_providers.fixture.wire_api="responses"','-']);
    const child=spawn('codex',args,{cwd,env:{PATH:process.env.PATH,HOME:cwd,CODEX_HOME:cwd},timeout:20000});
    let log='';
    child.stderr.on('data',x=>log+=x);
    const events=[];
    connect(child,{role:{name:'Test',model:'gpt-5.4',permission:'read-only'},session:{id,resumed},cwd,prompt:'hello',event:x=>events.push(x),
      approvals,chatId:'chat',redact:x=>x,signal:new AbortController().signal,submitted(){}});
    await once(child,'close');
    assert.equal(events.at(-1)?.type,'turn.completed',JSON.stringify(events)+log.slice(-500));
    assert.ok(events.some(x=>x.item?.text==='Fixture response'));
    if(resumed)assert.equal(events[0].thread_id,id);
    id=events[0].thread_id;
    assert.ok(reviewed,JSON.stringify(events));
  }
});

test('desktop approval methods cannot be invoked through phone RPC', async()=>{
  const {PhoneBridge}=require('../workbench/phone-bridge.cjs');
  for(const method of ['codex-approvals','codex-decide']) {
    await assert.rejects(PhoneBridge.prototype._invokeMethod.call({},method,[]),/电脑端/);
  }
});

test('role setting persists and can be disabled without changing login source',t=>{
  const fs=require('node:fs'),path=require('node:path');
  const {Store}=require('../workbench/store.cjs');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'app-role-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=new Store(dir,dir);
  const role=store.saveRole({...store.state.roles[0],engine:'codex',provider:'native',codexLoginSource:'desktop',codexAppServer:true});
  assert.equal(role.codexAppServer,true);
  const saved=store.saveRole({...role,codexAppServer:false});
  assert.ok(!saved.codexAppServer);
  assert.equal(saved.codexLoginSource,'desktop');
});

test('interleaved output deltas stay with their commands without replaying the aggregate',()=>{
  const {send,events,controller}=fixture();
  const command=(id,phase,extra={})=>send(undefined,'item/'+phase,{item:{type:'commandExecution',id,command:'cmd-'+id,...extra}});
  command('a','started');command('b','started');
  const delta=(itemId,delta,turnId='r')=>send(undefined,'item/commandExecution/outputDelta',{itemId,delta,turnId});
  delta('a','first\n');delta('b','second\n');delta('a','ignore','old');delta('a','third\n');
  command('b','completed',{exitCode:1,aggregatedOutput:null});
  command('a','completed',{exitCode:0,aggregatedOutput:'first\nthird\nlast\n'});
  delta('b','late');
  const state={text:''};
  for(const event of events) parseActivity('codex',event,state);
  assert.deepEqual(state.activities.map(t=>[t.id,t.output,t.exitCode]),[['a','first\nthird\nlast\n',0],['b','second\n',1]]);
  assert.match(state.terminal,/first\nsecond\nthird\n/);
  assert.equal(state.terminal.match(/first/g).length,1);
  assert.doesNotMatch(state.terminal,/ignore|late/);
  controller.abort();
});

test('compaction is live only during a matching item and is cleared on failure',()=>{
  const {parseEvent}=require('../workbench/agents.cjs');
  const {send,events,controller}=fixture();
  const item={id:'compact',type:'contextCompaction'};
  send(undefined,'item/started',{item,turnId:'stale'});
  send(undefined,'item/started',{item});
  send(undefined,'item/completed',{item});
  const state={text:''}, updates=[];
  const accept=e=>parseEvent('codex',e,state,()=>updates.push([state.compacting,state.contextCompacted]));
  events.filter(e=>e.item).forEach(accept);
  assert.deepEqual(updates,[[true,undefined],[false,true]]);
  const interrupted={text:''};
  parseEvent('codex',{type:'item.started',item:{type:'context_compaction'}},interrupted,()=>{});
  parseEvent('codex',{type:'turn.failed'},interrupted,()=>{});
  assert.equal(interrupted.compacting,false);
  assert(!interrupted.contextCompacted);
  controller.abort();
});

test('Claude compacting status and summary boundary are distinct',()=>{
  const {parseEvent}=require('../workbench/agents.cjs');
  const state={text:''};
  const send=event=>parseEvent('claude',{type:'system',...event},state,()=>{});
  send({subtype:'status',status:'compacting'});
  assert(state.compacting && !state.contextCompacted);
  send({subtype:'compact_boundary'});
  assert(!state.compacting && state.contextCompacted);
});
