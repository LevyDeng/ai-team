const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');
const test = require('node:test');
const { Agents } = require('../workbench/agents.cjs');
const { ModelCatalogs } = require('../workbench/model-catalogs.cjs');
const { Store } = require('../workbench/store.cjs');
const { providerUrl, saveProviderCredential } = require('../workbench/api/endpoint.cjs');
const { policy } = require('../workbench/proxy.cjs');
const { createRuntimeDirectory } = require('./fixtures/runtime-directory.cjs');

test('Model endpoints accept HTTP and HTTPS without embedded secrets', () => {
  for (const url of ['http://localhost:1234/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:8000/v1', 'http://192.168.1.2/v1', 'http://example.invalid/v1', 'https://example.invalid/v1'])
    assert.doesNotThrow(() => providerUrl(url));
  for (const url of ['http://key@localhost/v1', 'http://localhost/v1?key=secret', 'http://localhost/v1#secret', 'file:///tmp/model'])
    assert.throws(() => providerUrl(url), /HTTPS/);
  assert.deepEqual(policy({ proxy: { mode: 'system' } }, { provider: 'openai', baseUrl: 'http://127.0.0.1:1234/v1' }), { mode: 'direct', url: '' });
});

test('API credentials are retained only for unchanged destinations and can be cleared explicitly', () => {
  const values = new Map([['api:fixture', 'cloud-key']]);
  const vault = { has: k => values.has(k), remove: k => values.delete(k), set: (k, v) => values.set(k, v) };
  const cloud = { id: 'fixture', provider: 'openai', baseUrl: '' };
  const local = { ...cloud, baseUrl: 'http://localhost:1234/v1' };
  saveProviderCredential(vault, cloud, cloud);
  assert.equal(values.get('api:fixture'), 'cloud-key');
  saveProviderCredential(vault, cloud, local);
  assert.equal(values.has('api:fixture'), false);
  saveProviderCredential(vault, local, local, { apiKey: 'test-token' });
  assert.equal(values.get('api:fixture'), 'test-token');
  saveProviderCredential(vault, local, local, { clearApiKey: true });
  assert.equal(values.has('api:fixture'), false);
});

test('Keyless loopback roles save, discover models and stream through both Codex API routes', async t => {
  const directory = createRuntimeDirectory('local-provider-test-');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  const calls = [];
  const server = http.createServer((req, res) => {
    req.resume();
    calls.push({ url: req.url, auth: req.headers.authorization });
    if (req.url === '/v1/models') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ data: [{ id: 'local-fixture' }] }));
    }
    res.setHeader('content-type', 'text/event-stream');
    res.end(req.url.endsWith('/chat/completions')
      ? 'data: {"choices":[{"delta":{"content":"Local fixture"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
      : 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Local fixture"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{}}\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const store = new Store(directory, directory);
  const vault = { get: () => '' };
  const catalogs = new ModelCatalogs({ directory, store, vault });
  const agents = new Agents(store, vault, {}, () => {});
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  for (const provider of ['openai', 'moonshot']) {
    const role = store.saveRole({ ...store.state.roles[0], provider, baseUrl, model: 'local-fixture', executable: process.execPath });
    assert.equal(role.baseUrl, baseUrl);
    assert.equal((await catalogs.request(role)).models[0].id, 'local-fixture');
    const { bridge, env } = await agents.prepareLocal(role, directory, { directories: [] });
    try {
      const url = bridge.url + '/responses';
      assert.equal((await fetch(url, { method: 'POST' })).status, 401);
      const result = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.CODEX_LAUNCH_TOKEN },
        body: JSON.stringify({ model: role.model, input: 'Reply.', stream: true }),
      });
      assert.equal(result.status, 200);
      assert.match(await result.text(), /Local fixture[\s\S]+response.completed/);
    } finally { bridge.close(); }
  }
  assert.deepEqual(calls.map(call => call.url), ['/v1/models', '/v1/responses', '/v1/models', '/v1/chat/completions']);
  assert.ok(calls.every(call => call.auth === undefined));
  const cloud = store.saveRole({ ...store.state.roles[0], provider:'openai', baseUrl:'', model:'fixture' });
  await assert.rejects(catalogs.request(cloud), /API key/);
  await assert.rejects(agents.prepareLocal(cloud, directory, { directories: [] }), /API key/);
});

test('A remote custom HTTP address can discover and stream without an API key', async t => {
  const directory = createRuntimeDirectory('remote-provider-url-test-');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  const store = new Store(directory, directory);
  const vault = { get: () => '' };
  const baseUrl = 'http://192.0.2.10:11434/v1';
  const calls = [];
  const upstream = async (url, init) => {
    calls.push(url);
    assert.equal(init.headers.Authorization, undefined);
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'remote-fixture' }] });
    return new Response('event: response.completed\ndata: {"type":"response.completed","response":{}}\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  };
  const role = store.saveRole({ ...store.state.roles[0], provider: 'openai', baseUrl, model: 'remote-fixture', executable: process.execPath });
  assert.equal(role.baseUrl, baseUrl);
  const catalogs = new ModelCatalogs({ directory, store, vault, fetch: upstream });
  assert.equal((await catalogs.request(role)).models[0].id, 'remote-fixture');
  const agents = new Agents(store, vault, {}, () => {}, { fetch: upstream });
  const { bridge } = await agents.prepareLocal(role, directory, { directories: [] });
  t.after(() => bridge.close());
  const result = await fetch(bridge.url + '/responses', {
    method: 'POST', headers: { Authorization: 'Bearer ' + bridge.token },
    body: JSON.stringify({ model: role.model, input: 'Reply.', stream: true }),
  });
  assert.equal(result.status, 200);
  assert.match(await result.text(), /response.completed/);
  assert.deepEqual(calls, [baseUrl + '/models', baseUrl + '/responses']);
});
