// Allow one-click quoting/referencing of AI-output files and images directly into the composer,
// and keep the project tools rail toggle button synced with panel visibility.
(() => {
  const api = window.desk;
  if (!api) return;

  let latestSnapshot = null;

  function showToast(text) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toast._refTimer);
    toast._refTimer = setTimeout(() => { toast.hidden = true; }, 3500);
  }

  function getActiveIds(preferredChatId = '') {
    let cid = preferredChatId || '';
    let pid = document.getElementById('project-select')?.value || '';
    try {
      if (!cid && typeof chatId === 'string' && chatId) cid = chatId;
    } catch {}
    try {
      if (!pid && typeof projectId === 'string' && projectId) pid = projectId;
    } catch {}
    if (!pid && latestSnapshot?.settings?.lastProjectId) {
      pid = latestSnapshot.settings.lastProjectId;
    }
    if (!cid && latestSnapshot?.chats?.length) {
      const activeTitle = document.getElementById('chat-title')?.textContent || '';
      const matched = latestSnapshot.chats.find(c => (!pid || c.projectId === pid) && c.name === activeTitle);
      if (matched) cid = matched.id;
    }
    return { chatId: cid, projectId: pid };
  }

  function looksLikeAbsoluteLocalPath(value) {
    const text = String(value || '').trim();
    if (!text) return false;
    if (/^[A-Za-z]:[\\/]/.test(text)) return true;
    const localLoc = latestSnapshot?.locations?.find(l => l.id === 'local');
    if (localLoc && localLoc.os !== 'windows' && text.startsWith('/')) return true;
    return false;
  }

  function shortLabel(filePath, fallbackName = '') {
    if (fallbackName) return fallbackName;
    const cleaned = String(filePath || '').trim().replace(/[\\/]+$/, '');
    const parts = cleaned.split(/[\\/]/);
    return parts[parts.length - 1] || cleaned;
  }

  function insertPathIntoInput(targetPath) {
    const input = document.getElementById('input');
    if (!input || input.disabled) return false;
    const snippet = '`' + String(targetPath || '').trim() + '`';
    const value = input.value || '';
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : value.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lead = before && !/[\s([{（【「]$/.test(before) ? ' ' : '';
    const trail = after && !/^[\s)\]}）】」，。！？、]/.test(after) ? ' ' : ' ';
    const inserted = lead + snippet + trail;
    const nextValue = before + inserted + after;
    const caret = before.length + inserted.length;
    input.value = nextValue;
    input.focus();
    try { input.setSelectionRange(caret, caret); } catch {}
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.scrollTop = input.scrollHeight;
    return true;
  }

  async function tryStageAttachment(cid, filePath) {
    if (!cid || !filePath || typeof api['attachment-stage'] !== 'function') {
      return { ok: false, reason: 'unavailable' };
    }
    try {
      await api['attachment-stage'](cid, [filePath]);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || '' };
    }
  }

  async function quoteFile({ path: rawPath = '', reference = '', name = '', chatId: passedChatId = '', messageId = '', openPicker = null } = {}) {
    const input = document.getElementById('input');
    if (!input || input.disabled) {
      showToast('当前对话无法输入或引用。');
      return false;
    }

    const primary = String(rawPath || reference || '').trim();
    const fallbackRef = String(reference || rawPath || '').trim();
    if (!primary) return false;

    const { chatId: cid, projectId: pid } = getActiveIds(passedChatId);
    const label = shortLabel(primary, name);

    if (looksLikeAbsoluteLocalPath(primary)) {
      const staged = await tryStageAttachment(cid, primary);
      if (staged.ok) {
        input.focus();
        showToast(`已引用到待发送附件：${label}`);
        return true;
      }
      if (/at most 8 files|16 MiB|32 MiB/i.test(staged.error || '')) {
        insertPathIntoInput(primary);
        showToast(`已超出附件限制，已将路径引用填入输入框：${label}`);
        return true;
      }
    }

    let resolvedPath = primary;
    if (pid && typeof api.open === 'function') {
      try {
        const result = await api.open(fallbackRef, pid, {
          chatId: cid || undefined,
          messageId: messageId || undefined,
          inspect: true,
        });
        const candidates = Array.isArray(result?.candidates) ? result.candidates : [];
        const fileCandidates = candidates.filter(c => c && !c.directory && c.path);
        if (fileCandidates.length === 1) {
          resolvedPath = fileCandidates[0].path;
          const staged = await tryStageAttachment(cid, resolvedPath);
          if (staged.ok) {
            input.focus();
            showToast(`已引用到待发送附件：${shortLabel(resolvedPath, name)}`);
            return true;
          }
          if (/at most 8 files|16 MiB|32 MiB/i.test(staged.error || '')) {
            insertPathIntoInput(resolvedPath);
            showToast(`已超出附件限制，已将路径引用填入输入框：${shortLabel(resolvedPath, name)}`);
            return true;
          }
        } else if (fileCandidates.length > 1 && typeof openPicker === 'function') {
          openPicker();
          showToast('存在多个同名文件，请在弹窗中选择要引用的文件。');
          return false;
        } else if (candidates.length === 1 && candidates[0]?.path) {
          resolvedPath = candidates[0].path;
        }
      } catch {}
    }

    if (insertPathIntoInput(resolvedPath)) {
      showToast(`已引用路径到输入框：${shortLabel(resolvedPath, name)}`);
      return true;
    }
    return false;
  }

  let enhancing = false;

  function enhanceLink(link) {
    if (link.dataset.quoteReady === '1') return;
    if (link.closest('pre')) {
      link.dataset.quoteReady = '1';
      return;
    }
    const refPath = link.dataset.refPath || link.textContent?.trim() || '';
    if (!refPath) {
      link.dataset.quoteReady = '1';
      return;
    }
    link.dataset.quoteReady = '1';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'path-quote-btn';
    btn.title = `引用此文件：${refPath}`;
    btn.setAttribute('aria-label', `引用此文件：${refPath}`);
    btn.innerHTML = '<img src="icons/paperclip.svg" alt="">';
    btn.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const msgEl = link.closest('[id^="msg-"]');
      const messageId = msgEl ? msgEl.id.slice(4) : '';
      void quoteFile({
        reference: refPath,
        openPicker: () => link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
        messageId,
      });
    });
    link.insertAdjacentElement('afterend', btn);
  }

  function enhanceAssistantFileLinks(roots) {
    const targets = roots && roots.size ? [...roots] : [document.getElementById('messages')].filter(Boolean);
    if (!targets.length) return;
    enhancing = true;
    try {
      for (const root of targets) {
        if (!root?.isConnected) continue;
        if (root.matches?.('a.project-path-link')) {
          if (root.closest('.message:not(.user) .message-bubble')) enhanceLink(root);
          continue;
        }
        const links = root.querySelectorAll?.('.message:not(.user) .message-bubble a.project-path-link:not([data-quote-ready]), a.project-path-link:not([data-quote-ready])') || [];
        for (const link of links) {
          if (link.closest('.message:not(.user) .message-bubble')) enhanceLink(link);
        }
      }
    } finally {
      enhancing = false;
    }
  }

  function enhancePathInspectDialog() {
    const dialog = document.getElementById('dialog');
    if (!dialog || !dialog.open) return;
    const copyBtn = document.getElementById('path-reference-copy');
    if (!copyBtn || document.getElementById('path-reference-quote')) return;

    const quoteBtn = document.createElement('button');
    quoteBtn.type = 'button';
    quoteBtn.id = 'path-reference-quote';
    quoteBtn.className = 'quiet';
    quoteBtn.textContent = '引用此文件';
    quoteBtn.addEventListener('click', async () => {
      const checked = dialog.querySelector('#path-reference-results input[type="radio"]:checked')
        || dialog.querySelector('#path-reference-results input[type="radio"]');
      const candidatePath = checked?.value
        || dialog.querySelector('.path-reference-name')?.textContent?.trim()
        || '';
      if (!candidatePath) return;
      dialog.close();
      await quoteFile({ path: candidatePath, reference: candidatePath });
    });
    copyBtn.insertAdjacentElement('beforebegin', quoteBtn);
  }

  function syncToolsToggleState() {
    const panel = document.getElementById('tools-panel');
    const toggle = document.getElementById('toggle-tools');
    if (!panel || !toggle) return;
    const expanded = !panel.hidden;
    toggle.title = expanded ? '收起项目工具' : '展开项目工具';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', String(expanded));
  }

  function init() {
    api.on('state', snap => { latestSnapshot = snap; });
    void api.snapshot().then(snap => { latestSnapshot = snap; }).catch(() => {});

    let rafId = 0;
    const pendingRoots = new Set();
    const scheduleEnhance = mutations => {
      if (enhancing) return;
      for (const m of mutations) {
        if (!m.addedNodes?.length) continue;
        const bubble = m.target instanceof Element ? m.target.closest('.message-bubble') : null;
        if (bubble) {
          pendingRoots.add(bubble);
          continue;
        }
        for (const node of m.addedNodes) {
          if (node instanceof Element && !node.classList.contains('path-quote-btn')) {
            pendingRoots.add(node);
          }
        }
      }
      if (!pendingRoots.size || rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const batch = new Set(pendingRoots);
        pendingRoots.clear();
        enhanceAssistantFileLinks(batch);
      });
    };

    const messagesEl = document.getElementById('messages');
    if (messagesEl) {
      new MutationObserver(scheduleEnhance).observe(messagesEl, { childList: true, subtree: true });
      enhanceAssistantFileLinks();
    }

    const dialogEl = document.getElementById('dialog');
    if (dialogEl) {
      new MutationObserver(enhancePathInspectDialog).observe(dialogEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open'],
      });
    }

    const toolsPanel = document.getElementById('tools-panel');
    if (toolsPanel) {
      new MutationObserver(syncToolsToggleState).observe(toolsPanel, {
        attributes: true,
        attributeFilter: ['hidden'],
      });
      syncToolsToggleState();
    }
  }

  window.deskChatRef = { quoteFile, insertPathIntoInput };
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
