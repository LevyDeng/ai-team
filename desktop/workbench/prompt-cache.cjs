const minute = 60_000;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function reportedTokens(engine, raw) {
  const input = count(raw?.input_tokens ?? raw?.prompt_tokens);
  const outputTokens = count(raw?.output_tokens ?? raw?.completion_tokens);
  if (input === undefined || outputTokens === undefined) return;
  const inputTokens = engine === 'claude'
    ? input + (count(raw.cache_read_input_tokens) ?? 0) + (count(raw.cache_creation_input_tokens) ?? 0)
    : input;
  if (inputTokens || outputTokens) return {inputTokens,outputTokens};
}

function usage(engine, raw) {
  if (!raw) return;
  if (engine === 'opencode') {
    const read = count(raw.cache?.read), write = count(raw.cache?.write), input = count(raw.input);
    if (read === undefined || write === undefined || input === undefined || !(read + write + input)) return;
    return {inputTokens:input+read+write,cachedInputTokens:read,cacheCreationTokens:write,
      outputTokens:(count(raw.output) ?? 0) + (count(raw.reasoning) ?? 0)};
  }
  const claude = engine === 'claude';
  const cachedInputTokens = count(claude ? raw.cache_read_input_tokens :
    raw.cached_input_tokens ?? raw.input_tokens_details?.cached_tokens ?? raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens);
  const cacheCreationTokens = count(claude ? raw.cache_creation_input_tokens :
    raw.cache_creation_tokens ?? raw.input_tokens_details?.cache_write_tokens) ?? 0;
  const input = count(raw.input_tokens ?? raw.prompt_tokens);
  if (input === undefined || cachedInputTokens === undefined) return;
  const inputTokens = claude ? input + cachedInputTokens + cacheCreationTokens : input;
  if (!inputTokens || cachedInputTokens > inputTokens) return;
  return {inputTokens,cachedInputTokens,cacheCreationTokens,outputTokens:count(raw.output_tokens ?? raw.completion_tokens) ?? 0};
}

function total(entries) {
  if (!entries.length || !Array.from(entries).every(entry=>entry?.inputTokens)) return;
  return entries.reduce((sum, entry) => {
    for (const key of ['inputTokens','cachedInputTokens','cacheCreationTokens','outputTokens']) sum[key] = (sum[key] || 0) + entry[key];
    return sum;
  }, {});
}

function since(previous, current) {
  if (!previous || !current) return;
  const delta={};
  for (const key of ['inputTokens','cachedInputTokens','cacheCreationTokens','outputTokens']) {
    const difference = count(current[key] - previous[key]);
    if (difference === undefined) return;
    delta[key] = difference;
  }
  if (delta.inputTokens && delta.cachedInputTokens <= delta.inputTokens) return delta;
}

function requestUsage(role, raw, {at, model, ttl, retention} = {}) {
  const metrics = usage(role.engine, raw);
  if (!metrics) return {};
  const entry = {...metrics};
  if (!Number.isFinite(at) || !(metrics.cachedInputTokens || metrics.cacheCreationTokens)) return entry;
  let minutes, bound;
  if (role.engine === 'claude') {
    const writes = raw.cache_creation;
    if (writes?.ephemeral_5m_input_tokens && writes?.ephemeral_1h_input_tokens) return entry;
    if (writes?.ephemeral_5m_input_tokens) minutes = 5;
    else if (writes?.ephemeral_1h_input_tokens) minutes = 60;
    else if (role.promptCacheTtl === '5m') minutes = 5;
    else if (role.promptCacheTtl === '1h') minutes = 60;
  } else {
    const family = require('./chat-settings.js').openAiCacheFamily({...role,model});
    if (family === 'ttl') {
      const writes = raw.input_tokens_details?.cache_write_tokens_details;
      if (writes?.ttl_30m_tokens && writes?.ttl_12h_tokens) return entry;
      if (writes?.ttl_30m_tokens) minutes = 30;
      else if (writes?.ttl_12h_tokens) minutes = 720;
      else if (ttl === '30m') minutes = 30;
      else if (ttl === '12h' && metrics.cacheCreationTokens) minutes = 720;
      bound = 'minimum';
    } else if (family === 'retention' && retention === '24h') {
      minutes = 1440;
      bound = 'maximum';
    }
  }
  if (minutes) {
    entry.estimatedTtlMinutes = minutes;
    entry.estimatedExpiresAt = at + minutes * minute;
    if (bound) entry.expiryBound = bound;
    if (metrics.cachedInputTokens && metrics.cacheCreationTokens) entry.expiryScope = 'write';
  }
  return entry;
}
function claudeCacheEnv(role) {
  if (role.engine !== 'claude' || !['5m','1h'].includes(role.promptCacheTtl)) return {};
  return {
    CLAUDE_CODE_PROMPT_CACHE_TTL:role.promptCacheTtl,
    FORCE_PROMPT_CACHING_5M:role.promptCacheTtl === '5m' ? '1' : '0',
    ENABLE_PROMPT_CACHING_1H:role.promptCacheTtl === '1h' ? '1' : '0',
  };
}

const workflowCache = new WeakMap();
function workflowTotals(messages, revision) {
  const prior = workflowCache.get(messages);
  if (prior && prior.revision === revision) return prior.byRun;
  const byRun = new Map();
  for (const message of messages) {
    const usage = message.cacheUsage;
    if (message.status !== 'complete' || !message.workflowAttemptId || !usage?.inputTokens ||
        count(usage.cachedInputTokens) === undefined) continue;
    const id = message.workflowRunId || '';
    const sum = byRun.get(id) || {steps:0,inputTokens:0,cachedInputTokens:0};
    sum.steps++;
    sum.inputTokens += usage.inputTokens;
    sum.cachedInputTokens += usage.cachedInputTokens;
    byRun.set(id,sum);
  }
  if (revision !== undefined) workflowCache.set(messages,{revision,byRun});
  return byRun;
}

// Never infer context size from aggregated turn usage.
function latestContext(requests) {
  const last = requests.findLast(entry => Number.isSafeInteger(entry?.inputTokens) && entry.inputTokens > 0);
  return last ? {lastContextTokens:last.inputTokens,lastTurnRequests:requests.length} : undefined;
}
module.exports = {latestContext,usage, total, since, requestUsage, workflowTotals, claudeCacheEnv, reportedTokens};
