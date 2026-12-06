const {createHash} = require('node:crypto');
const {validate} = require('./graph-workflow.cjs');
const {sourceIds} = require('./group-workflows.cjs');
const {canModerate} = require('./workflow.cjs');
const {catalog} = require('./workflow-ratings.js');
const {validatePlannedGraph,authoring,example} = require('./structured-workflow-plan.cjs');
const {authoring:batchAuthoring} = require('./workflow-items.cjs');
const {workflowReuse} = require('./native-sessions.cjs');

const revisionFor = definition => createHash('sha256').update(JSON.stringify(definition)).digest('hex');
const matchesRevision = (definition, revision) => typeof revision === 'string' && revisionFor(definition) === revision;
const editable = definition => definition.structured === true;
const id = {type:'string',description:'Workflow ID returned by workflow_list.'};
const tool = (name,description,properties={}) => ({name,description,inputSchema:{type:'object',properties,
  required:Object.keys(properties),additionalProperties:false}});
const summaryField = {type:'string',description:'Explain the draft in the user language in up to 500 characters.'};
const tools = [
  tool('workflow_list','List saved workflows, available roles and conversations, and instructions and an example for drafting a workflow.'),
  tool('workflow_propose_create','Submit a new editable workflow draft in this chat for the user to review and save.',{
    summary:summaryField,
    draft:{type:'object',description:'New graph with title, entry, and nodes. See the authoring rules and example from workflow_list.'}}),
  tool('workflow_read','Read the current editable workflow definition and its revision.',{workflowId:id}),
  tool('workflow_propose_update','Submit an updated workflow draft for user review in this chat.',{workflowId:id,
    revision:{type:'string',description:'Revision returned by workflow_read.'},
    summary:summaryField,
    draft:{type:'object',description:'Complete updated definition from workflow_read. Preserve unchanged fields, IDs, positions, itemPlan and counted loop ranges.'}}),
];

const instruction = 'When the user asks to create a workflow in this chat, call workflow_list for the graph format and available references, then call workflow_propose_create to deliver the editable draft in the chat. For changes to a saved workflow use workflow_list, workflow_read and workflow_propose_update. Preserve parts the user did not ask to change. The user reviews and saves the draft; report it as a proposal.';

function availableReferences(store, chat) {
  const project = store.get('projects',chat.projectId);
  const roles = store.state.roles.filter(role=>{
    if (!canModerate(role)||!project.directories.some(dir=>dir.locationId===role.locationId)) return false;
    const location=store.state.locations.find(item=>item.id===role.locationId);
    return location?.type==='local'||(location?.os==='linux'&&role.provider==='native');
  }).map(role=>({id:role.id,name:role.name,local:role.locationId==='local'}));
  const chats = store.state.chats.filter(item=>item.projectId===chat.projectId&&!item.workflow&&!item.disbandedAt)
    .map(item=>({id:item.id,name:item.name,current:item.id===chat.id}));
  return {roles,chats};
}

function createWorkflowEditTools({store, chatId, roleId, taskId, signal, emit}) {
  const availableChat = () => store.state.chats.find(chat=>chat.id===chatId&&!chat.workflow&&!chat.disbandedAt&&chat.roleIds.includes(roleId));
  if (!taskId || !availableChat()) return;

  const proposals = new Map();
  return {tools,call(name,args) {
    const chat = availableChat();
    if (signal.aborted || !chat) throw new Error('本群工作流工具当前不可用。');
    const definitions = (chat.workflowDefinitions||[]).filter(editable);
    if (name==='workflow_list') {
      return {
        workflows:definitions.map(definition=>({id:definition.id,title:definition.title})),
        ...availableReferences(store,chat), authoring, example, routingLabels:catalog(store.state.workflowPriorities),
      };
    }
    const create = name==='workflow_propose_create';
    const definition = create?undefined:definitions.find(item=>item.id===args?.workflowId);
    if (!create && !definition) throw new Error('找不到本群的新版工作流。请先查看本群工作流列表。');
    if (name==='workflow_read') return {definition,revision:revisionFor(definition),batchAuthoring};
    const summary=typeof args?.summary==='string'?args.summary.trim():'';
    if (!summary||summary.length>500) throw new Error('请填写草稿说明，最多 500 字。');
    let proposal;
    if (create) {
      const references = availableReferences(store,chat);
      const moderatorRoleId = args.draft?.moderatorRoleId ?? references.roles.find(role=>role.id===roleId)?.id;
      const draft = validatePlannedGraph({...args.draft,moderatorRoleId},references);
      proposal = {operation:'create',draft};
    } else {
      if (name!=='workflow_propose_update') throw new Error('无法识别工作流工具。');
      if (!matchesRevision(definition,args.revision)) throw new Error('工作流已更新，请重新读取后再提交修改稿。');
      if (args.draft?.structured!==true) throw new Error('修改稿必须是新版画板。');
      const session = args.draft.roleSessionMode===undefined&&args.draft.reuseRoleSessions===undefined?workflowReuse(definition):{};
      const draft = validate({...session,...args.draft});
      if (sourceIds(draft).some(source=>!store.state.chats.some(item=>item.id===source))) {
        throw new Error('有来源群聊已删除，请重新选择。');
      }
      proposal = {definitionId:definition.id,revision:args.revision,draft};
    }
    const key = create?`create:${proposal.draft.title}`:definition.id;
    const existing=proposals.get(key);
    const signature=JSON.stringify([proposal,summary]);
    if (existing?.signature===signature) return existing.result;
    if (existing) throw new Error('本轮已为这个工作流提交草稿。');
    const author=store.state.roles.find(role=>role.id===roleId)?.name || 'AI';
    const updatedAt=chat.updatedAt;
    let message;
    try {
      const action = create?`提议创建工作流「${proposal.draft.title}」`:`提议修改「${definition.title}」`;
      message=store.message(chatId,{kind:'system',status:'complete',text:`${author} ${action}\n${summary}`,workflowProposal:proposal});
    } catch (error) {
      if (chat.messages.at(-1)?.workflowProposal===proposal) chat.messages.pop();
      chat.updatedAt=updatedAt;
      throw error;
    }
    const result={status:'proposed',messageId:message.id};
    proposals.set(key,{signature,result});
    emit({chatId,message});
    return result;
  }};
}

module.exports = {createWorkflowEditTools,instruction,matchesRevision};
