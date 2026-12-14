const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const {openAiCacheFamily, supportsPersistent} = require('../chat-settings.js');
const { atomic } = require('./profiles.cjs');
const { chatEffort } = require('./provider-effort.cjs');
const MAX_BODY = 32 * 1024 * 1024;
function argumentsObject(text) {
  try { return JSON.parse(text || '{}'); } catch { return { input: text }; }
}
function flattenTools(tools, namespace) {
  return (tools || []).flatMap(tool => {
    if (tool.type === 'namespace') return flattenTools(tool.tools, namespace ? namespace + '.' + tool.name : tool.name);
    const originalName = tool.name;
    let name = namespace ? namespace.replace(/[^A-Za-z0-9_]/g, '_') + '__' + originalName : originalName;
    if (name && name.length > 64) name = name.slice(0, 40) + '_' + crypto.createHash('sha256').update(name).digest('hex').slice(0, 16);
    return [{ ...tool, name, originalName, namespace }];
  });
}
function content(parts) {
  if (typeof parts === 'string') return parts;
  return (parts || []).map(part => {
    if (part.type === 'input_image') return { type: 'image_url', image_url: { url: part.image_url } };
    if (['input_text', 'output_text', 'text'].includes(part.type)) return { type: 'text', text: part.text || '' };
    throw new Error(`Unsupported Gemini input: ${part.type}. Use text or images.`);
  });
}
function translate(request, cache, { imageToolResults = false } = {}) {
  if (request.previous_response_id) throw new Error('Gemini bridge needs full input history, not previous_response_id.');
  const messages = [];
  const toolImages = [];
  const flushToolImages = () => {
    if (toolImages.length) messages.push({ role: 'user', content: toolImages.splice(0) });
  };
  if (request.instructions) messages.push({ role: 'system', content: request.instructions });
  const input = typeof request.input === 'string' ? [{ role: 'user', content: request.input }] : (request.input || []);
  for (const item of input) {
    if (item.type === 'reasoning') continue;
    const toolResult = ['function_call_output', 'custom_tool_call_output'].includes(item.type);
    if (!toolResult) flushToolImages();
    if (['function_call', 'custom_tool_call'].includes(item.type)) {
      const definition = flattenTools(request.tools).find(tool => tool.originalName === item.name && (!item.namespace || tool.namespace === item.namespace));
      const tool = cache.get(item.call_id) || { id: item.call_id, type: 'function', function: { name: definition?.name || item.name,
        arguments: item.type === 'custom_tool_call' ? JSON.stringify({ input: item.input }) : item.arguments } };
      const last = messages.at(-1);
      if (last?.role === 'assistant' && last.tool_calls) last.tool_calls.push(tool);
      else messages.push({ role: 'assistant', content: null, tool_calls: [tool] });
    } else if (toolResult) {
      let result = item.output;
      if (imageToolResults && Array.isArray(result)) {
        const images = result.filter(part => part?.type === 'input_image');
        if (images.length) {
          result = result.filter(part => part?.type !== 'input_image');
          toolImages.push({ type: 'text', text: `Images from tool call ${item.call_id}.` }, ...content(images));
          if (!result.length) result = 'Image output is attached after the tool results.';
        }
      }
      const output = typeof result === 'string' ? result : JSON.stringify(result);
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: output || '' });
    } else if (item.role) {
      messages.push({ role: item.role === 'developer' ? 'system' : item.role, content: content(item.content) });
    } else throw new Error(`Unsupported Gemini history item: ${item.type}`);
  }
  flushToolImages();
  const tools = flattenTools(request.tools).map(tool => {
    if (tool.type === 'function') return { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters || { type: 'object', properties: {} } } };
    if (tool.type === 'custom') return { type: 'function', function: { name: tool.name,
      description: (tool.description || '') + '\nPut the complete tool input in the input string.',
      parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] } } };
    throw new Error(`Unsupported hosted tool: ${tool.type}. Gemini supports local function tools only.`);
  });
  const body = { model: request.model, messages, stream: true, stream_options: { include_usage: true } };
  if (tools.length) body.tools = tools;
  if (typeof request.tool_choice === 'string') body.tool_choice = request.tool_choice;
  if (request.max_output_tokens) body.max_tokens = request.max_output_tokens;
  return body;
}
async function* sse(body) {
  const decoder = new TextDecoder(); let buffer = '';
  const dataFrom = block => block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
  const parse = data => {
    try { return JSON.parse(data); }
    catch { throw new Error('Upstream sent malformed stream data.'); }
  };
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      if (boundary.index > MAX_BODY) throw new Error('Upstream stream record too large.');
      const data = dataFrom(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
      if (data === '[DONE]') return;
      if (data) yield parse(data);
    }
    if (buffer.length > MAX_BODY) throw new Error('Upstream stream record too large.');
  }
  const data = dataFrom(buffer + decoder.decode()).trim();
  if (data && data !== '[DONE]') yield parse(data);
}
function providerError(label, status) {
  const advice = {
    400: 'Invalid request. Check the model and request settings.',
    401: 'Authentication failed. Check the API key.',
    403: 'Access forbidden. Check the API key and model access.',
    404: 'Invalid model or endpoint. Check the model and base URL.',
    429: 'Quota exceeded or rate limited. Check provider quota and billing.',
  };
  const http = Number.isInteger(status) && status >= 400 && status <= 599 ? status : null;
  const error = new Error(http ? `${label} returned HTTP ${http}. ${advice[http] || 'Check provider status and try again.'}` : `${label} reported an error in the response stream.`);
  error.upstreamStatus = http;
  return error;
}
function safeError(error, secret) {
  return String(error?.message || 'Request failed.').split(secret || '\0').join('[redacted]').slice(0, 1000);
}
function appendToolDelta(part, { calls, ids, indexes }, nextOutputIndex) {
  const id = part.id || '';
  const hasIndex = Number.isInteger(part.index) && part.index >= 0;
  const indexed = hasIndex ? indexes.get(part.index) : undefined;
  // Some providers omit indexes or repeat one index for multiple distinct call IDs.
  if (!id && (indexed === null || (!hasIndex && calls.length > 1))) {
    throw new Error('Upstream returned ambiguous tool call fragments.');
  }
  let entry = id ? ids.get(id) : indexed;
  if (!entry && indexed && !indexed.call.id) entry = indexed;
  if (!entry && !hasIndex && calls.length === 1 && (!id || !calls[0].call.id)) entry = calls[0];
  if (!entry) {
    entry = { index: nextOutputIndex(), call: { id, type: 'function', function: { name: '', arguments: '' } } };
    calls.push(entry);
  }
  if (id) {
    entry.call.id = id;
    ids.set(id, entry);
  }
  if (hasIndex) indexes.set(part.index, indexed === undefined || indexed === entry ? entry : null);
  const name = part.function?.name;
  if (name && entry.call.function.name && name !== entry.call.function.name) throw new Error('Upstream returned ambiguous tool call fragments.');
  if (name) entry.call.function.name = name;
  for (const [key, value] of Object.entries(part)) if (!['id', 'index', 'type', 'function'].includes(key)) entry.call[key] = value;
  entry.call.function.arguments += part.function?.arguments || '';
}
// Codex exec drops hosted timing items from stateless tool continuations.
// Keep only those items, ordered relative to the model's tool calls for this turn.
function persistentTurn(settings) {
  const timing = new Set(['clock_call','clock_call_output','current_time_reminder','reasoning_deadline']);
  const byCall = new Map();
  const end = Date.now() + 24 * 60 * 60 * 1000;
  function observe(output = []) {
    const positions = [];
    let anchor, index = 0;
    for (const item of output) {
      if (timing.has(item.type)) positions.push({index,item});
      else {
        if (!anchor && item.call_id) anchor = {id:item.call_id,index};
        index++;
      }
    }
    if (anchor && positions.length) byCall.set(anchor.id, {positions,offset:anchor.index});
  }
  function apply(body) {
    if (settings.mode !== 'responses' || !supportsPersistent({engine:'codex', provider:settings.id, baseUrl:settings.baseUrl, locationId:'local', model:body.model}))
      throw new Error('持续模式需要通过 OpenAI 官方接口使用 GPT-6.3 Astra。');
    const {effort, ...reasoning} = body.reasoning || {};
    body.reasoning = {...reasoning, experimental:{...reasoning.experimental, persistent:{deadline:'24h'}}};
    body.tools = [...(body.tools || []).filter(tool => tool.type !== 'clock'), {type:'clock'}];
    body.store = false;
    body.include = [...new Set([...(body.include || []), 'reasoning.encrypted_content'])];
    if (!Array.isArray(body.input)) return;
    const insert = new Map();
    if (!body.input.some(item => timing.has(item.type))) body.input.forEach((item,index) => {
      const group = item.call_id && !item.type.endsWith('_output') && byCall.get(item.call_id);
      if (!group) return;
      for (const position of group.positions) {
        const at = index - group.offset + position.index;
        if (!insert.has(at)) insert.set(at, []);
        insert.get(at).push(position.item);
      }
    });
    body.input = body.input.flatMap((item,index) => {
      const preceding = insert.get(index) || [];
      if (item.type === 'configuration_update' && item.reasoning?.effort) {
        const {reasoning, ...other} = item;
        return Object.keys(other).length > 1 ? [...preceding, other] : preceding;
      }
      return [...preceding, item];
    });
  }
  return {apply, observe, end};
}

async function readResponseUsage(body, contentType, persistent) {
  try {
    if (!contentType.includes('text/event-stream')) {
      const chunks = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.length;
        if (size > MAX_BODY) return;
        chunks.push(chunk);
      }
      const response = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      persistent?.observe(response.output);
      return response.usage;
    }
    let usage;
    const output = [];
    for await (const event of sse(body)) {
      if (persistent && event.type === 'response.output_item.done') output.push(event.item);
      if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        persistent?.observe(event.response?.output?.length ? event.response.output : output);
        usage = event.response?.usage;
      }
    }
    return usage;
  } catch { return undefined; }
}

const { authHeaders } = require('./endpoint.cjs');

async function startBridge({ settings, apiKey, cacheFile, upstreamFetch = fetch, onRequest, onUsage }) {
  const token = crypto.randomBytes(32).toString('hex');
  const cache = new Map();
  if (cacheFile && fs.existsSync(cacheFile)) {
    for (const [id, tool] of JSON.parse(fs.readFileSync(cacheFile, 'utf8'))) cache.set(id, tool);
  }
  const controllers = new Set();
  const persistent = settings.persistent ? persistentTurn(settings) : null;
  let requestIndex = 0;
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}` || req.headers.origin) { res.writeHead(401); res.end(); return; }
    if (req.method !== 'POST' || !['/v1/responses', '/responses'].includes(req.url)) { res.writeHead(404); res.end(); return; }
    const controller = new AbortController(); controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), persistent ? persistent.end - Date.now() : 10 * 60 * 1000);
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    let failStream, observation, usageReported = false;
    const reportUsage = usage => {
      if (!observation || usageReported) return;
      usageReported = true;
      onUsage?.(usage, observation);
    };
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) throw new Error('Request exceeds 32 MiB.'); chunks.push(chunk); }
      const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (onRequest) onRequest(request);
      const chat = settings.mode === 'chat';
      const cacheFamily = settings.promptCacheTtl === 'extended' && openAiCacheFamily({
        engine:'codex',provider:settings.id,baseUrl:settings.baseUrl,model:request.model || settings.model,
      });
      const body = chat ? {
        ...translate(request, cache, { imageToolResults: settings.id === 'gemini' }),
        ...chatEffort(settings.id, request.model || '', settings.effort),
      } : {
        ...request,
        ...(request.service_tier == null && settings.serviceTier && {service_tier:settings.serviceTier}),
        ...(cacheFamily === 'ttl' && {prompt_cache_options:{...request.prompt_cache_options,ttl:'12h'}}),
        ...(cacheFamily === 'retention' && {prompt_cache_retention:'24h'}),
      };
      persistent?.apply(body);
      const target = settings.baseUrl.replace(/\/+$/, '') + (chat ? '/chat/completions' : '/responses');
      observation = {index:requestIndex++, at:Date.now(), model:body.model,
        ttl:body.prompt_cache_options?.ttl ?? '30m', retention:body.prompt_cache_retention};
      const upstream = await upstreamFetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) }, body: JSON.stringify(body), signal: controller.signal, redirect: 'error' });
      if (!upstream.ok) {
        // Provider error payloads can echo prompts or credentials; expose only status.
        await upstream.body?.cancel().catch(() => {});
        throw providerError(settings.label, upstream.status);
      }
      if (!chat) {
        const contentType = upstream.headers.get('content-type') || 'application/json';
        const [body, observer] = (onUsage || persistent) && upstream.body ? upstream.body.tee() : [upstream.body];
        const telemetry = observer && readResponseUsage(observer, contentType, persistent);
        res.writeHead(upstream.status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        if (body) for await (const chunk of body) res.write(chunk);
        if (telemetry) reportUsage(await telemetry);
        res.end(); return;
      }
      const id = 'resp_' + crypto.randomUUID().replaceAll('-', '');
      let sequence = 0, text = '', messageIndex = -1, outputIndex = 0, finish = '', usage = {};
      const tools = { calls: [], ids: new Map(), indexes: new Map() }, output = [];
      const nextOutputIndex = () => outputIndex++;
      const response = { id, object: 'response', created_at: Math.floor(Date.now() / 1000), model: request.model, status: 'in_progress', output: [] };
      if (request.stream) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const emit = (type, data) => { if (request.stream) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`); };
      failStream = message => emit('response.failed', { response: { ...response, status: 'failed', error: { code: 'api_bridge_error', message } } });
      emit('response.created', { response }); emit('response.in_progress', { response });
      for await (const chunk of sse(upstream.body)) {
        if (chunk.error) throw providerError(settings.label, chunk.error.code);
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0]; if (!choice) continue;
        if (choice.finish_reason) finish = choice.finish_reason;
        const delta = choice.delta || {};
        if (delta.refusal) throw new Error('Gemini refused this request.');
        if (delta.content) {
          if (messageIndex < 0) {
            messageIndex = nextOutputIndex();
            output[messageIndex] = { id: 'msg_' + crypto.randomUUID(), type: 'message', role: 'assistant', status: 'in_progress', content: [] };
            emit('response.output_item.added', { output_index: messageIndex, item: output[messageIndex] });
            emit('response.content_part.added', { item_id: output[messageIndex].id, output_index: messageIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
          }
          text += delta.content;
          emit('response.output_text.delta', { item_id: output[messageIndex].id, output_index: messageIndex, content_index: 0, delta: delta.content });
        }
        for (const part of delta.tool_calls || []) appendToolDelta(part, tools, nextOutputIndex);
      }
      if (!finish) throw new Error('Gemini stream ended before a finish reason. Retry this turn.');
      if (!['stop', 'tool_calls', 'function_call', 'length'].includes(finish)) throw new Error('Gemini stopped without a usable completion. Check the provider response or try a different prompt.');
      if (messageIndex >= 0) {
        const message = output[messageIndex]; message.content = [{ type: 'output_text', text, annotations: [] }]; message.status = 'completed';
        emit('response.output_text.done', { item_id: message.id, output_index: messageIndex, content_index: 0, text });
        emit('response.content_part.done', { item_id: message.id, output_index: messageIndex, content_index: 0, part: message.content[0] });
        emit('response.output_item.done', { output_index: messageIndex, item: message });
      }
      const definitions = flattenTools(request.tools);
      const toolItems = tools.calls.map(entry => {
        const call = entry.call;
        if (!call.id || !call.function.name) throw new Error('Gemini returned an incomplete tool call.');
        const definition = definitions.find(tool => tool.name === call.function.name);
        if (!definition) throw new Error('Gemini selected an unknown tool.');
        const custom = definition.type === 'custom';
        const item = { id: 'fc_' + crypto.randomUUID(), type: custom ? 'custom_tool_call' : 'function_call', call_id: call.id, name: definition.originalName, status: 'completed', ...(definition.namespace ? { namespace: definition.namespace } : {}) };
        if (custom) {
          const args = argumentsObject(call.function.arguments);
          if (typeof args.input !== 'string') throw new Error('Custom tool call is missing its input string.');
          item.input = args.input;
        } else {
          item.arguments = call.function.arguments || '{}';
          try { JSON.parse(item.arguments); }
          catch { throw new Error('Upstream returned invalid tool arguments.'); }
        }
        return { entry, custom, item };
      });
      for (const { entry, custom, item } of toolItems) {
        cache.set(entry.call.id, entry.call);
        output[entry.index] = item;
        emit('response.output_item.added', { output_index: entry.index, item: { ...item, status: 'in_progress', ...(custom ? { input: '' } : { arguments: '' }) } });
        emit(custom ? 'response.custom_tool_call_input.delta' : 'response.function_call_arguments.delta', { item_id: item.id, output_index: entry.index, delta: custom ? item.input : item.arguments });
        emit(custom ? 'response.custom_tool_call_input.done' : 'response.function_call_arguments.done', { item_id: item.id, output_index: entry.index, ...(custom ? { input: item.input } : { arguments: item.arguments }) });
        emit('response.output_item.done', { output_index: entry.index, item });
      }
      while (cache.size > 1024) cache.delete(cache.keys().next().value);
      if (cacheFile) atomic(cacheFile, JSON.stringify([...cache]));
      const cachedTokens = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens;
      const completed = { ...response, output: output.filter(Boolean), status: finish === 'length' ? 'incomplete' : 'completed', usage: {
        input_tokens: usage.prompt_tokens || 0, output_tokens: usage.completion_tokens || 0, total_tokens: usage.total_tokens || 0,
        ...(Number.isSafeInteger(cachedTokens) && cachedTokens >= 0 && {input_tokens_details:{cached_tokens:cachedTokens}}),
      }, ...(finish === 'length' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}) };
      reportUsage(usage);
      if (request.stream) emit(finish === 'length' ? 'response.incomplete' : 'response.completed', { response: completed });
      else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write(JSON.stringify(completed)); }
      res.end();
    } catch (error) {
      const message = safeError(error, apiKey);
      if (res.headersSent && failStream) { failStream(message); res.end(); }
      else if (res.headersSent) res.end(`event: error\ndata: ${JSON.stringify({ type: 'error', code: 'api_bridge_error', message })}\n\n`);
      else { res.writeHead(error?.upstreamStatus || 502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message, type: 'api_bridge_error' } })); }
    } finally { reportUsage(); clearTimeout(deadline); controllers.delete(controller); }
  });
  server.requestTimeout = 600000;
  // Avoid the low Windows dynamic ports that browser-compatible fetch blocks.
  let listening = false;
  for (let attempt = 0; attempt < 20 && !listening; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        const fail = error => { server.off('listening', ready); reject(error); };
        const ready = () => { server.off('error', fail); resolve(); };
        server.once('error', fail); server.once('listening', ready);
        server.listen(crypto.randomInt(20000, 65000), '127.0.0.1');
      });
      listening = true;
    } catch (error) { if (!['EADDRINUSE', 'EACCES'].includes(error.code) || attempt === 19) throw error; }
  }
  return { url: `http://127.0.0.1:${server.address().port}/v1`, token,
    close: () => { for (const controller of controllers) controller.abort(); server.closeAllConnections(); server.close(); } };
}
module.exports = { startBridge, translate, sse, content };
