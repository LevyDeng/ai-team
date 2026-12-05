const assert = require('node:assert/strict');
const test = require('node:test');
const { sse, startBridge } = require('../workbench/api/bridge.cjs');

async function request(t, upstreamFetch, tools = [], input = 'Reply OK.') {
  const bridge = await startBridge({
    settings: { id: 'gemini', mode: 'chat', baseUrl: 'https://fixture.invalid', label: 'Gemini API' },
    apiKey: 'fixture-key', upstreamFetch,
  });
  t.after(() => bridge.close());
  return fetch(bridge.url + '/responses', {
    method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` },
    body: JSON.stringify({ model: 'fixture-model', input, stream: true, tools }),
  });
}

test('Chat adapters apply the selected effort in the provider-specific request format', async t => {
  const cases = [
    ['gemini', 'gemini-4-neon', 'xhigh', { reasoning_effort: 'xhigh' }],
    ['gemini', 'gemini-2.5-flash', 'none', { reasoning_effort: 'none' }],
    ['gemini', 'gemini-4-carbon', '', {}],
    ['moonshot', 'kimi-k3', 'max', { reasoning_effort: 'max' }],
    ['moonshot', 'kimi-k2.6', 'none', { thinking: { type: 'disabled' } }],
    ['moonshot', 'kimi-k2.7-code', 'none', {}],
  ];
  for (const [id, model, effort, expected] of cases) {
    const bridge = await startBridge({
      settings: { id, effort, mode: 'chat', baseUrl: 'https://fixture.invalid', label: 'Fixture API' },
      apiKey: 'fixture-key',
      upstreamFetch: async (_url, init) => {
        const { reasoning_effort, thinking } = JSON.parse(init.body);
        assert.equal(reasoning_effort, expected.reasoning_effort);
        assert.deepEqual(thinking, expected.thinking);
        return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      },
    });
    try {
      const result = await fetch(bridge.url + '/responses', {
        method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` },
        body: JSON.stringify({ model, input: 'Reply OK.', stream: true, reasoning: { effort: 'medium' } }),
      });
      assert.equal(result.status, 200);
      assert.match(await result.text(), /event: response\.completed/);
    } finally { bridge.close(); }
  }
});

test('Chat bridge parses SSE delimiters split across CRLF chunks and stops at DONE', async () => {
  async function* chunks() {
    yield Buffer.from('data: {"text":"OK"}\r');
    yield Buffer.from('\n\r');
    yield Buffer.from('\ndata: [DONE]\r\n\r\n');
    assert.fail('The bridge should stop reading at DONE.');
  }
  const messages = [];
  for await (const item of sse(chunks())) messages.push(item);
  assert.deepEqual(messages, [{ text: 'OK' }]);
});

test('Chat bridge sends a Responses failure when a provider returns an in-stream error', async t => {
  const response = await request(t, async () => new Response([
    'data: {"choices":[{"delta":{"content":"Partial answer"}}]}',
    'data: {"error":{"code":429,"message":"fixture-private-provider-details"}}',
    'data: [DONE]',
  ].join('\n\n') + '\n\n'));
  const stream = await response.text();
  assert.equal(response.status, 200);
  assert.match(stream, /event: response\.output_text\.delta/);
  assert.match(stream, /event: response\.failed/);
  assert.match(stream, /Gemini API returned HTTP 429\. Quota exceeded or rate limited/);
  assert.doesNotMatch(stream, /response\.completed|fixture-private-provider-details/);
});

test('Chat bridge reports a truncated stream without marking a partial reply complete', async t => {
  const response = await request(t, async () => new Response('data: {"choices":[{"delta":{"content":"Partial answer"}}]}\n\n'));
  const stream = await response.text();
  assert.match(stream, /event: response\.failed/);
  assert.match(stream, /Gemini stream ended before a finish reason/);
  assert.doesNotMatch(stream, /response\.completed/);
});

test('Bridge preserves a provider HTTP rejection without returning its private payload', async t => {
  const response = await request(t, async () => new Response('fixture-private-provider-details', { status: 403 }));
  const body = await response.text();
  assert.equal(response.status, 403);
  assert.match(body, /Gemini API returned HTTP 403/);
  assert.doesNotMatch(body, /fixture-private-provider-details/);
});

test('A malformed stream frame fails without copying raw provider data', async t => {
  const response = await request(t, async () => new Response('data: fixture-private-provider-details\n\n'));
  const stream = await response.text();
  assert.match(stream, /event: response\.failed/);
  assert.match(stream, /Upstream sent malformed stream data/);
  assert.doesNotMatch(stream, /fixture-private-provider-details|response\.completed/);
});

async function toolResponse(t, ...chunks) {
  const frames = [
    ...chunks.map(tool_calls => ({ choices: [{ delta: { tool_calls } }] })),
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ];
  const body = frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
  const response = await request(t, async () => new Response(body), [{ type: 'function', name: 'read_fixture' }]);
  return (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
}

for (const index of [undefined, 0]) {
  test(`Tool calls with distinct IDs stay separate when the provider index is ${index === undefined ? 'absent' : 'repeated'}`, async t => {
    const events = await toolResponse(t,
      [{ id: 'call_a', index, function: { name: 'read_fixture', arguments: '{"file":"a"}' } }],
      [{ id: 'call_b', index, function: { name: 'read_fixture', arguments: '{"file":"b"}' } }]);
    const output = events.at(-1);
    assert.equal(output.type, 'response.completed', JSON.stringify(output));
    assert.deepEqual(output.response.output.map(tool => [tool.call_id, JSON.parse(tool.arguments)]), [
      ['call_a', { file: 'a' }], ['call_b', { file: 'b' }],
    ]);
  });
}

test('Interleaved tool argument deltas without IDs use their unambiguous indexes', async t => {
  const events = await toolResponse(t,
    [{ index: 0, id: 'call_a', function: { name: 'read_fixture', arguments: '{"file":' } },
      { index: 1, id: 'call_b', function: { name: 'read_fixture', arguments: '{"file":' } }],
    [{ index: 1, function: { arguments: '"b"}' } }, { index: 0, function: { arguments: '"a"}' } }]);
  const output = events.at(-1);
  assert.equal(output.type, 'response.completed');
  assert.deepEqual(output.response.output.map(tool => [tool.call_id, JSON.parse(tool.arguments).file]), [
    ['call_a', 'a'], ['call_b', 'b'],
  ]);
});

test('Ambiguous tool deltas fail without emitting tool calls', async t => {
  const events = await toolResponse(t,
    [{ id: 'call_a', index: 0, function: { name: 'read_fixture', arguments: '{"file":"a"}' } }],
    [{ id: 'call_b', index: 0, function: { name: 'read_fixture', arguments: '{"file":' } }],
    [{ index: 0, function: { arguments: '"b"}' } }]);
  assert.equal(events.at(-1).type, 'response.failed');
  assert.match(events.at(-1).response.error.message, /ambiguous tool call fragments/);
  assert(!events.some(event => event.type === 'response.output_item.done'));
});

test('A malformed call fails before any tool in the same batch is emitted', async t => {
  const events = await toolResponse(t,
    [{ id: 'call_a', index: 0, function: { name: 'read_fixture', arguments: '{"file":"a"}' } }],
    [{ id: 'call_b', index: 1, function: { name: 'read_fixture', arguments: '{"file":' } }]);
  assert.equal(events.at(-1).type, 'response.failed');
  assert.match(events.at(-1).response.error.message, /invalid tool arguments/);
  assert(!events.some(event => event.type === 'response.output_item.done'));
});

test('Gemini receives tool images as image parts after all results from a parallel batch', async t => {
  const imageA = 'data:image/png;base64,YQ==';
  const imageB = 'data:image/png;base64,Yg==';
  const call = id => ({ type: 'function_call', call_id: id, name: 'fixture_tool', arguments: '{}' });
  const result = (id, output) => ({ type: 'function_call_output', call_id: id, output });
  let messages;
  const response = await request(t, async (_, options) => {
    messages = JSON.parse(options.body).messages;
    return new Response('data: {"choices":[{"finish_reason":"stop"}]}\n\n');
  }, [{ type: 'function', name: 'fixture_tool' }], [
    call('a'), call('b'), call('c'),
    result('a', [{ type: 'input_image', image_url: imageA }]),
    { type: 'reasoning' },
    result('b', [{ type: 'input_text', text: 'Image details' }, { type: 'input_image', image_url: imageB }]),
    result('c', 'Terminal output'),
    { role: 'user', content: 'Continue.' },
  ]);
  assert.match(await response.text(), /event: response\.completed/);
  assert.equal(messages[0].role, 'assistant');
  assert.deepEqual(messages[0].tool_calls.map(tool => tool.id), ['a', 'b', 'c']);
  assert.deepEqual(messages.slice(1, 4).map(message => [message.role, message.tool_call_id, message.content]), [
    ['tool', 'a', 'Image output is attached after the tool results.'],
    ['tool', 'b', '[{"type":"input_text","text":"Image details"}]'],
    ['tool', 'c', 'Terminal output'],
  ]);
  assert.deepEqual(messages.slice(4), [{ role: 'user', content: [
    { type: 'text', text: 'Images from tool call a.' }, { type: 'image_url', image_url: { url: imageA } },
    { type: 'text', text: 'Images from tool call b.' }, { type: 'image_url', image_url: { url: imageB } },
  ] }, { role: 'user', content: 'Continue.' }]);
});
