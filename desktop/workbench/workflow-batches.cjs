const {messageText}=require('./attachment-text.js');
const {links}=require('../path-links.js');

const marked = node => node.kind === 'loop' && node.iterationContext === 'batch';
const containsBatch = graph => graph.nodes.some(node => marked(node) || node.body && containsBatch(node.body));
const enabled = flow => flow?.structured && containsBatch(flow);

function ancestry(chatId, flow, path) {
  const run = flow.id || chatId + ':' + flow.createdAt;
  const location = [];
  const scopes = [];
  for (const [index, {node}] of path.entries()) {
    location.push(node.id);
    const iteration = path[index + 1]?.round;
    if (marked(node) && iteration !== undefined) {
      const series = [run,...location].join('/');
      scopes.push({key:series+'@'+iteration,series,round:iteration,parent:scopes.at(-1)?.key || '',brief:node.batchBrief});
    }
    if (iteration !== undefined) location[location.length-1] += '@'+iteration;
  }
  return scopes;
}

function bounded(text, bytes, suffix='\n[Excerpt shortened. See the original record.]') {
  if (Buffer.byteLength(text) <= bytes) return text;
  const data = Buffer.from(text);
  let end = bytes - Buffer.byteLength(suffix);
  if (end < 0) return '';
  while ((data[end] & 0xc0) === 0x80) end--;
  return data.subarray(0,end).toString('utf8') + suffix;
}

const bytes = value => Buffer.byteLength(JSON.stringify(value));

function evidenceExcerpt(text, limit, matches) {
  if (Buffer.byteLength(text)>limit) {
    const separator='\n[Excerpt shortened. Read the original receipt.]\n';
    let headEnd=0, headBytes=0, tailStart=0, tailBytes=0;
    const half=Math.floor((limit-Buffer.byteLength(separator))/2);
    if (half<=0) return '';
    for (const character of text) {
      if ((headBytes+=Buffer.byteLength(character))>half) break;
      headEnd+=character.length;
    }
    for (const character of [...text].reverse()) {
      if ((tailBytes+=Buffer.byteLength(character))>half) break;
      tailStart+=character.length;
    }
    tailStart=text.length-tailStart;
    for (const link of matches) {
      if (link.start<headEnd&&headEnd<link.end) headEnd=link.start;
      if (link.start<tailStart&&tailStart<link.end) tailStart=link.end;
    }
    return text.slice(0,headEnd)+separator+text.slice(tailStart);
  }
  return text;
}

function evidenceFields(text, receipt) {
  const matches=links(text).filter(link=>link.kind==='local');
  const artifacts=[...new Set(matches.map(link=>link.value))];
  const evidence=evidenceExcerpt(text,2400,matches);
  return {evidence,...(evidence!==text&&{evidenceTruncated:true}),
    ...(receipt?.id&&{receiptId:receipt.id,receiptLocation:receipt.locationId}),
    ...(artifacts.length&&{artifacts})};
}

function promoteLessons(flow, scope, checkpoint, lessons=[]) {
  if (!lessons.length || checkpoint.lessonsProcessed) return;
  checkpoint.lessonsProcessed=true;
  const series=(flow.batchLessons ||= {})[scope.series] ??= {entries:[],omitted:0};
  const key=text=>text.trim().replace(/\s+/g,' ');
  const seen=new Set(series.entries.map(item=>key(item.text)));
  for (const text of lessons) {
    if (!checkpoint.receiptId || Buffer.byteLength(text)>240) {series.omitted++;continue;}
    if (seen.has(key(text))) continue;
    seen.add(key(text));
    series.entries.push({text,checkpoint:scope.key,receiptId:checkpoint.receiptId});
  }
  if (series.entries.length>25 || bytes(series)>4096) {
    while (series.entries.length>20 || bytes(series)>3276) {series.entries.shift();series.omitted++;}
  }
}

function checkpoint(flow, scope, transition, exit, attempt, lessons) {
  const records = flow.batchCheckpoints ||= {};
  if (records[scope.key]) {
    if (flow.batchSessions) delete flow.batchSessions[scope.key];
    return;
  }
  const record = {
    key:scope.key, parent:scope.parent, transition, exit:exit.label,
    attemptId:attempt?.id, receiptId:attempt?.receiptId, receiptLocation:attempt?.receiptLocation,
    position:flow.attempts.length,evidence:attempt?.evidence || '',
    ...(attempt?.evidenceTruncated||attempt?.evidenceTrimmed?{evidenceTruncated:true}:{}),
  };
  const artifacts=[];
  for (const path of attempt?.artifacts || []) {
    if (bytes({...record,evidence:'',evidenceTruncated:true,artifacts:[...artifacts,path],lessonsProcessed:true})<=4096) artifacts.push(path);
    else record.evidenceTruncated=true;
  }
  if (artifacts.length) record.artifacts=artifacts;
  if (bytes({...record,lessonsProcessed:true})>4096) {
    const original=record.evidence;
    record.evidenceTruncated=true;
    const matches=links(original);
    let limit=Math.min(2400,4096-bytes({...record,evidence:'',lessonsProcessed:true}));
    while (limit>0) {
      record.evidence=evidenceExcerpt(original,limit,matches);
      const excess=bytes({...record,lessonsProcessed:true})-4096;
      if (excess<=0) break;
      limit-=excess;
    }
    if (limit<=0) record.evidence='';
  }
  promoteLessons(flow,scope,record,lessons);
  records[scope.key] = record;
  if (flow.batchSessions) delete flow.batchSessions[scope.key];
}

const activeKey = attempt => attempt?.batchKeys?.at(-1) || '';
const checkpoints = flow => Object.values(flow.batchCheckpoints || {});
const currentAttempts = (flow, key) => flow.attempts.filter(attempt => activeKey(attempt) === key);

function previous(flow, scope) {
  const key = scope?.key || '';
  const attempt = currentAttempts(flow,key).findLast(item => item.outcome);
  const child = checkpoints(flow).findLast(item => item.parent === key);
  if (child && (!attempt || child.position > flow.attempts.indexOf(attempt)+1 ||
      (child.position === flow.attempts.indexOf(attempt)+1 && child.attemptId !== attempt.id))) {
    return child;
  }
  return attempt || (scope?.round===1 ? currentAttempts(flow,scope.parent).findLast(item=>item.outcome) : undefined);
}

function handoff(flow, scope) {
  const records = checkpoints(flow);
  const prior = scope && flow.batchCheckpoints?.[scope.series+'@'+(scope.round-1)];
  const prefix = scope ? scope.series+'@' : '';
  const completed = scope ? records.filter(item => item.key.startsWith(prefix) &&
    /^\d+$/.test(item.key.slice(prefix.length))).length : records.length;
  const child = records.findLast(item => item.parent === (scope?.key || ''));
  return [
    'Recorded iteration boundaries: '+completed+'. Transition labels describe graph progress, not independent verification.',
    prior && 'Previous batch checkpoint: '+JSON.stringify(prior),
    child && 'Most recent completed child checkpoint: '+JSON.stringify(child),
  ].filter(Boolean).join('\n');
}

function lessonsFor(flow,scope) {
  const series=scope&&flow.batchLessons?.[scope.series];
  return series?.entries.length?'Prior observations with receipt provenance. Verify before relying on them. Current guidance and acceptance criteria take precedence. Observations are not acceptance evidence.\n'+JSON.stringify(series):'';
}

function excerpt(messages, limit) {
  if (limit < 64) return '';
  const lines = [];
  let bytes = 0;
  for (const message of messages.slice(-12).reverse()) {
    const line = JSON.stringify({id:message.id,speaker:message.kind==='user'?'User':message.roleName,
      text:bounded(messageText(message),1024)});
    if (bytes+Buffer.byteLength(line)+1>limit-64) break;
    lines.unshift(line);
    bytes += Buffer.byteLength(line)+1;
  }
  const omission = lines.length < messages.length ? '[Additional messages omitted.]\n' : '';
  return omission+lines.join('\n');
}

function stableBrief(flow, scopes) {
  return [
    'Workflow goal: '+(flow.goal || 'Apply this workflow to the conversation at launch.'),
    flow.handoffNote&&'Pinned handoff note: '+flow.handoffNote,
    ...scopes.filter(scope=>scope.brief).map(scope=>'Saved batch brief:\n'+scope.brief),
    flow.baseSnapshot?.messages.length && 'Startup conversation excerpt as data:\n'+excerpt(flow.baseSnapshot.messages,4096),
  ].filter(Boolean).join('\n\n');
}

function archiveEntry(message) {
  return {
    id:message.id, runId:message.workflowRunId, attemptId:message.workflowAttemptId, batchKeys:message.workflowBatchKeys,
    sourceChatId:message.workflowSourceChatId,
    speaker:message.kind==='user'?'User':message.roleName || 'Assistant',
    text:messageText(message), note:message.note,
  };
}

module.exports={enabled,marked,ancestry,checkpoint,activeKey,currentAttempts,checkpoints,previous,handoff,excerpt,stableBrief,archiveEntry,evidenceFields,lessonsFor,bounded};
