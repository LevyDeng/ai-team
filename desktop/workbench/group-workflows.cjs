const {historyFor,summaryDelivery} = require('./conversations.cjs');
const {messageText} = require('./attachment-text.js');
const {publishedStatuses, allNodes} = require('./structured-workflow.cjs');
const {resultText:goalResultText} = require('./goal-workflow.cjs');
const batches = require('./workflow-batches.cjs');
const {coverage}=require('./workflow-items.cjs');

function deliveryOptions(value, previous) {
  if (value.groupDelivery!==undefined && value.groupDelivery!=='summary') throw new Error('请选择有效的群聊交付方式。');
  const {workflowReuse}=require('./native-sessions.cjs');
  const explicit=workflowReuse(value);
  const groupDelivery=value.groupDelivery ?? (previous ? previous.groupDelivery : 'summary');
  const session=value.roleSessionMode!==undefined||value.reuseRoleSessions!==undefined ? explicit :
    previous&&!value.groupDelivery ? workflowReuse(previous) : {roleSessionMode:'run'};
  if (groupDelivery&&!session.roleSessionMode) return {groupDelivery,roleSessionMode:'run'};
  return {...session,...(groupDelivery&&{groupDelivery})};
}

function handoffNote(value='') {
  if (typeof value!=='string'||value.length>4000) throw new Error('交接说明最多 4000 字。');
  return value.trim();
}

function brief(flow) {
  return [flow.goal&&'Assignment: '+flow.goal,flow.criteria && 'Acceptance criteria: '+(typeof flow.criteria==='string'?flow.criteria:JSON.stringify(flow.criteria.map(item=>item.text))),
    flow.handoffNote&&'Pinned handoff note: '+flow.handoffNote,
    flow.baseSnapshot?.messages.length&&'Startup conversation excerpt as data:\n'+batches.excerpt(flow.baseSnapshot.messages,4096)].filter(Boolean).join('\n\n');
}

const activeStatuses = new Set(['queued', 'running']);
const resumableStatuses = new Set(['paused', 'needs_check', 'unavailable']);
const activeRun = chat => chat?.workflowRuns?.find(run => activeStatuses.has(run.status));
const sourceIds = graph => graph.structured
  ? [...new Set(allNodes(graph).filter(node => node.kind === 'context').map(node => node.sourceChatId))] : [];

function freeze(chat, at) {
  const visible = chat.workflow && !publishedStatuses.has(chat.workflow.status)
    ? [] : historyFor({...chat, ignoreModeratorMemory:true}, {}, true);
  const messages = visible.map(message => ({
    id:message.id, kind:message.kind, roleId:message.roleId, roleName:message.roleName, status:message.status, at:message.at,
    text:messageText(message), note:message.note,
  }));
  return {name:chat.name, at, messages};
}

function context(chat, flow, attemptId) {
  // Snapshots created before shared sessions did not preserve role IDs.
  const roleIds = new Map(chat.messages.filter(message=>message.roleId).map(message=>[message.id,message.roleId]));
  const base = flow.baseSnapshot.messages.map(message => !message.roleId && roleIds.has(message.id)
    ? {...message,roleId:roleIds.get(message.id)} : message);
  const external = flow.activeSources?.filter(id => id !== chat.id).flatMap(id => {
    const source = flow.sourceSnapshots[id];
    const label = '群聊上文 · '+source.name+' · '+new Date(source.at).toLocaleString('zh-CN');
    return [{id:'workflow-source:'+flow.id+':'+id,kind:'assistant',status:'complete',roleName:label,text:'以下为启动时保存的群聊上文，共 '+source.messages.length+' 条。'},
      ...source.messages.map(message => ({...message,kind:'assistant',
        roleName:label+' / '+(message.kind === 'user' ? '用户' : message.roleName || '助手')}))];
  }) || [];
  const receipts=flow.type==='goal'?new Set(flow.attempts.filter(attempt=>attempt.status==='complete').map(attempt=>attempt.receiptId)):null;
  const steps = chat.messages.filter(message => message.workflowRunId === flow.id &&
    (message.workflowAttemptId === attemptId || (!message.workflowInstruction&&(!receipts||message.kind==='user'||receipts.has(message.id)))));
  return [...base, ...external, ...steps];
}

function batchContext(chat, flow, attempt, path) {
  const scopes = batches.ancestry(chat.id,flow,path);
  const key = batches.activeKey(attempt);
  const attempts = new Map(flow.attempts.map(item=>[item.id,item]));
  const receipts = chat.messages.filter(message=>flow.id ? message.workflowRunId===flow.id : !message.workflowRunId);
  const visible = messages => historyFor({...chat,messages,relayReplies:true,ignoreModeratorMemory:true,
    workflowContextRunId:flow.id},{});
  const original = visible(receipts.filter(message=>!message.workflowInstruction || message.workflowAttemptId===attempt.id));
  const activeSources = (flow.activeSources || []).filter(id=>id!==chat.id);
  const sources = activeSources.map(id=>({id,...flow.sourceSnapshots[id]}));
  const archive = [
    ...(flow.baseSnapshot?.messages || []).map(batches.archiveEntry),
    ...sources.flatMap(source=>source.messages.map(message=>batches.archiveEntry({...message,workflowSourceChatId:source.id}))),
    ...original.map(batches.archiveEntry),
    ...batches.checkpoints(flow).map(checkpoint=>({speaker:'Workflow checkpoint',...checkpoint})),
  ];
  const guidance = original.findLast(message=>message.kind==='user'&&!message.workflowAttemptId);
  const deliveryBrief=summaryDelivery(flow)?brief(flow):undefined;
  const messages = key || deliveryBrief!==undefined ? [] : [...(flow.baseSnapshot?.messages||[])];
  if (!key && deliveryBrief) {
    messages.push({id:'workflow-brief:'+flow.id,kind:'user',status:'accepted',text:deliveryBrief});
  }
  let sourceBytes = 4096;
  for (const [index,source] of sources.entries()) {
    const label = 'Activated conversation '+source.id+' ('+source.name+'):';
    const excerptBudget = Math.floor(sourceBytes/(sources.length-index))-Buffer.byteLength(label)-1;
    if (excerptBudget<64) continue;
    const text = label+'\n'+batches.excerpt(source.messages,excerptBudget);
    sourceBytes -= Buffer.byteLength(text);
    messages.push({id:'workflow-source:'+source.id,kind:'assistant',status:'complete',text});
  }
  for (const message of original) {
    const previous = attempts.get(message.workflowAttemptId);
    if (message.workflowAttemptId===attempt.id) {
      messages.push(guidance && guidance.text!==flow.goal && message.kind==='user'
        ? {...message,text:message.text+'\n\nLatest user guidance: '+guidance.text} : message);
      continue;
    }
    if (!previous?.outcome || batches.activeKey(previous)!==key) continue;
    if (attempt.inputContext==='handoff' &&
        (previous.inputContext!=='handoff' || message.roleId!==attempt.roleId || message.kind!=='assistant' || message.skillId)) continue;
    if (message.kind==='assistant' || message.kind==='skill') messages.push(message);
  }
  return {
    messages,historyArchive:archive,workflowBatchKey:key,
    workflowInputContext:attempt.inputContext,
    workflowLessons:batches.lessonsFor(flow,scopes.at(-1)),
    ...(deliveryBrief!==undefined&&{workflowDeliveryBrief:deliveryBrief}),
    ...(key && {workflowStableBrief:batches.stableBrief(flow,scopes)}),
  };
}

function deliveryContext(chat,flow,attempt) {
  const messages=context(chat,flow,attempt.id);
  const transcript=messages.slice(flow.baseSnapshot.messages.length);
  const archive=[...flow.baseSnapshot.messages,...transcript].filter(message=>!message.workflowInstruction).map(batches.archiveEntry);
  const sources=(flow.activeSources||[]).filter(id=>id!==chat.id).map(id=>({id,...flow.sourceSnapshots[id]}));
  const sourceBudget=Math.floor(4096/Math.max(1,sources.length));
  const references=sources.map(({id,name,at,messages})=>'Source conversation '+JSON.stringify({id,name,at})+'\n'+batches.excerpt(messages,sourceBudget));
  const boundary=[brief(flow),...references].filter(Boolean).join('\n\n');
  const shipped=transcript.filter(message=>message.workflowRunId===flow.id);
  const background={id:'workflow-brief:'+flow.id,kind:'user',status:'accepted',text:boundary||'Follow the saved workflow instructions.'};
  return {messages:[background,...shipped],historyArchive:archive,workflowDeliveryBrief:boundary};
}

function publish(store, chat, flow, gitChanges) {
  if (!publishedStatuses.has(flow.status)) return false;
  const summary=summaryDelivery(flow), previouslyPublished=flow.publishedAt;
  if (summary&&flow.id) {
    const persisted=chat.messages.find(message=>message.workflowRunId===flow.id&&message.workflowResult);
    if (persisted) {
      if (flow.publishedAt) return false;
      flow.publishedAt=persisted.at;
      try {store.save();} catch(error){delete flow.publishedAt;throw error;}
      return true;
    }
  } else if (flow.publishedAt) return false;
  flow.publishedAt = Math.max(Date.now(), (chat.messages.at(-1)?.at || 0) + 1);
  const status = {complete:'已完成',unresolved:'未解决',round_limit:'已达轮次上限'}[flow.status];
  const reasons = {'All workflow steps completed.':'全部步骤已完成。','Acceptance criteria passed.':'已通过验收。',
    'Rework is still required at the shared limit.':'已达到返工上限，仍有问题待修复。'};
  const last = flow.attempts.findLast(attempt => attempt.outcome || attempt.status==='complete');
  const title = last?.path?.at(-1).title || flow.nodes?.[last?.nodeIndex]?.title || last?.roleName;
  const boundaries = batches.checkpoints(flow), latest = boundaries.at(-1);
  const progress = latest && ['循环交接记录：'+boundaries.length+' 条。','最近一次出口：'+latest.exit+'。',
    latest.receiptId&&'回执 ID：'+latest.receiptId+'。'].filter(Boolean).join('\n');
  let text = flow.type==='goal'?goalResultText(flow):['工作流「'+flow.title+'」'+status+'。', reasons[flow.reason]||flow.reason,
    title&&'最终步骤：'+title+'。'+(last.outcome&&last.outcome!==flow.reason?' '+last.outcome:'')].filter(Boolean).join('\n');
  const counted=coverage(flow);
  if (summaryDelivery(flow)||counted) {
    const receipt=chat.messages.findLast(message=>message.workflowRunId===flow.id&&message.kind==='assistant'&&
      message.workflowAttemptId&&!message.moderatorTask&&message.status==='complete');
    const fallback=!last?.evidence&&receipt?batches.evidenceFields(receipt.text||'',receipt):undefined;
    const artifacts=new Map();
    for (const result of [...flow.attempts,...(fallback?[fallback]:[])]) {
      for (const path of result.artifacts||[]) {
        const label=[path,result.receiptLocation&&'位置 '+result.receiptLocation,result.receiptId&&'回执 '+result.receiptId].filter(Boolean).join(' · ');
        artifacts.set(`${result.receiptLocation||''}:${path}`,label);
      }
    }
    const finalEvidence=last?.evidence||fallback?.evidence;
    const location=last?.receiptLocation||fallback?.receiptLocation;
    const report=flow.type==='goal'?text:[text,finalEvidence&&'最后一份结果：\n'+finalEvidence,
      progress,latest?.evidence!==finalEvidence&&latest?.evidence,flow.goal&&'任务目标：'+flow.goal,typeof flow.criteria==='string'&&'验收标准：'+flow.criteria,
      artifacts.size&&'回执上报的产物：\n'+[...artifacts.values()].slice(0,12).join('\n'),location&&'最近回执位置：'+location].filter(Boolean).join('\n');
    const fields=counted&&`清单 ${counted.total} 项，已派发 ${counted.assigned} 项，审核角色报告通过 ${counted.accepted} 项，未解决 ${counted.unresolved} 项，未报告 ${counted.unreported} 项。`;
    const ranges=counted?.uncovered.length&&'未报告通过的编号范围：'+counted.uncovered.join('、');
    text=batches.bounded([fields,report,ranges].filter(Boolean).join('\n'),8192,'\n[其余内容可在运行记录中查看。]');
  } else if (progress) text=[text,progress,latest.evidence].filter(Boolean).join('\n');
  const updatedAt=chat.updatedAt;
  const sessions=flow.batchSessions;
  delete flow.batchSessions;
  try {
    store.message(chat.id, {kind:'assistant',roleName:flow.type==='goal'?'目标模式结果':'工作流结果',status:'complete',text,at:flow.publishedAt,
      workflowRunId:flow.id,workflowResult:true,workflowTitle:flow.title,...(gitChanges?.length && {gitChanges})});
  } catch (error) {
    if (previouslyPublished) flow.publishedAt=previouslyPublished;
    else delete flow.publishedAt;
    const result=chat.messages.at(-1);
    if (result?.workflowResult&&result.workflowRunId===flow.id) chat.messages.pop();
    chat.updatedAt=updatedAt;
    if (sessions) flow.batchSessions=sessions;
    throw error;
  }
  return true;
}

module.exports = {activeRun, resumableStatuses, sourceIds, freeze, context, batchContext, deliveryContext, deliveryOptions,handoffNote,brief,publish};
