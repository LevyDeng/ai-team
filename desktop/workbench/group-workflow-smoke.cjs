const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {historyFor} = require('./conversations.cjs');
const {prepare} = require('./chat-context.cjs');
const {argumentsFor,buildPrompt} = require('./agents.cjs');

async function eventually(check) {
  for (let i=0;i<150;i++) {
    if (await check()) return;
    await new Promise(resolve=>setTimeout(resolve,40));
  }
  assert.fail('Group workflow condition did not become true');
}

async function run({store,services,fixture,js,window}) {
  const [role,backup,another]=fixture.roles;
  assert.equal(role.engine,'codex');
  assert.equal(role.provider,'native');
  store.saveRole({...role,nativeCompactTokens:150000});
  const a=store.createChat({name:'Source fixture',projectId:fixture.project.id,roleIds:[role.id]});
  const b=store.createChat({name:'Receiver fixture',projectId:fixture.project.id,roleIds:[role.id]});
  const c=store.createChat({name:'Second source fixture',projectId:fixture.project.id,roleIds:[role.id]});
  store.saveChatRole(a.id,role.id,{model:'',effort:'',nativeCompactTokens:100000});
  // Exercise a saved legacy zero from before zero became an inheritance marker.
  b.roleSettings[role.id].nativeCompactTokens=0;
  const invoke=(command,...args)=>js(`api[${JSON.stringify('workflow-'+command)}](...${JSON.stringify(args)})`);
  const open=chat=>js(`(async()=>{await openConversationResult(${JSON.stringify(chat)});await openTools('workflow');})()`);
  const publicText=chat=>historyFor(chat,{},true).map(message=>message.text).join('\n');
  const roleNode=(id,title,exits)=>({id,kind:'role',roleId:role.id,title,instruction:'Verify the fixture',exits,x:245,y:74});
  store.message(a.id,{kind:'user',text:'Source before launch',status:'accepted'});
  store.message(c.id,{kind:'user',text:'Second source context',status:'accepted'});
  await open({id:a.id,projectId:a.projectId});
  assert.equal(await js(`$('group-workflow-reuse').value`),'run');
  await js(`$('group-workflow-title').value='Source workflow';
    document.querySelector('[data-field="roleId"]').value=${JSON.stringify(role.id)};
    document.querySelector('[data-field="roleId"]').dispatchEvent(new Event('input'));
    document.querySelector('[data-field="instruction"]').value='Verify the source';
    document.querySelector('[data-field="instruction"]').dispatchEvent(new Event('input'));
    $('group-workflow-save').click();`);
  await eventually(()=>a.workflowDefinitions?.length===1);
  assert.equal(a.workflowRuns,undefined);
  const sourceDefinition=a.workflowDefinitions[0];
  assert.equal(sourceDefinition.roleSessionMode,'run');
  assert.equal(sourceDefinition.groupDelivery,'summary');
  await invoke('group-save',a.id,sourceDefinition.id,{...sourceDefinition,nodes:[
    {...sourceDefinition.nodes[0],exits:[{label:'Next',to:'n2'}]},
    roleNode('n3','Finish source',[{label:'Finished',to:'complete'}]),
    {id:'n2',kind:'context',title:'Read receiver',sourceChatId:b.id,x:450,y:74,exits:[{label:'Read source',to:'n3'}]},
  ]});

  const inner={id:'n1',kind:'loop',title:'Inner loop',rounds:2,mode:'until',x:245,y:74,
    exits:[{label:'Passed',to:'iteration_end'},{label:'Exhausted',to:'loop_break'}],
    body:{entry:'n1',nodes:[roleNode('n1','Check',[
      {label:'Retry',to:'iteration_end'},{label:'Pass',to:'loop_break'},
    ])]}};
  const outer={id:'n2',kind:'loop',title:'Outer loop',rounds:2,mode:'fixed',x:450,y:74,
    exits:[{label:'Finished',to:'complete'}],body:{entry:'n1',nodes:[inner]}};
  const bDefinition=await invoke('group-save',b.id,null,{title:'Receiver workflow',structured:true,entry:'n1',nodes:[
    {id:'n1',kind:'context',title:'Source context',sourceChatId:a.id,x:245,y:74,exits:[{label:'Read source',to:'n3'}]},
    outer,
    {id:'n3',kind:'context',title:'More context',sourceChatId:c.id,x:450,y:220,exits:[{label:'Read source',to:'n2'}]},
  ]});
  assert.equal(bDefinition.maxSteps,9);
  const other=await invoke('group-save',b.id,null,{title:'Second workflow',structured:true,entry:'n1',
    nodes:[roleNode('n1','Second check',[{label:'Finished',to:'complete'}])]});
  assert.equal(b.workflowDefinitions.length,2);
  await invoke('template-save',bDefinition);
  assert.equal(store.persisted().workflowTemplates[0].nodes[1].body.nodes[0].body.entry,'n1');
  await open({id:b.id,projectId:b.projectId});
  await js(`document.querySelector('#group-workflow-board .graph-loop .graph-loop-open').click();
    document.querySelector('#group-workflow-board .graph-loop .graph-loop-open').click();`);
  assert.match(await js(`document.querySelector('#group-workflow-board .graph-breadcrumb').textContent`),/Outer loop.*Inner loop/);
  await js(`document.querySelector('#group-workflow-board .graph-back').click();`);
  assert.match(await js(`document.querySelector('#group-workflow-board .graph-breadcrumb').textContent`),/Outer loop/);
  assert.doesNotMatch(await js(`document.querySelector('#group-workflow-board .graph-breadcrumb').textContent`),/Inner loop/);
  await js(`document.querySelector('#group-workflow-board .graph-back').click();`);
  assert.equal(await js(`Boolean(document.querySelector('#group-workflow-board .graph-back'))`),false);

  let releaseSource, sourceAttempts=0, firstReceiverAttempts=0, blockInitialReceiver=true;
  const sourceGate=new Promise(resolve=>{releaseSource=resolve;});
  const transfers=[];
  let planned=0;
  services.agents.run=async (id,participant,project,signal,_summary,context)=>{
    const task=context.moderatorTask;
    if (task?.kind==='workflow-plan') {
      assert.equal(id,null);
      assert.match(task.prompt,/Second source fixture/);
      assert.doesNotMatch(task.prompt,/Second source context/);
      planned++;
      const verify={...roleNode('n1','Check evidence',[{label:'Done',to:'iteration_end'}]),
        roleMode:'auto',domain:'AI canvas fixture',duty:'Review',backupRoleIds:[backup.id,another.id]};
      return {status:'complete',text:JSON.stringify({token:task.token,title:'AI canvas workflow',entry:'n1',nodes:[
        {id:'n1',kind:'context',title:'Source conversation',sourceChatId:c.id,exits:[{label:'Read source',to:'n2'}]},
        {id:'n2',kind:'loop',title:'Outer loop',rounds:1,mode:'fixed',exits:[{label:'Done',to:'complete'}],body:{entry:'n1',nodes:[
          {id:'n1',kind:'loop',title:'Inner loop',rounds:2,mode:'fixed',exits:[{label:'Done',to:'iteration_end'}],body:{entry:'n1',nodes:[verify]}},
        ]}},
      ]})};
    }
    const chat=store.get('chats',id);
    if (participant.id===role.id && [a.id,b.id].includes(id)) {
      const limit=id===a.id?100000:150000;
      assert.equal(participant.nativeCompactTokens,limit);
      assert(argumentsFor(participant).includes('model_auto_compact_token_limit='+limit));
    }
    const transfer=prepare(participant,project,{...chat,...context},false,buildPrompt);
    const message=store.message(id,{kind:'assistant',roleId:participant.id,roleName:participant.name,
      workflowRunId:context.workflowContextRunId,workflowTitle:context.workflowTitle,
      workflowPath:context.workflowPath,workflowAttemptId:context.workflowAttemptId,status:'running',text:''});
    if (id===a.id) {
      sourceAttempts++;
      if (sourceAttempts===1) Object.assign(message,{status:'complete',text:'Source still private\nWORKFLOW: EXIT 1'});
      else {
        await sourceGate;
        Object.assign(message,{status:'complete',text:'Source finalized\nWORKFLOW: EXIT 1'});
      }
    } else if (context.workflowTitle==='Fixture teams') {
      const verb=context.workflowPath[0].title;
      Object.assign(message,{status:'complete',text:verb==='验收'?'Review evidence\nVERDICT: PASS':'Implementation evidence'});
    } else if (context.workflowTitle==='Fixture generated') {
      if (participant.id===role.id) {
        Object.assign(message,{status:'failed',text:'Partial maintenance evidence',workflowSubmitted:true,
          stopConfirmed:false,errorCode:'REMOTE_CHANNEL_CLOSED',note:'Lost remote connection'});
      } else {
        assert.equal(participant.id,backup.id);
        assert.match(transfer.prompt,/Partial maintenance evidence/);
        assert.match(transfer.prompt,/still have work in progress/);
        Object.assign(message,{status:'complete',text:'Generated evidence\nWORKFLOW: DONE'});
      }
    } else if (context.workflowTitle==='AI canvas workflow') {
      assert.match(transfer.prompt,/Second source context/);
      if (participant.id!==role.id) assert.match(transfer.prompt,/taking over the current workflow step/);
      if (participant.id===another.id) {
        assert.match(transfer.prompt,/Partial AI canvas evidence/);
        Object.assign(message,{status:'complete',text:'AI canvas verified'});
      } else if (participant.id===role.id) {
        Object.assign(message,{status:'failed',errorCode:'REMOTE_CHANNEL_CLOSED',text:'Partial AI canvas evidence',
          workflowSubmitted:true,stopConfirmed:false});
      } else Object.assign(message,{status:'failed',errorCode:'CODEX_CAPACITY',stopConfirmed:true});
    } else if (context.workflowTitle==='Loop created on the canvas') {
      if (context.workflowPath.length===1) {
        Object.assign(message,{status:'complete',text:'Canvas evidence\nWORKFLOW: BLOCKED'});
      } else if (participant.id===role.id) {
        Object.assign(message,{status:'failed',errorCode:'CODEX_CAPACITY',note:'At capacity',stopConfirmed:true});
      } else {
        Object.assign(message,{status:'complete',text:'Canvas evidence'});
      }
    } else {
      transfers.push(transfer.prompt);
      firstReceiverAttempts++;
      if (firstReceiverAttempts===2&&blockInitialReceiver) {
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
        Object.assign(message,{status:'cancelled',text:'Interrupted intermediate evidence',stopConfirmed:true});
      } else {
        const exit=firstReceiverAttempts===1||firstReceiverAttempts===4?1:2;
        Object.assign(message,{status:'complete',text:'Receiver evidence '+firstReceiverAttempts+'\nWORKFLOW: EXIT '+exit});
        if (firstReceiverAttempts===1) Object.assign(message,{
          model:'fixture-model',locationId:participant.locationId,nativeSession:{mode:'resumed',id:'fixture-session'},
          thinking:'Fixture reasoning summary',activities:[{status:'complete',title:'Inspect fixture evidence'}],
          cacheUsage:{inputTokens:100,cachedInputTokens:60},
          cacheRequests:[{inputTokens:100,cachedInputTokens:60,estimatedExpiresAt:Date.UTC(2026,11,6)}],
        });
      }
    }
    services.agents.emit({chatId:id,message});
    return message;
  };
  store.state.settings.maxJobs=2;
  await invoke('group-start',a.id,a.workflowDefinitions[0].id);
  await eventually(()=>sourceAttempts===2);
  assert.doesNotMatch(publicText(a),/Source still private/);
  const runId=await invoke('group-start',b.id,bDefinition.id,'Receiver launch goal','Pinned acceptance budget');
  await eventually(()=>firstReceiverAttempts===2);
  await assert.rejects(invoke('group-start',b.id,other.id));
  assert.match(transfers[1],/Source before launch/);
  assert.match(transfers[0],/Pinned acceptance budget/);
  assert.match(transfers[1],/Second source context/);
  assert.match(transfers[1],/Receiver evidence 1/);
  assert.doesNotMatch(transfers[1],/Source still private|Source finalized/);
  assert.doesNotMatch(publicText(b),/Receiver evidence 1|Receiver launch goal/);
  await eventually(()=>js(`Boolean($('view-running-workflow'))`));
  assert.equal(await js(`document.querySelector('#messages').textContent.includes('Receiver evidence 1')`),false);
  await js(`$('view-running-workflow').click()`);
  await eventually(()=>js(`Array.from(document.querySelectorAll('#workflow-records .message.assistant .message-bubble')).some(element=>element.textContent.includes('Receiver evidence 1'))`));
  const runMessage=`$('workflow-records').querySelector('.message.assistant')`;
  assert.match(await js(`${runMessage}.querySelector('.message-meta').textContent`),/fixture-model/);
  assert.equal(await js(`${runMessage}.querySelector('.native-session-label').title`),'fixture-session');
  assert.match(await js(`${runMessage}.querySelector('.message-cache-usage summary').textContent`),/60%.*2026/);
  assert.equal(await js(`${runMessage}.querySelector('.message-reasoning pre').textContent`),'Fixture reasoning summary');
  await js(`${runMessage}.querySelector('.message-tools').open=true;${runMessage}.querySelector('.message-cache-usage').open=true`);
  await eventually(()=>js(`${runMessage}.querySelector('.message-tools li')?.textContent.includes('Inspect fixture evidence')`));
  const requestRow=`${runMessage}.querySelector('.message-cache-usage li').textContent`;
  assert.match(await js(requestRow),/\u8f93\u51fa \u672a\u63d0\u4f9b/);
  const cachedReceipt=b.messages.find(message=>message.text.startsWith('Receiver evidence 1'));
  Object.assign(cachedReceipt.cacheUsage,{cachedInputTokens:75,outputTokens:1234});
  Object.assign(cachedReceipt.cacheRequests[0],{cachedInputTokens:75,outputTokens:1234});
  delete cachedReceipt.cacheRequests[0].estimatedExpiresAt;
  services.agents.emit({chatId:b.id,message:cachedReceipt});
  await eventually(()=>js(`${runMessage}.querySelector('.message-cache-usage[open] summary')?.textContent === '缓存命中 75%'`));
  assert.match(await js(requestRow),/\u8f93\u5165 100.*\u8f93\u51fa 1,234/);
  assert.equal(await js(`$('workflow-records').querySelectorAll('.message.assistant').length >= 2 && !$('workflow-records').querySelectorAll('.message.assistant')[1].querySelector('.message-cache-usage')`),true);
  assert.equal(await js(`getComputedStyle($('chat-view')).display`),'none');
  assert.equal(await js(`$('dialog').open`),false);
  fs.writeFileSync(path.join(store.directory,'workflow-chat.png'),(await window.webContents.capturePage()).toPNG());
  await js(`$('workflow-records').querySelector('[data-run-message-details]').click()`);
  await eventually(()=>js(`Boolean($('workflow-message-detail'))&&$('dialog').open`));
  await js(`$('dialog').close()`);
  await js(`$('workflow-records').querySelector('.workflow-chat-back').click()`);
  assert.equal(await js(`getComputedStyle($('chat-view')).display`),'flex');
  await eventually(()=>js(`Boolean($('force-stop'))`));
  const bannerButtons=await js(`(() => {
    const banner=$('chat-banner');
    const buttons=['view-running-workflow','stop-after-workflow-node','stop-running-workflow','force-stop'].map(id=>$(id).getBoundingClientRect());
    return {right:banner.getBoundingClientRect().right-parseFloat(getComputedStyle(banner).paddingRight),
      gap:parseFloat(getComputedStyle(banner).columnGap),buttons:buttons.map(({left,right,top})=>({left,right,top}))};
  })()`);
  const [boardButton,stopAfterButton,stopButton,forceButton]=bannerButtons.buttons;
  assert.ok(Math.abs(forceButton.right-bannerButtons.right)<1);
  assert.ok(Math.abs(stopAfterButton.left-boardButton.right-bannerButtons.gap)<1);
  assert.ok(Math.abs(stopButton.left-stopAfterButton.right-bannerButtons.gap)<1);
  assert.ok(Math.abs(forceButton.left-stopButton.right-bannerButtons.gap)<1);
  assert.ok(Math.abs(boardButton.top-forceButton.top)<1);
  await invoke('group-stop',b.id,runId);
  await eventually(()=>b.workflowRuns[0].status==='paused');
  assert.doesNotMatch(publicText(b),/Interrupted intermediate evidence/);
  releaseSource();
  await eventually(()=>a.workflowRuns[0].publishedAt);
  assert.match(publicText(a),/Source finalized/);
  const changed=structuredClone(bDefinition);
  changed.nodes[1].rounds=1;
  blockInitialReceiver=false;
  await eventually(()=>js(`$('stop-running-workflow')?.textContent.includes('待确认')`));
  await js(`$('stop-running-workflow').click();$('workflow-record-guidance').value='Resume fixture guidance';$('dialog-form').requestSubmit()`);
  await eventually(()=>b.workflowRuns[0].publishedAt);
  assert.equal(b.workflowRuns[0].status,'complete');
  assert.equal(b.workflowRuns[0].nodes[1].rounds,2);
  assert.deepEqual(b.workflowRuns[0].attempts.map(attempt=>attempt.path.slice(1).map(step=>step.round)),
    [[1,1],[1,2],[1,2],[2,1],[2,2]]);
  assert.match(transfers[2],/Interrupted intermediate evidence/);
  assert.doesNotMatch(transfers[2],/Source finalized/);
  assert.match(publicText(b),/Receiver launch goal/);
  assert.doesNotMatch(publicText(b),/Receiver evidence 1|Interrupted intermediate evidence/);
  assert.equal(b.messages.filter(message=>message.workflowResult).length,1);
  assert.equal(store.persisted().chats.find(chat=>chat.id===b.id).workflowRuns[0].status,'complete');

  const historical=structuredClone(other);
  delete historical.groupDelivery;
  delete historical.roleSessionMode;
  b.workflowDefinitions=b.workflowDefinitions.map(definition=>definition.id===historical.id?historical:definition);
  store.save();
  const editedHistorical=await invoke('group-save',b.id,historical.id,{...historical,title:'Historical shared workflow'});
  assert.equal(editedHistorical.groupDelivery,undefined);
  assert.equal(editedHistorical.roleSessionMode,undefined);

  await invoke('group-save',b.id,bDefinition.id,changed);
  await invoke('group-start',b.id,bDefinition.id);
  await eventually(()=>b.workflowRuns[1]?.publishedAt);
  assert.equal(b.workflowRuns[1].nodes[1].rounds,1);
  assert.match(transfers.at(-1),/Source finalized/);
  const priorRecords=await invoke('group-records',b.id,runId);
  const resumedAnswer=priorRecords.records.find(record=>record.preview==='Resume fixture guidance');
  assert.ok(resumedAnswer);
  assert.equal((await invoke('group-records',b.id,runId,{messageId:resumedAnswer.id})).message.text,'Resume fixture guidance');
  await assert.rejects(invoke('group-records',b.id,b.workflowRuns[1].id,{messageId:resumedAnswer.id}));
  await assert.rejects(invoke('group-records',a.id,runId));

  await js(`$('group-workflow-teams').click();$('wf-title').value='Fixture teams';$('wf-criteria').value='Record the verifier outcome';$('dialog-form').requestSubmit();`);
  await eventually(()=>b.workflowDefinitions.some(item=>item.type==='teams'));
  assert.equal(b.workflowRuns.length,2);
  const teams=b.workflowDefinitions.find(item=>item.type==='teams');
  await invoke('group-start',b.id,teams.id);
  await eventually(()=>b.workflowRuns[2]?.publishedAt);
  assert.match(publicText(b),/Review evidence/);
  assert.doesNotMatch(publicText(b),/Implementation evidence/);

  const generated=await invoke('group-save',b.id,null,{type:'generated',title:'Fixture generated',reworkLimit:1,nodes:[
    {title:'Verify',instruction:'Collect test evidence',domain:'General',duty:'Review',mode:'ordered',roleIds:[role.id,backup.id]},
  ]});
  await invoke('group-start',b.id,generated.id);
  await eventually(()=>b.workflowRuns[3]?.publishedAt);
  assert.match(publicText(b),/Generated evidence/);
  assert.equal(b.workflowRuns[3].stopUnconfirmed,undefined);
  await eventually(()=>js(`api.snapshot().then(snapshot=>!snapshot.inputBusy[${JSON.stringify(b.id)}])`));

  await js(`(() => {
    $('group-workflow-new').click();
    $('group-workflow-title').value='Loop created on the canvas';
    const set=(selector,value,event='input')=>{
      const control=document.querySelector('#group-workflow-board '+selector);
      control.value=value;control.dispatchEvent(new Event(event));
    };
    const configureRole=()=>{
      set('[data-field="roleId"]',${JSON.stringify(role.id)});
      set('[data-field="instruction"]','Capture fixture evidence');
    };
    configureRole();
    document.querySelector('#group-workflow-board .graph-toolbar button:nth-child(2)').click();
    set('[data-exit-target="0"]','complete','change');
    document.querySelector('#group-workflow-board .graph-role').onkeydown(new KeyboardEvent('keydown',{key:'Enter'}));
    set('[data-exit-target="0"]','n2','change');
    document.querySelector('#group-workflow-board .graph-loop-open').click();
    configureRole();
    document.querySelector('#group-workflow-board [data-add-backup]').click();
    set('[data-backup-role="0"]',${JSON.stringify(backup.id)},'change');
    document.querySelector('#group-workflow-board [data-add-backup]').click();
    document.querySelector('#group-workflow-board [data-backup-up="1"]').click();
    document.querySelector('#group-workflow-board .graph-back').click();
    $('group-workflow-save').click();
  })()`);
  await eventually(()=>b.workflowDefinitions.some(item=>item.title==='Loop created on the canvas'));
  const savedLoop=b.workflowDefinitions.find(item=>item.title==='Loop created on the canvas');
  assert.deepEqual(savedLoop.nodes[1].body.nodes[0].backupRoleIds,[another.id,backup.id]);
  const canvasRunId=await invoke('group-start',b.id,savedLoop.id);
  const canvasRun=b.workflowRuns.find(run=>run.id===canvasRunId);
  await eventually(()=>canvasRun.status==='needs_check' && canvasRun.attempts.length===1);
  await eventually(()=>js(`api.snapshot().then(snapshot=>!snapshot.inputBusy[${JSON.stringify(b.id)}])`));
  const priorReport=b.messages.find(message=>message.kind==='assistant' && message.workflowAttemptId===canvasRun.attempts[0].id);
  priorReport.text='Canvas evidence\nWORKFLOW: NEEDS_USER';
  store.save();
  await invoke('group-resume',b.id,canvasRunId);
  await eventually(()=>canvasRun.publishedAt);
  assert.equal(canvasRun.status,'complete');
  assert.deepEqual(canvasRun.attempts.map(attempt=>attempt.roleId),
    [role.id,role.id,another.id,role.id,another.id,role.id,another.id]);
  await eventually(()=>!services.running.has(b.id));

  const priority=store.state.workflowPriorities.find(rule=>rule.domain==='AI canvas fixture'&&rule.duty==='Review');
  store.updateWorkflowPriority(priority?.id,{domain:'AI canvas fixture',duty:'Review',candidates:[{roleId:role.id,tier:1,weight:1}]});
  const definitionCount=b.workflowDefinitions.length, runCount=b.workflowRuns.length;
  await js(`$('group-workflow-generate').click();$('wf-plan-goal').value='Read the second source and verify in a nested loop';
    $('dialog-form').requestSubmit();`);
  await eventually(()=>js(`!$('dialog').open&&$('group-workflow-title').value==='AI canvas workflow'`));
  assert.equal(planned,1);
  assert.equal(b.workflowDefinitions.length,definitionCount);
  assert.equal(b.workflowRuns.length,runCount);
  assert.equal(await js(`document.querySelector('#group-workflow-board [data-field="sourceChatId"]').value`),c.id);
  await js(`document.querySelector('#group-workflow-board .graph-loop-open').click();
    document.querySelector('#group-workflow-board .graph-loop-open').click();
    document.querySelector('#group-workflow-board [data-field="instruction"]').value='Verify the source and report evidence';
    document.querySelector('#group-workflow-board [data-field="instruction"]').dispatchEvent(new Event('input'));
    $('group-workflow-save').click();`);
  await eventually(()=>b.workflowDefinitions.length===definitionCount+1);
  assert.equal(b.workflowRuns.length,runCount);
  const fromAI=b.workflowDefinitions.at(-1);
  const verifyStep=fromAI.nodes[1].body.nodes[0].body.nodes[0];
  assert.equal(verifyStep.roleMode,'auto');
  assert.equal(verifyStep.instruction,'Verify the source and report evidence');
  assert.deepEqual(verifyStep.backupRoleIds,[backup.id,another.id]);
  const aiRunId=await invoke('group-start',b.id,fromAI.id);
  const aiRun=b.workflowRuns.find(run=>run.id===aiRunId);
  await eventually(()=>aiRun.publishedAt);
  assert.equal(aiRun.status,'complete');
  assert.equal(aiRun.stopUnconfirmed,undefined);
  assert.deepEqual(aiRun.attempts.map(attempt=>attempt.roleId),[role.id,backup.id,another.id,role.id,backup.id,another.id]);
  await eventually(()=>!services.running.has(b.id));
  const editChat=store.createChat({name:'Workflow review fixture',projectId:fixture.project.id,roleIds:[role.id]});
  await open({id:editChat.id,projectId:editChat.projectId});
  const controller=new AbortController();
  const workflow=require('./workflow-edit-tools.cjs').createWorkflowEditTools({store,chatId:editChat.id,roleId:role.id,
    taskId:randomUUID(),signal:controller.signal,emit:services.agents.emit});
  const bridge=await require('./mcp-tools.cjs').createTools({directories:[]},store,{},{workflow});
  try {
    const rpc=async (method,params)=>{
      const reply=await fetch(bridge.url,{method:'POST',headers:{Authorization:'Bearer '+bridge.token},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
      return (await reply.json()).result;
    };
    const call=(name,args)=>rpc('tools/call',{name,arguments:args});
    const value=reply=>{assert(!reply.isError,reply.content[0].text);return JSON.parse(reply.content[0].text);};
    const tools=await rpc('tools/list');
    assert.deepEqual(tools.tools.map(tool=>tool.name),['workflow_list','workflow_propose_create','workflow_read','workflow_propose_update']);
    const listing=value(await call('workflow_list',{}));
    assert.deepEqual(listing.workflows,[]);
    assert.ok(listing.authoring.length&&listing.example.nodes.length);
    const createDraft={...fromAI,title:'New workflow from a chat turn'};
    const createRequest={draft:createDraft,summary:'Create a review loop with assigned backups.'};
    const invalid=structuredClone(createDraft);
    invalid.nodes[0].sourceChatId='unknown';
    assert.equal((await call('workflow_propose_create',{...createRequest,draft:invalid})).isError,true);
    const newProposal=value(await call('workflow_propose_create',createRequest));
    assert.deepEqual(value(await call('workflow_propose_create',createRequest)),newProposal);
    assert.equal(editChat.workflowDefinitions,undefined);
    assert.equal(editChat.messages.filter(message=>message.workflowProposal?.operation==='create').length,1);
    const saveCreation=(chatId)=>js(`api['workflow-group-save'](${JSON.stringify(chatId)},null,${JSON.stringify(createDraft)},undefined,${JSON.stringify(newProposal.messageId)})`);
    await assert.rejects(saveCreation(b.id),/找不到本群的工作流创建稿/);
    const createButton=`document.getElementById('msg-${newProposal.messageId}')?.querySelector('[data-workflow-proposal]')`;
    await eventually(()=>js(`Boolean(${createButton})`));
    await js(`${createButton}.click()`);
    await eventually(()=>js(`$('group-workflow-discard-proposal').textContent==='关闭创建稿'&&$('group-workflow-start').hidden`));
    await js(`$('group-workflow-title').value='Reviewed new workflow';$('group-workflow-save').click()`);
    await eventually(()=>editChat.workflowDefinitions?.length===1);
    const [saved]=editChat.workflowDefinitions;
    assert.equal(saved.id,newProposal.messageId);
    assert.equal(saved.title,'Reviewed new workflow');
    assert.equal(saved.groupDelivery,'summary');
    assert.equal(saved.roleSessionMode,'run');
    assert.equal(editChat.workflowRuns,undefined);
    assert.deepEqual(await saveCreation(editChat.id),saved);
    assert.equal(editChat.workflowDefinitions.length,1);
    await js(`${createButton}.click()`);
    await eventually(()=>js(`$('group-workflow-select').value===${JSON.stringify(saved.id)}&&!$('group-workflow-start').hidden`));

    assert.deepEqual(value(await call('workflow_list',{})).workflows,[{id:saved.id,title:saved.title}]);
    assert.equal((await call('workflow_read',{workflowId:fromAI.id})).isError,true);
    const {definition,revision}=value(await call('workflow_read',{workflowId:saved.id}));
    const draft=structuredClone(definition);
    draft.nodes[1].rounds=2;
    draft.nodes[1].iterationContext='batch';
    draft.nodes[1].batchBrief='Retain the approved fixture rules.';
    const request={workflowId:saved.id,revision,draft,summary:'Increase the outer loop to two rounds.'};
    const badDraft={...draft,entry:'n999'};
    assert.equal((await call('workflow_propose_update',{...request,draft:badDraft})).isError,true);
    const proposal=value(await call('workflow_propose_update',request));
    assert.deepEqual(value(await call('workflow_propose_update',request)),proposal);
    assert.equal(editChat.workflowDefinitions[0].nodes[1].rounds,1);
    const updateButton=`document.getElementById('msg-${proposal.messageId}')?.querySelector('[data-workflow-proposal]')`;
    await eventually(()=>js(`Boolean(${updateButton})`));
    await js(`${updateButton}.click()`);
    await eventually(()=>js(`!$('group-workflow-discard-proposal').hidden&&groupWorkflowEditor.read().nodes[1].rounds===2`));
    await js(`$('group-workflow-save').click()`);
    await eventually(()=>editChat.workflowDefinitions[0].nodes[1].rounds===2);
    assert.equal(editChat.workflowDefinitions[0].nodes[1].batchBrief,draft.nodes[1].batchBrief);
    assert.equal(store.persisted().chats.find(chat=>chat.id===editChat.id).workflowDefinitions[0].nodes[1].rounds,2);
    assert.equal(editChat.workflowRuns?.length||0,0);
    await assert.rejects(invoke('group-save',editChat.id,saved.id,draft,revision),/工作流在修改稿生成后已更新/);
    controller.abort();
    assert.equal((await call('workflow_list',{})).isError,true);
  } finally {bridge.close();}
  await goalSmoke({store,services,fixture,js,window,invoke,open});
  await batchSmoke({store,services,fixture,js,invoke,open});
  await pauseAfterNodeSmoke({store,services,fixture,js,window,invoke,open});
  const revisedChat=store.createChat({name:'Workflow revision fixture',projectId:fixture.project.id,roleIds:[role.id]});
  const revision=await invoke('group-save',revisedChat.id,null,{title:'Revision fixture',structured:true,entry:'n1',
    nodes:[roleNode('n1','Old step',[{label:'Finish',to:'complete'}])]});
  const oldRun={...structuredClone(b.workflowRuns[0]),id:randomUUID(),definitionId:revision.id,title:revision.title,
    nodes:structuredClone(revision.nodes),status:'paused',reason:'Fixture was paused',publishedAt:undefined};
  revisedChat.workflowRuns=[oldRun];store.save();
  const edit={...revision,title:'Updated fixture'};
  await assert.rejects(invoke('group-save',revisedChat.id,revision.id,edit),/确认后保存/);
  await open({id:revisedChat.id,projectId:revisedChat.projectId});
  assert.equal(await js("!$('group-workflow-resume').hidden"),true);
  await js(`(async()=>{const original=window.confirm;window.confirm=note=>{window.revisionWarning=note;return false;};
    try{await saveGroupWorkflow(chat(),${JSON.stringify(revision.id)},${JSON.stringify(edit)});}finally{window.confirm=original;}})()`);
  assert.match(await js('window.revisionWarning'),/旧版运行将不能继续/);
  assert.equal(revisedChat.workflowRuns[0].status,'paused');
  const originalSave=store.save.bind(store);
  store.save=()=>{throw new Error('Fixture revision not persisted');};
  try{await assert.rejects(invoke('group-save',revisedChat.id,revision.id,edit,null,null,[oldRun.id]),/Fixture revision not persisted/);}
  finally{store.save=originalSave;}
  assert.equal(revisedChat.workflowDefinitions[0].title,revision.title);
  assert.equal(revisedChat.workflowRuns[0].status,'paused');
  await js(`(async()=>{const original=window.confirm;window.confirm=()=>true;
    try{await saveGroupWorkflow(chat(),${JSON.stringify(revision.id)},${JSON.stringify(edit)});}finally{window.confirm=original;}})()`);
  assert.equal(await js("$('group-workflow-resume').hidden"),true);
  assert.equal(await js("$('group-workflow-start').hidden"),false);
  assert.equal(revisedChat.workflowRuns[0].status,'unresolved');
  assert.deepEqual(revisedChat.workflowRuns[0].attempts,oldRun.attempts);
  await assert.rejects(invoke('group-resume',revisedChat.id,oldRun.id),/旧运行不能继续/);
  assert.equal(store.persisted().chats.find(item=>item.id===revisedChat.id).workflowRuns[0].status,'unresolved');
}

async function pauseAfterNodeSmoke({store,services,fixture,js,window,invoke,open}) {
  const [role]=fixture.roles;
  const chat=store.createChat({name:'Pause at node boundary',projectId:fixture.project.id,roleIds:[role.id]});
  const historyRun=id=>`$('workflow-run-history').querySelector('[data-workflow-history-run="'+${JSON.stringify(id)}+'"]')`;
  const definition=await invoke('group-save',chat.id,null,{title:'Pause fixture',structured:true,entry:'n1',nodes:[
    {id:'n1',kind:'loop',title:'Production',rounds:2,mode:'fixed',exits:[{label:'Done',to:'complete'}],
      body:{entry:'n1',nodes:[{id:'n1',kind:'role',roleId:role.id,title:'Review',instruction:'Review this batch.',
        exits:[{label:'Reviewed',to:'iteration_end'}]}]}},
  ]});
  const calls=[];
  services.agents.run=async(id,participant,_project,signal,_summary,context)=>{
    const {promise,resolve}=Promise.withResolvers();
    calls.push({round:context.workflowPath.at(-1).round, signal, release:resolve});
    await promise;
    const message=store.message(id,{kind:'assistant',roleId:participant.id,roleName:participant.name,status:'complete',
      text:'Reviewed batch.',workflowAttemptId:context.workflowAttemptId,workflowRunId:context.workflowContextRunId});
    services.agents.emit({chatId:id,message});
    return message;
  };
  await open({id:chat.id,projectId:chat.projectId});
  await invoke('group-start',chat.id,definition.id,'Verify both batches');
  await eventually(()=>calls.length===1);
  await eventually(()=>js(`Boolean($('stop-after-workflow-node'))`));
  await js(`$('stop-after-workflow-node').click()`);
  const [flow]=chat.workflowRuns;
  await eventually(()=>store.persisted().chats.find(item=>item.id===chat.id).workflowRuns[0].stopAfterNode);
  await eventually(()=>js(`$('stop-after-workflow-node')?.disabled && !$('group-workflow-stop').disabled`));
  assert.equal(calls[0].signal.aborted,false);
  assert.equal(flow.status,'running');
  calls[0].release();
  await eventually(()=>flow.status==='paused');
  assert.equal(flow.attempts[0].status,'complete');
  assert.equal(calls.length,1);
  assert.equal(flow.publishedAt,undefined);
  await js(`$('group-workflow-history').click()`);
  assert.match(await js(`${historyRun(flow.id)}.closest('.queued-input').textContent`),/已暂停/);
  await js(`${historyRun(flow.id)}.click()`);
  await eventually(()=>js(`$('workflow-records')?.querySelector('form:not([hidden]) textarea')?.value===''`));
  await js(`{
    const form=$('workflow-records').querySelector('form');
    form.querySelector('textarea').value='Keep the second batch scoped.';
    form.requestSubmit();
  }`);
  await eventually(()=>calls.length===2);
  const guidance=chat.messages.find(message=>message.text==='Keep the second batch scoped.');
  assert.equal(guidance.workflowRunId,flow.id);
  await eventually(()=>js(`[...$('workflow-records').querySelectorAll('.message.user .message-bubble')].some(bubble=>bubble.textContent.includes('Keep the second batch scoped.'))`));
  assert.deepEqual(calls.map(call=>call.round),[1,2]);
  await invoke('group-stop',chat.id,flow.id,'after-node');
  calls[1].release();
  await eventually(()=>flow.publishedAt);
  assert.equal(flow.status,'complete');
  assert.equal(flow.stopAfterNode,undefined);
  assert.equal(chat.messages.filter(message=>message.workflowResult).length,1);
  await eventually(()=>js(`$('workflow-records')?.querySelector('[data-run-subtitle]').textContent.includes('已完成')`));
  for (let index=0;index<25;index++) {
    const message=store.message(chat.id,{kind:'assistant',roleId:role.id,roleName:role.name,status:'complete',
      text:'Paging fixture '+index,workflowRunId:flow.id});
    services.agents.emit({chatId:chat.id,message});
  }
  await eventually(()=>js(`$('workflow-records').textContent.includes('Paging fixture 24')&&!$('workflow-records').querySelector('[data-run-more]').hidden`));
  assert.equal(await js(`$('workflow-records').textContent.includes('Paging fixture 0')`),false);
  await js(`$('workflow-records').querySelector('[data-run-more]').click()`);
  await eventually(()=>js(`$('workflow-records').textContent.includes('Paging fixture 0')`));
  assert.equal((await invoke('group-records',chat.id,flow.id,{timeline:true})).records.length,24);

  await js(`$('workflow-records').querySelector('.workflow-chat-back').click()`);
  const stoppedId=await invoke('group-start',chat.id,definition.id,'End this run after the first node');
  await eventually(()=>calls.length===3);
  await invoke('group-stop',chat.id,stoppedId,'after-node');
  calls[2].release();
  const stopped=chat.workflowRuns.find(run=>run.id===stoppedId);
  await eventually(()=>stopped.status==='paused');
  await invoke('group-finish',chat.id,stoppedId);
  await eventually(()=>js(`!$('view-running-workflow')`));
  assert.equal(store.persisted().chats.find(item=>item.id===chat.id).workflowRuns.at(-1).status,'unresolved');
  const clickVisible=async target=>{
    const point=await js(`(() => {
      const button=${target};
      const {left,top,width,height}=button.getBoundingClientRect();
      const x=Math.round(left+width/2), y=Math.round(top+height/2);
      return button.contains(document.elementFromPoint(x,y))?{x,y}:null;
    })()`);
    assert.ok(point,`Visible click target: ${target}`);
    window.webContents.sendInputEvent({type:'mouseDown',...point,button:'left',clickCount:1});
    window.webContents.sendInputEvent({type:'mouseUp',...point,button:'left',clickCount:1});
  };
  await js(`$('group-workflow-select').value='';$('group-workflow-select').dispatchEvent(new Event('change'));`);
  await clickVisible(`$('tools-wide')`);
  await eventually(()=>js(`getComputedStyle($('main')).display==='none'`));
  await clickVisible(`$('group-workflow-history')`);
  await eventually(()=>js(`$('dialog').open&&Boolean($('workflow-run-history'))`));
  assert.deepEqual(await js(`[...$('workflow-run-history').querySelectorAll('[data-workflow-history-run]')].map(button=>button.dataset.workflowHistoryRun)`),[stoppedId,flow.id]);
  assert.match(await js(`${historyRun(stoppedId)}.closest('.queued-input').textContent`),/未解决/);
  await clickVisible(historyRun(stoppedId));
  await eventually(()=>js(`$('workflow-records')?.querySelector('[data-run-rows]').textContent.includes('Reviewed batch.')`));
  assert.equal(await js(`$('workflow-records').getClientRects().length`),1,'The opened transcript is visible from the expanded workflow panel');
  assert.equal(await js(`$('tools-panel').hidden`),false);
  assert.equal(await js(`$('workflow-records').querySelector('[data-run-rows]').textContent.includes('Paging fixture 0')`),false);
}

async function batchSmoke({store,services,fixture,js,invoke,open}) {
  const role=fixture.roles[0];
  const chat=store.createChat({name:'Batch UI fixture',projectId:fixture.project.id,roleIds:[role.id]});
  const definition=await invoke('group-save',chat.id,null,{title:'Batch UI fixture',structured:true,entry:'n1',nodes:[
    {id:'n1',kind:'loop',title:'Production',rounds:2,mode:'fixed',exits:[{label:'Done',to:'complete'}],
      body:{entry:'n1',nodes:[{id:'n1',kind:'role',roleId:role.id,title:'Review',instruction:'Review current artifacts.',
        exits:[{label:'Reviewed',to:'iteration_end'}]}]}},
  ]});
  await open({id:chat.id,projectId:chat.projectId});
  await js(`$('group-workflow-select').value=${JSON.stringify(definition.id)};$('group-workflow-select').dispatchEvent(new Event('change'));
    document.querySelector('[data-field="iterationContext"]').click();
    const brief=document.querySelector('[data-field="batchBrief"]');
    brief.value='Use the versioned fixture manifest.';brief.dispatchEvent(new Event('input'));
    document.querySelector('[data-graph-body]').click();
    document.querySelector('[data-field="inputContext"]').click();
    $('group-workflow-save').click();`);
  const saved=()=>chat.workflowDefinitions[0].nodes[0];
  await eventually(()=>saved().body.nodes[0].inputContext==='handoff');
  assert.equal(saved().batchBrief,'Use the versioned fixture manifest.');
  const template=await invoke('template-save',chat.workflowDefinitions[0]);
  assert.equal(template.nodes[0].body.nodes[0].inputContext,'handoff');
  const at=Date.now()+60000;
  await js(`api['schedule-workflow'](${JSON.stringify(chat.id)},${JSON.stringify(definition.id)},'Check scheduled batches',${at})`);
  await js(`document.querySelector('#group-workflow-board .graph-back')?.click();
    document.querySelector('[data-field="iterationContext"]').click();$('group-workflow-save').click();`);
  await eventually(()=>saved().iterationContext===undefined);
  assert.equal(saved().body.nodes[0].inputContext,undefined);

  const calls=[];
  services.agents.run=async(id,participant,project,_signal,_summary,context)=>{
    const target=store.get('chats',id);
    const transfer=prepare(participant,project,{...target,...context},false,buildPrompt);
    calls.push({id,context,transfer});
    return store.message(id,{kind:'assistant',roleId:participant.id,roleName:participant.name,
      text:'Verified fixture artifacts.',status:'complete',workflowRunId:context.workflowContextRunId,
      workflowAttemptId:context.workflowAttemptId,workflowBatchKeys:context.workflowBatchKeys});
  };
  services.pumpScheduledTasks(at);
  await eventually(()=>chat.workflowRuns?.[0]?.publishedAt);
  assert.equal(chat.workflowRuns[0].nodes[0].iterationContext,'batch');
  assert.equal(chat.workflowRuns[0].nodes[0].body.nodes[0].inputContext,'handoff');
  const standalone=await invoke('create',{...template,type:'graph',projectId:fixture.project.id,goal:'Run standalone batches',roleSessionMode:'step'});
  await eventually(()=>store.get('chats',standalone.id).workflow.status==='complete');
  assert.equal(calls.length,4);
  assert.equal(new Set(calls.map(call=>call.context.workflowBatchKey)).size,4);
  for (const call of calls) {
    assert.equal(call.context.workflowInputContext,'handoff');
    assert.match(call.transfer.prompt,/Use the versioned fixture manifest/);
    assert(call.transfer.history);
  }
  await open({id:chat.id,projectId:chat.projectId});
  await js(`const picker=$('group-workflow-template');picker.value=${JSON.stringify(template.id)};
    picker.dispatchEvent(new Event('change'));$('group-workflow-load').click();`);
  assert.equal(await js(`document.querySelector('[data-field="batchBrief"]').value`),template.nodes[0].batchBrief);
  await js(`document.querySelector('[data-graph-body]').click()`);
  assert.equal(await js(`document.querySelector('[data-field="inputContext"]').checked`),true);

  const counted=structuredClone(template);
  counted.title='Counted template';
  counted.itemPlan={total:3,batchSize:5,manifest:'effects.json',ids:['fx1','fx2','fx3']};
  Object.assign(counted.nodes[0],{firstItem:1,lastItem:3});
  delete counted.nodes[0].rounds;
  const countedTemplate=await invoke('template-save',counted);
  assert.equal(countedTemplate.nodes[0].rounds,1);
  await eventually(()=>js(`Array.from($('group-workflow-template').options).some(option=>option.value===${JSON.stringify(countedTemplate.id)})`));
  await js(`{const picker=$('group-workflow-template');picker.value=${JSON.stringify(countedTemplate.id)};
    picker.dispatchEvent(new Event('change'));$('group-workflow-load').click();}`);
  assert.match(await js(`document.querySelector('#group-workflow-board .graph-toolbar').textContent`),/3.*effects\.json/);
  assert.match(await js(`document.querySelector('[data-item-range-summary]').textContent`),/1–3.*分 1 批/);
  assert.equal(await js(`document.querySelector('[data-item-batch-size]').closest('details').open`),false);
  assert.equal(await js(`document.querySelector('[data-field="rounds"]')===null`),true);
  await js(`{
    const batchSize=document.querySelector('[data-item-batch-size]');
    batchSize.closest('details').open=true;
    batchSize.value='2';batchSize.dispatchEvent(new Event('input'));
  }`);
  assert.match(await js(`document.querySelector('[data-item-range-summary]').textContent`),/分 2 批/);
  assert.match(await js(`document.querySelector('#group-workflow-board .graph-toolbar').textContent`),/每批最多 2 项/);
  await js(`{const batchSize=document.querySelector('[data-item-batch-size]');batchSize.value='5';batchSize.dispatchEvent(new Event('input'));}`);
  assert.equal(await js(`document.querySelector('[data-field="lastItem"]').valueAsNumber`),3);
  assert.equal(await js(`document.querySelector('[data-item-batch-size]').checkValidity()`),true);
  await js(`$('group-workflow-save').click()`);
  await eventually(()=>chat.workflowDefinitions.some(item=>item.title===counted.title&&item.itemPlan));
  const countedDefinition=chat.workflowDefinitions.find(item=>item.title===counted.title);
  assert.deepEqual(countedDefinition.itemPlan,counted.itemPlan);
  const countedAt=at+60000;
  await js(`api['schedule-workflow'](${JSON.stringify(chat.id)},${JSON.stringify(countedDefinition.id)},'Check counted batches',${countedAt})`);
  const scheduled=chat.scheduledTasks.find(task=>task.at===countedAt);
  assert.deepEqual(scheduled.value.definition.itemPlan,counted.itemPlan);
  assert.equal(scheduled.value.definition.nodes[0].lastItem,3);

  let reviews=0;
  services.agents.run=async(id,participant,_project,_signal,_summary,context)=>{
    const ids=++reviews===1?['outside-assignment']:counted.itemPlan.ids;
    return store.message(id,{kind:'assistant',roleId:participant.id,status:'complete',
      workflowRunId:context.workflowContextRunId,workflowAttemptId:context.workflowAttemptId,
      text:'Checked current artifacts.\nWORKFLOW_ITEMS:\n'+JSON.stringify(ids.map(id=>({id,status:'accepted'})))});
  };
  const runId=await invoke('group-start',chat.id,countedDefinition.id,'Review the short list');
  const run=chat.workflowRuns.find(flow=>flow.id===runId);
  await eventually(()=>run.status==='needs_check');
  await invoke('group-resume',chat.id,runId);
  await eventually(()=>run.publishedAt);
  assert.equal(run.status,'complete');
  assert.equal(reviews,2);
  assert.deepEqual(run.attempts[0].itemAssignment,run.attempts[1].itemAssignment);

  const split=structuredClone(counted);
  delete split.id;
  split.title='Split production fixture';
  split.itemPlan={total:100,batchSize:3};
  split.nodes=[
    {...split.nodes[0],firstItem:1,lastItem:36,exits:[{label:'Next range',to:'n2'}]},
    {...split.nodes[0],id:'n2',firstItem:37,lastItem:100},
  ];
  const splitTemplate=await invoke('template-save',split);
  assert.deepEqual(splitTemplate.nodes.map(node=>node.rounds),[12,22]);
  await eventually(()=>js(`Array.from($('group-workflow-template').options).some(option=>option.value===${JSON.stringify(splitTemplate.id)})`));
  await js(`{const picker=$('group-workflow-template');picker.value=${JSON.stringify(splitTemplate.id)};
    picker.dispatchEvent(new Event('change'));$('group-workflow-load').click();}`);
  assert.match(await js(`document.querySelector('#group-workflow-board .graph-toolbar').textContent`),/100 项.*每批最多 3 项/);
  assert.match(await js(`document.querySelector('[data-item-range-summary]').textContent`),/第 1–36 项，共 36 项，分 12 批/);
  assert.match(await js(`document.querySelector('#group-workflow-board .graph-canvas').textContent`),/第 37–100 项 · 22 批/);
}

async function goalSmoke({store,services,fixture,js,window,invoke,open}) {
  const [leader,worker,guest]=fixture.roles;
  const outsider=store.saveRole({...guest,id:undefined,name:'Role outside the project'});
  const chat=store.createChat({projectId:fixture.project.id,roleIds:[leader.id,worker.id],name:'Goal fixture'});
  const other=store.createChat({projectId:fixture.project.id,roleIds:[leader.id,worker.id],name:'Other goal fixture'});
  store.saveChatRole(chat.id,leader.id,{model:'fixture-goal-leader',effort:'high'});
  const priorUser='Use the staging environment.';
  const priorReply='Five launches were agreed for staging.';
  const launchUpdate='Record the benchmark on Linux.';
  const laterMessage='Discuss the deployment after the benchmark.';
  const otherChatText='The unrelated chat uses a different environment.';
  store.message(chat.id,{kind:'user',status:'accepted',text:priorUser});
  store.message(chat.id,{kind:'assistant',roleId:worker.id,roleName:worker.name,status:'complete',text:priorReply});
  store.message(other.id,{kind:'user',status:'accepted',text:otherChatText});
  const observable='Five cold launches report the measured median.';
  const edited='Five cold launches have a median below two seconds.';
  const revised='The staging median is below two seconds.';
  const revisedGoal='Benchmark the fixture after setup';
  const resultText='Cold launch benchmark. Five cold launches: median 2.4 seconds.';
  const initialApproach='Measure the baseline.';
  const leaderLog='Fixture leader output';
  const blockedQuestion='Where is the fixture input stored?';
  const blockedExplanation='The benchmark needs the input location to run.';
  const partialGuidance='The input is in staging.';
  const remainingQuestion='Which file in staging should the benchmark use?';
  const remainingExplanation='Staging identifies the environment, but it has two input files with different formats.';
  const finalGuidance='Use the fixture-root benchmark input file.';
  const assignment={criterionId:'c1',domain:'Fixture domain',duty:'Fixture duty',instruction:'Measure the fixture',
    expected:'Report the median',check:'Measure five cold launches',priorityRuleId:'fixture-goal-priority'};
  store.state.workflowPriorities.push({id:'fixture-goal-priority',domain:assignment.domain,duty:assignment.duty,candidates:[
    {roleId:leader.id,tier:1,weight:1},{roleId:outsider.id,tier:1,weight:1},
    {roleId:guest.id,tier:2,weight:3},{roleId:worker.id,tier:3,weight:1},
  ]});
  let previewCalls=0, previewFailures=0, cancellations=0, workerCalls=0, shouldDelay=true, releaseWorker, previousReceipt;
  const followUps=[], firstFollowUp='Use the goal output in our next message.', secondFollowUp='Follow the queued message in order.';
  const workerGate=new Promise(resolve=>{releaseWorker=resolve;});
  services.agents.run=async (id,participant,_project,signal,_summary,context)=>{
    const task=context.moderatorTask;
    const complete=payload=>({status:'complete',text:JSON.stringify({token:task.token,...payload})});
    if (task?.kind==='workflow-plan') {
      assert.equal(id,chat.id);assert.equal(participant.id,leader.id);previewCalls++;
      assert.equal(participant.model,'fixture-goal-leader');
      const state=JSON.parse(task.prompt.split('\n\n').at(-1));
      const transcript=state.chatContext.messages.map(message=>message.text);
      assert.deepEqual(transcript.slice(0,2),[priorUser,priorReply]);
      assert(!transcript.includes(otherChatText));
      assert.equal(transcript.includes(launchUpdate),Boolean(state.parent));
      if (shouldDelay) {
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
        cancellations++;
      }
      if (previewFailures>0) {
        previewFailures--;
        return {status:'failed',note:'Reconnecting... (workspace routing discovery failed)'};
      }
      return complete({criteria:[observable],approach:initialApproach});
    }
    if (task?.kind==='workflow-goal-decision') {
      assert.equal(participant.id,leader.id);
      const output=store.message(id,{kind:'assistant',roleId:participant.id,roleName:participant.name,moderatorTask:task.kind,
        goalTask:task.goalPhase,taskOutputOnly:true,workflowRunId:task.goalRunId,status:'complete',terminal:leaderLog,text:leaderLog});
      services.agents.emit({chatId:id,message:output});
      const sections=task.prompt.split('\n\n');
      const background=sections.find(section=>section.startsWith('Goal background as JSON:\n'));
      const state={...JSON.parse(background.slice('Goal background as JSON:\n'.length)),...JSON.parse(sections.at(-1))};
      const transcript=state.chatContext.messages.map(message=>message.text);
      if (id===chat.id) {
        assert.deepEqual(transcript.slice(0,3),[priorUser,priorReply,launchUpdate]);
        assert.equal(transcript.includes(laterMessage),state.goal==='Check discovery');
        assert(!transcript.includes(otherChatText));
      } else assert.deepEqual(transcript,[otherChatText]);
      if (!state.latest) {
        if (id===chat.id && state.goal!=='Check discovery') {
          assert.equal(state.initialApproach,initialApproach);
          if (!state.initialQuestion) return complete({action:'ask',reason:'Which component should be profiled first?',
            explanation:'The performance regressions need an initial benchmark.'});
        }
        if (id===other.id) {
          if (!state.guidance) return complete({action:'ask',reason:blockedQuestion,explanation:blockedExplanation});
          if (state.guidance===partialGuidance) {
            assert.equal(state.previousBlocker.question,blockedQuestion);
            return complete({action:'ask',reason:remainingQuestion,explanation:remainingExplanation});
          }
          assert.equal(state.guidance,finalGuidance);
          assert.deepEqual(state.earlierGuidance,[partialGuidance]);
          assert.equal(state.previousBlocker.question,remainingQuestion);
        }
        assert.equal(state.priorityRules.find(rule=>rule.id===assignment.priorityRuleId).eligibleCandidates,2);
        return complete({action:'work',reason:'Benchmark the fixture',assignment:{...assignment,criterionId:state.criteria[0].id}});
      }
      return complete({...(id===chat.id?{action:'work',assignment:{...assignment,criterionId:state.criteria[0].id,instruction:'Trace discovery'}}:{action:'submit'}),
        reason:'Investigate the remaining gap',evaluation:{
        findings:[{id:state.criteria[0].id,state:id===chat.id?'open':'met',reason:'The benchmark missed the threshold.',evidence:[{
          messageId:id===chat.id?state.latest.id:previousReceipt,excerpt:resultText,kind:'verification',check:'Cold launch benchmark',
          conditions:'Five cold launches',observed:'median 2.4 seconds',
        }]}],gain:'none',change:'Recorded the benchmark median',regression:[],
      }});
    }
    if (!context.workflowContextRunId) {
      assert.equal(id,chat.id);
      const transcript=historyFor({...chat,...context},participant).map(message=>message.text);
      assert(transcript.some(text=>text.includes(revisedGoal)||text.includes('Benchmark the fixture')));
      assert(!transcript.includes(resultText));
      assert(!transcript.includes(leaderLog));
      assert(!transcript.some(text=>text.startsWith('Perform only')||text.includes('Perform only this assignment:')));
      followUps.push(transcript.at(-1));
      return store.message(id,{kind:'assistant',roleId:participant.id,roleName:participant.name,status:'complete',text:'Used the published goal result.'});
    }
    workerCalls++;
    assert.equal(participant.id,guest.id);
    const transcript=context.messages.map(message=>message.text);
    if (id===chat.id) {
      assert([priorUser,priorReply,launchUpdate].every(text=>transcript[0].includes(text)));
      assert(!transcript[0].includes(otherChatText));
    } else assert(transcript[0].includes(otherChatText));
    const message=store.message(id,{kind:'assistant',roleId:participant.id,roleName:participant.name,locationId:'local',
      workflowRunId:context.workflowContextRunId,workflowTitle:context.workflowTitle,workflowPath:context.workflowPath,
      workflowAttemptId:context.workflowAttemptId,workflowSubmitted:true,status:'running',text:''});
    if (id===chat.id && !previousReceipt) {previousReceipt=message.id;await workerGate;}
    Object.assign(message,{status:'complete',text:resultText,stopConfirmed:true});
    store.save();services.agents.emit({chatId:id,message});
    return message;
  };
  await open({id:chat.id,projectId:chat.projectId});
  assert.equal(await js(`$('group-goal-new').hidden`),true);
  await js(`$('tools-close').click();`);
  assert.equal(await js(`$('tool-goal').hidden`),true);
  assert.equal(await js(`$('tool-workflow').hidden`),false);
  await js(`openGoalMode(chat());$('goal-input').value='Benchmark the fixture';$('goal-brief').open=true;$('goal-generate-criteria').click();`);
  assert.deepEqual(await js(`Array.from($('goal-leader').options, option=>option.value)`),[leader.id,worker.id]);
  await assert.rejects(invoke('group-goal-start',chat.id,{requestId:randomUUID(),goal:'Benchmark the fixture',leaderId:guest.id}),/当前群聊/);
  await eventually(()=>previewCalls===1);
  await js(`$('dialog-cancel').click()`);
  await eventually(()=>cancellations===1&&services.running.size===0);
  assert.equal(chat.workflowRuns,undefined);
  assert.equal(workerCalls,0);
  await js(`openGoalMode(chat());$('goal-input').value='Previous goal';$('goal-brief').open=true;$('goal-generate-criteria').click();`);
  await eventually(()=>previewCalls===2);
  await js(`$('goal-input').value='Benchmark the fixture';$('goal-input').dispatchEvent(new Event('input'));`);
  await eventually(()=>cancellations===2&&services.running.size===0);
  assert.equal(await js(`$('goal-criteria').children.length`),0);
  shouldDelay=false;
  previewFailures=2;
  const callsBeforeFailure=previewCalls;
  await js(`$('goal-generate-criteria').click()`);
  await eventually(()=>js(`$('goal-feedback').textContent.includes('workspace routing discovery failed')`));
  assert.match(await js(`$('goal-feedback').textContent`),/工作区路由/);
  assert.equal(previewCalls,callsBeforeFailure+2);
  assert.equal(chat.workflowRuns,undefined);
  previewFailures=1;
  await js(`$('goal-generate-criteria').click()`);
  await eventually(()=>js(`$('goal-criteria').children.length===1`));
  assert.equal(previewCalls,callsBeforeFailure+4);
  assert.equal(await js(`document.activeElement.closest('#goal-criteria')?.id`),'goal-criteria');
  assert.deepEqual(await js(`['99','100'].map(value=>{const input=$('goal-max-rounds');input.value=value;return input.validity.valid;})`),[true,false]);
  store.message(chat.id,{kind:'user',status:'accepted',text:launchUpdate});
  await js(`document.querySelector('#goal-draft details').open=true;$('goal-max-rounds').value='1';
    document.querySelector('#goal-criteria textarea').value=${JSON.stringify(edited)};$('dialog-form').requestSubmit()`);
  await eventually(()=>workerCalls===1 && chat.workflowRuns?.length===1);
  const run=chat.workflowRuns[0];
  const send=(text,mode)=>js(`api.send(${JSON.stringify({chatId:chat.id,text,mode,roleIds:[leader.id],rounds:1})})`);
  const firstQueued=await send(firstFollowUp,'queue');
  const secondQueued=await send(secondFollowUp,'interrupt');
  assert.equal(firstQueued.queued,true);
  assert.equal(secondQueued.queued,true);
  await assert.rejects(js(`api['queue-now'](${JSON.stringify(chat.id)},${JSON.stringify(secondQueued.queueId)})`),/待发送消息会保留/);
  assert.deepEqual(chat.inputQueue.map(entry=>entry.id),[firstQueued.queueId,secondQueued.queueId]);
  assert.equal(run.status,'running');
  assert(!historyFor(chat,{},true).some(message=>message.text===resultText||message.text===firstFollowUp));
  const input={requestId:run.requestId,goal:run.goal,leaderId:leader.id,criteria:[edited],maxRounds:1,initialApproach,
    roleSessionMode:run.roleSessionMode,handoffNote:run.handoffNote};
  assert.equal(await invoke('group-goal-start',chat.id,input),run.id);
  await assert.rejects(invoke('group-goal-start',chat.id,{...input,requestId:randomUUID()}));
  await assert.rejects(invoke('group-goal-start',chat.id,{...input,goal:'Different target'}));
  await assert.rejects(invoke('group-goal-accept',chat.id,run.id));
  assert.equal(chat.messages.filter(message=>message.workflowRunId===run.id&&message.kind==='user'&&!message.workflowInstruction).length,1);
  await eventually(()=>js(`Boolean(document.querySelector('[data-goal-action="edit"]'))`));
  await js(`document.querySelector('[data-goal-action="edit"]').click();$('goal-input').value=${JSON.stringify(revisedGoal)};
    $('goal-input').dispatchEvent(new Event('input'));document.querySelector('#goal-criteria textarea').value=${JSON.stringify(revised)};
    $('dialog-form').requestSubmit();`);
  await eventually(()=>run.pendingEdit?.goal===revisedGoal);
  assert.equal(run.goal,input.goal);
  store.message(chat.id,{kind:'user',status:'accepted',text:laterMessage});
  releaseWorker();
  await eventually(()=>run.publishedAt&&followUps.length===2&&!services.running.has(chat.id));
  assert.deepEqual(followUps,[firstFollowUp,secondFollowUp]);
  assert.deepEqual(chat.roleIds,[leader.id,worker.id]);
  assert.equal(run.stopReason,'budget');
  assert.equal(run.goal,revisedGoal);
  assert.equal(run.pendingEdit,undefined);
  assert.equal(run.criteria[0].text,revised);
  assert.equal(run.criteria[0].state,'open');
  assert.deepEqual(run.attempts[0].priority,{domain:assignment.domain,duty:assignment.duty,tier:2,weight:3});
  assert.equal(await invoke('group-goal-start',chat.id,input),run.id);
  await eventually(()=>js(`$('group-goal-run').textContent.includes(${JSON.stringify(revised)})`));
  assert.match(await js(`$('group-goal-run').textContent`),/第 2 档 · 权重 3/);
  assert.equal(await js(`$('group-workflow-form').hidden`),true);
  assert.equal(await js(`document.querySelector('[data-goal-receipt]').textContent`),'查看原始回复');
  assert.equal(await js(`document.querySelector('[data-goal-action="follow"]')===null`),true);
  await js(`document.querySelector('[data-goal-action="output"]').click()`);
  await eventually(()=>js(`toolMode==='activity'&&activityView?.output.includes(${JSON.stringify(leaderLog)})`));
  assert.equal(await js(`$('activity-role').value`),leader.id);
  assert.match(await js(`$('activity-run').selectedOptions[0].textContent`),/检查本轮结果/);
  assert.equal(await js(`$('messages').textContent.includes(${JSON.stringify(leaderLog)})`),false);
  await js(`$('activity-role').value=${JSON.stringify(guest.id)};$('activity-role').dispatchEvent(new Event('change'))`);
  await eventually(()=>js(`activityView?.output.includes(${JSON.stringify(resultText)})`));
  assert.match(await js(`$('activity-run').selectedOptions[0].textContent`),/执行目标任务/);
  await js(`openTools('workflow',${JSON.stringify(run.id)})`);
  if (window) {
    window.webContents.setZoomFactor(4);
    try {
      await eventually(()=>js(`innerWidth<450&&$('group-goal-run').clientWidth>0`));
      assert.equal(await js(`$('group-goal-run').scrollWidth <= $('group-goal-run').clientWidth+1`),true);
    } finally {window.webContents.setZoomFactor(1);}
  }
  await js(`document.querySelector('[data-goal-action="accept"]').click()`);
  await eventually(()=>run.acceptedAt);
  assert.deepEqual(await invoke('group-goal-accept',chat.id,run.id),{runId:run.id,acceptedAt:run.acceptedAt});
  await assert.rejects(invoke('group-goal-accept',other.id,run.id));
  assert.equal(run.stopReason,'budget');
  assert.equal(chat.messages.filter(message=>message.workflowRunId===run.id&&message.workflowResult).length,1);
  const persisted=store.persisted().chats.find(item=>item.id===chat.id);
  assert.equal(persisted.workflowRuns[0].acceptedAt,run.acceptedAt);
  assert.equal(persisted.messages.filter(message=>message.workflowResult).length,1);
  const previousPreviewCalls=previewCalls;
  await js(`openGoalMode(chat(),chat().workflowRuns[0]);$('goal-input').value='Check discovery';
    document.querySelector('#goal-criteria button').click();$('dialog-form').requestSubmit();`);
  await eventually(()=>chat.workflowRuns[1]?.publishedAt);
  assert.equal(previewCalls,previousPreviewCalls);
  assert.equal(chat.workflowRuns[1].criteria[0].implicit,true);
  assert.equal(chat.workflowRuns[1].parentRunId,run.id);
  assert.equal(chat.workflowRuns[0].acceptedAt,run.acceptedAt);
  await assert.rejects(invoke('group-goal-start',other.id,{...input,requestId:randomUUID(),parentRunId:run.id}));
  const start=store.save;
  store.save=()=>{throw new Error('Fixture storage unavailable');};
  try {await assert.rejects(invoke('group-goal-start',other.id,{...input,requestId:randomUUID()}));}
  finally {store.save=start;}
  assert.equal(other.workflowRuns.length,0);
  assert.deepEqual(other.messages.map(message=>message.text),[otherChatText]);
  const crossChat=await invoke('group-goal-start',other.id,{...input,maxRounds:99,requestId:randomUUID()});
  await eventually(()=>other.workflowRuns[0]?.stopReason==='decision'&&!services.running.has(other.id));
  assert.equal(other.workflowRuns[0].round,0);
  await open({id:other.id,projectId:other.projectId});
  await js(`$('tools-close').click()`);
  await eventually(()=>js(`!$('chat-banner').hidden&&$('chat-banner').textContent.includes(${JSON.stringify(blockedQuestion)})`));
  await js(`$('stop-running-workflow').click()`);
  assert.match(await js(`$('dialog-body').textContent`),/Where is the fixture input stored/);
  assert.match(await js(`$('dialog-body').textContent`),/The benchmark needs the input location to run/);
  await js(`$('goal-guidance').value=${JSON.stringify(partialGuidance)};$('dialog-form').requestSubmit();`);
  await eventually(()=>other.workflowRuns[0].blocker?.question===remainingQuestion&&!services.running.has(other.id));
  assert.equal(other.workflowRuns[0].round,0);
  await eventually(()=>js(`$('chat-banner').textContent.includes(${JSON.stringify(remainingQuestion)})`));
  await js(`$('stop-running-workflow').click()`);
  const feedback=await js(`$('dialog-body').textContent`);
  assert(feedback.includes(remainingQuestion));
  assert(feedback.includes(remainingExplanation));
  assert(feedback.includes(partialGuidance));
  store.save=()=>{throw new Error('Fixture resume could not be saved');};
  try {
    await js(`$('goal-guidance').value=${JSON.stringify(finalGuidance)};$('dialog-form').requestSubmit();`);
    await eventually(()=>js(`!$('goal-resume-error').hidden&&$('goal-resume-error').textContent.includes('Fixture resume could not be saved')`));
    assert.equal(await js(`$('goal-guidance').value`),finalGuidance);
  } finally {store.save=start;}
  await js(`$('dialog-form').requestSubmit()`);
  await eventually(()=>other.workflowRuns[0]?.publishedAt);
  assert.equal(other.workflowRuns[0].id,crossChat);
  assert.equal(other.workflowRuns[0].maxRounds,99);
  assert.equal(other.workflowRuns[0].criteria[0].state,'unknown');
  assert.equal(other.workflowRuns[0].criteria[0].evidence.length,0);
  assert.equal(workerCalls,3);
  if (window) {
    const loaded=new Promise(resolve=>window.webContents.once('did-finish-load',resolve));
    window.webContents.reload();
    await loaded;
    await eventually(()=>js(`Boolean(state?.chats.find(item=>item.id===${JSON.stringify(chat.id)}))`));
    await open({id:chat.id,projectId:chat.projectId});
    assert.equal(await js(`$('group-workflow-select').value`),'');
    assert.equal(await js(`$('group-workflow-form').hidden`),false);
    await js(`openTools('workflow',${JSON.stringify(run.id)})`);
    assert.match(await js(`$('group-goal-run').textContent`),/已由你验收/);
    assert.equal(await js(`document.querySelector('[data-goal-action="accept"]')===null`),true);
  }
}

module.exports={run};
