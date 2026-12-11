const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const mode = require('../workbench/ui-mode.cjs');

test('UI uses a workspace-scoped selection and falls back when v2 is not packaged', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-ui-mode-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const select = (options = {}) => mode.select({ directory, available: true, ...options });
  assert.equal(select(), 'legacy');
  assert.throws(() => mode.save(directory, 'unexpected'));
  mode.save(directory, 'v2');
  assert.equal(select(), 'v2');
  assert.equal(select({ argv: ['--ui=legacy'] }), 'legacy');
  assert.equal(select({ available: false, argv: ['--ui=v2'] }), 'legacy');
  assert.equal(select({ smoke: true }), 'legacy');
  mode.save(directory, 'legacy');
  assert.equal(select(), 'legacy');
  fs.writeFileSync(path.join(directory, 'interface.json'), '{');
  assert.equal(select(), 'legacy');
  assert.deepEqual(mode.relaunchArgs(['electron.exe', 'app', '--ui=v2', '--debug']), ['app', '--debug']);
});
