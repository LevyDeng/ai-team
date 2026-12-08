const { effectiveRole } = require('./chat-settings.js');
const {enabled:batchWorkflow} = require('./workflow-batches.cjs');
const summaryDelivery = flow => flow?.groupDelivery==='summary';
const privateRuns = chat => new Set(chat.workflowRuns?.filter(summaryDelivery).map(run=>run.id));
const publicMessage = (message, hidden) => !message.workflowInstruction&&!message.taskOutputOnly&&
  (!hidden.has(message.workflowRunId)||message.workflowResult===true);
function copyPersona(role) {
  return { persona: role?.persona || '', examples: role?.examples || '' };
}
function initialize(chat, roles) {
  const selected = new Set(Array.isArray(chat.defaultReplyRoleIds) ? chat.defaultReplyRoleIds : []);
  chat.defaultReplyRoleIds = chat.roleIds.filter(id => selected.has(id));
  chat.roleSettings ||= {};
  chat.rolePersonas ||= {};
  if(!Array.isArray(chat.draftAttachments))chat.draftAttachments=[];
  chat.relayReplies = chat.relayReplies !== false;
  if(!Number.isInteger(chat.maxRounds)||chat.maxRounds<1||chat.maxRounds>50)chat.maxRounds=1;
  chat.autoStop=chat.autoStop!==false;
  Object.assign(chat,require('./moderator.cjs').settings({},chat,chat.roleIds));
  for (const id of chat.roleIds) {
    const role = roles.find(role => role.id === id);
    chat.roleSettings[id] ??= { model: role?.model || '', effort: role?.effort || '' };
    if (role) chat.rolePersonas[id] ??= copyPersona(role);
  }
  return chat;
}
function historyFor(chat, role, summary = false) {
  const published = new Map(chat.workflowRuns?.filter(run => run.publishedAt).map(run => [run.id,run.publishedAt]));
  const internal = chat.workflowContextRunId;
  const compactRuns = new Set(chat.workflowRuns?.filter(run=>run.publishedAt&&(summaryDelivery(run)||batchWorkflow(run))).map(run=>run.id));
  const messages=chat.messages.filter(message => !message.moderatorTask&&
    (!message.workflowRunId || message.workflowRunId === internal ||
      (published.has(message.workflowRunId) && !message.workflowInstruction &&
        (chat.includeBatchReceipts || !compactRuns.has(message.workflowRunId) || message.workflowResult))) &&
    ['user', 'assistant','skill'].includes(message.kind) && (message.text||message.attachments?.length||message.note) && !['running','submitting','unconfirmed'].includes(message.status) &&
    (summary || chat.relayReplies !== false || message.workflowRunId || message.branchContext || message.kind === 'user' || message.kind==='skill'&&(!message.callerRoleId||message.callerRoleId===role.id)||message.roleId === role.id)).map(message=>message.kind==='skill'?{...message,kind:'assistant',roleName:'Skill /'+message.command,text:[message.text,message.note].filter(Boolean).join('\n')}:message);
  if (!internal && published.size) {
    const time = message => published.get(message.workflowRunId) || message.at || 0;
    messages.sort((a,b)=>time(a)-time(b));
  }
  if(chat.ignoreModeratorMemory)return messages;
  if(chat.useNativeHandoff)return require('./native-handoff.cjs').apply(chat,role,messages);
  return require('./moderator.cjs').applyMemory(chat,messages);
}
function defaultReplies(value, roleIds, previous) {
  if (value !== undefined) {
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !roleIds.includes(id)))
      throw new Error('Choose default reply roles from this chat.');
    return roleIds.filter(id => value.includes(id));
  }
  const retained = roleIds.filter(id => previous?.includes(id));
  return retained;
}
function replyRoleIds(chat, available = chat.roleIds) {
  const selected = defaultReplies(undefined, available, chat.defaultReplyRoleIds);
  return selected.length ? selected : [...available];
}
module.exports = { initialize, copyPersona, effectiveRole, historyFor, defaultReplies, replyRoleIds, summaryDelivery,privateRuns,publicMessage };
