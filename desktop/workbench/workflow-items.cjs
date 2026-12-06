const authoring = [
  'For independently acceptable outputs, mark fixed outer production loops with iterationContext:"batch".',
  'Choose the batch size when the user leaves it open: one complex item, 3–5 medium items or 10–15 light items per batch, reducing the size for costly review. Keep coupled edits together and honor explicit user choices.',
  'For known finite coverage add root itemPlan:{total,batchSize,manifest?,ids?}. Set total to the number of items requested for this workflow. The manifest is the user-supplied reference, and ids are the selected items as ordered distinct strings.',
  'When the user requests part of a larger source, keep the original selection in the task instructions and include the selected identifiers in ids when known. When only a count is known, use one-based ordinals.',
  'Give each sequential fixed production loop firstItem and lastItem (one-based positions in this workflow plan, inclusive), covering all requested items. The workflow calculates rounds from the range and batch size, with at most 50 batches per loop. For example, 253 at five per batch needs ranges 1–250 and 251–253.',
  'Keep inner repair loops unmarked. Use an unresolved exit for exhausted rework. For an unknown-size manifest specify the source and completion condition, with an explicit unresolved exit if the scope cannot be finished.',
].join(' ');

function validatePlan(plan, nodes, entry) {
  const segments=nodes.filter(node=>node.firstItem!==undefined);
  if (plan===undefined && !segments.length) return undefined;
  const {total,batchSize,manifest,ids}=plan||{};
  if (!Number.isSafeInteger(total)||total<1||total>=Number.MAX_SAFE_INTEGER||!Number.isSafeInteger(batchSize)||batchSize<1 ||
      (manifest!==undefined&&(typeof manifest!=='string'||!manifest.trim()||manifest.length>1000)) ||
      (ids!==undefined&&(!Array.isArray(ids)||ids.length!==total||new Set(ids).size!==total||ids.some(id=>typeof id!=='string'||!id.trim()||id.length>100)))) {
    throw new Error('请检查清单总数、每批数量、清单引用和项目编号。');
  }
  segments.sort((a,b)=>a.firstItem-b.firstItem);
  let next=1;
  for (const segment of segments) {
    if (segment.firstItem!==next || segment.lastItem>total) {
      throw new Error(`请检查从第 ${next} 项开始的范围，确保清单中的每项都只分配一次。`);
    }
    for (let round=1;round<=segment.rounds;round++) {
      const first=segment.firstItem+(round-1)*batchSize, last=Math.min(segment.lastItem,first+batchSize-1);
      // Keep explicit assignment IDs within the existing per-turn prompt budget.
      if ((last-first+1)*4>16384||Buffer.byteLength(JSON.stringify(assignment(plan,segment,round)))>16384) {
        throw new Error(`第 ${first} 至 ${last} 项的编号超出单批输入预算，请减小每批数量。`);
      }
    }
    next=segment.lastItem+1;
  }
  if (next!==total+1) throw new Error(`清单尚未覆盖第 ${next} 至 ${total} 项。`);
  const byId=new Map(nodes.map(node=>[node.id,node]));
  const seen=new Set();
  function visit(id,index) {
    const key=id+':'+index;
    if (seen.has(key)) return;
    seen.add(key);
    if (id==='unresolved') return;
    if (id==='complete'&&index===segments.length) return;
    const node=byId.get(id);
    if (!node || node.firstItem!==undefined&&segments[index]!==node) throw new Error('每条成功路径均须按顺序经过所有清单生产区间。');
    for (const exit of node.exits) visit(exit.to,index+Number(node.firstItem!==undefined));
  }
  visit(entry,0);
  return {total,batchSize,...(manifest&&{manifest:manifest.trim()}),...(ids&&{ids:[...ids]})};
}

function assignment(plan,node,round) {
  const first=node.firstItem+(round-1)*plan.batchSize;
  const last=Math.min(node.lastItem,first+plan.batchSize-1);
  return {first,last,ids:Array.from({length:last-first+1},(_,index)=>plan.ids?.[first+index-1]||String(first+index))};
}

function record(flow, assignment, items, attempt) {
  if (!assignment || items===undefined) return true;
  if (!Array.isArray(items)||new Set(items.map(item=>item?.id)).size!==items.length ||
      items.some(item=>!assignment.ids.includes(item?.id)||!['accepted','unresolved'].includes(item.status)||
        Object.keys(item).some(key=>!['id','status'].includes(key)))) return false;
  const outcomes=flow.itemOutcomes ||= {};
  const sequence=flow.attempts.length;
  for (const {id,status} of items) {
    const key='item:'+id;
    if (outcomes[key]?.sequence>=sequence) continue;
    outcomes[key]={status,position:assignment.first+assignment.ids.indexOf(id),sequence,attemptId:attempt.id,receiptId:attempt.receiptId};
  }
  return true;
}

function coverage(flow) {
  if (!flow.itemPlan) return undefined;
  const {total}=flow.itemPlan, reported=Object.values(flow.itemOutcomes||{});
  const passed=reported.filter(item=>item.status==='accepted').map(item=>item.position).sort((a,b)=>a-b);
  const uncovered=[];
  let next=1;
  for (const position of [...passed,total+1]) {
    if (next<position) uncovered.push(next===position-1?String(next):`${next}–${position-1}`);
    next=position+1;
  }
  return {total,assigned:Object.keys(flow.assignedItems||{}).length,accepted:passed.length,
    unresolved:reported.length-passed.length,unreported:total-reported.length,uncovered};
}

module.exports={authoring,validatePlan,assignment,record,coverage};
