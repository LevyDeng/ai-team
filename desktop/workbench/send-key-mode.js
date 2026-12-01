// Toggleable composer send-key mode:
// - 'enter' (default): Enter sends, Shift + Enter inserts a newline.
// - 'ctrl-enter': Enter inserts a newline, Ctrl + Enter (or Cmd + Enter) sends.
((root) => {
  const STORAGE_KEY = 'ai_team_send_key_mode';
  const MODES = Object.freeze({
    ENTER: 'enter',
    CTRL_ENTER: 'ctrl-enter',
  });

  function normalizeMode(value) {
    return value === MODES.CTRL_ENTER ? MODES.CTRL_ENTER : MODES.ENTER;
  }

  function labelForMode(mode) {
    if (normalizeMode(mode) === MODES.CTRL_ENTER) {
      return {
        text: 'Ctrl + Enter 发送，Enter 换行',
        title: '点击切换为：Enter 发送，Shift + Enter 换行',
        notice: '已切换：Enter 换行，Ctrl + Enter 发送',
      };
    }
    return {
      text: 'Enter 发送，Shift + Enter 换行',
      title: '点击切换为：Enter 换行，Ctrl + Enter 发送',
      notice: '已切换：Enter 发送，Shift + Enter 换行',
    };
  }

  function decideEnterAction(mode, event, { composing = false, menuOpen = false } = {}) {
    if (!event || event.key !== 'Enter') return 'ignore';
    if (composing || event.isComposing || event.keyCode === 229) return 'ignore';
    if (menuOpen) return 'ignore';
    if (normalizeMode(mode) === MODES.ENTER) return 'ignore';
    if (event.altKey) return 'ignore';
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey) return 'send';
    return 'newline';
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { STORAGE_KEY, MODES, normalizeMode, labelForMode, decideEnterAction };
    return;
  }

  let mode = MODES.ENTER;
  let composing = false;
  let toggleBtn = null;

  function loadMode() {
    try { return normalizeMode(localStorage.getItem(STORAGE_KEY)); }
    catch { return MODES.ENTER; }
  }

  function saveMode(next) {
    mode = normalizeMode(next);
    try { localStorage.setItem(STORAGE_KEY, mode); }
    catch {}
  }

  function showToast(text) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toast._sendKeyTimer);
    toast._sendKeyTimer = setTimeout(() => { toast.hidden = true; }, 2600);
  }

  function updateToggleUi() {
    if (!toggleBtn) return;
    const info = labelForMode(mode);
    const isCtrlEnter = mode === MODES.CTRL_ENTER;
    toggleBtn.textContent = info.text;
    toggleBtn.title = info.title;
    toggleBtn.setAttribute('aria-pressed', String(isCtrlEnter));
    toggleBtn.classList.toggle('is-ctrl-enter', isCtrlEnter);
  }

  function isAutocompleteOpen() {
    const mentionMenu = document.getElementById('mention-menu');
    const skillMenu = document.getElementById('skill-menu');
    return Boolean((mentionMenu && !mentionMenu.hidden) || (skillMenu && !skillMenu.hidden));
  }

  function init() {
    const input = document.getElementById('input');
    toggleBtn = document.getElementById('send-key-toggle');
    if (!input) return;

    mode = loadMode();
    updateToggleUi();

    if (toggleBtn) {
      toggleBtn.addEventListener('pointerdown', event => event.preventDefault());
      toggleBtn.addEventListener('click', () => {
        const next = mode === MODES.CTRL_ENTER ? MODES.ENTER : MODES.CTRL_ENTER;
        saveMode(next);
        updateToggleUi();
        showToast(labelForMode(mode).notice);
      });
    }

    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; });

    document.addEventListener('keydown', event => {
      if (event.target !== input) return;
      const action = decideEnterAction(mode, event, {
        composing,
        menuOpen: isAutocompleteOpen(),
      });
      if (action === 'ignore') return;
      if (action === 'newline') {
        // Stop renderer.js's Enter-to-send handler while keeping native textarea newline insertion.
        event.stopPropagation();
        return;
      }
      if (action === 'send') {
        event.preventDefault();
        event.stopPropagation();
        const sendBtn = document.getElementById('send');
        if (sendBtn && !sendBtn.disabled && !sendBtn.hidden) {
          sendBtn.click();
        }
      }
    }, true);
  }

  root.deskSendKey = {
    getMode: () => mode,
    setMode: next => {
      saveMode(next);
      updateToggleUi();
    },
    decideEnterAction,
    MODES,
  };

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})(typeof window === 'undefined' ? globalThis : window);
