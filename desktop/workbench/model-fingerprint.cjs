const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { authHeaders, providerUrl } = require('./api/endpoint.cjs');
const { chatEffort } = require('./api/provider-effort.cjs');
const { sse } = require('./api/bridge.cjs');

const probeCount = 3;
const maxBytes = 256 * 1024;
let assets;
function bankAssets() {
  return assets ||= Promise.all([
    import('./fingerprint-bank/fingerprint-core.mjs'),
    import('./fingerprint-bank/challenge-browser.mjs'),
    readFile(path.join(__dirname, 'fingerprint-bank', 'unified_bank.json.gz'))
      .then(data => JSON.parse(gunzipSync(data, { maxOutputLength: 8 * 1024 * 1024 }))),
  ]);
}

function acceptable(text, expected, parseNumbers) {
  if (typeof text !== 'string' || text.length > 8192) return false;
  const plain = text.trim().replace(/^```(?:json|text)?\s*|\s*```$/gi, '');
  if (!/^[\[\]\d,;，、；\s]+$/.test(plain)) return false;
  const rawCount = (plain.match(/\d+/g) || []).length;
  const values = parseNumbers(plain);
  if (values.length !== rawCount || values.length < Math.ceil(expected * 0.55) || values.length > expected + 5 ||
      new Set(values).size < Math.ceil(values.length / 20)) return false;
  const steps = new Map();
  let rises = 0, falls = 0;
  for (let i = 1; i < values.length; i++) {
    const step = values[i] - values[i - 1];
    rises += Number(step > 0); falls += Number(step < 0);
    steps.set(step, 1 + (steps.get(step) || 0));
  }
  const total = values.length - 1;
  return Math.max(rises, falls) < total * 0.9 && Math.max(...steps.values()) < total * 0.5;
}

async function scoreOutputs(outputs) {
  const [core, , bank] = await bankAssets();
  const valid = outputs.filter(({ text, expected_count }) => acceptable(text, expected_count, core.parseNumbers));
  const base = { valid: valid.length, total: probeCount, bankSize: bank.models.length };
  if (valid.length < probeCount) return { ...base, verdict: 'inconclusive' };
  const result = core.analyzeGlobalOutputs(valid, bank);
  if (result.decision === 'accept' && result.accepted_model) {
    return { ...base, verdict: 'match', closest: result.accepted_model_name, family: result.family_prediction_name };
  }
  if (result.family_probability * result.known_total_probability >= 0.9) {
    return { ...base, verdict: 'family', family: result.family_prediction_name };
  }
  return { ...base, verdict: 'inconclusive' };
}

async function* bounded(body) {
  if (!body) return;
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error('Fingerprint response is too large.');
    yield chunk;
  }
}

function responsesText(data) {
  if (data.status && data.status !== 'completed') return '';
  return (data.output || []).filter(item => item.type === 'message' && item.role === 'assistant')
    .flatMap(item => item.content || []).filter(item => item.type === 'output_text' && typeof item.text === 'string')
    .map(item => item.text).join('');
}

async function apiProbe({ role, provider, key, request }, prompt, signal) {
  const chat = provider.mode === 'chat';
  const url = providerUrl(role.baseUrl || provider.baseUrl).href.replace(/\/+$/, '') +
    (chat ? '/chat/completions' : '/responses');
  const body = chat ? { model: role.model, stream: true, max_tokens: 4096,
    messages: [{ role: 'user', content: prompt }], ...chatEffort(role.provider, role.model, role.effort) }
    : { model: role.model, stream: true, store: false, max_output_tokens: 4096,
      input: [{ role: 'user', content: prompt }],
      ...(role.provider === 'openai' && role.effort && { reasoning: { effort: role.effort } }),
      ...(role.provider === 'openai' && ['default', 'fast'].includes(role.codexSpeed) &&
        { service_tier: role.codexSpeed === 'fast' ? 'priority' : 'default' }) };
  const response = await request(url, { method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', ...authHeaders(key) }, body: JSON.stringify(body) });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = new Error('Fingerprint provider request failed.');
    error.status = response.status;
    throw error;
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const chunks = [];
    for await (const chunk of bounded(response.body)) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return chat ? (data.choices?.[0]?.finish_reason === 'stop' ? data.choices[0].message?.content || '' : '') : responsesText(data);
  }
  let text = '', stopped = false;
  for await (const event of sse(bounded(response.body))) {
    if (event.error || ['error', 'response.failed', 'response.incomplete'].includes(event.type)) return '';
    if (!chat && event.type === 'response.completed') return responsesText(event.response || {}) || text;
    if (chat) {
      const choice = event.choices?.[0];
      if (typeof choice?.delta?.content === 'string') text += choice.delta.content;
      if (choice?.finish_reason) stopped = choice.finish_reason === 'stop';
    } else if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') text += event.delta;
  }
  return stopped ? text : '';
}

async function runFingerprint(probe, requestedModel) {
  const [, challenges, bank] = await bankAssets();
  const name = requestedModel?.trim().toLowerCase();
  const referenceAvailable = !name || bank.models.some(model =>
    [model.id, model.display_name].some(id => id?.toLowerCase() === name));
  const outputs = [];
  let failure = '';
  for (const challenge of challenges.generateChallenges(probeCount)) {
    try {
      const text = await probe(challenge.prompt, AbortSignal.timeout(90_000));
      outputs.push({ text, expected_count: challenge.expected_count });
    } catch (error) {
      failure = Number.isInteger(error.status) ? '接口拒绝了检测请求（HTTP ' + error.status + '）。' :
        /^(TimeoutError|AbortError)$/.test(error.name) ? '检测请求超时或已停止。' :
        error.code === 'FINGERPRINT_TOOL' ? '模型尝试调用工具，已停止检测。' :
        error.code === 'FINGERPRINT_NATIVE' ? '原生 CLI 未正常完成。请检查角色登录、模型和运行位置。' :
        '检测请求失败。请检查角色的接口地址、网络代理和模型支持。';
      break;
    }
  }
  return { ...await scoreOutputs(outputs), referenceAvailable, failure };
}

module.exports = { acceptable, scoreOutputs, apiProbe, runFingerprint };
