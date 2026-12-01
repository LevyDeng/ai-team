const test = require('node:test');
const assert = require('node:assert/strict');
const { WinVoiceTyping } = require('../workbench/win-voice-typing.cjs');

test('WinVoiceTyping returns unsupported on non-Windows platforms without invoking runner', async () => {
  const calls = [];
  const helper = new WinVoiceTyping({
    platform: 'linux',
    runner: cmd => { calls.push(cmd); return { ok: true }; },
  });

  assert.equal(helper.supported, false);
  assert.deepEqual(await helper.invoke('info'), { supported: false, open: false });
  assert.deepEqual(await helper.invoke('start'), { supported: false, open: false, ok: false });
  assert.equal(await helper.stopIfActive('send'), null);
  await helper.dispose();
  assert.deepEqual(calls, []);
});

test('WinVoiceTyping tracks open state, focuses window on start, and auto-closes on send/dispose', async () => {
  const calls = [];
  const stateEvents = [];
  let focuses = 0;
  let popupOpen = false;

  const helper = new WinVoiceTyping({
    platform: 'win32',
    focusWindow: () => { focuses++; },
    onStateChange: state => stateEvents.push(state),
    runner: cmd => {
      calls.push(cmd);
      if (cmd === 'start') {
        popupOpen = true;
        return { ok: true, open: true, triggered: true, state: 'opened' };
      }
      if (cmd === 'status') {
        return { ok: true, open: popupOpen };
      }
      if (cmd === 'stop') {
        const wasOpen = popupOpen;
        popupOpen = false;
        return { ok: true, open: false, closed: wasOpen, state: wasOpen ? 'closed' : 'already_closed' };
      }
      if (cmd === 'toggle') {
        if (popupOpen) {
          popupOpen = false;
          return { ok: true, open: false, closed: true, action: 'stop', state: 'closed' };
        }
        popupOpen = true;
        return { ok: true, open: true, triggered: true, action: 'start', state: 'opened' };
      }
      return { ok: false };
    },
  });

  assert.equal(helper.supported, true);
  assert.equal(helper.shouldAutoClose(), false);
  assert.equal(await helper.stopIfActive('send'), null);

  const started = await helper.invoke('start');
  assert.equal(started.open, true);
  assert.equal(focuses, 1);
  assert.equal(helper.trackedOpen, true);
  assert.equal(helper.shouldAutoClose(), true);

  // Auto-close on send
  const stoppedOnSend = await helper.stopIfActive('send');
  assert.equal(stoppedOnSend.closed, true);
  assert.equal(stoppedOnSend.open, false);
  assert.equal(stoppedOnSend.reason, 'send');
  assert.equal(helper.trackedOpen, false);
  assert.equal(stateEvents.length, 1);

  // Re-open via toggle, then auto-close on quit via dispose()
  const toggledOn = await helper.invoke('toggle');
  assert.equal(toggledOn.open, true);
  assert.equal(focuses, 2);
  await helper.dispose();
  assert.equal(helper.trackedOpen, false);
  assert.equal(popupOpen, false);
  assert.equal(stateEvents.at(-1).reason, 'quit');
  assert.deepEqual(calls, ['start', 'stop', 'toggle', 'stop']);
});
