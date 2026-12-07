const assert = require('node:assert/strict');
const test = require('node:test');
const graph = require('../workbench/graph-workflow.cjs');

const role = {id:'local-role',locationId:'local'};
const node = (id, title, limit, exits) => ({
  id,title,limit,exits:exits.map(([label,to])=>({label,to})),instruction:'Verify the result',roleId:role.id,
});
const template = {
  title:'Repair and verify',entry:'n1',
  nodes:[
    node('n1','Plan',1,[['Plan ready','n2']]),
    node('n2','Repair',3,[['Repair ready','n3']]),
    node('n3','Review',3,[['Pass','n4'],['Defect','n2']]),
    {...node('n4','Test',3,[['Pass','complete'],['Defect','n2'],['Device offline','n4']]),localOnly:true},
  ],
};
const receipt = (exit, text = 'Observed evidence') => ({status:'complete',text:text+'\nWORKFLOW: EXIT '+exit});
const fixture = (draft=template) => ({workflow:graph.configure({...draft,goal:'Fix the demo'},[role]),messages:[]});
const run = (chat,turn) => graph.run(chat,{signal:new AbortController().signal,save(){},turn});

test('Batch checkpoints preserve a 4541-byte receipt, its artifact and distinct observations',async()=>{
  const batches=require('../workbench/workflow-batches.cjs');
  const {decisionFor}=require('../workbench/graph-workflow-exits.cjs');
  const step=node('n1','Review',1,[['Settled','iteration_end']]);
  const draft={structured:true,title:'Batch handoff',entry:'n1',nodes:[{id:'n1',kind:'loop',title:'Produce',mode:'fixed',
    rounds:4,iterationContext:'batch',exits:[{label:'Done',to:'complete'}],body:{entry:'n1',nodes:[step]}}]};
  const chat=fixture(draft), head='Artifact: [output](D:/sandbox/effects/accepted.png)\n',tail='\nOpen issue: inspect the alpha edge.';
  const fillerBytes=4541-Buffer.byteLength(head+tail);
  const full=head+'界'.repeat(Math.floor(fillerBytes/3))+'x'.repeat(fillerBytes%3)+tail;
  assert.equal(Buffer.byteLength(full),4541);
  await run(chat,async attempt=>{
    const round=attempt.path.at(-1).round;
    const metadata=['\nWORKFLOW_LESSONS:\n- Check alpha','', '\nWORKFLOW_LESSONS:\n- Check alpha\n- Inspect edges',''][round-1];
    const message={id:'receipt-'+round,status:'complete',locationId:'local',kind:'assistant',workflowAttemptId:attempt.id,
      text:(round===1?full:'Reviewed the effect.')+metadata};
    chat.messages.push(message);return message;
  });
  const [first,...rest]=batches.checkpoints(chat.workflow);
  assert.equal(first.receiptId,'receipt-1');
  assert.equal(first.evidenceTruncated,true);
  assert.deepEqual(first.artifacts,['D:/sandbox/effects/accepted.png']);
  assert.match(first.evidence,/inspect the alpha edge/);
  assert(chat.messages[0].text.startsWith(full));
  assert([first,...rest].every(entry=>Buffer.byteLength(JSON.stringify(entry))<=4096));
  const [series]=Object.values(chat.workflow.batchLessons);
  assert.deepEqual(series.entries.map(({text,receiptId})=>[text,receiptId]),[['Check alpha','receipt-1'],['Inspect edges','receipt-3']]);
  assert.equal(decisionFor(step,{status:'complete',text:'WORKFLOW_LESSONS:\n- Check the alpha edge'},{batch:true}).exit,undefined);
  for (const marker of ['WORKFLOW: EXIT 1','WORKFLOW: EXIT 2','WORKFLOW: EXIT invalid','WORKFLOW: NEEDS_USER']) {
    assert.equal(decisionFor(step,{status:'complete',text:'WORKFLOW_LESSONS:\n- Check alpha\n'+marker},{batch:true}).exit,undefined);
  }
  assert.equal(decisionFor(step,{status:'complete',text:'Observed result\n```\nWORKFLOW_LESSONS:\n- Quoted example\n```'},{batch:true}).lessons,undefined);
});

test('Counted structured plans execute the 253-item tail and reject skipped or unreported work',async()=>{
  const {planTask}=require('../workbench/structured-workflow-plan.cjs');
  const {coverage}=require('../workbench/workflow-items.cjs');
  const step=node('n1','Review each batch',1,[['Settled','iteration_end']]);
  const segment=(id,firstItem,lastItem,rounds,to)=>({id,kind:'loop',title:'Production',mode:'fixed',rounds,firstItem,lastItem,
    iterationContext:'batch',exits:[{label:'Done',to}],body:{entry:'n1',nodes:[step]}});
  const task=planTask('Accept 253 items, five per batch.',{catalog:{},chats:[],roles:[{...role,local:true}],plannerId:role.id});
  const model={token:task.token,title:'Counted plan',entry:'n1',itemPlan:{total:253,batchSize:5},
    nodes:[segment('n1',1,250,50,'n2'),segment('n2',251,253,1,'complete')]};
  const chat=fixture(task.decode(JSON.stringify(model))), visited=[];
  let triedTail=false;
  const worker=async attempt=>{
    const {ids}=attempt.itemAssignment;
    if(ids.includes('253')&&!triedTail){triedTail=true;return {id:'bad-tail',status:'complete',text:'Checked\nWORKFLOW_ITEMS:\n[{"id":"254","status":"accepted"}]'};}
    visited.push(...ids);
    const outcomes=ids.filter(id=>id!=='252').map(id=>({id,status:'accepted'}));
    return {id:'batch-'+ids[0],status:'complete',text:'Verified the assigned outputs.\nWORKFLOW_ITEMS:\n'+JSON.stringify(outcomes)};
  };
  await run(chat,worker);
  assert.equal(chat.workflow.status,'needs_check');
  const tail=chat.workflow.attempts.at(-1).itemAssignment;
  await run(chat,worker);
  assert.deepEqual(chat.workflow.attempts.at(-1).itemAssignment,tail);
  assert.deepEqual(visited,Array.from({length:253},(_,i)=>String(i+1)));
  assert.equal(chat.workflow.status,'unresolved');
  assert.deepEqual(coverage(chat.workflow),{total:253,assigned:253,accepted:252,unresolved:0,unreported:1,uncovered:['252']});
  const uncovered=structuredClone(model);uncovered.nodes[1].lastItem=252;
  assert.throws(()=>task.decode(JSON.stringify(uncovered)));

  const counted=structuredClone(model);
  counted.itemPlan={total:100,batchSize:5,manifest:'effects.json',ids:Array.from({length:100},(_,i)=>`fx${i+1}`)};
  counted.nodes=[segment('n1',1,100,20,'complete')];
  const effects=fixture(task.decode(JSON.stringify(counted))), assigned=[];
  await run(effects,async attempt=>{
    const {ids}=attempt.itemAssignment;
    assigned.push(...ids);
    return {id:'batch-'+ids[0],status:'complete',text:'Verified the assigned effects.\nWORKFLOW_ITEMS:\n'+
      JSON.stringify(ids.map(id=>({id,status:'accepted'})))};
  });
  assert.equal(effects.workflow.status,'complete');
  assert.deepEqual(assigned,counted.itemPlan.ids);
  assert.deepEqual(coverage(effects.workflow),{total:100,assigned:100,accepted:100,unresolved:0,unreported:0,uncovered:[]});

  const coupled=fixture(task.decode(JSON.stringify({token:task.token,title:'Coordinate four modules',entry:'n1',nodes:[
    {...node('n1','Update the four modules together',1,[['All changes ready','n2']]),instruction:'Use one shared migration across all four modules.'},
    node('n2','Verify the whole migration',1,[['Verified','complete']]),
  ]})));
  await run(coupled,async attempt=>{
    assert.equal(attempt.itemAssignment,undefined);
    return {status:'complete',text:'Checked the shared change across four modules.'};
  });
  assert.equal(coupled.workflow.status,'complete');

  const unknown=structuredClone(counted);
  delete unknown.itemPlan;
  delete unknown.nodes[0].firstItem;
  delete unknown.nodes[0].lastItem;
  unknown.nodes[0].batchBrief='Read effects.json until the manifest reports no remaining entries.';
  unknown.nodes[0].exits[0].to='unresolved';
  const exhausted=fixture(task.decode(JSON.stringify(unknown)));
  await run(exhausted,async attempt=>{
    assert.equal(attempt.itemAssignment,undefined);
    return {status:'complete',text:'Reviewed available effects. The manifest still lists pending work.'};
  });
  assert.equal(exhausted.workflow.status,'unresolved');
  assert.equal(coverage(exhausted.workflow),undefined);

  const oversized=structuredClone(model);
  oversized.nodes[0].body.nodes=[{id:'n1',kind:'loop',title:'Costly repair',mode:'fixed',rounds:50,
    exits:[{label:'Done',to:'iteration_end'}],body:{entry:'n1',nodes:[step]}}];
  assert.throws(()=>task.decode(JSON.stringify(oversized)),/2000.*1.*253/);
});

test('Only closing the counted production segment accepts its assigned items',async()=>{
  const loop=(id,title,body,to)=>({id,kind:'loop',title,mode:'fixed',iterationContext:'batch',rounds:1,
    exits:[{label:'Finish',to}],body:{entry:'n1',nodes:body}});
  const check=node('n1','Internal check',1,[['Checked','iteration_end']]);
  const review=node('n2','Delivery review',1,[['Finished','iteration_end']]);
  const accepted='Items checked.\nWORKFLOW_ITEMS:\n'+JSON.stringify(['1','2','3'].map(id=>({id,status:'accepted'})));
  for (const simultaneous of [false,true]) {
    const internal=loop('n1','Internal batch',[check],simultaneous?'iteration_end':'n2');
    const outer=loop('n1','Production',simultaneous?[internal]:[internal,review],'complete');
    Object.assign(outer,{firstItem:1,lastItem:3});
    const chat=fixture({structured:true,title:'Review ownership',entry:'n1',nodes:[outer],itemPlan:{total:3,batchSize:5}});
    await run(chat,async(attempt,prompt)=>{
      const internalStep=attempt.path.at(-1).title===check.title;
      assert.equal(prompt.includes('add the standalone line WORKFLOW_ITEMS:'),simultaneous||!internalStep);
      return {status:'complete',id:attempt.id,text:internalStep?accepted:'No final item checks were reported.'};
    });
    assert.equal(chat.workflow.status,simultaneous?'complete':'unresolved');
    assert.equal(Object.keys(chat.workflow.itemOutcomes||{}).length,simultaneous?3:0);
  }
});

test('Steps around a batch receive the pinned brief and publish the final conclusion',async()=>{
  const groups=require('../workbench/group-workflows.cjs');
  const {current}=require('../workbench/structured-workflow.cjs');
  const {prepare}=require('../workbench/chat-context.cjs');
  const {buildPrompt}=require('../workbench/agents.cjs');
  const chat=fixture({structured:true,title:'Delivery',entry:'n1',nodes:[
    node('n1','Prepare',1,[['Ready','n2']]),
    {id:'n2',kind:'loop',title:'Produce',mode:'fixed',iterationContext:'batch',rounds:1,
      exits:[{label:'Finished',to:'n3'}],body:{entry:'n1',nodes:[node('n1','Build',1,[['Done','iteration_end']])]}},
    node('n3','Conclude',1,[['Published','complete']])]});
  const flow=chat.workflow;
  Object.assign(flow,{id:'summary',groupDelivery:'summary',handoffNote:'Pinned acceptance rule',
    baseSnapshot:{messages:Array.from({length:20},(_,i)=>({id:'s'+i,kind:'user',status:'accepted',text:'Entry-'+i+' '+'x'.repeat(1300)}))}});
  await run(chat,async(attempt,prompt)=>{
    const common={workflowRunId:flow.id,workflowAttemptId:attempt.id};
    chat.messages.push({...common,id:'input-'+attempt.id,kind:'user',workflowInstruction:true,status:'accepted',text:prompt});
    const context=groups.batchContext(chat,flow,attempt,current(flow));
    const view={...chat,...context,workflowContextRunId:flow.id};
    const transfer=prepare(role,{name:'Fixture',directories:[]},view,false,buildPrompt);
    assert.match(transfer.prompt,/Pinned acceptance rule/);
    assert.doesNotMatch(transfer.prompt,/Entry-0 /);
    assert.match(transfer.history.read({search:'Entry-0 '}).text,/Entry-0 /);
    const result={...common,id:'reply-'+attempt.id,kind:'assistant',status:'complete',
      text:attempt.path.at(-1).title==='Conclude'?'Final recommendation Z':'Draft result'};
    chat.messages.push(result);
    return result;
  });
  groups.publish({message(_id,message){chat.messages.push(message);}},chat,flow);
  const report=chat.messages.at(-1).text;
  assert.match(report,/Final recommendation Z/);
  assert(report.indexOf('Final recommendation Z')<report.indexOf('Draft result'));
});

test('Summary delivery persists one public record while a permitted lookup retrieves receipt 37',t=>{
  const groups=require('../workbench/group-workflows.cjs');
  const {historyFor,privateRuns,publicMessage}=require('../workbench/conversations.cjs');
  const {prepare}=require('../workbench/chat-context.cjs');
  const {Store}=require('../workbench/store.cjs');
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-delivery-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const store=new Store(directory,directory);
  const member=store.state.roles[0];
  const flow={id:'summary-run',title:'Delivery fixture',status:'complete',groupDelivery:'summary',goal:'Review items',attempts:[]};
  const chat=store.createChat({projectId:store.state.projects[0].id,roleIds:[member.id]});
  chat.workflowRuns=[flow];
  const at=Date.now();
  chat.messages=Array.from({length:100},(_,index)=>({id:'receipt-'+(index+1),at:at+index,kind:'assistant',roleId:member.id,
    workflowRunId:flow.id,status:'complete',text:'PRIVATE_RECEIPT_'+(index+1),tokenUsage:{inputTokens:10,outputTokens:1}}));
  chat.messages.push({id:'private-guidance',at:at+101,kind:'user',workflowRunId:flow.id,status:'accepted',text:'PRIVATE_CORRECTION'});
  assert.throws(()=>groups.publish({message(){throw new Error('Fixture write failed');}},chat,flow),/Fixture write failed/);
  assert.equal(flow.publishedAt,undefined);
  assert.equal(groups.publish(store,chat,flow),true);
  assert.equal(groups.publish(store,chat,flow),false);
  const result=chat.messages.at(-1).id;
  const reopened=new Store(directory,directory), saved=reopened.get('chats',chat.id);
  assert.equal(saved.messages.length,102);
  assert.deepEqual(historyFor(saved,member).map(message=>message.id),[result]);
  assert.deepEqual(saved.messages.filter(message=>publicMessage(message,privateRuns(saved))).map(message=>message.id),[result]);
  assert.deepEqual(reopened.messagePage(chat.id,{around:'receipt-37'}).messages.map(message=>message.id),[result]);
  assert.equal(reopened.searchMessages(chat.id,'PRIVATE_RECEIPT_37').total,0);
  assert.deepEqual(groups.freeze(saved,Date.now()).messages.map(message=>message.id),[result]);
  const input=prepare(member,{},saved,false,(_role,_project,view)=>JSON.stringify(historyFor(view,member)));
  assert.doesNotMatch(input.prompt,/PRIVATE_RECEIPT_|PRIVATE_CORRECTION/);
  assert.match(input.history.read({search:'receipt-37'}).text,/PRIVATE_RECEIPT_37/);
  const usage=require('../workbench/role-usage.cjs').roleUsageStats(reopened.state,{range:'week',roleId:member.id});
  assert.deepEqual([usage.total.recorded,usage.total.inputTokens,usage.total.outputTokens],[100,1000,100]);
});

test('Twenty observation-heavy batches keep provenance under the serialized budget',t=>{
  const batches=require('../workbench/workflow-batches.cjs');
  const flow={attempts:[]};
  const sizes=[];
  for(let round=1;round<=20;round++) {
    const scope={key:'production@'+round,parent:'',series:'production',round};
    const attempt={id:'attempt-'+round,receiptId:'receipt-'+round,evidence:'Evidence from the current batch'};
    const lessons=Array.from({length:7},(_,index)=>`Observation ${round}.${index} `+'x'.repeat(200));
    batches.checkpoint(flow,scope,'next_iteration',{label:'Done'},attempt,lessons);
    const snapshot=flow.batchLessons.production;
    const size=Buffer.byteLength(JSON.stringify(snapshot));
    sizes.push(size);
    assert(size<=4096);
    assert(snapshot.entries.length<=25);
    assert(snapshot.entries.every(item=>item.checkpoint&&item.receiptId));
  }
  const before=JSON.stringify(flow.batchLessons);
  batches.checkpoint(flow,{key:'production@1',series:'production',round:1},'next_iteration',{label:'Done'},
    {id:'attempt-1',receiptId:'receipt-1'},['Do not resurrect an evicted observation']);
  assert.equal(JSON.stringify(flow.batchLessons),before);
  t.diagnostic('Serialized observations, batch 2='+sizes[1]+', batch 20='+sizes[19]+', max='+Math.max(...sizes)+' UTF-8 bytes');
});

test('Twenty batches keep fresh prompts bounded and expose old receipts only on demand',async t=>{
  const {prepare}=require('../workbench/chat-context.cjs');
  const {buildPrompt}=require('../workbench/agents.cjs');
  const {createTools}=require('../workbench/mcp-tools.cjs');
  const groups=require('../workbench/group-workflows.cjs');
  const batches=require('../workbench/workflow-batches.cjs');
  const structured=require('../workbench/structured-workflow.cjs');
  const {historyFor}=require('../workbench/conversations.cjs');
  const worker={...role,engine:'codex',name:'Fixture worker'};
  const project={name:'Fixture project',directories:[]};
  const items=Array.from({length:5},(_,index)=>node('n'+(index+1),'Item '+(index+1),1,
    [['Item settled',index===4?'iteration_end':'n'+(index+2)]]));
  const flow = graph.configure({structured:true,title:'Batch fixture',goal:'Create and review five effects in each batch.',
    entry:'n1',nodes:[{kind:'loop',id:'n1',title:'Production',mode:'fixed',rounds:20,iterationContext:'batch',
      batchBrief:'Use style-guide-v1 and the item manifest.',body:{entry:'n1',nodes:items},exits:[{label:'All batches processed',to:'complete'}]}]},[worker]);
  const chat={id:'fixture-chat',workflow:flow,workflowRuns:[flow],messages:[],relayReplies:true};
  Object.assign(flow,{id:'fixture-run',baseSnapshot:{messages:[{id:'start',kind:'user',text:'Keep particles under the budget.'}]},
    sourceSnapshots:{inactive:{messages:[{id:'inactive',kind:'user',text:'INACTIVE_SOURCE_PRIVATE'}]}}});
  const starts=[];
  await run(chat,async(attempt,prompt)=>{
    const round=attempt.path.at(-1).round;
    const index=Number(attempt.path.at(-1).id.slice(1));
    const common={workflowRunId:flow.id,workflowAttemptId:attempt.id,workflowBatchKeys:attempt.batchKeys,status:'complete'};
    chat.messages.push({...common,id:'instruction-'+attempt.id,kind:'user',text:prompt,workflowInstruction:true});
    if (index===1) {
      const context=groups.batchContext(chat,flow,attempt,structured.current(flow));
      const base={...chat,...context,workflowContextRunId:flow.id,ignoreModeratorMemory:true};
      starts.push(prepare(worker,project,base,false,buildPrompt));
      if (round===20) {
        const unavailable=prepare(worker,project,{...base,historyToolAvailable:false},false,buildPrompt);
        assert.match(unavailable.prompt,/archive access is unavailable/);
        assert.doesNotMatch(unavailable.prompt,/chat_history_read|RAW_BATCH_01/);
      }
    }
    const text=index===5?'Current artifacts verified at effects/v1.':
      'RAW_BATCH_'+String(round).padStart(2,'0')+'_'+index+' '+ 'x'.repeat(1000);
    const reply={...common,id:'receipt-'+round+'-'+index,kind:'assistant',roleId:worker.id,roleName:worker.name,text};
    chat.messages.push(reply);
    return reply;
  });
  assert.equal(flow.status,'complete');
  assert.equal(flow.attempts.length,100);
  assert.equal(batches.checkpoints(flow).length,20);
  assert.equal(batches.checkpoints(flow).at(-1).transition,'completed_iterations');
  assert.equal(new Set(flow.attempts.map(batches.activeKey)).size,20);
  const second=starts[1], twentieth=starts[19];
  assert.match(twentieth.prompt,/Current workflow path: Production \/ Item 1 \(iteration 20\)/);
  assert.match(twentieth.prompt,/Current artifacts verified/);
  assert.doesNotMatch(twentieth.prompt,/RAW_BATCH_01|RAW_BATCH_19|INACTIVE_SOURCE_PRIVATE/);
  const prefix=second.prompt.slice(0,second.prompt.indexOf(' (iteration 2)'));
  assert(twentieth.prompt.startsWith(prefix));
  assert(Math.abs(Buffer.byteLength(twentieth.prompt)-Buffer.byteLength(second.prompt))<1024);

  const bridge=await createTools(project,{state:{locations:[]}}, {}, {history:twentieth.history});
  t.after(()=>bridge.close());
  const page=await new Promise((resolve,reject)=>{
    const request=require('node:http').request(bridge.url,{method:'POST',headers:{Authorization:'Bearer '+bridge.token,
      'Content-Type':'application/json'}},response=>{
      let body='';
      response.setEncoding('utf8');
      response.on('data',chunk=>{body+=chunk;});
      response.on('end',()=>{try{resolve(JSON.parse(JSON.parse(body).result.content[0].text));}catch(error){reject(error);}});
      response.on('error',reject);
    });
    request.on('error',reject);
    request.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'chat_history_read',arguments:{search:'receipt-1-1'}}}));
  });
  assert.match(page.text,/RAW_BATCH_01_1/);
  assert.equal(twentieth.history.read({search:'INACTIVE_SOURCE_PRIVATE'}).found,false);
  groups.publish({message(_id,message){chat.messages.push({...message,id:'public-result'});}},chat,flow);
  const publicMessages=historyFor(chat,worker);
  assert.deepEqual(publicMessages.map(message=>message.id),['public-result']);
  const ordinary=prepare(worker,project,chat,false,buildPrompt);
  assert.doesNotMatch(ordinary.prompt,/RAW_BATCH_01/);
  assert.match(ordinary.history.read({search:'receipt-1-1'}).text,/RAW_BATCH_01_1/);
  assert.equal(ordinary.history.read({search:'WORKFLOW: BLOCKED'}).found,false);
  t.diagnostic('UTF-8 bytes: batch 2='+Buffer.byteLength(second.prompt)+', batch 20='+
    Buffer.byteLength(twentieth.prompt)+', batch 20 archive='+page.totalBytes);
});

test('Nested batch keys and checkpoints survive recovery on both sides of a settlement',async()=>{
  const batches=require('../workbench/workflow-batches.cjs');
  const loop=(title,body,to)=>({id:'n1',kind:'loop',title,mode:'fixed',rounds:2,iterationContext:'batch',
    exits:[{label:'Finished '+title,to}],body:{entry:'n1',nodes:[body]}});
  const template={structured:true,title:'Nested batches',goal:'Verify recovery',entry:'n1',
    nodes:[loop('Outer',loop('Inner',node('n1','Verify',1,[['Checked','iteration_end']]),'iteration_end'),'complete')]};
  const chat={...fixture(template),id:'standalone-fixture'};
  const signal=new AbortController();
  let pending;
  await graph.run(chat,{signal:signal.signal,save(){
    if(chat.workflow.pending) pending=structuredClone(chat);
  },turn(attempt){
    const message={id:'recovered-receipt',kind:'assistant',status:'complete',text:'Verified output.',
      workflowAttemptId:attempt.id,locationId:role.locationId};
    chat.messages.push(message);
    signal.abort();
    return message;
  }});
  assert.equal(chat.workflow.status,'paused');
  pending.messages.push(chat.messages[0]);
  graph.recover(pending);
  assert.deepEqual(pending.workflow.frames,chat.workflow.frames);
  assert.deepEqual(pending.workflow.batchCheckpoints,chat.workflow.batchCheckpoints);
  assert.equal(pending.workflow.batchCheckpoints[chat.workflow.attempts[0].batchKeys.at(-1)].receiptId,'recovered-receipt');
  assert.equal(pending.workflow.attempts.length,1);
  const after=structuredClone(chat);
  graph.recover(after);
  assert.deepEqual(after,chat);
  for (const resumed of [pending,after]) {
    await run(resumed,attempt=>({id:'receipt-'+attempt.batchKeys.at(-1),status:'complete',text:'Verified output.'}));
    assert.equal(resumed.workflow.status,'complete');
    assert.equal(resumed.workflow.attempts.length,4);
    assert.equal(batches.checkpoints(resumed.workflow).length,6);
    assert.equal(new Set(resumed.workflow.attempts.map(batches.activeKey)).size,4);
  }
  assert.deepEqual(pending.workflow.attempts.map(batches.activeKey),after.workflow.attempts.map(batches.activeKey));

  const invalid=structuredClone(template);
  delete invalid.nodes[0].iterationContext;
  delete invalid.nodes[0].body.nodes[0].iterationContext;
  invalid.nodes[0].body.nodes[0].body.nodes[0].inputContext='handoff';
  assert.throws(()=>graph.validate(invalid));
});

test('Graph follows review and test feedback without rerunning planning',async()=>{
  const chat=fixture();
  const results=[1,1,2,1,1,2,1,1,3,1];
  let saved;
  await run(chat,async (attempt,prompt)=>{
    const result=receipt(results.shift(), 'Evidence for attempt '+chat.workflow.attempts.length);
    const previous=chat.workflow.attempts.at(-2);
    if (previous) assert.ok(prompt.includes(previous.evidence));
    chat.messages.push({kind:'assistant',workflowAttemptId:attempt.id,...result});
    if (chat.workflow.attempts.length===6) saved=structuredClone(chat);
    return result;
  });
  assert.equal(chat.workflow.status,'complete');
  assert.deepEqual(chat.workflow.attempts.map(a=>a.nodeIndex),[0,1,2,1,2,3,1,2,3,3]);
  assert.deepEqual(chat.workflow.visits,{n1:1,n2:3,n3:3,n4:3});
  graph.recover(saved);
  graph.recover(saved);
  assert.equal(saved.workflow.visits.n4,1);
  assert.equal(saved.workflow.nodeIndex,1);
  let prompt;
  await run(saved,async (attempt,input)=>{
    prompt=input;return {status:'complete',text:'Device access required\nWORKFLOW: BLOCKED'};
  });
  assert.match(prompt,/Evidence for attempt 6/);
  assert.equal(saved.workflow.status,'needs_check');
  assert.equal(saved.workflow.visits.n2,2);
});

test('An exhausted repair node records why the workflow stopped',async()=>{
  const chat=fixture();
  await run(chat,async ({nodeIndex})=>receipt(nodeIndex===2?2:1));
  assert.equal(chat.workflow.status,'round_limit');
  assert.equal(chat.workflow.visits.n2,3);
  assert.equal(chat.workflow.attempts.at(-1).target,'n2');
  assert.equal(chat.workflow.attempts.at(-1).outcome,'Defect');
});

test('Validation rejects broken targets and remote roles on local-only nodes',()=>{
  const broken=structuredClone(template);
  broken.nodes[1].exits[0].to='n99';
  assert.throws(()=>graph.validate(broken));
  const unreachable=structuredClone(template);
  unreachable.nodes[2].exits[0].to='complete';
  assert.throws(()=>graph.validate(unreachable));
  assert.throws(()=>graph.configure({...template,goal:'Test'},[{...role,locationId:'remote'}]));
});

const backup = {id:'backup-role',locationId:'local'};
const another = {id:'another-role',locationId:'local'};
const unavailable = {status:'failed',errorCode:'CODEX_CAPACITY',note:'At capacity',stopConfirmed:true};

test('Graph preserves the ordered backup list and retries within the same visit after recovery',async()=>{
  const draft = {title:'One step',entry:'n1',nodes:[{
    ...node('n1','Check',1,[['Pass','complete']]), localOnly:true, backupRoleIds:[backup.id,another.id],
  }]};
  const flow = graph.configure({...draft,goal:'Verify'},[{...role,enabled:false},backup,another]);
  assert.deepEqual(graph.roleIds(flow),[role.id,backup.id,another.id]);
  assert.deepEqual(flow.nodes[0].backupRoleIds,[backup.id,another.id]);
  assert.throws(()=>graph.validate({...draft,nodes:[{...draft.nodes[0],backupRoleIds:[role.id]}]}));
  const chat={workflow:flow,messages:[]};
  let saved;
  await run(chat,async (attempt,prompt)=>{
    const result=attempt.roleId===another.id?receipt(1):unavailable;
    chat.messages.push({kind:'assistant',workflowAttemptId:attempt.id,...result});
    if (attempt.roleId===role.id) saved=structuredClone(chat);
    else assert.match(prompt,/taking over the current workflow step/);
    return result;
  });
  assert.equal(flow.status,'complete');
  assert.deepEqual(flow.attempts.map(item=>item.roleId),[role.id,backup.id,another.id]);
  assert.deepEqual(flow.visits,{n1:1});
  graph.recover(saved);
  await run(saved,async attempt=>{assert.equal(attempt.roleId,backup.id);return receipt(1);});
  assert.equal(saved.workflow.status,'complete');
  assert.deepEqual(saved.workflow.visits,{n1:1});

  const exhausted={workflow:graph.configure({...draft,goal:'Verify'},[role,backup,another]),messages:[]};
  await run(exhausted,async()=>unavailable);
  assert.equal(exhausted.workflow.status,'unavailable');
  assert.equal(exhausted.workflow.nodeCandidateIndex,undefined);
  assert.equal(exhausted.workflow.attempts.length,3);
});

test('A loop starts each iteration with the primary and hands off after an unconfirmed runtime failure',async()=>{
  const body={...node('n1','Check',1,[['Finished','iteration_end']]),kind:'role',backupRoleIds:[backup.id]};
  const loop={id:'n1',kind:'loop',title:'Review loop',rounds:2,mode:'fixed',exits:[{label:'Done',to:'complete'}],
    body:{entry:'n1',nodes:[body]}};
  const prepare=()=>({workflow:graph.configure({title:'Loop',goal:'Verify',structured:true,entry:'n1',nodes:[loop]},[role,backup]),messages:[]});
  const chat=prepare();
  await run(chat,async attempt=>attempt.roleId===role.id?{...unavailable,stopConfirmed:false}:receipt(1));
  assert.equal(chat.workflow.status,'complete');
  assert.deepEqual(chat.workflow.attempts.map(a=>[a.roleId,a.path.at(-1).round]),
    [[role.id,1],[backup.id,1],[role.id,2],[backup.id,2]]);

  const blocked=prepare(), controller=new AbortController();
  await graph.run(blocked,{signal:controller.signal,save(){},turn:async()=>{
    controller.abort();
    return {status:'cancelled',stopConfirmed:false};
  }});
  assert.equal(blocked.workflow.status,'needs_check');
  assert.equal(blocked.workflow.stopUnconfirmed,true);
  assert.equal(blocked.workflow.attempts.length,1);
});

test('AI graph planning validates the same connections, source IDs and role constraints as the canvas',()=>{
  const {planTask}=require('../workbench/structured-workflow-plan.cjs');
  const task=planTask('Read the source, then review twice',{catalog:{},plannerId:role.id,
    roles:[{id:role.id,local:true},{id:backup.id,local:false}],chats:[{id:'source',name:'Source'}]});
  const draft={token:task.token,title:'Review',entry:'n1',nodes:[
    {id:'n1',kind:'context',title:'Source',sourceChatId:'source',exits:[{label:'Loaded',to:'n2'}]},
    {id:'n2',kind:'loop',mode:'fixed',rounds:2,title:'Review',iterationContext:'batch',batchBrief:'Follow spec v1.',
      exits:[{label:'Finished',to:'complete'}],body:{entry:'n1',nodes:[
      {...node('n1','Review',1,[['Done','iteration_end']]),localOnly:true,inputContext:'handoff'},
    ]}},
  ]};
  const decode=()=>task.decode(JSON.stringify(draft));
  const graphDraft=decode();
  assert.equal(graphDraft.structured,true);
  assert.equal(graphDraft.moderatorRoleId,role.id);
  assert.equal(graphDraft.nodes[1].batchBrief,'Follow spec v1.');
  assert.equal(graphDraft.nodes[1].body.nodes[0].inputContext,'handoff');
  assert.ok(graphDraft.nodes[1].x>graphDraft.nodes[0].x);
  draft.nodes[0].sourceChatId='missing';
  assert.throws(decode);
  draft.nodes[0].sourceChatId='source';
  draft.nodes[1].body.nodes[0].backupRoleIds=[backup.id];
  assert.throws(decode);
  draft.nodes[1].body.nodes[0].backupRoleIds=[];
  draft.nodes[1].body.nodes[0].exits[0].to='n2';
  assert.throws(decode);
});

test('An automatic graph node preserves its resolved backup order across a restart',async()=>{
  const draft={title:'Review',structured:true,entry:'n1',nodes:[
    {...node('n1','Review',1,[['Done','complete']]),roleMode:'auto',domain:'Code',duty:'Review',backupRoleIds:[backup.id,another.id]},
  ]};
  const chat=fixture(draft);
  let saved;
  const runWithSelection=(chat,options)=>graph.run(chat,{signal:new AbortController().signal,save(){},...options});
  await runWithSelection(chat,{
    roles:()=>[role,backup,another],
    route:async task=>task.select(JSON.stringify({token:task.token,roleId:role.id,reason:'Eligible reviewer'})),
    async turn(attempt,prompt) {
      if (attempt.roleId===role.id) {
        chat.messages.push({kind:'assistant',workflowAttemptId:attempt.id,...unavailable});
        saved=structuredClone(chat);
      } else assert.match(prompt,/taking over the current workflow step/);
      return attempt.roleId===another.id?receipt(1):unavailable;
    },
  });
  assert.deepEqual(chat.workflow.attempts.map(item=>item.roleId),[role.id,backup.id,another.id]);
  assert.equal(chat.workflow.status,'complete');
  graph.recover(saved);
  await runWithSelection(saved,{
    route:()=>assert.fail('The recovered node must keep its existing role selection'),
    turn:async attempt=>{
      assert.equal(attempt.roleId,backup.id);
      return receipt(1);
    },
  });
  assert.equal(saved.workflow.status,'complete');
  assert.equal(saved.workflow.nodeSelection,undefined);
});

test('Single-exit nodes hand off reports without a routing marker and reuse prior reports on resume',async()=>{
  for (const structured of [false,true]) {
    const draft={title:'Handoff',entry:'n1',structured,nodes:[
      node('n1','Implement',1,[['Done','n2']]),node('n2','Verify',1,[['Reviewed','complete']]),
    ]};
    const report='Implemented the change. The next role still needs to verify it.';
    const chat=fixture(draft);
    await run(chat,async (_attempt,prompt)=>{
      assert.match(prompt,/No exit marker is needed/);
      return {status:'complete',text:report};
    });
    assert.equal(chat.workflow.status,'complete');
    assert.deepEqual(chat.workflow.attempts.map(attempt=>attempt.evidence),[report,report]);

    const stopped=fixture(draft);
    stopped.workflow.status='needs_check';
    stopped.workflow.attempts=[{id:'prior-attempt',nodeIndex:0,roleId:role.id,status:'complete'}];
    stopped.messages=[{kind:'assistant',workflowAttemptId:'prior-attempt',status:'complete',text:report+'\nWORKFLOW: NEEDS_USER'}];
    assert.equal(graph.continueReportedNode(stopped),true);
    assert.equal(stopped.workflow.status,'queued');
    assert.equal(stopped.workflow.attempts[0].evidence,report);
    await run(stopped,async (_attempt,prompt)=>{
      assert.match(prompt,/Current (?:node|workflow path): Verify/);
      assert.match(prompt,/Implemented the change/);
      return {status:'complete',text:'Review evidence'};
    });
    assert.equal(stopped.workflow.status,'complete');
    assert.equal(stopped.workflow.attempts.length,2);
  }
});

test('A single exit still stops on an explicit blocker, an empty report or a failed run',async()=>{
  const draft={title:'Handoff',entry:'n1',nodes:[node('n1','Implement',1,[['Done','complete']])]};
  for (const result of [
    {status:'complete',text:'Access is required\nWORKFLOW: BLOCKED'},
    {status:'complete',text:'WORKFLOW: NEEDS_USER'},
    {status:'failed',text:'Partial implementation evidence'},
    {status:'complete',warningCode:'CLAUDE_PERMISSION_DENIED',text:'Could not edit protected file'},
  ]) {
    const chat=fixture(draft);
    await run(chat,async()=>result);
    assert.equal(chat.workflow.status,'needs_check');
    assert.equal(chat.workflow.attempts[0].outcome,undefined);
    chat.messages=[{kind:'assistant',workflowAttemptId:chat.workflow.attempts[0].id,...result}];
    assert.equal(graph.continueReportedNode(chat),false);
  }
});

test('Multiple exits are evaluated against the configured criteria and require a supported decision',async()=>{
  const draft={title:'Review',entry:'n1',nodes:[node('n1','Verify',1,[
    ['All checks pass','complete'],['A functional regression remains','unresolved'],
  ])]};
  const chat=fixture(draft);
  await run(chat,async (_attempt,prompt)=>{
    assert.match(prompt,/meaning of the user-defined exit conditions/);
    assert.match(prompt,/1\. All checks pass/);
    assert.match(prompt,/2\. A functional regression remains/);
    return receipt(2,'The restart still drops the setting');
  });
  assert.equal(chat.workflow.status,'unresolved');
  assert.equal(chat.workflow.attempts[0].outcome,'A functional regression remains');

  for (const text of ['The restart still drops the setting','Observed evidence\nWORKFLOW: EXIT 9','Observed evidence\nWORKFLOW: NEEDS_USER']) {
    const ambiguous=fixture(draft);
    await run(ambiguous,async()=>({status:'complete',text}));
    assert.equal(ambiguous.workflow.status,'needs_check');
    assert.equal(graph.continueReportedNode(ambiguous),false);
  }
});
