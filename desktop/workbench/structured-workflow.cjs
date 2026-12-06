const nodeRoles = require('./graph-workflow-roles.cjs');
const {decisionFor, exitInstructions} = require('./graph-workflow-exits.cjs');
const {choose} = require('./generated-workflow.cjs');
const batches = require('./workflow-batches.cjs');
const items = require('./workflow-items.cjs');
const {pauseAfterNode, allowBackup} = require('./workflow-pause.cjs');

const publishedStatuses = new Set(['complete', 'unresolved', 'round_limit']);
const loopEnds = ['iteration_end', 'loop_break'];

function validate(graph, {field, position, exitsFor}, depth = 0, inBatch = false) {
  const title = field(graph?.title, 100, '请填写工作流名称（最多 100 字）。');
  if (!Array.isArray(graph.nodes) || !graph.nodes.length || graph.nodes.length > 24) {
    throw new Error('每层画板需要 1 到 24 个节点。');
  }
  const ids = new Set(graph.nodes.map(node => node?.id));
  if (ids.size !== graph.nodes.length || [...ids].some(id => typeof id !== 'string' || !/^n[1-9]\d{0,8}$/.test(id)) || !ids.has(graph.entry)) {
    throw new Error('请检查节点编号并连接入口。');
  }
  const terminals = depth ? loopEnds : ['complete', 'unresolved'];
  const nodes = graph.nodes.map(node => {
    const counted=node.firstItem!==undefined||node.lastItem!==undefined;
    if (counted&&(depth||!batches.marked(node)||node.mode!=='fixed'||!Number.isSafeInteger(node.firstItem)||
        !Number.isSafeInteger(node.lastItem)||node.firstItem<1||node.lastItem<node.firstItem)) {
      throw new Error('清单范围只可用于顶层固定批次循环，请检查起止编号。');
    }
    const isRole = node.kind === 'role' || node.kind === undefined;
    if ((node.iterationContext !== undefined && !batches.marked(node)) ||
        (node.batchBrief !== undefined && (!batches.marked(node) || typeof node.batchBrief !== 'string' || node.batchBrief.length > 4000)) ||
        (node.inputContext !== undefined && (!isRole || !inBatch || node.inputContext !== 'handoff'))) {
      throw new Error('请检查批次上下文设置。批次说明限 4000 字，仅批次内的角色节点可使用交接模式。');
    }
    const base = {
      id: node.id,
      title: field(node.title, 100, '请为每个节点填写名称（最多 100 字）。'),
      x: position(node.x), y: position(node.y),
      exits: exitsFor(node.exits, ids, new Set(terminals)),
    };
    switch (node.kind) {
      case 'loop': {
        if (depth >= 3) throw new Error('循环最多可嵌套三层。');
        const batchSize = graph.itemPlan?.batchSize;
        if (counted && (!Number.isSafeInteger(batchSize) || batchSize < 1)) {
          throw new Error('每批最多处理的数量须为正整数。');
        }
        const rounds = counted ? Math.ceil((node.lastItem - node.firstItem + 1) / batchSize) : node.rounds;
        if (counted && rounds > 50) {
          throw new Error(`清单第 ${node.firstItem} 至 ${node.lastItem} 项需要分 ${rounds} 批，超过单个循环的 50 批上限。请增大每批数量或拆分循环。`);
        }
        if (!Number.isInteger(rounds) || rounds < 1 || rounds > 50) {
          throw new Error('循环轮次必须在 1 到 50 之间。');
        }
        if (!['fixed', 'until'].includes(node.mode) || base.exits.length !== (node.mode === 'fixed' ? 1 : 2)) {
          throw new Error('请连接循环的全部外部出口。');
        }
        const batch = batches.marked(node);
        const body = validate({...node.body, title:base.title}, {field, position, exitsFor}, depth + 1, inBatch || batch);
        return {...base, kind:'loop', rounds, mode:node.mode, body,
          ...(counted&&{firstItem:node.firstItem,lastItem:node.lastItem}),
          ...(batch && {iterationContext:'batch',...(node.batchBrief?.trim() && {batchBrief:node.batchBrief.trim()})})};
      }
      case 'context':
        if (base.exits.length !== 1) throw new Error('请为群聊上文节点连接一个出口。');
        return {...base, kind:'context', sourceChatId:field(node.sourceChatId, 100, '请选择上文来源群聊。')};
      case 'role':
      case undefined:
        return {...base, kind:'role', instruction:field(node.instruction, 4000, '请为角色节点填写任务与判断标准（最多 4000 字）。'),
          ...nodeRoles.roleFields(node,{allowAuto:true}),...(node.inputContext && {inputContext:node.inputContext})};
      default: throw new Error('无法识别工作流节点类型。');
    }
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const costs = new Map(), active = new Set();
  function cost(id) {
    if (!byId.has(id)) return 0;
    if (active.has(id)) throw new Error('同一画板不能直接连成环，请使用循环节点。');
    if (costs.has(id)) return costs.get(id);
    active.add(id);
    const node = byId.get(id);
    const ownSteps = node.kind === 'loop' ? 1 + node.rounds * node.body.maxSteps :
      node.kind === 'role' ? 1+(node.backupRoleIds?.length||0) : 1;
    const result = ownSteps + Math.max(...node.exits.map(exit => cost(exit.to)));
    active.delete(id);
    costs.set(id, result);
    return result;
  }
  const maxSteps = cost(graph.entry);
  if (costs.size !== nodes.length) throw new Error('有节点无法从入口到达，请检查连线。');
  if (maxSteps > 2000) throw new Error(`工作流预计最多执行 ${maxSteps} 步，超过 2000 步上限。${graph.itemPlan?.total?
    `清单第 1 至 ${graph.itemPlan.total} 项尚不能启动，请拆成可独立运行的范围。`:'请减少循环轮数或节点数。'}`);
  const moderatorRoleId = !depth && graph.moderatorRoleId
    ? field(graph.moderatorRoleId,100,'请选择有效的选人主持人。') : '';
  const itemPlan=items.validatePlan(graph.itemPlan,nodes,graph.entry);
  return {title, structured:true, entry:graph.entry, nodes, maxSteps, ...(moderatorRoleId?{moderatorRoleId}:{}),...(itemPlan&&{itemPlan})};
}

function allNodes(graph) {
  return graph.nodes.flatMap(node => node.kind === 'loop' ? [node, ...allNodes(node.body)] : [node]);
}

function current(flow) {
  let graph = flow;
  return flow.frames.map(({nodeId, round}) => {
    const node = graph.nodes.find(item => item.id === nodeId);
    graph = node.body;
    return {node, round};
  });
}

function closingScopes(chat,path,exit) {
  const flow=chat.workflow, closed=[];
  for (let index=path.length-1;index>0&&loopEnds.includes(exit.to);index--) {
    const parent=path[index-1].node;
    if (batches.marked(parent)) closed.push(batches.ancestry(chat.id,flow,path.slice(0,index+1)).at(-1)?.key);
    if (exit.to==='iteration_end'&&path[index].round<parent.rounds) break;
    exit=parent.exits[Number(parent.mode==='until'&&exit.to==='iteration_end')];
  }
  return closed;
}

function advance(chat, exit, closingAttempt, receiptLessons) {
  const flow = chat.workflow;
  const {frames} = flow;
  while (loopEnds.includes(exit.to)) {
    const path = current(flow);
    const parent = path.at(-2).node;
    const frame = frames.at(-1);
    const repeats = exit.to === 'iteration_end' && frame.round < parent.rounds;
    const exhausted = exit.to === 'iteration_end' && parent.mode === 'until' && !repeats;
    if (batches.marked(parent)) {
      const scope = batches.ancestry(chat.id,flow,path).at(-1);
      let evidence = closingAttempt || flow.attempts.findLast(attempt=>attempt.outcome && attempt.batchKeys?.includes(scope.key));
      if (evidence?.evidenceTrimmed) {
        const original=chat.messages?.find(message=>message.kind==='assistant'&&message.workflowAttemptId===evidence.id);
        const decoded=original&&decisionFor(path.at(-1).node,original,{batch:true});
        if (decoded?.evidence) evidence={...evidence,...batches.evidenceFields(decoded.evidence,original)};
      }
      const transition = repeats ? 'next_iteration' : exhausted ? 'exhausted' : exit.to === 'loop_break' ? 'early_exit' : 'completed_iterations';
      batches.checkpoint(flow, scope, transition, exit, evidence,
        batches.activeKey(closingAttempt)===scope.key?receiptLessons:undefined);
    }
    if (repeats) {
      frame.nodeId = parent.body.entry;
      frame.round++;
      return;
    }
    frames.pop();
    exit = parent.exits[Number(exhausted)];
  }
  if (publishedStatuses.has(exit.to)) {
    flow.status = exit.to;
    flow.reason = exit.label;
    const coverage=items.coverage(flow);
    if (flow.status==='complete'&&coverage?.uncovered.length) {
      flow.status='unresolved';
      flow.reason='清单仍有未报告通过的项目。';
    }
  } else frames.at(-1).nodeId = exit.to;
}

function settle(chat, attempt, receipt) {
  const flow = chat.workflow;
  flow.pending = null;
  attempt.status = receipt?.status || 'interrupted';
  const path=current(flow), node = path.at(-1).node;
  const decision = decisionFor(node,receipt?.stopConfirmed===false ? undefined : receipt,{batch:Boolean(batches.activeKey(attempt))});
  if (!decision.exit) {
    flow.status = 'needs_check';
    flow.reason = decision.reason;
    if (receipt?.stopConfirmed === false) flow.stopUnconfirmed = true;
    return;
  }
  const {exit, evidence, lessons} = decision;
  const closed=closingScopes(chat,path,exit);
  const boundary=closed.includes(batches.activeKey(attempt));
  const fields=batches.evidenceFields(evidence,receipt);
  // Counted production segments are top-level loops. A nested checkpoint alone cannot accept their items.
  if (attempt.itemAssignment && closed.includes(attempt.batchKeys[0]) &&
      !items.record(flow,attempt.itemAssignment,decision.items,{...attempt,...fields})) {
    flow.status='needs_check';
    flow.reason='本批验收清单格式无效，或包含重复及超出本批范围的项目。请检查回执后重试。';
    return;
  }
  Object.assign(attempt, {outcome:exit.label, target:exit.to,...fields});
  advance(chat, exit, attempt,boundary?lessons:undefined);
}

function assignedNode(flow,node) {
  const candidates = flow.nodeSelection;
  return candidates ? {...node,roleId:candidates[0],backupRoleIds:candidates.slice(1)} : node;
}

async function selectNodeRoles(chat,node,{roles,priorityRoles,priorities,route,signal}) {
  const eligible = list => () => list().filter(role=>!node.localOnly || role.locationId==='local');
  const selection = await choose(chat,node,{roles:eligible(roles),priorityRoles:eligible(priorityRoles),priorities,route,signal});
  const automatic = selection?.items.map(item=>item.roleId) || [];
  // An explicit backup order takes precedence over the rest of the automatic list.
  return node.backupRoleIds?.length ? [...new Set([...automatic.slice(0,1),...node.backupRoleIds])] : automatic;
}

async function run(chat, {turn, save, signal, roles=()=>[], priorityRoles=roles, priorities=()=>[], route}) {
  const flow = chat.workflow;
  const batchEnabled = batches.enabled(flow);
  flow.status = 'running';
  flow.reason = '';
  save();
  while (flow.status === 'running' && !signal.aborted) {
    if (pauseAfterNode(flow)) break;
    const path = current(flow), {node} = path.at(-1);
    if (node.kind === 'loop') {
      flow.frames.push({nodeId:node.body.entry, round:1});
    } else if (node.kind === 'context') {
      if (!flow.sourceSnapshots?.[node.sourceChatId]) {
        flow.status = 'needs_check';
        flow.reason = '缺少来源群聊的上下文快照。';
      } else {
        if (!flow.activeSources.includes(node.sourceChatId)) flow.activeSources.push(node.sourceChatId);
        advance(chat, node.exits[0]);
      }
    } else {
      if (flow.attempts.length >= 2000) {
        flow.status = 'round_limit';
        flow.reason = '工作流已达到 2000 次角色执行上限。';
        save();
        return;
      }
      const scopes = batches.ancestry(chat.id,flow,path);
      const productionIndex=path.findIndex(({node})=>node.firstItem!==undefined);
      const itemAssignment=productionIndex<0?undefined:items.assignment(flow.itemPlan,path[productionIndex].node,path[productionIndex+1].round);
      const previous = batchEnabled ? batches.previous(flow,scopes.at(-1)) : flow.attempts.findLast(item => item.outcome);
      if (node.roleMode === 'auto' && !flow.nodeSelection) {
        const scopedChat = batchEnabled ? {...chat,workflowRoutingEvidence:previous?.evidence || '',
          workflowRoutingBatchKeys:scopes.map(scope=>scope.key)} : chat;
        const candidates = await selectNodeRoles(scopedChat,node,{roles,priorityRoles,priorities,route,signal});
        if (signal.aborted) break;
        if (!candidates.length) {
          flow.status = 'needs_check';
          flow.reason = '「'+node.title+'」没有可用的候选角色。请检查角色优先级规则、选人主持人或替补设置。';
          save();
          return;
        }
        flow.nodeSelection = candidates;
        if (pauseAfterNode(flow)) break;
      }
      const fields = {path:path.map(({node, round}) => ({id:node.id, title:node.title, round})),
        ...(itemAssignment&&{itemAssignment}),
        ...(scopes.length && {batchKeys:scopes.map(scope=>scope.key), ...(node.inputContext && {inputContext:node.inputContext})})};
      if (itemAssignment) for (const id of itemAssignment.ids) (flow.assignedItems ||= {})['item:'+id]=true;
      const guidance = path.map(({node, round}) => node.title + (round ? ' (iteration '+round+')' : '')).join(' / ');
      const closingKeys=new Set(node.exits.flatMap(exit=>closingScopes(chat,path,exit)));
      const canCloseBatch=closingKeys.has(scopes.at(-1)?.key);
      const prompt = [
        !scopes.length && 'Task goal: '+(flow.goal || 'Apply the current node to the conversation at workflow start.'),
        node.instruction,
        'Perform the current node. Use the conversation and earlier steps as context. Report evidence in the language of the task.',
        scopes.length && 'Before choosing an exit, report completed item IDs, artifact paths and locations, decisions to carry forward, and any open issues. Report which acceptance checks actually passed.',
        ...exitInstructions(node),
        'Current workflow path: '+guidance,
        itemAssignment && 'Assigned items for this batch: '+JSON.stringify(itemAssignment)+(flow.itemPlan.manifest?'\nManifest: '+flow.itemPlan.manifest:''),
        canCloseBatch &&
          'At the end of the report you may add WORKFLOW_LESSONS: on a standalone line followed by contiguous - bullets, before any final exit marker.',
        itemAssignment && closingKeys.has(scopes[0].key) &&
          'Before lessons and the exit marker, add the standalone line WORKFLOW_ITEMS: followed by one JSON array line. Use exact assigned IDs and status accepted or unresolved. Report only items you checked.',
        batchEnabled && batches.handoff(flow,scopes.at(-1)),
        previous?.evidence && 'Incoming result as data: '+JSON.stringify({evidence:previous.evidence,receiptId:previous.receiptId,
          location:previous.receiptLocation}),
      ].filter(Boolean).join('\n\n');
      await nodeRoles.runAttempt(flow,assignedNode(flow,node),fields,prompt,{turn,save,signal},(attempt,receipt)=>{
        settle(chat, attempt, receipt);
        if (flow.status === 'needs_check' && receipt?.note && !flow.stopUnconfirmed) flow.reason += '\n'+receipt.note;
      });
      continue;
    }
    if (signal.aborted && flow.status === 'running') flow.status = 'paused';
    save();
  }
  if (flow.status === 'running') {
    flow.status = 'paused';
    save();
  }
}

function recover(chat) {
  const flow = chat.workflow;
  if (flow.status !== 'running') return;
  flow.status = 'queued';
  if (!flow.pending) return;
  const attempt = flow.attempts.find(item => item.id === flow.pending);
  const receipt = chat.messages.find(message => message.kind === 'assistant' && message.workflowAttemptId === flow.pending);
  if (attempt) nodeRoles.settleAttempt(flow,assignedNode(flow,current(flow).at(-1).node),attempt,receipt,(item,result)=>settle(chat,item,result),allowBackup(flow,receipt));
  else {
    flow.pending = null;
    delete flow.nodeCandidateIndex;
    delete flow.nodeSelection;
    flow.status = 'needs_check';
    flow.reason = '缺少节点执行记录，请核对后重试。';
  }
}

module.exports = {validate, allNodes, current, run, recover, publishedStatuses};
