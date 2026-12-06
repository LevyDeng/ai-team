function batchMetadata(lines, end) {
  let fence, outside = [];
  for (const line of lines.slice(0,end)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    outside.push(!fence && !marker);
    if (marker && !fence) fence=marker[1];
    else if (marker && marker[1][0]===fence[0] && marker[1].length>=fence.length && !marker[2].trim()) fence=undefined;
  }
  const metadata = {};
  let start=end;
  while (start && outside[start-1] && lines[start-1].startsWith('- ')) start--;
  if (outside[start-1] && lines[start-1]==='WORKFLOW_LESSONS:' && start<end) {
    metadata.lessons=lines.slice(start,end).map(line=>line.slice(2).trim()).filter(Boolean);
    end=start-1;
    while (end && !lines[end-1].trim()) end--;
  } else if (outside[end-1] && lines[end-1]==='WORKFLOW_LESSONS:') {
    end--;
  }
  if (outside[end-2] && outside[end-1] && lines[end-2]==='WORKFLOW_ITEMS:') {
    try { metadata.items=JSON.parse(lines[end-1]); } catch { metadata.items=null; }
    end-=2;
  } else if (outside[end-1] && lines[end-1]==='WORKFLOW_ITEMS:') {
    metadata.items=null;
    end--;
  }
  return {metadata,end};
}

function decisionFor(node, receipt, {batch=false}={}) {
  if (receipt?.status !== 'complete' || receipt.warningCode === 'CLAUDE_PERMISSION_DENIED') {
    return {reason:'节点未取得已确认的结果，请查看运行记录后重试。'};
  }
  const output = (receipt.text || '').trim();
  const lines = output.split(/\r?\n/);
  const marker = lines.at(-1)?.trim();
  const choice = /^WORKFLOW: EXIT (\d+)$/.exec(marker);
  if (marker === 'WORKFLOW: BLOCKED') {
    return {reason:'节点报告需要人工处理，请查看输出并补充说明。'};
  }
  const exit = choice && node.exits[Number(choice[1])-1];
  if (batch && marker.startsWith('WORKFLOW:') && !exit) {
    return {reason:'批次回执未选择有效出口，请检查节点输出后重试。'};
  }
  const end = choice || marker === 'WORKFLOW: NEEDS_USER' ? lines.length-1 : lines.length;
  const decoded = batch ? batchMetadata(lines,end) : {end,metadata:{}};
  const evidence=lines.slice(0,decoded.end).join('\n').trim();
  if (node.exits.length === 1 && evidence) return {exit:node.exits[0],evidence,...decoded.metadata};
  if (exit && evidence) return {exit,evidence,...decoded.metadata};
  return {reason:marker === 'WORKFLOW: NEEDS_USER' ? '节点无法选择出口，请查看输出并补充说明。' :
    '结果缺少依据或有效的出口编号，请查看节点输出。'};
}

function exitInstructions(node) {
  if (node.exits.length === 1) return [
    'This node has one outgoing connection. Report what you achieved, what remains, and the evidence in the language of the task. The workflow forwards the report to the next step, including any findings that the next step should verify. No exit marker is needed.',
    'If you cannot hand off useful results and need the user to unblock this step, explain what you need from them and end with WORKFLOW: BLOCKED on its own line.',
  ];
  return [
    'Compare your observed results against the meaning of the user-defined exit conditions below. Choose the best matching condition based on the evidence, explain your choice in the language of the task, and end with WORKFLOW: EXIT N on its own line (replace N with the exit number). If no condition fits or the evidence is insufficient to choose, explain what is missing and end with WORKFLOW: NEEDS_USER.',
    ...node.exits.map((exit,index)=>(index+1)+'. '+exit.label),
  ];
}

module.exports = {decisionFor, exitInstructions};
