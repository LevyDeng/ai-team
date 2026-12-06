const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const goal = require('../workbench/goal-workflow.cjs');

const leaderId = 'lead', workerId = 'worker', backupId = 'backup';
const roster = [leaderId,workerId,backupId].map(id=>({id,name:id}));
const assignment = {criterionId:'c1',domain:'Code',duty:'Verify',instruction:'Measure startup',expected:'Startup measurements',
  check:'Measure five cold launches',fallbackRoleId:workerId};
const work = (override={}) => ({action:'work',reason:'Measure the remaining gap',assignment:{...assignment,...override}});
const submit = {action:'submit',reason:'Ready to inspect'};
const reported = 'The worker could not measure cold starts.';
const measured = 'Cold startup benchmark. Five cold launches: median 1.9 seconds.';
const slow = 'Cold startup benchmark. Five cold launches: median 2.4 seconds.';
const input = overrides => ({requestId:randomUUID(),goal:'Improve startup speed',leaderId,criteria:['Five cold launches have a median below 2 seconds.'],...overrides});

function fixture(decisions, options={}) {
  const flow = goal.configure(goal.normalizeInput(input(options.input)));
  const chat = {workflow:flow,messages:[]};
  const controller = new AbortController(), saves = [], attempts = [], calls = [];
  const deps = {
    signal:controller.signal, roles:()=>roster, priorities:()=>options.rules||[],
    save:()=>saves.push(structuredClone(flow)),
    leader:async task=>{
      calls.push(task);
      const item=decisions.shift();
      if (typeof item==='string') return {status:'complete',text:item};
      const decision=typeof item==='function'?item(chat):item;
      return {status:'complete',text:JSON.stringify({...decision,token:task.token})};
    },
    turn:async (attempt,prompt)=>{
      attempts.push({attempt,prompt});
      const result=options.turn?.(attempt,chat) || {text:measured};
      if (result.status==='failed' && result.workflowSubmitted===false) return result;
      const receipt={kind:'assistant',status:'complete',id:randomUUID(),roleId:attempt.roleId,locationId:'local',
        workflowRunId:flow.id,workflowAttemptId:attempt.id,...result};
      chat.messages.push(receipt);
      return receipt;
    },
  };
  return {flow,chat,controller,saves,attempts,calls,deps,run:()=>goal.run(chat,deps)};
}

function findings(decision, {state='met',gain='gap',kind='verification',excerpt,observed,regression=[],messageId,artifactPath,artifactVersion}={}) {
  return ({messages,workflow})=>{
    const receipt=messages.at(-1);
    return {...decision,evaluation:{findings:[{id:workflow.criteria[0].id,state,reason:'Compared the result with the confirmed limit',
      evidence:[{messageId:messageId||receipt.id,excerpt:excerpt||receipt.text,kind,
        ...(artifactPath!==undefined?{artifactPath}:{}),
        ...(artifactVersion!==undefined?{artifactVersion}:{}),
        ...(kind==='verification'?{check:'Cold startup benchmark',conditions:'Five cold launches',observed:observed||'median 1.9 seconds'}:{})}]}],
    gain,change:'Compared the current result to the acceptance criterion',regression}};
  };
}

test('Stopping after a completed goal task saves its receipt before starting evaluation',async()=>{
  const fixtureRun=fixture([work(),findings(submit)],{turn:(_attempt,chat)=>{
    chat.workflow.stopAfterNode=true;
    return {text:measured};
  }});
  await fixtureRun.run();
  const {flow,controller,calls,attempts}=fixtureRun;
  assert.equal(flow.status,'paused');
  assert.equal(flow.phase,'evaluate');
  assert.equal(controller.signal.aborted,false);
  assert.equal(calls.length,1);
  assert.equal(flow.attempts[0].status,'complete');
  assert.ok(flow.receiptId);

  goal.resume(flow,'');
  await fixtureRun.run();
  assert.equal(flow.status,'complete');
  assert.equal(attempts.length,1);
  assert.equal(calls.length,2);
});

test('validates confirmations and token-bound brief with defaults',()=>{
  const value=goal.normalizeInput(input({goal:'  Measure startup.  '}));
  assert.equal(value.goal,'Measure startup.');
  assert.equal(value.maxRounds,8);
  assert.equal(goal.normalizeInput(input({maxRounds:99})).maxRounds,99);
  assert.equal(value.finishPolicy,'requirements');
  for (const overrides of [{goal:null},{criteria:['Duplicate',' Duplicate ']},{criteria:[null]},{maxRounds:null},
    {maxRounds:100},{finishPolicy:'infinite'},{leaderId:null},{parentRunId:null},{independentVerify:'yes'},{type:'graph'}]) {
    assert.throws(()=>goal.normalizeInput(input(overrides)));
  }
  const task=goal.planTask(value.goal);
  const preview={token:task.token,criteria:value.criteria,approach:'Measure the baseline.'};
  assert.deepEqual(task.decode(JSON.stringify(preview)),{criteria:preview.criteria,approach:preview.approach});
  assert.throws(()=>task.decode(JSON.stringify({...preview,token:randomUUID()})));
  assert.throws(()=>task.decode(JSON.stringify({...preview,extra:true})));
});

test('leaders receive recent conversation background within the prompt budget',()=>{
  const earlier='Old transcript item';
  const longReply='Reply starts here. '+'\\'.repeat(14000)+' Reply ends here.';
  const userText='Use the staging benchmark with five launches.';
  const snapshot={messages:[{kind:'user',text:earlier},{kind:'assistant',roleName:'Reviewer',text:longReply},{kind:'user',text:userText}]};
  const goalInput=input();
  const flow=goal.configure(goal.normalizeInput(goalInput));
  flow.baseSnapshot=snapshot;
  const preview=goal.planTask(goalInput.goal,undefined,snapshot);
  const decision=goal.decisionTask({workflow:flow,messages:[]},roster,[]);
  const context=task=>{
    const sections=task.prompt.split('\n\n');
    const background=sections.find(section=>section.startsWith('Goal background as JSON:\n'));
    return JSON.parse(background?.slice('Goal background as JSON:\n'.length) || sections.at(-1)).chatContext;
  };
  assert.deepEqual(context(preview),context(decision));
  const {messages,partial}=context(decision);
  assert.equal(partial,true);
  assert(Buffer.byteLength(JSON.stringify(messages))<=12000);
  assert.deepEqual(messages.map(message=>message.speaker),['Reviewer','User']);
  assert.match(messages[0].text,/^Reply starts here\.[\s\S]*Reply ends here\.$/);
  assert.equal(messages[1].text,userText);
});

test('evaluates the final permitted round and allocates no additional attempt',async()=>{
  const f=fixture([work(),findings(work())],{input:{maxRounds:1}});
  await f.run();
  assert.equal(f.flow.stopReason,'requirements');
  assert.equal(f.flow.status,'complete');
  assert.equal(f.flow.criteria[0].state,'met');
  assert.equal(f.attempts.length,1);
  assert.equal(f.flow.ledger[0].material,true);
  assert(f.saves.some(saved=>saved.phase==='work'&&saved.round===1&&saved.pending===undefined));
  assert(f.saves.some(saved=>saved.phase==='work'&&saved.pending===f.attempts[0].attempt.id));
  assert(f.saves.some(saved=>saved.phase==='evaluate'&&saved.receiptId===f.chat.messages[0].id));
  assert(!Object.hasOwn(goal.summary(f.flow),'ledger'));
});

test('an edit supersedes in-flight planning and an empty list still evaluates the goal',async()=>{
  const revisedGoal='Measure cold starts in the staging project';
  const f=fixture([work(),work({criterionId:'goal',instruction:'Measure the staging project'}),findings(submit)]);
  const original=f.deps.leader;
  f.deps.leader=async task=>{
    const result=await original(task);
    if (f.calls.length===1) goal.saveEdit(f.flow,goal.normalizeInput({goal:revisedGoal,leaderId,criteria:[]},true),true);
    return result;
  };
  await f.run();
  assert.equal(f.flow.goal,revisedGoal);
  assert.equal(f.flow.criteria[0].implicit,true);
  assert.equal(f.flow.status,'complete');
  assert.equal(f.attempts.length,1);
  assert.match(f.attempts[0].prompt,/Measure the staging project/);
  assert.equal(f.flow.pendingEdit,undefined);
});

test('reconsiders a first-round question and dispatches discovery without user intervention',async()=>{
  const question={action:'ask',reason:'Which environment should the benchmark target?'};
  const initialApproach='Inventory benchmark configurations in the project.';
  const discovery=work({instruction:initialApproach});
  const f=fixture([question,discovery,findings(submit)],{input:{initialApproach}});
  await f.run();
  const context=task=>JSON.parse(task.prompt.split('\n\n').at(-1));
  assert.equal(context(f.calls[0]).initialApproach,initialApproach);
  assert.equal(context(f.calls[1]).initialQuestion,question.reason);
  assert.equal(f.attempts.length,1);
  assert.match(f.attempts[0].prompt,/Inventory benchmark configurations/);
  assert.equal(f.flow.status,'complete');
});

test('stops once a reconsidered question confirms a missing prerequisite',async()=>{
  const question={action:'ask',reason:'Which environment contains the only available benchmark input?',explanation:'The benchmark needs the input before it can collect any measurements.'};
  const f=fixture([question,question]);
  await f.run();
  assert.equal(f.calls.length,2);
  assert.equal(f.flow.round,0);
  assert.equal(f.flow.stopReason,'decision');
  assert.match(f.flow.reason,/only available benchmark input/);
  assert.equal(goal.summary(f.flow).blocker.explanation,question.explanation);
  assert.equal(f.attempts.length,0);
});

test('a goal can execute and evaluate all 99 rounds while older approach summaries stay short',async()=>{
  const technique = index=>work({instruction:`Inspect component ${index}`,check:`Verify component ${index}. ${'x'.repeat(700)}`});
  const decisions = [technique(1),...Array.from({length:99},(_,index)=>
    findings(technique(index+2),{state:'open',kind:'reported',gain:'diagnostic'}))];
  const f=fixture(decisions,{input:{maxRounds:99},turn:attempt=>({text:`Confirmed that component ${attempt.round} needs a separate benchmark.`})});
  f.deps.save=()=>{};
  await f.run();
  assert.equal(f.flow.stopReason,'budget');
  assert.equal(f.flow.round,99);
  assert.equal(f.attempts.length,99);
  assert.equal(f.flow.ledger.length,99);
  const {approaches}=JSON.parse(f.calls.at(-1).prompt.split('\n\n').at(-1));
  assert.equal(approaches.length,90);
  assert(approaches.every(item=>item.check.length<=100));
});

test('accepts a concrete editorial comparison while recognizing unsupported or forged claims',async()=>{
  const editorial=fixture([work(),findings(submit,{kind:'editorial'})],
    {input:{criteria:['The introduction defines cold startup before describing the benchmark.']},
      turn:()=>({text:'Cold startup begins when the process starts and ends when the workspace is usable.'})});
  await editorial.run();
  assert.equal(editorial.flow.criteria[0].state,'met');
  for (const [text, overrides] of [[reported,{kind:'reported'}], ['WORKFLOW: DONE',{kind:'editorial'}],
    ['E:\\fixture\\result.md',{kind:'editorial'}],[measured,{messageId:randomUUID()}],[measured,{observed:'median 1.1 seconds'}]]) {
    const f=fixture([work(),findings(submit,overrides)],{turn:()=>({text})});
    await f.run();
    assert.equal(f.flow.criteria[0].state,'unknown');
    assert.equal(f.flow.status,'unresolved');
  }
  const foreign=fixture([work(),findings(submit)],{turn:()=>({text:measured,workflowRunId:randomUUID()})});
  await foreign.run();
  assert.equal(foreign.flow.phase,'inspect');
  assert.equal(foreign.flow.status,'needs_check');
});

test('an extra evidence reference does not block the next round and verified results are retained',async()=>{
  const notes=['The initial benchmark used the staging build.','The measurements were saved for comparison.',
    'Profiling is needed to locate the bottleneck.'];
  const next=work({instruction:'Profile the initialization code'});
  const evaluate=chat=>{
    const decision=findings(next,{state:'open',observed:'median 2.4 seconds',excerpt:slow})(chat);
    const evidence=decision.evaluation.findings[0].evidence;
    evidence.unshift(...notes.map(excerpt=>({messageId:chat.messages.at(-1).id,excerpt,kind:'reported'})));
    return decision;
  };
  const f=fixture([work(),evaluate,findings(submit)],{turn:attempt=>({text:attempt.round===1?[slow,...notes].join('\n'):measured})});
  await f.run();
  assert.match(f.calls[1].prompt,/at most 3 evidence references per criterion/);
  assert.equal(f.flow.status,'complete');
  assert.equal(f.attempts.length,2);
  assert.deepEqual(f.flow.ledger[0].evidence.map(ref=>ref.excerpt),[slow,...notes.slice(0,2)]);
});

test('verified batches advance an open criterion until the whole collection is ready',async()=>{
  const batch = number=>work({instruction:`Implement card batch ${number}`,check:'Play the newly implemented cards in a seeded game'});
  const counts=['60/127','76/127','127/127'];
  const evaluate = ({workflow,messages})=>{
    const {id,text}=messages.at(-1);
    const count=counts[workflow.round-1];
    const finished=count==='127/127';
    return {...(finished?submit:batch(workflow.round+1)),evaluation:{
      gain:'gap',change:`Verified collection now covers ${count} cards.`,regression:[],
      findings:[{id:'c1',state:finished?'met':'open',reason:'Compared the playable cards with the design list.',
        evidence:[{messageId:id,kind:'verification',excerpt:text,check:'Play all implemented cards',
          conditions:'fixed seed',observed:`${count} cards passed`}]}],
    }};
  };
  const f=fixture([batch(1),evaluate,evaluate,evaluate],{input:{goal:'Implement all designed cards',
    criteria:['Every designed card can be played in a game.']},
    turn:attempt=>({text:`Play all implemented cards with a fixed seed: ${counts[attempt.round-1]} cards passed.`})});
  await f.run();
  assert.deepEqual(f.flow.ledger.map(entry=>entry.material),[true,true,true]);
  assert.equal(f.attempts.length,3);
  assert.equal(f.flow.stopReason,'requirements');
});

test('continues dispatching an untried verifiable task after two low-gain rounds and resets streak on progress',async()=>{
  const initialTasks=[
    {id:'sages-yokai',title:'补齐贤者与大妖怪剩余 29 张牌',criterionId:'goal',status:'pending',verify:'比对设计表并运行固定种子出牌测试'},
    {id:'scarlet-devil',title:'补齐红魔馆剩余 22 张牌',criterionId:'goal',status:'pending',verify:'比对红魔馆设计表并运行固定种子出牌测试'},
    {id:'godot-smoke',title:'Godot 实机验证卡池加载与出牌',criterionId:'goal',status:'pending',verify:'运行 Godot 实机验证脚本'},
  ];
  const r1Plan={
    action:'work',reason:'先处理贤者与大妖怪批次',tasks:initialTasks,
    assignment:{criterionId:'goal',taskId:'sages-yokai',domain:'Code',duty:'Implement',
      instruction:'Implement remaining sages-yokai cards',expected:'Sages cards implemented',
      check:'Compare design table and run seeded play test',fallbackRoleId:workerId},
  };
  const r1Eval=({messages})=>({
    action:'work',reason:'换一种方式排查贤者批次依赖',
    tasks:initialTasks.map(item=>item.id==='sages-yokai'?{...item,status:'in_progress',note:'首轮未跑通依赖'}:item),
    assignment:{criterionId:'goal',taskId:'sages-yokai',domain:'Code',duty:'Implement',
      instruction:'Inspect missing keyword hooks for sages-yokai cards',expected:'Keyword hook diagnosis',
      check:'Run keyword hook unit check',fallbackRoleId:workerId},
    evaluation:{gain:'none',change:'贤者批次首轮未获得可核对进展。',regression:[],
      findings:[{id:'goal',state:'open',reason:'缺少新实测证据',evidence:[{messageId:messages.at(-1).id,kind:'reported',excerpt:messages.at(-1).text}]}]},
  });
  const r2Eval=({messages})=>({
    action:'work',reason:'贤者批次暂时阻塞，但红魔馆仍有明确可做且可验证的 22 张牌',
    tasks:[
      {id:'sages-yokai',title:'补齐贤者与大妖怪剩余 29 张牌',criterionId:'goal',status:'blocked',verify:'比对设计表并运行固定种子出牌测试',note:'缺少共享关键词钩子'},
      {id:'scarlet-devil',title:'补齐红魔馆剩余 22 张牌',criterionId:'goal',status:'pending',verify:'比对红魔馆设计表并运行固定种子出牌测试'},
      {id:'godot-smoke',title:'Godot 实机验证卡池加载与出牌',criterionId:'goal',status:'pending',verify:'运行 Godot 实机验证脚本'},
    ],
    assignment:{criterionId:'goal',taskId:'scarlet-devil',domain:'Code',duty:'Implement',
      instruction:'Implement Scarlet Devil Mansion remaining 22 cards',expected:'98/127 playable cards',
      check:'Compare Scarlet card table and run fixed seed match',fallbackRoleId:workerId},
    evaluation:{gain:'none',change:'贤者批次连续两轮无新进展，准备切向未尝试的红魔馆任务。',regression:[],
      findings:[{id:'goal',state:'open',reason:'仍待推进',evidence:[{messageId:messages.at(-1).id,kind:'reported',excerpt:messages.at(-1).text}]}]},
  });
  const r3Eval=({messages})=>({
    action:'submit',reason:'红魔馆已补齐并验证，提交当前成果',
    tasks:[
      {id:'sages-yokai',title:'补齐贤者与大妖怪剩余 29 张牌',criterionId:'goal',status:'blocked',verify:'比对设计表并运行固定种子出牌测试',note:'缺少共享关键词钩子'},
      {id:'scarlet-devil',title:'补齐红魔馆剩余 22 张牌',criterionId:'goal',status:'done',verify:'比对红魔馆设计表并运行固定种子出牌测试',note:'红魔馆 22 张牌已实装'},
      {id:'godot-smoke',title:'Godot 实机验证卡池加载与出牌',criterionId:'goal',status:'pending',verify:'运行 Godot 实机验证脚本'},
    ],
    assignment:undefined,
    evaluation:{gain:'gap',change:'红魔馆 22 张牌已实装，卡池覆盖升至 98/127。',regression:[],
      findings:[{id:'goal',state:'open',reason:'红魔馆已通过核验，剩余贤者批次待处理。',
        evidence:[{messageId:messages.at(-1).id,kind:'verification',excerpt:messages.at(-1).text,
          check:'Compare Scarlet card table and run fixed seed match',conditions:'fixed seed 42',observed:'98/127 cards passed',
          artifactVersion:'commit-9a8b7c'}]}]},
  });
  const receipts=[
    'Worked on sages batch without running tests yet.',
    'Still investigating sages keyword hook issues.',
    'Compare Scarlet card table and run fixed seed match under fixed seed 42 at commit-9a8b7c: 98/127 cards passed.',
  ];
  const f=fixture([r1Plan,r1Eval,r2Eval,r3Eval],{
    input:{goal:'实装全卡池',criteria:[],maxRounds:6},
    turn:attempt=>({text:receipts[attempt.round-1]}),
  });
  await f.run();
  assert.equal(f.attempts.length,3);
  assert.equal(f.flow.ledger[2].replanned,true);
  assert.equal(f.flow.ledger[2].material,true);
  assert.equal(f.flow.lowGain,0);
  assert.equal(f.flow.replanStreak,0);
  assert.match(f.attempts[2].prompt,/scarlet-devil/);
  const text=goal.resultText(f.flow);
  assert.match(text,/任务清单进展：已完成 1 \/ 3 项/);
  assert.match(text,/\[已阻塞\] 补齐贤者与大妖怪剩余 29 张牌（阻塞原因：缺少共享关键词钩子/);
  assert.match(text,/所验版本：commit-9a8b7c/);
  assert.equal(goal.summary(f.flow).tasks.length,3);
});

test('stops cleanly after a failed replan attempt and refuses to replan on an already tried task',async()=>{
  const tasks=[
    {id:'task-a',title:'Task A',criterionId:'c1',status:'pending',verify:'Run check A'},
    {id:'task-b',title:'Task B',criterionId:'c1',status:'pending',verify:'Run check B'},
    {id:'task-c',title:'Task C',criterionId:'c1',status:'pending',verify:'Run check C'},
  ];
  const pickTask=(id,instruction,check,extra={})=>({
    action:'work',reason:`Try ${id}`,tasks,
    assignment:{criterionId:'c1',taskId:id,domain:'Code',duty:'Verify',instruction,expected:`Result ${id}`,check,fallbackRoleId:workerId},
    ...extra,
  });
  const noGain=next=>findings(next,{state:'open',gain:'none',kind:'reported'});
  const f=fixture([
    pickTask('task-a','Attempt A1','Run check A1'),
    noGain(pickTask('task-a','Attempt A2','Run check A2')),
    noGain(pickTask('task-b','Attempt B1','Run check B1')),
    noGain(pickTask('task-c','Attempt C1','Run check C1')),
  ],{input:{maxRounds:6},turn:()=>({text:reported})});
  await f.run();
  assert.equal(f.attempts.length,3);
  assert.equal(f.flow.lowGain,3);
  assert.equal(f.flow.replanStreak,1);
  assert.equal(f.flow.stopReason,'plateau');
  assert.match(f.flow.reason,/重规划后仍连续 3 轮/);

  // Re-dispatching an already-tried task after 2 low-gain rounds must not qualify for replanning.
  const retryTried=fixture([
    pickTask('task-a','Attempt A1','Run check A1'),
    noGain(pickTask('task-a','Attempt A2','Run check A2')),
    noGain(pickTask('task-a','Attempt A3','Run check A3')),
  ],{input:{maxRounds:6},turn:()=>({text:reported})});
  await retryTried.run();
  assert.equal(retryTried.attempts.length,2);
  assert.equal(retryTried.flow.stopReason,'plateau');
});

test('independentVerify dispatches a separate verifier, enforces fresh verification evidence, and binds artifactVersion',async()=>{
  const rules=[
    {id:'rule-impl',domain:'Code',duty:'Implement',candidates:[{roleId:workerId,tier:1,weight:100},{roleId:backupId,tier:2,weight:10}]},
    {id:'rule-verify',domain:'Code',duty:'验收',candidates:[{roleId:workerId,tier:1,weight:100},{roleId:backupId,tier:2,weight:100}]},
  ];
  const verifiedReply='Cold startup benchmark. Five cold launches: median 1.9 seconds on E:\\repo\\bench.json at rev-77aa11.';
  const f=fixture([
    work({domain:'Code',duty:'Implement',priorityRuleId:'rule-impl',fallbackRoleId:undefined}),
    findings(submit),
    // Independent verifier receipt evaluated with fresh verification evidence and version
    chat=>findings(submit,{artifactPath:'E:\\repo\\bench.json',artifactVersion:'rev-77aa11',excerpt:chat.messages.at(-1).text})(chat),
  ],{
    input:{independentVerify:true,maxRounds:4},
    rules,
    turn:attempt=>({text:attempt.round===1?measured:verifiedReply}),
  });
  await f.run();
  assert.equal(f.attempts.length,2);
  assert.deepEqual(f.attempts.map(item=>item.attempt.roleId),[workerId,backupId]);
  assert.equal(f.attempts[1].attempt.verify,true);
  assert.match(f.attempts[1].prompt,/Independent verification mode/);
  assert.equal(f.flow.stopReason,'requirements');
  assert.equal(f.flow.status,'complete');
  assert.equal(f.flow.lastVerification.workerId,backupId);
  assert.equal(f.flow.lastVerification.independent,true);
  assert.deepEqual(f.flow.lastVerification.versions,['rev-77aa11']);
  const text=goal.resultText(f.flow);
  assert.match(text,/独立复验：已由 backup 在第 2 轮复跑检查（版本：rev-77aa11）/);
  assert.match(text,/所验版本：rev-77aa11/);
  assert.match(text,/核验产物：E:\\repo\\bench\.json/);

  // Reusing the implementer's old receipt during independent final verification must be rejected.
  const stale=fixture([
    work(),
    findings(submit),
    chat=>findings(submit,{messageId:chat.messages[0].id,excerpt:measured})(chat),
  ],{input:{independentVerify:true,maxRounds:4},turn:()=>({text:measured})});
  await stale.run();
  assert.equal(stale.attempts.length,2);
  assert.equal(stale.flow.criteria[0].state,'unknown');
  assert.equal(stale.flow.status,'unresolved');
  assert.match(stale.flow.criteria[0].reason,/独立复验未能/);
});

test('leader-initiated verify assignment prefers a different worker than lastImplementerId',async()=>{
  const rules=[
    {id:'rule-shared',domain:'Code',duty:'Verify',candidates:[{roleId:workerId,tier:1,weight:100},{roleId:backupId,tier:2,weight:100}]},
  ];
  const verifyWork=work({instruction:'Re-run startup benchmark directly',verify:true,priorityRuleId:'rule-shared',fallbackRoleId:undefined});
  const f=fixture([
    work({priorityRuleId:'rule-shared',fallbackRoleId:undefined}),
    findings(verifyWork,{state:'open',gain:'gap',observed:'median 2.4 seconds',excerpt:slow}),
    findings(submit),
  ],{rules,turn:attempt=>({text:attempt.round===1?slow:measured})});
  await f.run();
  assert.deepEqual(f.attempts.map(item=>item.attempt.roleId),[workerId,backupId]);
  assert.equal(f.flow.status,'complete');
});

test('a repeated verification with a different excerpt does not reset the low-gain streak',async()=>{
  const task=index=>work({instruction:`Test startup change ${index}`});
  const evaluate=index=>findings(task(index),{state:'open',gain:'gap',observed:'median 2.4 seconds'});
  const f=fixture([task(1),evaluate(2),evaluate(3),evaluate(4)],{
    turn:attempt=>({text:`Trial ${attempt.round}. ${slow}`})});
  await f.run();
  assert.deepEqual(f.flow.ledger.map(entry=>entry.material),[true,false,false]);
  assert.equal(f.flow.stopReason,'plateau');
});

test('gives one new tactic a chance after low gain and stops after two low gain rounds',async()=>{
  const next=work({instruction:'Profile the slow startup operation',expected:'Identify the slow component',check:'Record the operation timings'});
  const noise={state:'open',gain:'none',observed:'median 2.4 seconds'};
  const f=fixture([work(),findings(next,noise),findings(work(),noise)],{turn:()=>({text:slow})});
  await f.run();
  assert.equal(f.flow.lowGain,2);
  assert.equal(f.flow.stopReason,'plateau');
  assert.equal(f.flow.status,'unresolved');
  assert.equal(f.attempts.length,2);
  const repeat=fixture([work(),findings(work(),noise)],{turn:()=>({text:slow})});
  await repeat.run();
  assert.equal(repeat.flow.stopReason,'plateau');
  assert.equal(repeat.attempts.length,1);
});

test('diagnostic progress resets the streak and reports budget separately from a blocker',async()=>{
  const next=work({instruction:'Profile the slow operation',expected:'Find the initialization bottleneck'});
  const last=work({instruction:'Check initialization',expected:'Find the longest loader'});
  const f=fixture([work(),findings(next,{state:'open',gain:'none',kind:'reported'}),
    findings(last,{state:'open',gain:'diagnostic',kind:'reported'})],{input:{maxRounds:2},
    turn:attempt=>({text:attempt.round===1?reported:'The trace shows initialization blocks on a discovery call.'})});
  await f.run();
  assert.deepEqual(f.flow.ledger.map(entry=>entry.material),[false,true]);
  assert.equal(f.flow.lowGain,0);
  assert.equal(f.flow.stopReason,'budget');
  const blocked=fixture([work(),findings({action:'ask',reason:'What machine should run the benchmark?',explanation:'The benchmark must run on the designated host.'},{state:'open',kind:'reported'})],
    {input:{maxRounds:1}});
  await blocked.run();
  assert.equal(blocked.flow.stopReason,'decision');
  assert.equal(blocked.flow.status,'needs_check');
  assert.match(blocked.flow.reason,/What machine/);
  assert.equal(goal.stopDecision(blocked.flow,next,false),'budget');
});

test('preserves the leader diagnostic when the provider returns a long error',async()=>{
  const f=fixture([]);
  f.deps.leader=async()=>({status:'failed',note:'HTTP 503 during benchmark planning. '+'x'.repeat(1600)});
  await f.run();
  assert.equal(f.flow.status,'needs_check');
  assert.match(f.flow.reason,/HTTP 503 during benchmark planning/);
  assert.equal(f.attempts.length,0);
});

test('a running leader can finish evaluating after the former 240-second deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(AbortSignal,'timeout',ms=>{
    const controller=new AbortController();
    setTimeout(()=>controller.abort(),ms);
    return controller.signal;
  });
  const f=fixture([work(),findings(submit)]), reply=f.deps.leader;
  const started=Promise.withResolvers(), finished=Promise.withResolvers();
  f.deps.leader=async (task,signal)=>{
    if (f.flow.phase==='evaluate') {
      started.resolve(signal);
      await finished.promise;
    }
    return reply(task);
  };
  const run=f.run(), signal=await started.promise;
  t.mock.timers.tick(241_000);
  assert.equal(signal.aborted,false);
  assert.equal(f.flow.status,'running');
  assert.equal(f.flow.phase,'evaluate');
  finished.resolve();
  await run;
  assert.equal(f.flow.status,'complete');
  assert.equal(f.attempts.length,1);
});

test('polish may schedule more work and regression prevents reuse of the previous pass',async()=>{
  const next=work({instruction:'Tune a different hotspot',expected:'Less time spent on discovery'});
  const last=work({instruction:'Recheck the benchmark',expected:'Cross-check startup conditions'});
  const f=fixture([work(),findings(next),findings(last,{state:'open',gain:'none',observed:'median 2.4 seconds',regression:['c1']}),
    chat=>findings(submit,{messageId:chat.messages[0].id,excerpt:measured})(chat)],{input:{finishPolicy:'polish'},
    turn:attempt=>({text:attempt.round===1?measured:attempt.round===2?slow:reported})});
  await f.run();
  assert.deepEqual(f.flow.ledger[1].regression,['c1']);
  assert.equal(f.flow.criteria[0].state,'unknown');
  assert.equal(f.flow.stopReason,'plateau');
  assert.equal(f.attempts.length,3);
});

test('uses saved priority tiers and only falls back after confirmed pre-submission failure',async()=>{
  const rules=[{domain:'Code',duty:'Verify',candidates:[{roleId:leaderId,tier:1,weight:100},
    {roleId:backupId,tier:3,weight:100},{roleId:workerId,tier:2,weight:1}]}];
  const f=fixture([work(),findings(submit)],{rules,turn:attempt=>attempt.roleId===workerId?
    {status:'failed',note:'Worker is unavailable',errorCode:'ROLE_UNAVAILABLE',workflowSubmitted:false}:undefined});
  await f.run();
  assert.deepEqual(f.attempts.map(item=>item.attempt.roleId),[workerId,backupId]);
  assert.equal(f.flow.round,1);
  const noWorker=fixture([work()],{rules});
  noWorker.deps.priorityRoles=()=>[roster[0]];
  await noWorker.run();
  assert.equal(noWorker.flow.status,'unavailable');
  assert.equal(noWorker.attempts.length,0);
  const noLeader=fixture([work()]);
  noLeader.deps.roles=()=>roster.slice(1);
  await noLeader.run();
  assert.equal(noLeader.flow.status,'unavailable');
  assert.equal(noLeader.calls.length,0);
  const ambiguous=fixture([work()],{rules,turn:()=>({status:'failed',note:'Connection lost',workflowSubmitted:true,stopConfirmed:false})});
  await ambiguous.run();
  assert.equal(ambiguous.flow.stopUnconfirmed,true);
  assert.match(ambiguous.flow.reason,/Connection lost/);
  assert.equal(ambiguous.attempts.length,1);
  assert.throws(()=>goal.resume(ambiguous.flow,'','retry'));
  delete ambiguous.flow.stopUnconfirmed;
  assert.throws(()=>goal.resume(ambiguous.flow,''));
  goal.resume(ambiguous.flow,'The failed connection left the working files intact.','retry');
  ambiguous.deps.turn=async attempt=> {
    const receipt={kind:'assistant',status:'complete',id:randomUUID(),roleId:attempt.roleId,text:measured,
      workflowRunId:ambiguous.flow.id,workflowAttemptId:attempt.id};
    ambiguous.chat.messages.push(receipt);return receipt;
  };
  await ambiguous.run();
  assert.equal(ambiguous.flow.round,1);
  assert.equal(ambiguous.flow.attempts.length,2);
  assert.notEqual(ambiguous.flow.attempts[0].id,ambiguous.flow.attempts[1].id);
});

test('recovery inspects uncertain work and evaluates a persisted receipt without dispatching again',async()=>{
  const f=fixture([work(),findings(submit)]);
  await f.run();
  const launched=f.saves.find(saved=>saved.phase==='work'&&saved.pending);
  const missing=structuredClone(launched);
  goal.recover({workflow:missing,messages:[{...f.chat.messages[0],workflowRunId:randomUUID()}]});
  assert.equal(missing.phase,'inspect');
  assert.equal(missing.pending,launched.pending);
  const resumed={workflow:structuredClone(launched),messages:f.chat.messages};
  goal.recover(resumed);
  assert.equal(resumed.workflow.phase,'evaluate');
  assert.equal(resumed.workflow.status,'queued');
  let count=0;
  await goal.run(resumed,{...f.deps,turn:()=>assert.fail('A completed attempt must not be rerun'),leader:async task=>{
    count++;
    return {status:'complete',text:JSON.stringify({...findings(submit)(resumed),token:task.token})};
  }});
  goal.recover(resumed);
  assert.equal(count,1);
  assert.equal(resumed.workflow.ledger.length,1);
});

test('pauses a malformed evaluation and retries the leader with the saved token and receipt',async()=>{
  const f=fixture([work(),'Malformed leader reply',findings(submit)]);
  await f.run();
  assert.equal(f.flow.status,'needs_check');
  assert.match(f.flow.reason,/没有可解析的 JSON 对象/);
  assert.equal(f.flow.phase,'evaluate');
  assert.equal(f.flow.ledger.length,0);
  goal.resume(f.flow,'');
  await f.run();
  assert.equal(f.calls[1].token,f.calls[2].token);
  assert.equal(f.attempts.length,1);
  assert.equal(f.flow.ledger.length,1);
});

test('pauses before a late leader response and stops dispatch when saving the attempt fails',async()=>{
  const f=fixture([]);
  let release;
  f.deps.leader=task=>new Promise(resolve=>{
    release=()=>resolve({status:'complete',text:JSON.stringify({...work(),token:task.token})});
    f.controller.abort();
  });
  await f.run();
  release();
  assert.equal(f.flow.status,'paused');
  assert.equal(f.flow.round,0);
  const failed=fixture([work()]);
  failed.deps.save=()=>{if (failed.flow.pending) throw new Error('Fixture disk write failed');};
  await assert.rejects(failed.run(),/disk write failed/);
  assert.equal(failed.attempts.length,0);
});

test('retries publication with the same decision without evaluating or dispatching again',async()=>{
  const f=fixture([work(),findings(submit)]);
  f.deps.save=()=>{if (f.flow.phase==='handoff') throw new Error('Fixture result publication failed');};
  await assert.rejects(f.run(),/result publication failed/);
  assert.equal(f.flow.phase,'handoff');
  f.flow.status='needs_check';
  goal.resume(f.flow,'');
  f.deps.save=()=>{};
  await f.run();
  assert.equal(f.flow.status,'complete');
  assert.equal(f.flow.stopReason,'requirements');
  assert.equal(f.calls.length,2);
  assert.equal(f.attempts.length,1);
});

test('manual handoff treats previous passes as pending verification after unchecked work',async()=>{
  const f=fixture([work(),findings(work({instruction:'Test a separate polish improvement'})),'Malformed leader reply'],
    {input:{finishPolicy:'polish'}});
  await f.run();
  assert.equal(f.flow.criteria[0].state,'met');
  assert.equal(f.flow.phase,'evaluate');
  goal.handoff(f.flow,'user');
  assert.equal(f.flow.stopReason,'user');
  assert.equal(f.flow.status,'unresolved');
  assert.equal(f.flow.criteria[0].state,'unknown');
  assert.equal(f.flow.criteria[0].evidence.length,1);
});
