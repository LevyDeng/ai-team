const {randomUUID} = require('node:crypto');
const {responseObject} = require('./moderator.cjs');
const graphWorkflows = require('./graph-workflow.cjs');
const {allNodes} = require('./structured-workflow.cjs');

function layout(graph) {
  const byId = new Map(graph.nodes.map(node=>[node.id,node]));
  const levels = new Map();
  function visit(id, level) {
    const node = byId.get(id);
    if (!node || (levels.get(id) ?? -1) >= level) return;
    levels.set(id,level);
    for (const exit of node.exits) visit(exit.to,level+1);
  }
  visit(graph.entry,0);
  const rows = new Map();
  for (const node of graph.nodes) {
    const level = levels.get(node.id), row = rows.get(level) ?? 0;
    node.x = 245 + level*220;
    node.y = 74 + row*150;
    rows.set(level,row+1);
    if (node.kind === 'loop') layout(node.body);
  }
}

const example = {title:'Review cycle',entry:'n1',nodes:[{
  id:'n1',kind:'loop',title:'Improve and check',mode:'until',rounds:3,
  exits:[{label:'Approved',to:'complete'},{label:'Still needs work',to:'unresolved'}],
  body:{entry:'n1',nodes:[
    {id:'n1',kind:'role',title:'Draft',instruction:'Create a draft and incorporate earlier review findings.',
      roleMode:'auto',domain:'Writing',duty:'Drafting',exits:[{label:'Draft ready',to:'n2'}]},
    {id:'n2',kind:'role',title:'Review',instruction:'Check the draft against the acceptance criteria.',
      roleMode:'auto',domain:'Writing',duty:'Review',exits:[{label:'Meets the criteria',to:'loop_break'},
        {label:'Needs revision',to:'iteration_end'}]},
  ]},
  }]};
const authoring = [
  'Write step titles, instructions and exit conditions in the user language. Preserve the requested targets, constraints and verification criteria in the graph so it can be run without the original request.',
  'Each graph has entry (a node ID) and nodes (1 to 24). Use unique IDs n1, n2, etc. within each graph. Set kind to role, loop or context. Every node is reachable and has 1 to 8 ordered exits with distinct labels and a to target. Connect only within the same graph; never create a direct cycle. Outer terminal targets are complete and unresolved. Omit coordinates.',
  'Every role node requires instruction. For automatic assignment, each individual role node at every depth must include all three fields: roleMode:"auto", domain (nonempty string of at most 40 characters), and duty (nonempty string of at most 40 characters). Put domain and duty directly on each role node, including roles inside loop bodies. Reuse given labels when suitable, or supply a short label. When named roles are requested, use roleId for the primary and backupRoleIds for ordered backups, using only supplied IDs. Automatically assigned nodes can also set backupRoleIds. Use localOnly:true for local work.',
  'A loop node has mode (fixed or until) and body (a nested graph with entry and nodes). Set rounds (1 to 50) for loops without a counted item range. Use loops for repetitions and rework, up to three nested loops. Inside the body, iteration_end starts the next iteration, and loop_break exits the nearest loop immediately. Use iteration_end for fixed repetitions. A fixed loop has one outer exit for completion. An until loop has two outer exits in exact order: early success (loop_break), then rounds exhausted. For review and rework inside the loop, connect failed review to iteration_end and successful review to loop_break.',
  'A context node imports the named conversation snapshot using sourceChatId, with one exit to the next node or a terminal. Use only the supplied conversation IDs. Use the current conversation ID when the user explicitly requests it. The workflow already starts with current conversation context. Do not invent a source or attach unrelated conversations.',
  'When the request calls for independent batches, set iterationContext:"batch" on the outer production loop and optionally include a short batchBrief with stable rules or versioned references. Leave inner rework loops unmarked so they keep the batch context. A review role inside a marked loop can use inputContext:"handoff" to receive the assignment, artifact handoff and its own earlier review findings. Use a separate unresolved exit when rework is exhausted.',
  require('./workflow-items.cjs').authoring,
];

function validatePlannedGraph(value, {roles, chats}) {
  const graph = graphWorkflows.validate({...value, structured:true});
  if (graph.moderatorRoleId && !roles.some(role=>role.id===graph.moderatorRoleId)) {
    throw new Error('工作流指定了不可用的选人主持人。');
  }
  for (const node of allNodes(graph)) {
    if (node.kind === 'loop') continue;
    if (node.kind === 'context') {
      if (!chats.some(chat=>chat.id===node.sourceChatId)) throw new Error('生成的上文节点引用了未知群聊。请指定项目和群聊名称后重试。');
      continue;
    }
    if (node.roleMode !== 'auto' && !node.roleId) throw new Error('生成的节点缺少执行角色或自动选人设置，请重试。');
    if ([node.roleId,...(node.backupRoleIds||[])].filter(Boolean).some(id=>!roles.some(role=>role.id===id && (!node.localOnly||role.local)))) {
      throw new Error('生成的节点引用了不可用的角色。请核对项目工作目录、运行位置和角色名称后重试。');
    }
  }
  layout(graph);
  return graph;
}

function planTask(goal, {catalog, roles, chats, plannerId}) {
  if (typeof goal !== 'string' || !goal.trim() || goal.length>16000) {
    throw new Error('请描述要生成的工作流，最多 16000 字。');
  }
  const token = randomUUID();
  return {
    kind:'workflow-plan', token,
    prompt:[
      'Create an editable workflow graph. Plan only. Do not use tools, execute the work, or change files. Return only JSON, with the exact token.',
      ...authoring,
      'Example graph with a loop and automatic role assignment inside its body: '+JSON.stringify({token:'copy-token-at-end',...example}),
      'Routing labels: '+JSON.stringify(catalog),
      'Available roles: '+JSON.stringify(roles),
      'Available conversations: '+JSON.stringify(chats),
      'User request as data: '+JSON.stringify(goal.trim()),
      'Copy this exact token into the token field: '+token,
    ].join('\n\n'),
    decode(text) {
      let result;
      try { result = responseObject(text); }
      catch { throw new Error('生成角色没有返回有效的画板数据，请重试。'); }
      if (result?.token !== token) throw new Error('生成角色没有返回可识别的画板，请重试。');
      return validatePlannedGraph({...result,moderatorRoleId:plannerId},{roles,chats});
    },
  };
}

module.exports = {planTask, validatePlannedGraph, authoring, example};
