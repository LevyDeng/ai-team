const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES, normalizeMode, labelForMode, decideEnterAction } = require('../workbench/send-key-mode.js');

test('normalizeMode defaults to enter and accepts ctrl-enter', () => {
  assert.equal(normalizeMode(undefined), MODES.ENTER);
  assert.equal(normalizeMode(''), MODES.ENTER);
  assert.equal(normalizeMode('enter'), MODES.ENTER);
  assert.equal(normalizeMode('ctrl-enter'), MODES.CTRL_ENTER);
});

test('decideEnterAction leaves default enter mode to renderer.js', () => {
  assert.equal(decideEnterAction(MODES.ENTER, { key: 'Enter' }), 'ignore');
  assert.equal(decideEnterAction(MODES.ENTER, { key: 'Enter', shiftKey: true }), 'ignore');
  assert.equal(decideEnterAction(MODES.ENTER, { key: 'Enter', ctrlKey: true }), 'ignore');
});

test('decideEnterAction maps Enter to newline and Ctrl/Meta+Enter to send in ctrl-enter mode', () => {
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter' }), 'newline');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', shiftKey: true }), 'newline');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', ctrlKey: true }), 'send');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', metaKey: true }), 'send');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', ctrlKey: true, shiftKey: true }), 'newline');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', altKey: true }), 'ignore');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'a', ctrlKey: true }), 'ignore');
});

test('decideEnterAction ignores Enter during IME composition or open autocomplete menus', () => {
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', isComposing: true }), 'ignore');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', keyCode: 229 }), 'ignore');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter' }, { composing: true }), 'ignore');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter' }, { menuOpen: true }), 'ignore');
  assert.equal(decideEnterAction(MODES.CTRL_ENTER, { key: 'Enter', ctrlKey: true }, { menuOpen: true }), 'ignore');
});

test('labelForMode returns accurate hint copy for both modes', () => {
  assert.match(labelForMode(MODES.ENTER).text, /Enter 发送.*Shift \+ Enter 换行/);
  assert.match(labelForMode(MODES.CTRL_ENTER).text, /Ctrl \+ Enter 发送.*Enter 换行/);
});
