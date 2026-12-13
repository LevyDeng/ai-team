// Speech-to-text voice input for AI Team workbench (input only; no TTS / voice output).
// - On Windows desktop (Electron): drives native Windows voice typing (Win + H) and auto-closes
//   the floating panel when clicking stop, sending a message, or exiting AI Team.
// - On macOS desktop: starts system Dictation in the focused composer.
// - On mobile web / other platforms: uses the browser Web Speech API with optional auto-send.
(() => {
  const AUTO_SEND_KEY = 'ai_team_voice_auto_send';
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const api = window.desk;
  const hasDesktopBridge = Boolean(api && !api.isMobileWeb && typeof api['voice-dictation'] === 'function');

  let useWindowsDictation = false;
  let useMacDictation = false;
  let busy = false;
  let pollTimer = null;

  let recognition = null;
  let listening = false;
  let manualStop = false;
  let baseText = '';
  let finalTranscript = '';
  let interimTranscript = '';
  let voiceBtn = null;
  let autoSendLabel = null;
  let autoSendInput = null;
  let statusEl = null;

  function loadAutoSend() {
    try { return localStorage.getItem(AUTO_SEND_KEY) === '1'; }
    catch { return false; }
  }

  function saveAutoSend(enabled) {
    try { localStorage.setItem(AUTO_SEND_KEY, enabled ? '1' : '0'); }
    catch {}
  }

  function showNotice(text) {
    const toast = document.getElementById('toast');
    if (toast) {
      toast.textContent = text;
      toast.hidden = false;
      clearTimeout(toast._voiceTimer);
      toast._voiceTimer = setTimeout(() => { toast.hidden = true; }, 3500);
    }
    setStatus(text, 3500);
  }

  function setStatus(text, clearAfterMs = 0) {
    if (!statusEl) return;
    clearTimeout(statusEl._timer);
    statusEl.textContent = text || '';
    statusEl.hidden = !text;
    if (text && clearAfterMs > 0) {
      statusEl._timer = setTimeout(() => {
        if (!listening) {
          statusEl.textContent = '';
          statusEl.hidden = true;
        }
      }, clearAfterMs);
    }
  }

  function updateButtonUi() {
    if (!voiceBtn) return;
    voiceBtn.classList.toggle('is-recording', listening);
    voiceBtn.setAttribute('aria-pressed', listening ? 'true' : 'false');
    if (useMacDictation) {
      voiceBtn.removeAttribute('aria-pressed');
      voiceBtn.title = '启动 macOS 系统听写';
      voiceBtn.setAttribute('aria-label', voiceBtn.title);
    } else if (useWindowsDictation) {
      voiceBtn.title = listening
        ? '点击关闭 Windows 语音输入'
        : '启动 Windows 语音输入（Win + H，文字留在输入框）';
    } else {
      voiceBtn.title = listening
        ? '点击停止语音输入'
        : '语音输入（识别后默认留在输入框）';
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(async () => {
      if (!listening || busy || !useWindowsDictation) {
        if (!listening) stopPolling();
        return;
      }
      try {
        const res = await api['voice-dictation']('status');
        if (!res?.open && listening) {
          listening = false;
          stopPolling();
          updateButtonUi();
          setStatus('');
        }
      } catch {
        stopPolling();
      }
    }, 2500);
  }

  function focusComposerInput() {
    const input = document.getElementById('input');
    if (!input || input.disabled) return null;
    input.focus();
    try {
      const len = input.value.length;
      if (input.selectionStart === 0 && input.selectionEnd === 0 && len > 0) {
        input.setSelectionRange(len, len);
      }
    } catch {}
    return input;
  }

  async function toggleWindowsDictation() {
    if (busy) return;
    const input = document.getElementById('input');
    if (!listening && (!input || input.disabled)) {
      showNotice('当前对话无法输入。');
      return;
    }

    busy = true;
    try {
      if (listening) {
        setStatus('正在关闭语音输入…');
        const res = await api['voice-dictation']('stop');
        listening = Boolean(res?.open);
        if (!listening) stopPolling();
        updateButtonUi();
        setStatus(listening ? '未能自动关闭，请点击浮窗右上角 ×' : '已关闭语音输入', 2200);
        if (!listening) focusComposerInput();
      } else {
        focusComposerInput();
        setStatus('正在启动 Windows 语音输入…');
        await new Promise(resolve => setTimeout(resolve, 40));
        focusComposerInput();
        const res = await api['voice-dictation']('start');
        if (res?.ok === false) {
          listening = false;
          stopPolling();
          updateButtonUi();
          showNotice('无法触发 Win + H，请尝试手动按 Win + H 启动系统语音输入。');
          return;
        }
        listening = Boolean(res?.open || res?.triggered);
        updateButtonUi();
        if (listening) {
          setStatus('Windows 语音输入已开启（点麦克风或发送即关闭）');
          startPolling();
        } else {
          setStatus('');
        }
      }
    } catch (err) {
      listening = false;
      stopPolling();
      updateButtonUi();
      showNotice(err?.message || 'Windows 语音输入操作失败，可手动按 Win + H。');
    } finally {
      busy = false;
    }
  }

  async function stopWindowsDictationSilently() {
    if (!useWindowsDictation || !listening) return;
    listening = false;
    stopPolling();
    updateButtonUi();
    setStatus('');
    try {
      await api['voice-dictation']('stop');
    } catch {}
  }

  async function startMacDictation() {
    if (busy) return;
    if (!focusComposerInput()) {
      showNotice('当前对话无法输入。');
      return;
    }
    busy = true;
    const manual = '请在「系统设置 → 键盘 → 听写」中开启听写，也可按键盘麦克风键或已设置的听写快捷键。';
    try {
      const result = await api['voice-dictation']('start');
      if (!result?.ok) throw new Error('Dictation action was not sent.');
      setStatus('可按 Esc 结束听写。若未启动，' + manual, 8500);
    } catch {
      showNotice('无法启动 macOS 听写。' + manual);
    } finally {
      busy = false;
    }
  }

  // ---- Web Speech API path ----
  function mergeText(prefix, spoken) {
    const a = String(prefix || '');
    const b = String(spoken || '').trim();
    if (!b) return a;
    if (!a.trim()) return b;
    const needsSpace = /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b);
    const endsWithSpace = /\s$/.test(a);
    return a + (endsWithSpace ? '' : needsSpace ? ' ' : '') + b;
  }

  function applyDraftToInput(text) {
    const input = document.getElementById('input');
    if (!input) return;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.scrollTop = input.scrollHeight;
  }

  function triggerSendIfEnabled(spokenText) {
    if (!autoSendInput?.checked) return;
    if (!String(spokenText || '').trim()) return;
    const sendBtn = document.getElementById('send');
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click();
    }
  }

  function stopWebListening() {
    manualStop = true;
    if (recognition) {
      try { recognition.stop(); } catch {}
    }
  }

  function startWebListening() {
    const input = document.getElementById('input');
    if (!input || input.disabled) {
      showNotice('当前对话无法输入。');
      return;
    }
    if (!SpeechRec) {
      showNotice(
        api?.isMobileWeb
          ? '当前浏览器不支持网页语音识别，请使用系统键盘语音输入或更换 Safari / Chrome。'
          : '当前环境不支持内置语音识别，可使用系统听写或手机端浏览器语音输入。'
      );
      return;
    }
    if (api?.isMobileWeb && !window.isSecureContext) {
      showNotice('局域网 HTTP 页面可能被浏览器限制麦克风，建议通过公网 HTTPS 地址或系统键盘语音输入。');
    }

    baseText = input.value || '';
    finalTranscript = '';
    interimTranscript = '';
    manualStop = false;

    const rec = new SpeechRec();
    rec.lang = navigator.language || 'zh-CN';
    rec.interimResults = true;
    rec.continuous = !autoSendInput?.checked;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      listening = true;
      updateButtonUi();
      setStatus(autoSendInput?.checked ? '正在聆听（说完自动发送）…' : '正在聆听（点麦克风结束）…');
    };

    rec.onresult = event => {
      let nextFinal = '';
      let nextInterim = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const part = res[0]?.transcript || '';
        if (res.isFinal) nextFinal += part;
        else nextInterim += part;
      }
      finalTranscript = nextFinal;
      interimTranscript = nextInterim;
      const combined = mergeText(baseText, (finalTranscript + interimTranscript).trim());
      applyDraftToInput(combined);
    };

    rec.onerror = event => {
      const code = event?.error || '';
      if (code === 'aborted' || (code === 'no-speech' && manualStop)) return;
      const messages = {
        'not-allowed': '麦克风权限被拒绝，请在系统或浏览器设置中允许麦克风访问。',
        'service-not-allowed': '当前浏览器未启用语音识别服务，可使用系统键盘听写。',
        'audio-capture': '未检测到可用的麦克风设备。',
        'no-speech': '未检测到语音输入，请重试。',
        'network': api?.isMobileWeb
          ? '语音识别网络异常，请检查网络连接后重试。'
          : '内置语音识别服务暂不可用，请使用系统键盘听写或通过手机端访问。',
      };
      showNotice(messages[code] || `语音识别失败（${code || '未知错误'}）。`);
    };

    rec.onend = () => {
      const spoken = (finalTranscript || interimTranscript).trim();
      if (spoken) {
        applyDraftToInput(mergeText(baseText, spoken));
      }
      listening = false;
      recognition = null;
      updateButtonUi();
      if (spoken && autoSendInput?.checked) {
        setStatus('已自动发送', 1800);
        triggerSendIfEnabled(spoken);
      } else if (spoken) {
        setStatus('已填入输入框，确认后点发送', 2200);
        input.focus();
        try { input.setSelectionRange(input.value.length, input.value.length); } catch {}
      } else {
        setStatus('');
      }
    };

    recognition = rec;
    try {
      rec.start();
    } catch {
      recognition = null;
      listening = false;
      updateButtonUi();
      showNotice('无法启动语音识别，请稍后重试。');
    }
  }

  function toggleListening() {
    if (useMacDictation) {
      void startMacDictation();
      return;
    }
    if (useWindowsDictation) {
      void toggleWindowsDictation();
      return;
    }
    if (listening) stopWebListening();
    else startWebListening();
  }

  function installVoiceControls() {
    const footer = document.querySelector('#composer .composer-footer');
    if (!footer || document.getElementById('voice-input-btn')) return;

    voiceBtn = document.createElement('button');
    voiceBtn.type = 'button';
    voiceBtn.id = 'voice-input-btn';
    voiceBtn.className = 'icon-button voice-input-btn';
    voiceBtn.setAttribute('aria-label', '语音输入');
    voiceBtn.setAttribute('aria-pressed', 'false');
    voiceBtn.title = '语音输入（识别后默认留在输入框）';
    voiceBtn.innerHTML = '<img src="icons/microphone.svg" alt="">';
    // Keep the composer focused when clicking the microphone.
    voiceBtn.addEventListener('pointerdown', e => e.preventDefault());
    voiceBtn.onclick = toggleListening;

    autoSendLabel = document.createElement('label');
    autoSendLabel.className = 'voice-auto-send';
    autoSendLabel.title = '关闭时：语音识别文字先留在输入框，手动点发送；开启时：识别完毕自动发送';
    autoSendInput = document.createElement('input');
    autoSendInput.type = 'checkbox';
    autoSendInput.id = 'voice-auto-send';
    autoSendInput.checked = loadAutoSend();
    autoSendInput.addEventListener('change', () => saveAutoSend(autoSendInput.checked));
    const toggleText = document.createElement('span');
    toggleText.textContent = '语音直发';
    autoSendLabel.append(autoSendInput, toggleText);

    statusEl = document.createElement('span');
    statusEl.id = 'voice-status';
    statusEl.className = 'voice-status hint';
    statusEl.setAttribute('role', 'status');
    statusEl.hidden = true;

    const sendBtn = document.getElementById('send');
    const sendAnchor = sendBtn?.closest('.send-split') || sendBtn;
    if (sendAnchor && sendAnchor.parentElement === footer) {
      sendAnchor.insertAdjacentElement('beforebegin', statusEl);
      sendAnchor.insertAdjacentElement('beforebegin', autoSendLabel);
      sendAnchor.insertAdjacentElement('beforebegin', voiceBtn);
    } else {
      footer.append(statusEl, autoSendLabel, voiceBtn);
    }

    sendBtn?.addEventListener('click', () => void stopWindowsDictationSilently());
    document.getElementById('input')?.addEventListener('mobile-submit', () => {
      if (!recognition) return;
      recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
      stopWebListening();
      recognition = null;
      listening = false;
      updateButtonUi();
      setStatus('');
    });

    if (hasDesktopBridge) {
      voiceBtn.disabled = true;
      autoSendLabel.hidden = true;
      api.on?.('voice-dictation', state => {
        if (!useWindowsDictation) return;
        listening = Boolean(state?.open);
        if (!listening) stopPolling();
        updateButtonUi();
        if (!listening) setStatus('');
      });
      void api['voice-dictation']('info')
        .then(info => {
          useMacDictation = Boolean(info?.supported && info.mode === 'mac');
          useWindowsDictation = Boolean(info?.supported && !useMacDictation);
          if (useWindowsDictation && info.open) {
            listening = true;
            startPolling();
          }
        })
        .catch(() => {})
        .finally(() => {
          voiceBtn.disabled = false;
          autoSendLabel.hidden = useWindowsDictation || useMacDictation;
          updateButtonUi();
        });
    }
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', installVoiceControls, { once: true });
  } else {
    installVoiceControls();
  }
})();
