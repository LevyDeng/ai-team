// Toggleable send shortcut for AI Team composer:
// - 'enter' (default): Enter to send, Shift + Enter for newline
// - 'ctrl-enter': Ctrl + Enter (or Cmd + Enter) to send, Enter for newline
(() => {
  const STORAGE_KEY = 'ai_team_send_shortcut';
  const modifier = /^mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 'Cmd' : 'Ctrl';
  const MODES = {
    enter: {
      label: 'Enter 发送，Shift + Enter 换行',
      switchHint: `点击切换为：Enter 换行，${modifier} + Enter 发送`,
    },
    'ctrl-enter': {
      label: `${modifier} + Enter 发送，Enter 换行`,
      switchHint: '点击切换为：Enter 发送，Shift + Enter 换行',
    },
  };

  let mode = loadMode();

  function loadMode() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved === 'ctrl-enter' ? 'ctrl-enter' : 'enter';
    } catch {
      return 'enter';
    }
  }

  function saveMode(next) {
    try { localStorage.setItem(STORAGE_KEY, next); } catch {}
  }

  function showToast(text) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toast._shortcutTimer);
    toast._shortcutTimer = setTimeout(() => { toast.hidden = true; }, 2200);
  }

  function updateToggleUi() {
    const btn = document.getElementById('send-shortcut-toggle');
    if (!btn) return;
    const cfg = MODES[mode] || MODES.enter;
    btn.textContent = cfg.label;
    btn.title = cfg.switchHint;
    btn.setAttribute('aria-label', `${cfg.label}（${cfg.switchHint}）`);
    btn.setAttribute('aria-pressed', mode === 'ctrl-enter' ? 'true' : 'false');
    btn.dataset.mode = mode;
  }

  function toggleMode() {
    mode = mode === 'ctrl-enter' ? 'enter' : 'ctrl-enter';
    saveMode(mode);
    updateToggleUi();
    showToast(`已切换：${MODES[mode].label}`);
  }

  function isMenuOpen() {
    const mentionMenu = document.getElementById('mention-menu');
    const skillMenu = document.getElementById('skill-menu');
    return Boolean((mentionMenu && !mentionMenu.hidden) || (skillMenu && !skillMenu.hidden));
  }

  function handleKeydownCapture(event) {
    if (mode !== 'ctrl-enter') return;
    const input = document.getElementById('input');
    if (!input || event.target !== input) return;
    if (event.key !== 'Enter') return;
    if (event.isComposing || event.keyCode === 229) return;
    if (isMenuOpen()) return;

    const sendCombo = (event.ctrlKey || event.metaKey) && !event.altKey;
    if (sendCombo) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const sendBtn = document.getElementById('send');
      if (sendBtn && !sendBtn.disabled) {
        sendBtn.click();
      }
      return;
    }

    if (!event.altKey) {
      // Prevent renderer.js's Enter-to-send handler while keeping native textarea newline insertion.
      event.stopImmediatePropagation();
    }
  }

  function init() {
    window.addEventListener('keydown', handleKeydownCapture, true);
    const btn = document.getElementById('send-shortcut-toggle');
    if (btn) {
      btn.addEventListener('pointerdown', e => e.preventDefault());
      btn.addEventListener('click', toggleMode);
    }
    updateToggleUi();
  }

  window.deskSendShortcut = {
    getMode: () => mode,
    setMode: next => {
      mode = next === 'ctrl-enter' ? 'ctrl-enter' : 'enter';
      saveMode(mode);
      updateToggleUi();
    },
  };

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
