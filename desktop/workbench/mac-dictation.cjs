class MacDictation {
  constructor({ sendAction, isFocused }) {
    this.sendAction = sendAction;
    this.isFocused = isFocused;
    this.requested = false;
  }

  invoke(action) {
    if (action === 'info') return { supported: true, mode: 'mac' };
    if (action === 'stop') return { ok: this.stop() };
    if (action !== 'start' || !this.isFocused()) return { ok: false };
    this.sendAction('startDictation:');
    // AppKit dispatches the action without reporting microphone or Dictation state.
    this.requested = true;
    return { ok: true };
  }

  stop() {
    if (!this.requested || !this.isFocused()) return false;
    this.requested = false;
    try {
      this.sendAction('stopDictation:');
      return true;
    } catch (error) {
      console.error('Could not stop macOS Dictation:', error);
      return false;
    }
  }
}

module.exports = { MacDictation };
