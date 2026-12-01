const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { MacDictation } = require('../workbench/mac-dictation.cjs');
const { isAbsoluteLocal } = require('../project-paths.cjs');

test('macOS Dictation sends only known native actions to a focused workbench', () => {
  const actions = [];
  let focused = false;
  const dictation = new MacDictation({
    sendAction: action => actions.push(action),
    isFocused: () => focused,
  });

  assert.deepEqual(dictation.invoke('info'), { supported: true, mode: 'mac' });
  assert.deepEqual(dictation.invoke('start'), { ok: false });
  focused = true;
  assert.deepEqual(dictation.invoke('other'), { ok: false });
  assert.equal(dictation.stop(), false);
  assert.deepEqual(dictation.invoke('start'), { ok: true });
  focused = false;
  assert.equal(dictation.stop(), false);
  focused = true;
  assert.equal(dictation.stop(), true);
  assert.equal(dictation.stop(), false);
  assert.deepEqual(actions, ['startDictation:', 'stopDictation:']);
});

test('macOS project paths distinguish POSIX roots from Windows drives', () => {
  assert.equal(isAbsoluteLocal('/Users/dev/Example Project', 'darwin'), true);
  assert.equal(isAbsoluteLocal('/Volumes/Work/Example Project', 'darwin'), true);
  assert.equal(isAbsoluteLocal('Example Project', 'darwin'), false);
  assert.equal(isAbsoluteLocal('C:\\Projects\\Example', 'darwin'), false);
  assert.equal(isAbsoluteLocal('/Users/dev/Example Project', 'win32'), false);
  assert.equal(isAbsoluteLocal('C:\\Projects\\Example', 'win32'), true);
});

test('macOS PTY repairs the installed helper for its architecture before spawning', () => {
  const root = '/fixture/node_modules/node-pty';
  const helper = root + '/prebuilds/darwin-arm64/spawn-helper';
  const invocations = [];
  const fixtureFs = {
    statSync: filename => filename === helper ? { mode: 0o100644, isFile: () => true } : undefined,
    chmodSync: (filename, mode) => invocations.push(['chmod', filename, mode & 0o777]),
  };
  const modules = {
    'node:fs': fixtureFs,
    'node:path': path.posix,
    'node-pty': { spawn: command => invocations.push(['spawn', command]) },
  };
  const fixtureRequire = name => modules[name];
  fixtureRequire.resolve = () => root + '/package.json';
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../pty.cjs'), 'utf8'), {
    module, require: fixtureRequire, process: { platform: 'darwin', arch: 'arm64' },
  });
  module.exports.spawn('/bin/zsh');
  module.exports.spawn('/bin/sh');
  assert.deepEqual(invocations, [
    ['chmod', helper, 0o755],
    ['spawn', '/bin/zsh'],
    ['spawn', '/bin/sh'],
  ]);
});
