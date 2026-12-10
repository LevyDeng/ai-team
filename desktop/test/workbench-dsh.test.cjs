const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vendors = require('../workbench/vendor-agents.cjs');
const { AcpClient, requestTimeout } = require('../workbench/acp-client.cjs');
const settings = require('../workbench/chat-settings.js');

test('finds the official DSH package behind a Windows npm shim and launches the ACP profile', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-dsh-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const npm = path.join(root, 'node_modules', '@deepseek-ai', 'dsh');
  fs.mkdirSync(npm, { recursive: true });
  const entry = path.join(npm, 'cli.mjs');
  fs.writeFileSync(entry, '');
  fs.writeFileSync(path.join(npm, 'package.json'), '{"bin":{"dsh":"cli.mjs"}}');
  assert.equal(vendors.find({ engine: 'dsh', executable: path.join(root, 'dsh.cmd') }), entry);
  const detected = vendors.find({ engine: 'dsh' }, { home: root, searchPath: root });
  const managed = vendors.packageBin(path.join(vendors.managedRoot, 'dsh', 'node_modules', '@deepseek-ai', 'dsh'));
  assert.equal(detected, managed || entry);
  assert.equal(vendors.usesAcp('dsh'), true);
  assert.equal(vendors.supportsRemote('dsh', { type: 'ssh', os: 'linux', control: 'ssh' }), false);
  assert.deepEqual(vendors.args({ engine: 'dsh', model: 'my/model', effort: 'high' }), ['--profile', 'acp']);
  const launch = vendors.launch(entry, vendors.args({ engine: 'dsh' }), { ELECTRON_RUN_AS_NODE: '1' });
  assert.match(path.basename(launch.command), /^node(?:[.]exe)?$/i);
  assert.deepEqual(launch.args, [entry, '--profile', 'acp']);
  assert.equal(launch.env.ELECTRON_RUN_AS_NODE, undefined);
});

test('sets DSH process permission from the role and only offers model-declared reasoning', () => {
  const env = { DSH_HOME: 'fixture-profile', DSH_PERMISSION_MODE: 'danger-full-access' };
  assert.equal(vendors.environment({engine:'dsh', permission:'read-only'}, env).DSH_PERMISSION_MODE, 'read-only');
  assert.equal(vendors.environment({engine:'dsh'}, env).DSH_PERMISSION_MODE, 'workspace-write');
  assert.equal(vendors.environment({engine:'dsh'}, env).DSH_HOME, 'fixture-profile');
  assert.equal(settings.effortNeedsCatalog('dsh', 'native'), true);
  assert.equal(settings.probesModelEffort('dsh'), true);
});

test('applies advertised DSH model and reasoning settings and rejects a silent fallback', async () => {
  const model = { id: 'model', category: 'model', currentValue: 'test/default', options: [{value:'test/default'},{value:'test/chosen'}] };
  const effort = { id: 'reasoning_effort', category: 'thought_level', currentValue: 'low', options: [{value:'low'},{value:'high'}] };
  const calls = [];
  const client = Object.assign(Object.create(AcpClient.prototype), {
    sessionId: 'dsh-session', role: { engine: 'dsh', model: 'test/chosen', effort: 'high' }, state: {},
    async call(method, value) {
      calls.push([method, value]);
      return { configOptions: [{ ...model, currentValue: 'test/chosen' }, { ...effort, currentValue: value.configId === effort.id ? 'high' : 'low' }] };
    },
  });
  await client.configure({ configOptions: [model] });
  assert.equal(client.state.actualModel, 'test/chosen');
  assert.deepEqual(calls.map(([method, {configId, value}])=>[method, configId, value]), [
    ['session/set_config_option', 'model', 'test/chosen'], ['session/set_config_option', 'reasoning_effort', 'high'],
  ]);
  client.call = async () => ({ configOptions: [model] });
  await assert.rejects(client.configure({ configOptions: [model] }), /未确认所选模型/);
  await assert.rejects(client.configure({ configOptions: [] }), /未提供所选模型/);
});

test('allows a cold DSH profile to initialize and load its ACP session', () => {
  assert.equal(requestTimeout('dsh', 'initialize'), 60_000);
  assert.equal(requestTimeout('dsh', 'session/new'), 120_000);
  assert.equal(requestTimeout('dsh', 'session/resume'), 120_000);
});
