const limit = (value, size) => String(value || '').slice(-size);
function terminal(state, text) { state.terminal = limit((state.terminal || '') + text, 128 * 1024); }
function thinking(state, id, text, append = false, complete = false) {
  state.thinkingParts ||= {};
  state.thinkingParts[id] = limit((append ? state.thinkingParts[id] || '' : '') + text, 32 * 1024);
  state.thinking = limit(Object.values(state.thinkingParts).join('\n\n'), 64 * 1024);
  if (complete && !state.thinkingLogged?.[id]) {
    state.thinkingLogged ||= {}; state.thinkingLogged[id] = true;
    terminal(state, '\r\n[Reasoning summary]\r\n' + state.thinkingParts[id] + '\r\n');
  }
}
function activity(state, id, title, status, paths) {
  state.activities ||= [];
  const item = state.activities.find(item => item.id === id);
  const details = { title, status };
  const files = paths?.filter(value => typeof value === 'string' && value.length <= 4096).slice(0, 32);
  if (files?.length) details.paths = files;
  if (item) Object.assign(item, details); else state.activities.push({ id, ...details });
  state.activities = state.activities.slice(-80);
  return item || state.activities.at(-1);
}
function textContent(content) {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : []).filter(item => item?.type === 'text').map(item => item.text || '').join('\n');
}

// Keep only the tail in lazy details. The offset is private to the running process.
const lengths = new WeakMap();
const maxOutputBytes = 32 * 1024;
function toolOutput(tool, text, append = false) {
  if (typeof text !== 'string') return '';
  const previous = tool.output || '';
  const offset = lengths.get(tool) || 0;
  const extendsSnapshot = !append && text.slice(offset - previous.length, offset) === previous;
  const delta = extendsSnapshot ? text.slice(offset) : text;
  const value = append ? previous + text : text;
  lengths.set(tool, append ? offset + text.length : text.length);
  const bytes = Buffer.from(value);
  const truncated = bytes.length > maxOutputBytes || (append && tool.outputTruncated);
  let start = Math.max(0, bytes.length - maxOutputBytes);
  while ((bytes[start] & 0xc0) === 0x80) start++;
  tool.output = bytes.toString('utf8', start);
  tool.outputLines = tool.output ? tool.output.split('\n').length - Number(tool.output.endsWith('\n')) : 0;
  if (truncated) tool.outputTruncated = true;
  else delete tool.outputTruncated;
  if (delta || previous !== tool.output) tool.outputVersion = (tool.outputVersion || 0) + 1;
  return delta;
}
function normalizePlanStatus(raw) {
  const value = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (['done', 'completed', 'complete'].includes(value)) return 'done';
  if (['in_progress', 'inprogress', 'running', 'active'].includes(value)) return 'in_progress';
  if (['failed', 'error'].includes(value)) return 'failed';
  if (['skipped', 'cancelled', 'canceled'].includes(value)) return 'skipped';
  return 'pending';
}

function normalizePlanSteps(raw, redact = x => String(x || '')) {
  if (!Array.isArray(raw)) return [];
  const steps = [];
  for (const item of raw.slice(0, 20)) {
    const title = typeof item?.title === 'string' ? item.title
      : typeof item?.step === 'string' ? item.step
      : typeof item?.content === 'string' ? item.content
      : typeof item?.text === 'string' ? item.text
      : '';
    const cleaned = redact(title.replace(/\s+/g, ' ').trim()).slice(0, 200);
    if (!cleaned) continue;
    const status = typeof item?.completed === 'boolean'
      ? (item.completed ? 'done' : 'pending')
      : normalizePlanStatus(item?.status);
    steps.push({ title: cleaned, status });
  }
  return steps;
}

function recordInteraction(state, entry) {
  if (!entry || !Array.isArray(entry.items) || !entry.items.length) return;
  state.interactions ||= [];
  state.interactions.push({
    title: String(entry.title || '交互提问').slice(0, 120),
    status: entry.status === 'answered' ? 'answered' : 'skipped',
    items: entry.items.slice(0, 12).map(item => ({
      ...(item.header ? { header: String(item.header).slice(0, 120) } : {}),
      question: String(item.question || '').slice(0, 1000),
      answers: item.secret
        ? (item.answers?.length ? ['••••••'] : [])
        : (Array.isArray(item.answers) ? item.answers.map(v => String(v).slice(0, 1000)).filter(Boolean).slice(0, 20) : []),
      ...(item.secret ? { secret: true } : {}),
    })),
  });
  state.interactions = state.interactions.slice(-20);
}

function parseActivity(engine, event, state) {
  let changed = false;
  if (engine === 'codex' && event.type === 'user.input.resolved') {
    recordInteraction(state, event.interaction);
    changed = true;
  }
  if (engine === 'codex' && event.type === 'turn.plan.updated') {
    const steps = normalizePlanSteps(event.plan);
    if (steps.length) { state.plan = steps; changed = true; }
  }
  if (engine === 'codex' && ['item.started', 'item.updated', 'item.completed'].includes(event.type)) {
    const item = event.item || {}, id = item.id || item.type || 'item';
    if (item.type === 'todo_list' && Array.isArray(item.items)) {
      const steps = normalizePlanSteps(item.items);
      if (steps.length) { state.plan = steps; changed = true; }
    } else if (item.type === 'reasoning') {
      const text = item.text || item.summary?.map(part => part.text || '').join('\n');
      if (text) { thinking(state, id, text, false, event.type === 'item.completed'); changed = true; }
    } else if (item.type === 'command_execution') {
      const existing = state.activities?.find(t => t.id === id);
      const title = item.command || existing?.title || 'Command';
      if (!existing) terminal(state, '\r\n$ ' + title + '\r\n');
      const done = event.type === 'item.completed';
      const tool = activity(state, id, title, done ? (item.exit_code || ['failed','declined'].includes(item.status) ? 'failed' : 'complete') : 'running');
      if (Number.isInteger(item.exit_code)) tool.exitCode = item.exit_code;
      if (item.output_delta) terminal(state, toolOutput(tool, item.output_delta, true));
      else if (item.aggregated_output) terminal(state, toolOutput(tool, item.aggregated_output));
      if (event.type === 'item.completed') terminal(state, '\r\n[Exit ' + (item.exit_code ?? item.status ?? 'complete') + ']\r\n');
      changed = true;
    } else if (['mcp_tool_call', 'file_change', 'web_search'].includes(item.type)) {
      const paths = item.type === 'file_change' ? (item.changes || []).map(change => change.path) : undefined;
      const title = item.type === 'mcp_tool_call' ? [item.server, item.tool].filter(Boolean).join(' / ') : paths ? 'Files: ' + paths.join(', ') : 'Search: ' + (item.query || '');
      const tool = activity(state, id, title, event.type === 'item.completed' ? (item.status === 'failed' || item.error ? 'failed' : 'complete') : 'running', paths);
      const result = textContent(item.result?.content ?? item.result) || item.error?.message ||
        (typeof item.error === 'string' ? item.error : '') || paths?.join('\n') || '';
      const delta = result ? toolOutput(tool, result) : '';
      terminal(state, '\r\n[' + title + ']\r\n' + delta + '\r\n'); changed = true;
    }
  }
  if (engine === 'claude') {
    const stream = event.type === 'stream_event' ? event.event : null;
    if (stream?.type === 'message_start') state.claudeMessage = stream.message?.id || 'stream';
    if (stream?.delta?.type === 'thinking_delta') { thinking(state, (state.claudeMessage || 'stream') + ':' + (stream.index || 0), stream.delta.thinking || '', true); changed = true; }
    if (stream?.type === 'content_block_stop') {
      const id = (state.claudeMessage || 'stream') + ':' + (stream.index || 0);
      if (state.thinkingParts?.[id]) { thinking(state, id, state.thinkingParts[id], false, true); changed = true; }
    }
    if (event.type === 'assistant') {
      for (const [index, block] of (event.message?.content || []).entries()) {
        if (block.type === 'thinking' && block.thinking) { thinking(state, (event.message.id || 'stream') + ':' + index, block.thinking, false, true); changed = true; }
        if (block.type === 'tool_use') {
          if (block.name === 'TodoWrite' && Array.isArray(block.input?.todos)) {
            const steps = normalizePlanSteps(block.input.todos);
            if (steps.length) state.plan = steps;
          }
          const detail = block.input?.command || block.input?.file_path || block.input?.path || '';
          activity(state, block.id, block.input?.command || block.name, 'running', [block.input?.file_path, block.input?.path]); terminal(state, '\r\n[' + block.name + '] ' + limit(detail, 4000) + '\r\n'); changed = true;
        }
      }
    }
    if (event.type === 'user') for (const block of event.message?.content || []) if (block.type === 'tool_result') {
      const item = state.activities?.find(item => item.id === block.tool_use_id);
      if (item) item.status = block.is_error ? 'failed' : 'complete';
      const output = textContent(block.content);
      terminal(state, (item ? toolOutput(item, output) : output) + '\r\n'); changed = true;
    }
    if (event.type === 'system' && typeof event.model === 'string') { state.actualModel = event.model; changed = true; }
  }
  if (engine === 'opencode' && event.part?.type === 'reasoning' && event.part.text) { thinking(state, event.part.id || 'reasoning', event.part.text); changed = true; }
  return changed;
}
module.exports = { parseActivity, terminal, toolOutput, normalizePlanSteps, recordInteraction };
