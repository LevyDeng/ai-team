// Remote / Mobile Web bridge for AI Team workbench.
// Injected ONLY when served over HTTP(S) by PhoneBridge; never loaded in Electron.
(() => {
  if (window.desk) return;

  const uiV2 = document.documentElement.dataset.mobileWorkbench === 'v2';
  const TOKEN_KEY = 'ai_team_device_token';
  const LANDSCAPE_KEY = 'ai_team_mobile_landscape';
  const apiBase = new URL('../api/', window.location.href).href;
  const wsUrlBase = apiBase.replace(/^http/, 'ws') + 'ws';

  const listeners = new Map();
  let ws = null;
  let clientId = '';
  let reconnectTimer = null;
  let reconnectDelay = 800;
  let authenticated = false;
  let keyState = null;
  let authResolver = null;
  let authPromise = new Promise(resolve => { authResolver = resolve; });

  function getSavedToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  }
  function removeSavedToken() {
    try { localStorage.removeItem(TOKEN_KEY); } catch {}
  }

  function authHeaders(extra = {}) {
    const headers = { ...extra };
    if (clientId) headers['X-Client-Id'] = clientId;
    return headers;
  }

  function emitLocal(name, value) {
    for (const cb of listeners.get(name) || []) {
      try { cb(value); } catch (err) { console.error(err); }
    }
  }

  function updateKeyState(value) {
    keyState = value || null;
    emitLocal('phone-key-state', keyState);
  }

  function requireLogin(message) {
    removeSavedToken();
    authenticated = false;
    updateKeyState(null);
    setNetBanner('');
    ws?.close();
    if (!authResolver) authPromise = new Promise(resolve => { authResolver = resolve; });
    showAuthScreen(message);
  }

  function acceptSession(data) {
    authenticated = true;
    updateKeyState(data.keyState);
    hideAuthScreen();
    connectWs();
    if (authResolver) {
      const resolve = authResolver;
      authResolver = null;
      resolve();
    }
  }

  async function readSession() {
    const token = getSavedToken();
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    const res = await fetch(apiBase + 'session', { credentials: 'same-origin', headers });
    if (!res.ok) throw new Error('连接检查失败，请稍后重试。');
    const data = await res.json();
    if (token) removeSavedToken();
    return data;
  }

  function setNetBanner(text) {
    let el = document.getElementById('mobile-net-banner');
    if (!text) {
      if (el) el.hidden = true;
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'mobile-net-banner';
      el.setAttribute('role', 'status');
      document.body?.appendChild(el);
    }
    el.textContent = text;
    el.hidden = false;
  }

  async function apiJson(path, options = {}) {
    const res = await fetch(apiBase + path, {
      credentials: 'same-origin',
      ...options,
      headers: authHeaders({ 'Content-Type': 'application/json', ...(options.headers || {}) }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      requireLogin('连接授权已过期或被撤销。请先在电脑端管理授权，再输入密钥或扫码。');
      throw new Error(data.error || '未授权，请重新配对。');
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
    }
    return data;
  }

  function connectWs() {
    if (!authenticated) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(reconnectTimer);
    try {
      ws = new WebSocket(wsUrlBase);
    } catch {
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      reconnectDelay = 800;
      setNetBanner('');
    };
    ws.onmessage = event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'hello') {
        clientId = msg.clientId || '';
        updateKeyState(msg.keyState);
        setNetBanner('');
        void rpcCall('snapshot', []).then(snap => emitLocal('state', snap)).catch(() => {});
      } else if (msg.type === 'event' && typeof msg.channel === 'string') {
        const name = msg.channel.startsWith('desk:') ? msg.channel.slice(5) : msg.channel;
        if (name === 'phone-key-state') updateKeyState(msg.value);
        else emitLocal(name, msg.value);
      }
    };
    ws.onclose = event => {
      ws = null;
      clientId = '';
      if (event.code === 4001 || event.code === 4002) {
        requireLogin(event.code === 4002 ? '连接密钥已过期。在电脑端续期后，可继续使用原密钥。'
          : '此设备的连接授权已被电脑端撤销，请使用新的连接密钥或扫码。');
        return;
      }
      if (authenticated) {
        setNetBanner('连接已断开，正在重连…');
        scheduleReconnect();
      }
    };
    ws.onerror = () => {
      try { ws?.close(); } catch {}
    };
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (!authenticated) return;
    reconnectTimer = setTimeout(async () => {
      reconnectDelay = Math.min(8000, Math.round(reconnectDelay * 1.6));
      try {
        const data = await readSession();
        if (!authenticated) return;
        if (data.authenticated) acceptSession(data);
        else requireLogin('连接授权已失效。请在电脑端检查授权，然后输入密钥或扫码。');
      } catch { scheduleReconnect(); }
    }, reconnectDelay);
  }

  function encodeRpcArgs(rawArgs) {
    const args = Array.isArray(rawArgs) ? rawArgs.slice() : [];
    while (args.length && args[args.length - 1] === undefined) args.pop();
    const undefinedIndexes = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === undefined) {
        undefinedIndexes.push(i);
        args[i] = null;
      }
    }
    return undefinedIndexes.length ? { args, undefinedIndexes } : { args };
  }

  async function rpcCall(method, rawArgs) {
    await authPromise;
    const data = await apiJson('rpc', {
      method: 'POST',
      body: JSON.stringify({ method, ...encodeRpcArgs(rawArgs) }),
    });
    return data.result;
  }

  function extractPairToken(raw) {
    const text = String(raw || '').trim();
    const hashMatch = /[#?&]pair=([a-f0-9]{16,128})/i.exec(text);
    if (hashMatch) return hashMatch[1];
    if (/^[a-f0-9]{16,128}$/i.test(text)) return text;
    return text;
  }

  async function redeemPair(rawInput, deviceName) {
    const pairToken = extractPairToken(rawInput);
    if (!pairToken) throw new Error('请输入连接密钥、配对码或配对链接。');
    const keyLogin = pairToken.startsWith('ait_');
    if (keyLogin && window.location.pathname.startsWith('/app/') && window.location.protocol !== 'https:') {
      throw new Error('请打开电脑端提供的公网 HTTPS 地址后输入密钥。');
    }
    const res = await fetch(apiBase + (keyLogin ? 'key-login' : 'pair'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(keyLogin ? { key: pairToken } : { pairToken, deviceName, cookieOnly: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || '连接失败，请重试。');
    removeSavedToken();
    acceptSession(data);
    return data;
  }

  function showAuthScreen(errorMsg = '') {
    const render = () => {
      let host = document.getElementById('mobile-auth-screen');
      if (!host) {
        host = document.createElement('div');
        host.id = 'mobile-auth-screen';
        document.body.appendChild(host);
      }
      host.hidden = false;
      if (uiV2) document.getElementById('root').inert = true;
      host.innerHTML = `
        <div class="mobile-auth-card">
          <h1>AI 小队 · 手机连接</h1>
          <p>在电脑端「手机连接」生成密钥后粘贴到这里，也可以扫描配对二维码。</p>
          <div class="mobile-auth-error" id="mobile-auth-err" ${errorMsg ? '' : 'hidden'}></div>
          <form id="mobile-pair-form">
            <label>连接密钥、配对码或配对链接
              <input id="mobile-pair-input" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" required>
            </label>
            <label>扫码配对时的设备名称（可选）
              <input id="mobile-device-name" type="text" maxlength="40" placeholder="例如：我的 iPhone / 安卓主力机">
            </label>
            <button type="submit" class="primary" id="mobile-pair-submit">连接工作台</button>
          </form>
        </div>`;
      const errBox = host.querySelector('#mobile-auth-err');
      if (errorMsg) errBox.textContent = errorMsg;
      const form = host.querySelector('#mobile-pair-form');
      const btn = host.querySelector('#mobile-pair-submit');
      form.addEventListener('submit', async e => {
        e.preventDefault();
        errBox.hidden = true;
        btn.disabled = true;
        btn.textContent = '正在连接…';
        try {
          await redeemPair(host.querySelector('#mobile-pair-input').value, host.querySelector('#mobile-device-name').value);
          if (!uiV2 && !document.querySelector('#sidebar-list')?.children.length) {
            window.location.reload();
          }
        } catch (err) {
          errBox.textContent = err.message || '连接失败';
          errBox.hidden = false;
          btn.disabled = false;
          btn.textContent = '连接工作台';
        }
      });
    };
    if (document.body) render();
    else window.addEventListener('DOMContentLoaded', render, { once: true });
  }

  function hideAuthScreen() {
    const host = document.getElementById('mobile-auth-screen');
    if (host) host.hidden = true;
    const root = uiV2 && document.getElementById('root');
    if (root) root.inert = false;
  }

  async function bootstrapAuth() {
    const hash = window.location.hash || '';
    const pairMatch = /[#&]pair=([a-f0-9]{16,128})/i.exec(hash);
    if (pairMatch) {
      try {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch {}
      try {
        await redeemPair(pairMatch[1], '');
        return;
      } catch (err) {
        showAuthScreen(err.message || '配对码无效或已过期，请重新扫码。');
        return;
      }
    }

    try {
      const data = await readSession();
      if (data.authenticated) {
        acceptSession(data);
        return;
      }
    } catch {}
    showAuthScreen('');
  }

  function pickLocalUpload({ accept = '*/*', multiple = false } = {}) {
    return new Promise(resolve => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.multiple = multiple;
      input.style.display = 'none';
      document.body.appendChild(input);
      let settled = false;
      const done = files => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(files);
      };
      input.addEventListener('change', () => done(Array.from(input.files || [])));
      input.addEventListener('cancel', () => done([]));
      window.addEventListener('focus', () => setTimeout(() => done([]), 600), { once: true });
      input.click();
    });
  }

  async function uploadFile(file, kind, chatId = '') {
    await authPromise;
    const res = await fetch(apiBase + 'upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders({
        'Content-Type': 'application/octet-stream',
        'X-Upload-Kind': kind,
        'X-Chat-Id': chatId,
        'X-File-Name': encodeURIComponent(file.name || 'upload.bin'),
      }),
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || '文件上传失败。');
    return data;
  }

  function browseRemoteFolder(initialPath = '') {
    return new Promise(resolve => {
      let dlg = document.getElementById('mobile-dir-dialog');
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'mobile-dir-dialog';
        document.body.appendChild(dlg);
      }
      let currentPath = initialPath || '';
      let parentPath = '';
      let finished = false;
      const finish = value => {
        if (finished) return;
        finished = true;
        if (dlg.open) dlg.close();
        resolve(value);
      };

      dlg.innerHTML = `
        <header class="dialog-header">
          <h2>选择电脑上的目录</h2>
          <button type="button" id="mdir-close" class="icon-button" aria-label="关闭">×</button>
        </header>
        <div class="mobile-dir-path" id="mdir-path">正在加载…</div>
        <div style="display:flex;gap:8px;margin-bottom:10px;">
          <button type="button" id="mdir-up" class="quiet">↑ 上级目录</button>
          <button type="button" id="mdir-drives" class="quiet">磁盘列表</button>
        </div>
        <div class="mobile-dir-list" id="mdir-list"></div>
        <div class="dialog-actions">
          <button type="button" id="mdir-cancel">取消</button>
          <button type="button" id="mdir-select" class="primary">选择当前目录</button>
        </div>`;

      const pathEl = dlg.querySelector('#mdir-path');
      const listEl = dlg.querySelector('#mdir-list');
      const selectBtn = dlg.querySelector('#mdir-select');

      async function load(target) {
        pathEl.textContent = target || '电脑磁盘列表';
        listEl.innerHTML = '<p class="hint" style="padding:12px;">正在读取目录…</p>';
        try {
          const data = await apiJson('browse-dirs?path=' + encodeURIComponent(target || ''));
          currentPath = data.path || '';
          parentPath = data.parent || '';
          pathEl.textContent = currentPath || '请选择磁盘';
          selectBtn.disabled = !currentPath;
          if (!data.entries?.length) {
            listEl.innerHTML = '<p class="hint" style="padding:12px;">此目录下没有子文件夹。</p>';
            return;
          }
          listEl.innerHTML = '';
          for (const entry of data.entries) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'mobile-dir-item';
            btn.textContent = '📁 ' + entry.name;
            btn.onclick = () => load(entry.path);
            listEl.appendChild(btn);
          }
        } catch (err) {
          listEl.innerHTML = `<p class="hint" style="padding:12px;">${err.message}</p>`;
        }
      }

      dlg.querySelector('#mdir-close').onclick = () => finish([]);
      dlg.querySelector('#mdir-cancel').onclick = () => finish([]);
      dlg.querySelector('#mdir-up').onclick = () => load(parentPath);
      dlg.querySelector('#mdir-drives').onclick = () => load('');
      selectBtn.onclick = () => finish(currentPath ? [currentPath] : []);
      dlg.addEventListener('cancel', () => finish([]), { once: true });
      dlg.showModal();
      void load(currentPath);
    });
  }

  async function mobileCopyText(text) {
    const str = String(text ?? '');
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(str); return; } catch {}
    }
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.style.cssText = 'position:fixed;opacity:0;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
  }

  const allMethods = [
    'snapshot', 'role-save', 'role-folder', 'role-enabled', 'role-clone', 'avatar-list', 'avatar-upload', 'role-delete', 'role-login',
    'agent-info', 'agent-guide', 'agent-install', 'location-save', 'location-proxy-save', 'location-test',
    'location-setup-ssh-key', 'location-mcp-start', 'location-mcp-stop', 'location-mcp-revoke-directories',
    'location-mcp-revoke-commands', 'location-delete', 'project-save', 'project-move', 'project-delete',
    'project-import-scan', 'project-import-run',
    'chat-add', 'chat-save', 'chat-role-settings', 'chat-flow', 'chat-discussion', 'chat-order', 'chat-default-replies', 'chat-delete',
    'draft', 'attachment-stage', 'attachment-remove', 'attachment-restore', 'read', 'send', 'pause', 'settings',
    'pick', 'copy', 'clipboard-text', 'image', 'open', 'files', 'file-explorer', 'terminals', 'git', 'resources',
    'terminal-open', 'terminal-input', 'terminal-resize', 'terminal-close', 'models',
    'cli-update-preference', 'cli-update-check', 'cli-location-scan', 'cli-update-install', 'account-usage', 'role-usage-stats', 'usage-guide', 'claude-cli',
    'app-update-check', 'app-update-release-page', 'app-update-download', 'app-update-status',
    'app-update-prepare', 'app-update-install', 'app-update-ready',
    'project-select', 'project-order', 'project-search', 'chat-messages', 'chat-search', 'other-chats-search',
    'message-details', 'chat-runs',
    'queue-resume', 'queue-pause', 'queue-remove', 'queue-move', 'queue-now', 'queue-restore',
    'schedule-message', 'schedule-workflow', 'schedule-edit', 'force-stop',
    'agent-terminals', 'agent-terminal-open', 'agent-terminal-input', 'agent-terminal-resize',
    'agent-terminal-close', 'agent-terminal-screen',
    'skill-get', 'skill-save', 'skill-delete', 'skill-cancel', 'skill-models', 'skill-sources-save',
    'skill-enabled', 'message-images', 'message-image-original',
    'quota-action', 'quota-screen', 'quota-resize', 'quota-stop', 'theme-set', 'attachment-thumbnail',
    'gemini-web-open', 'gemini-web-link', 'gemini-web-open-turn', 'gemini-web-clipboard-reply', 'gemini-web-reply',
    'chat-session-reset', 'chat-disband',
    'workflow-create', 'workflow-resume', 'workflow-stop-after-node', 'workflow-teams', 'workflow-plan', 'workflow-plan-cancel',
    'workflow-generated-update', 'workflow-priority-save', 'workflow-template-save',
    'workflow-group-save', 'workflow-group-start', 'workflow-group-stop', 'workflow-group-resume',
    'workflow-group-finish', 'workflow-group-confirm-stop', 'workflow-group-goal-start', 'workflow-group-goal-edit', 'workflow-group-goal-accept', 'workflow-group-records', 'workflow-group-session-reset',
    'chat-branch', 'chat-handoff', 'workbench-restart', 'workbench-quit', 'workbench-support',
    'phone-status', 'phone-start', 'phone-stop', 'phone-pair', 'phone-revoke', 'phone-settings', 'phone-expiry-preferences', 'phone-expiry-dismiss',
  ];

  const api = {};
  for (const name of allMethods) {
    api[name] = (...args) => rpcCall(name, args);
  }

  api.copy = text => mobileCopyText(text);
  api['clipboard-text'] = async () => {
    if (navigator.clipboard && window.isSecureContext) {
      try { return await navigator.clipboard.readText(); } catch {}
    }
    return '';
  };
  api.pick = async (kind, initialPath) => {
    if (kind === 'folder') return browseRemoteFolder(initialPath);
    const files = await pickLocalUpload({ multiple: kind === 'files' });
    if (!files.length) return [];
    const paths = [];
    for (const file of files) {
      const uploaded = await uploadFile(file, 'temp');
      if (uploaded.path) paths.push(uploaded.path);
    }
    return paths;
  };
  api.image = async chatId => {
    const files = await pickLocalUpload({ accept: 'image/*', multiple: false });
    if (!files.length) throw new Error('已取消选择图片。');
    const uploaded = await uploadFile(files[0], 'attachment', chatId);
    return uploaded.result;
  };
  api['avatar-upload'] = async () => {
    const files = await pickLocalUpload({ accept: 'image/png,image/jpeg,image/webp', multiple: false });
    if (!files.length) return null;
    const uploaded = await uploadFile(files[0], 'avatar');
    return uploaded.result;
  };
  function openReplyVideo(item, { chatId, messageId }) {
    const prior = document.querySelector('.mobile-reply-video');
    if (prior?.open) prior.close();
    const modal = document.createElement('dialog');
    modal.className = 'mobile-reply-video';
    modal.setAttribute('aria-label', '视频预览');
    const header = document.createElement('header');
    const name = document.createElement('strong');
    name.textContent = item.name;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.onclick = () => modal.close();
    header.append(name, close);
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    const status = document.createElement('p');
    status.hidden = true;
    status.setAttribute('role', 'status');
    video.addEventListener('error', () => {
      status.hidden = false;
      status.textContent = '视频无法播放。请确认电脑在线，或尝试 H.264 视频编码的 MP4。';
    });
    modal.append(header, video, status);
    modal.addEventListener('close', () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      modal.remove();
    }, { once: true });
    document.body.append(modal);
    const url = new URL('reply-video', apiBase);
    url.search = new URLSearchParams({ chat: chatId, message: messageId, key: item.key });
    video.src = url.href;
    modal.showModal();
  }

  api.open = async (filename, projectId, opts) => {
    if (/^https?:\/\//i.test(String(filename || ''))) {
      window.open(filename, '_blank', 'noopener,noreferrer');
      return;
    }
    const result = await rpcCall('open', [filename, projectId, opts]);
    if (result?.replyVideo) {
      openReplyVideo(result.replyVideo, opts);
      return;
    }
    if (result?.mobileOpenUrl) {
      window.open(result.mobileOpenUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    return result;
  };
  api['workbench-quit'] = async () => {
    if (!window.confirm('确认从手机端退出电脑上的 AI 小队工作台吗？退出后手机连接也会断开。')) return false;
    return rpcCall('workbench-quit', []);
  };
  api['workbench-restart'] = async () => {
    if (!window.confirm('确认从手机端重启电脑上的 AI 小队工作台吗？')) return false;
    return rpcCall('workbench-restart', []);
  };
  api.on = (name, callback) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(callback);
    if (name === 'phone-key-state' && keyState) callback(keyState);
    return () => listeners.get(name)?.delete(callback);
  };
  api.onFiles = () => {};
  api.isMobileWeb = true;

  window.desk = api;

  let landscapeMode = 'off'; // 'off' | 'native' | 'simulated'
  let landscapeButton;
  let landscapeFullscreen = false;

  function syncLandscapeButton() {
    window.dispatchEvent(new Event('ai-team-landscape'));
    if (!landscapeButton) return;
    const active = landscapeMode !== 'off';
    landscapeButton.setAttribute('aria-pressed', String(active));
    landscapeButton.classList.toggle('is-active', active);
    landscapeButton.title = active ? '恢复竖屏视图' : '切换为横屏视图';
  }

  async function enterLandscape() {
    let locked = false;
    try {
      if (screen.orientation?.lock) {
        const root = document.documentElement;
        if (!document.fullscreenElement && root.requestFullscreen) {
          try {
            await root.requestFullscreen({ navigationUI: 'hide' });
            landscapeFullscreen = true;
          } catch {}
        }
        await screen.orientation.lock('landscape');
        locked = true;
      }
    } catch {}

    if (locked) {
      landscapeMode = 'native';
      document.body.classList.remove('mobile-force-landscape');
    } else {
      landscapeMode = 'simulated';
      document.body.classList.add('mobile-force-landscape');
    }
    try { sessionStorage.setItem(LANDSCAPE_KEY, '1'); } catch {}
    syncLandscapeButton();
    window.dispatchEvent(new Event('resize'));
  }

  async function exitLandscape() {
    if (landscapeMode === 'native') {
      try { screen.orientation?.unlock?.(); } catch {}
    }
    landscapeMode = 'off';
    document.body.classList.remove('mobile-force-landscape');
    try { sessionStorage.removeItem(LANDSCAPE_KEY); } catch {}
    try {
      if (landscapeFullscreen && document.fullscreenElement === document.documentElement) {
        await document.exitFullscreen();
      }
    } catch {}
    landscapeFullscreen = false;
    syncLandscapeButton();
    window.dispatchEvent(new Event('resize'));
  }

  function restoreLandscape() {
    try {
      if (sessionStorage.getItem(LANDSCAPE_KEY) === '1') {
        landscapeMode = 'simulated';
        document.body.classList.add('mobile-force-landscape');
        syncLandscapeButton();
      }
    } catch {}
  }

  // The V2 renderer shares the same orientation controller as legacy. This is
  // purely local; it is not an RPC or a permission to control the host.
  if (uiV2) window.aiTeamMobileView = {
    landscape: () => landscapeMode !== 'off',
    toggleLandscape: () => landscapeMode === 'off' ? enterLandscape() : exitLandscape(),
  };

  function dismissMobileSurface() {
    const active = document.activeElement;
    const modal = active?.closest('dialog[open]') || [...document.querySelectorAll('dialog[open]')].at(-1);
    if (modal) {
      // Synthetic Escape does not run the browser's native dialog cancel action.
      if (typeof modal.requestClose === 'function') modal.requestClose();
      else if (modal.dispatchEvent(new Event('cancel', { cancelable: true }))) modal.close();
      return;
    }
    if (document.body.classList.contains('mobile-drawer-open')) {
      document.getElementById('mobile-sidebar-close').click();
      return;
    }
    // A focused terminal must not receive synthetic Esc just because a
    // gesture started outside it. The composer, unlike terminal input,
    // uses this event only to dismiss its local menus.
    const appTarget = !active || active.closest('.xterm, video, audio') ||
      (active.matches('input, textarea, select, [contenteditable]') && !active.matches('.composer textarea'))
      ? document.body : active;
    if (!appTarget.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
    }))) return;
    if (uiV2) {
      const wide = document.querySelector('.tools-wide-toggle[aria-pressed="true"]');
      if (wide) wide.click();
      else document.querySelector('button[aria-label="收起工具面板"]')?.click();
    } else if (document.getElementById('tools-panel')?.hidden === false) {
      document.getElementById('tools-close')?.click();
    }
  }

  function installMobileSwipeEscape() {
    // Suppress browser overscroll navigation where supported. Never intercept
    // browser history or rely on capturing a gesture reserved by the system.
    document.documentElement.style.overscrollBehaviorX = 'none';
    const edge = 24;
    let gesture = null;
    const ignore = 'input, textarea, select, [contenteditable], video, audio, .xterm, .drawer-resize, [role="slider"]';
    document.addEventListener('touchstart', event => {
      gesture = null;
      if (!authenticated || event.touches.length !== 1 || window.visualViewport?.scale > 1) return;
      const touch = event.touches[0];
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (!target || target.closest(ignore)) return;
      // Rotated (CSS) landscape retains the physical viewport coordinates.
      const rotated = landscapeMode === 'simulated' && matchMedia('(orientation: portrait)').matches;
      const start = rotated ? touch.clientY : touch.clientX;
      const cross = rotated ? touch.clientX : touch.clientY;
      if (start < edge || start > (rotated ? innerHeight : innerWidth) - edge ||
          cross < edge || cross > (rotated ? innerWidth : innerHeight) - edge) return;
      for (let el = target; el && el !== document.body; el = el.parentElement) {
        if (el.scrollWidth > el.clientWidth + 2 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) return;
      }
      if (window.getSelection()?.toString().trim()) return;
      gesture = { id: touch.identifier, start, cross, rotated, time: performance.now(), horizontal: false };
    }, { passive: true });
    document.addEventListener('touchmove', event => {
      if (!gesture || event.touches.length !== 1) { gesture = null; return; }
      const touch = event.touches[0];
      if (touch.identifier !== gesture.id) { gesture = null; return; }
      const dx = (gesture.rotated ? touch.clientY : touch.clientX) - gesture.start;
      const dy = (gesture.rotated ? touch.clientX : touch.clientY) - gesture.cross;
      if (!gesture.horizontal && Math.max(Math.abs(dx), Math.abs(dy)) >= 12) {
        if (dx >= 0 || -dx < Math.abs(dy) * 1.6) { gesture = null; return; }
        gesture.horizontal = true;
      }
      if (gesture.horizontal && event.cancelable) event.preventDefault();
    }, { passive: false });
    document.addEventListener('touchend', event => {
      const swipe = gesture;
      gesture = null;
      if (!swipe?.horizontal || event.touches.length || performance.now() - swipe.time > 850) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === swipe.id);
      if (!touch) return;
      const dx = (swipe.rotated ? touch.clientY : touch.clientX) - swipe.start;
      const dy = (swipe.rotated ? touch.clientX : touch.clientY) - swipe.cross;
      if (dx > -65 || -dx < Math.abs(dy) * 1.6) return;
      if (event.cancelable) event.preventDefault();
      dismissMobileSurface();
    }, { passive: false });
    document.addEventListener('touchcancel', () => { gesture = null; }, { passive: true });
  }

  function installLegacySidebar() {
    const compact = matchMedia('(max-width: 960px)');
    const rail = document.querySelector('.rail');
    const sidebar = document.querySelector('.sidebar');
    const main = document.getElementById('main');
    sidebar.id = 'mobile-sidebar';
    const backdrop = document.createElement('div');
    backdrop.id = 'mobile-backdrop';
    document.body.appendChild(backdrop);
    const close = document.createElement('button');
    close.type = 'button';
    close.id = 'mobile-sidebar-close';
    close.className = 'icon-button mobile-only-btn';
    close.setAttribute('aria-label', '收起侧栏');
    close.innerHTML = '<img src="icons/x.svg" alt="">';
    sidebar.prepend(close);

    let open = false;
    let trigger;
    function setOpen(next) {
      if (next === open) return;
      open = next;
      document.body.classList.toggle('mobile-drawer-open', open);
      main.inert = open;
      main.querySelectorAll('.mobile-sidebar-toggle').forEach(button => button.setAttribute('aria-expanded', String(open)));
      if (open) {
        sidebar.scrollTop = 0;
        close.focus({ preventScroll: true });
      } else if (trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    }
    const collapse = () => setOpen(false);
    close.onclick = backdrop.onclick = collapse;
    const resize = () => {
      collapse();
      document.body.classList.toggle('mobile-compact', compact.matches);
    };
    compact.addEventListener('change', resize);
    resize();
    document.addEventListener('keydown', event => {
      if (open && event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        collapse();
      }
    });
    // Re-running showPage for the current tab would discard unsaved edits.
    rail.addEventListener('click', event => {
      const tab = event.target.closest('[data-page]');
      if (!compact.matches || !tab) return;
      if (!tab.classList.contains('active')) return collapse();
      event.stopPropagation();
      trigger = tab;
      setOpen(!open);
    }, true);
    sidebar.addEventListener('click', event => {
      if (event.target.closest('.list-row, #entry-new')) collapse();
    });
    sidebar.addEventListener('change', event => {
      if (event.target.id === 'project-select') collapse();
    });

    const addToggle = header => {
      if (!header || header.querySelector('.mobile-sidebar-toggle')) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'icon-button mobile-only-btn mobile-sidebar-toggle';
      button.setAttribute('aria-label', '打开菜单');
      button.setAttribute('aria-controls', sidebar.id);
      button.setAttribute('aria-expanded', String(open));
      button.textContent = '☰';
      button.onclick = () => {
        trigger = button;
        setOpen(!open);
      };
      header.prepend(button);
    };
    addToggle(main.querySelector('#chat-view .chat-header'));
    const editor = document.getElementById('editor-view');
    const updateEditor = () => addToggle(editor.querySelector('.editor > :is(header, .priority-heading)'));
    new MutationObserver(updateEditor).observe(editor, { childList: true });
    updateEditor();
    return collapse;
  }

  function installMobileUi() {
    installMobileSwipeEscape();
    document.body.classList.add('mobile-web');

    if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && authenticated) connectWs();
    });
    window.addEventListener('pageshow', () => { if (authenticated) connectWs(); });
    window.addEventListener('online', () => { if (authenticated) connectWs(); });
    if (uiV2) { restoreLandscape(); return; }

    const closeSidebar = installLegacySidebar();

    landscapeButton = document.getElementById('phone-connect-open');
    if (landscapeButton) {
      landscapeButton.id = 'mobile-landscape-toggle';
      landscapeButton.setAttribute('aria-label', '横屏视图');
      landscapeButton.onclick = async () => {
        landscapeButton.disabled = true;
        closeSidebar();
        try {
          if (landscapeMode === 'off') await enterLandscape();
          else await exitLandscape();
        } finally {
          landscapeButton.disabled = false;
        }
      };
      syncLandscapeButton();
    }

    const chatHeader = document.querySelector('#chat-view .chat-header');
    if (chatHeader) {
      const toolsBtn = document.createElement('button');
      toolsBtn.type = 'button';
      toolsBtn.className = 'quiet mobile-only-btn';
      toolsBtn.textContent = '工具';
      toolsBtn.title = '打开项目工具';
      toolsBtn.onclick = () => {
        const panel = document.getElementById('tools-panel');
        if (panel && !panel.hidden) {
          document.getElementById('tools-close')?.click();
        } else {
          document.getElementById('tool-files')?.click();
        }
      };
      chatHeader.appendChild(toolsBtn);

      const toolsHeader = document.querySelector('#tools-panel > header');
      if (toolsHeader) {
        const bar = document.createElement('div');
        bar.className = 'mobile-only-btn';
        bar.style.cssText = 'gap:4px;margin-right:4px;flex-wrap:wrap;';
        for (const [id, label] of [
          ['tool-files', '文件'],
          ['tool-git', 'Git'],
          ['tool-activity', '输出'],
          ['tool-terminal', '终端'],
          ['tool-workflow', '流程'],
          ['tool-goal', '目标模式'],
        ]) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'quiet';
          b.style.padding = '4px 7px';
          b.textContent = label;
          if (id === 'tool-goal') {b.id = 'mobile-tool-goal';b.hidden = document.getElementById(id)?.hidden ?? true;}
          b.onclick = () => {
            const tool = document.getElementById(id);
            if (tool && !tool.hidden) tool.click();
          };
          bar.appendChild(b);
        }
        const closeBtn = document.getElementById('tools-close');
        toolsHeader.insertBefore(bar, closeBtn);
      }
    }

    function buildTermKeyBar(sendSeq) {
      const bar = document.createElement('div');
      bar.className = 'mobile-term-keys';
      const keys = [
        ['Esc', '\x1b'],
        ['Tab', '\t'],
        ['Ctrl+C', '\x03'],
        ['Ctrl+D', '\x04'],
        ['↑', '\x1b[A'],
        ['↓', '\x1b[B'],
        ['←', '\x1b[D'],
        ['→', '\x1b[C'],
        ['Enter', '\r'],
      ];
      for (const [label, seq] of keys) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        btn.onclick = () => sendSeq(seq);
        bar.appendChild(btn);
      }
      return bar;
    }

    const termTools = document.getElementById('terminal-tools');
    if (termTools) {
      termTools.appendChild(buildTermKeyBar(seq => {
        const id = document.getElementById('terminal-list')?.value;
        if (id) void api['terminal-input'](id, seq);
      }));
    }

    const actTools = document.getElementById('activity-tools');
    if (actTools) {
      const bar = buildTermKeyBar(seq => {
        const host = document.getElementById('agent-terminal-host');
        if (!host || host.hidden) return;
        void api['agent-terminals']().then(list => {
          const roleId = document.getElementById('activity-role')?.value;
          const active = (list || []).find(t => t.roleId === roleId && t.state !== 'ended');
          if (active) return api['agent-terminal-input'](active.id, seq);
        });
      });
      actTools.appendChild(bar);
    }

    restoreLandscape();
  }

  window.addEventListener('DOMContentLoaded', installMobileUi, { once: true });
  void bootstrapAuth();
})();
