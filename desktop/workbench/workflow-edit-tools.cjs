const {createHash} = require('node:crypto');
const {validate} = require('./graph-workflow.cjs');
const {sourceIds} = require('./group-workflows.cjs');
const {canModerate} = require('./workflow.cjs');

const revisionFor = definition => createHash('sha256').update(JSON.stringify(definition)).digest('hex');
const matchesRevision = (definition, revision) => typeof revision === 'string' && revisionFor(definition) === revision;
const editable = definition => definition.structured === true;
const id = {type:'string',description:'Workflow ID returned by workflow_list.'};
const tool = (name,description,properties={}) => ({name,description,inputSchema:{type:'object',properties,
  required:Object.keys(properties),additionalProperties:false}});
const tools = [
  tool('workflow_list','List saved editable workflows in this chat and the role and conversation references available for editing.'),
  tool('workflow_read','Read the current editable workflow definition and its revision.',{workflowId:id}),
  tool('workflow_propose_update','Submit an updated workflow draft for user review in this chat.',{workflowId:id,
    revision:{type:'string',description:'Revision returned by workflow_read.'},
    summary:{type:'string',description:'Explain the changes in the user language in up to 500 characters.'},
    draft:{type:'object',description:'Complete updated definition from workflow_read. Preserve unchanged fields, IDs, positions, itemPlan and counted loop ranges.'}}),
];

const instruction = 'When the user asks to change a saved workflow in this chat, use workflow_list and workflow_read, then use workflow_propose_update to leave an editable draft in the chat. Preserve parts the user did not ask to change. The user reviews and saves the draft; report it as a proposal.';

function createWorkflowEditTools({store, chatId, roleId, taskId, signal, emit}) {
  const availableChat = () => store.state.chats.find(chat=>chat.id===chatId && !chat.workflow && !chat.disbandedAt && chat.roleIds.length>1);
  const canEdit = chat => chat?.roleIds.includes(roleId) && (chat.workflowDefinitions||[]).some(editable);
  if (!taskId || !canEdit(availableChat())) return;

  const proposals = new Map();
  return {tools,call(name,args) {
    const chat = availableChat();
    if (signal.aborted || !canEdit(chat)) throw new Error('本群工作流修改工具当前不可用。');
    const definitions = chat.workflowDefinitions.filter(editable);
    if (name==='workflow_list') {
      const project=store.get('projects',chat.projectId);
      const roles=store.state.roles.filter(role=>{
        if (!canModerate(role)||!project.directories.some(dir=>dir.locationId===role.locationId)) return false;
        const location=store.state.locations.find(item=>item.id===role.locationId);
        return location?.type==='local'||(location?.os==='linux'&&role.provider==='native');
      });
      return {
        workflows:definitions.map(definition=>({id:definition.id,title:definition.title})),
        roles:roles.map(role=>({id:role.id,name:role.name,local:role.locationId==='local'})),
        chats:store.state.chats.filter(item=>item.projectId===chat.projectId&&!item.workflow&&!item.disbandedAt)
          .map(item=>({id:item.id,name:item.name})),
      };
    }
    const definition=definitions.find(item=>item.id===args?.workflowId);
    if (!definition) throw new Error('找不到本群的新版工作流。请先查看本群工作流列表。');
    if (name==='workflow_read') return {definition,revision:revisionFor(definition),batchAuthoring:require('./workflow-items.cjs').authoring};
    if (name!=='workflow_propose_update') throw new Error('无法识别工作流工具。');
    if (!matchesRevision(definition,args.revision)) throw new Error('工作流已更新，请重新读取后再提交修改稿。');
    const summary=typeof args.summary==='string'?args.summary.trim():'';
    if (!summary||summary.length>500) throw new Error('请填写修改说明，最多 500 字。');
    if (args.draft?.structured!==true) throw new Error('修改稿必须是新版画板。');
    const session=args.draft.roleSessionMode===undefined&&args.draft.reuseRoleSessions===undefined
      ? require('./native-sessions.cjs').workflowReuse(definition) : {};
    const draft=validate({...session,...args.draft});
    if (sourceIds(draft).some(source=>!store.state.chats.some(item=>item.id===source))) {
      throw new Error('有来源群聊已删除，请重新选择。');
    }
    const proposal={definitionId:definition.id,revision:args.revision,draft};
    const existing=proposals.get(definition.id);
    const signature=JSON.stringify([proposal,summary]);
    if (existing?.signature===signature) return existing.result;
    if (existing) throw new Error('本轮已为这个工作流提交修改稿。');
    const author=store.state.roles.find(role=>role.id===roleId)?.name || 'AI';
    const updatedAt=chat.updatedAt;
    let message;
    try {
      message=store.message(chatId,{kind:'system',status:'complete',text:`${author} 提议修改「${definition.title}」\n${summary}`,workflowProposal:proposal});
    } catch (error) {
      if (chat.messages.at(-1)?.workflowProposal===proposal) chat.messages.pop();
      chat.updatedAt=updatedAt;
      throw error;
    }
    const result={status:'proposed',messageId:message.id};
    proposals.set(definition.id,{signature,result});
    emit({chatId,message});
    return result;
  }};
}

module.exports = {createWorkflowEditTools,instruction,matchesRevision};
