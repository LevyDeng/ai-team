const test = require('node:test');
const assert = require('node:assert/strict');
const { acceptable, apiProbe, scoreOutputs, runFingerprint } = require('../workbench/model-fingerprint.cjs');

// Samples from the vendored ModelTrace release; this verifies integration, not independent accuracy.
const reference = require('./fixtures/model-fingerprint-reference.json');
test('Scores three upstream samples locally, but does not label incomplete or structured probes', async () => {
  assert.equal((await scoreOutputs(reference)).closest, 'gpt-6.2-astra');
  assert.equal((await scoreOutputs(reference.slice(1))).verdict, 'inconclusive');
  const { parseNumbers } = await import('../workbench/fingerprint-bank/fingerprint-core.mjs');
  assert(!acceptable(Array.from({length: 320}, (_, index) => index + 1).join(','), 320, parseNumbers));
  assert(!acceptable('I cannot generate numbers: ' + reference[0].text, 320, parseNumbers));
});

for (const mode of ['responses', 'chat']) test('Each ' + mode + ' probe sends only a fresh message to the configured endpoint', async () => {
  const captured = [];
  const role = { model: 'gpt-6.2-astra', provider: mode === 'chat' ? 'moonshot' : 'openai', baseUrl: 'http://127.0.0.1:9999/v1/', effort: mode === 'chat' ? '' : 'high' };
  const response = (piece, ending) => new Response('data: ' + JSON.stringify(piece) + '\n\ndata: ' + JSON.stringify(ending) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
  const request = async (url, options) => {
    captured.push({ url, ...options, body: JSON.parse(options.body) });
    const text = JSON.stringify(reference[captured.length - 1].text.match(/[0-9]+/g).slice(0, 300).map(Number));
    return mode === 'chat' ? response({ choices: [{ delta: { content: text } }] }, { choices: [{ finish_reason: 'stop' }] })
      : response({ type: 'response.output_text.delta', delta: text }, { type: 'response.completed', response: { status: 'completed' } });
  };
  const result = await runFingerprint((prompt, signal) => apiProbe({ role, provider: { mode }, key: mode === 'chat' ? '' : 'fixture-secret', request }, prompt, signal));
  assert.equal(result.valid, 3);
  assert.equal(captured.length, 3);
  const prompts = new Set();
  for (const { url, body, headers, redirect } of captured) {
    assert.equal(url, 'http://127.0.0.1:9999/v1/' + (mode === 'chat' ? 'chat/completions' : 'responses'));
    assert.equal(redirect, 'error');
    assert.equal(body.model, role.model);
    assert(!body.tools && !body.previous_response_id);
    const entries = body.input || body.messages;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].role, 'user');
    prompts.add(entries[0].content);
    assert.equal(headers.Authorization, mode === 'chat' ? undefined : 'Bearer fixture-secret');
    if (mode === 'responses') {
      assert.equal(body.reasoning.effort, 'high');
      assert.equal(body.store, false);
    }
  }
  assert.equal(prompts.size, 3);
});

test('HTTP failures stop probing and omit provider error bodies', async () => {
  let requests = 0;
  const result = await runFingerprint((prompt, signal) => apiProbe({
    role: { model: 'example', baseUrl: 'https://example.test' }, provider: { mode: 'responses' }, key: 'secret',
    request: async () => { requests++; return new Response('secret upstream response', {status: 401}); },
  }, prompt, signal));
  assert.equal(requests, 1);
  assert.equal(result.verdict, 'inconclusive');
  assert.match(result.failure, /401/);
  assert(!JSON.stringify(result).includes('secret'));
});

test('An unlisted model is flagged, and a tool call stops further requests', async () => {
  let requests = 0;
  const result = await runFingerprint(async () => {
    requests++;
    const error = new Error('Tool call');
    error.code = 'FINGERPRINT_TOOL';
    throw error;
  }, 'gemini-4-hydrogen');
  assert.equal(requests, 1);
  assert.equal(result.referenceAvailable, false);
  assert.equal(result.verdict, 'inconclusive');
  assert.match(result.failure, /工具/);
});
