// Desktop "手机连接" management modal (local Electron workbench only).
(() => {
  if (!window.desk || window.desk.isMobileWeb) return;
  const api = window.desk;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  function formatTime(ts) {
    if (!ts) return '未知';
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  let status = null;
  let dialogEl = null;
  let launchBtn = null;
  let countdownTimer = null;

  function updateLaunchButton() {
    if (!launchBtn || !status) return;
    const dot = launchBtn.querySelector('.phone-status-dot');
    const running = Boolean(status.running);
    launchBtn.classList.toggle('is-active', running);
    if (dot) dot.hidden = !running;
    const detail = !running
      ? '手机连接（未开启）'
      : status.connectedCount > 0
        ? `手机连接（已连 ${status.connectedCount} 台设备）`
        : status.remoteEnabled && status.remoteTunnel?.ready
          ? '手机连接（公网已就绪）'
          : '手机连接（局域网已开启）';
    launchBtn.title = detail;
    launchBtn.setAttribute('aria-label', detail);
  }

  function ensureDialog() {
    if (dialogEl) return dialogEl;
    dialogEl = document.createElement('dialog');
    dialogEl.id = 'phone-dialog';
    dialogEl.setAttribute('aria-labelledby', 'phone-dialog-title');
    dialogEl.innerHTML = `
      <header class="dialog-header">
        <h2 id="phone-dialog-title">手机连接（AI 小队）</h2>
        <button type="button" id="phone-dialog-close" class="icon-button" title="关闭" aria-label="关闭">×</button>
      </header>
      <div id="phone-dialog-body"></div>`;
    dialogEl.querySelector('#phone-dialog-close').onclick = () => dialogEl.close();
    dialogEl.addEventListener('close', () => clearInterval(countdownTimer));
    document.body.appendChild(dialogEl);
    return dialogEl;
  }

  function setError(msg) {
    const box = dialogEl?.querySelector('#phone-error');
    if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }

  function renderDialog() {
    if (!dialogEl || !status) return;
    const body = dialogEl.querySelector('#phone-dialog-body');
    const addrs = status.addresses || [];
    const selectedAddr = status.displayAddress || addrs[0]?.address || '127.0.0.1';
    const pair = status.pairing;
    const devices = status.devices || [];
    const remote = status.remoteTunnel || { ready: false, candidates: [] };
    const candidates = remote.candidates || [];

    body.innerHTML = `
      <p id="phone-error" class="message-note" role="alert" hidden></p>

      <section class="phone-section">
        <h3>局域网连接服务</h3>
        <div class="phone-status-row">
          <span class="phone-dot ${status.running ? 'online' : ''}"></span>
          <strong>${status.running ? `运行中 · 端口 ${status.port}` : '未开启'}</strong>
          <span class="hint" style="margin-left:auto;">当前在线连接：${status.connectedCount}</span>
        </div>
        <p class="hint" style="margin-top:6px;">
          手机与电脑连在同一 Wi-Fi 下，用系统相机扫码即可直接访问完整工作台（支持「添加到主屏幕」作为独立 PWA 应用）。
        </p>
        <div class="phone-grid">
          <label>局域网网卡地址
            <select id="phone-addr">
              ${addrs.length
                ? addrs.map(a => `<option value="${esc(a.address)}" ${a.address === selectedAddr ? 'selected' : ''}>${esc(a.address)}（${esc(a.name)}）</option>`).join('')
                : '<option value="127.0.0.1">未检测到局域网 IPv4（127.0.0.1）</option>'}
            </select>
          </label>
          <label>监听端口
            <input id="phone-port" type="number" min="1024" max="65535" value="${esc(status.preferredPort || status.port || 18765)}">
          </label>
        </div>
        <div class="phone-actions">
          ${status.running
            ? `<button type="button" id="phone-pair-btn" class="primary">${pair?.mode === 'lan' ? '刷新局域网二维码' : '生成局域网二维码'}</button>
               <button type="button" id="phone-stop-btn">关闭手机连接</button>`
            : `<button type="button" id="phone-start-btn" class="primary">开启并生成局域网二维码</button>`}
        </div>
      </section>

      ${status.remoteTunnelSupported ? `
      <section class="phone-section">
        <h3>公网远程访问（通过 MCP 域名）</h3>
        <div class="phone-status-row">
          <span class="phone-dot ${status.remoteEnabled && remote.ready ? 'online' : ''}"></span>
          <strong>${
            !status.remoteEnabled
              ? '未开启'
              : remote.ready
                ? `隧道已打通（${esc(remote.activeLocationName)}）`
                : '等待 MCP 隧道连接（请先在「位置」启动同步的 MCP 隧道）'
          }</strong>
        </div>
        <label style="flex-direction:row;align-items:center;gap:8px;margin:10px 0 4px;">
          <input type="checkbox" id="phone-remote-enabled" ${status.remoteEnabled ? 'checked' : ''}>
          <span>允许通过已连接的 MCP 反向隧道在 <code>/app/</code> 暴露手机网页工作台</span>
        </label>
        <div class="phone-grid-remote">
          <label>MCP 网关 HTTPS 域名
            <input id="phone-public-url" type="url" placeholder="https://mcp.example.com" value="${esc(status.publicBaseUrl || '')}">
          </label>
          <label>MCP 隧道位置
            <select id="phone-remote-location">
              <option value="">自动选择已连接隧道</option>
              ${candidates.map(c => `<option value="${esc(c.id)}" ${c.id === status.remoteLocationId ? 'selected' : ''}>${esc(c.name)}（${c.state === 'ready' ? '已连接' : '未连接'}）</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="phone-actions">
          <button type="button" id="phone-pair-public-btn" class="primary">生成公网 HTTPS 配对二维码</button>
          <button type="button" id="phone-remote-save-btn" class="quiet">保存公网配置</button>
        </div>
        <p class="hint" style="margin-top:6px;">
          出门用 4G/5G 也能直接访问，且 HTTPS 下可直接安装为全屏 PWA。VPS 侧需部署最新 <code>server/mcp-oauth-gateway/gateway.cjs</code>。
        </p>
      </section>` : ''}

      ${pair ? `
      <section class="phone-section">
        <h3>${pair.mode === 'public' ? '公网 HTTPS 配对二维码（一次性）' : '局域网配对二维码（一次性）'}</h3>
        <div class="phone-pair-box" style="margin-top:4px;padding-top:0;border-top:0;">
          <img class="phone-qr" src="${esc(pair.qr)}" alt="手机扫码配对二维码">
          <div class="phone-pair-info">
            <strong style="font-size:14px;">手机相机扫码直达</strong>
            <div class="phone-code-text">${esc(pair.url)}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" id="phone-copy-url" class="quiet">复制配对链接</button>
              <button type="button" id="phone-copy-token" class="quiet">仅复制配对码</button>
            </div>
            <span class="hint" id="phone-pair-countdown"></span>
          </div>
        </div>
      </section>` : ''}

      <section class="phone-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <h3 style="margin:0;">已配对设备（${devices.length}）</h3>
          ${devices.length ? '<button type="button" id="phone-revoke-all" class="quiet" style="color:var(--warning);">全部注销</button>' : ''}
        </div>
        ${devices.length ? `
          <div class="phone-device-list">
            ${devices.map(d => `
              <div class="phone-device-row">
                <span class="phone-dot ${d.online ? 'online' : ''}"></span>
                <div class="phone-device-meta">
                  <strong>${esc(d.name)} ${d.online ? '（在线）' : ''}</strong>
                  <small>最近活跃：${esc(formatTime(d.lastSeenAt))}${d.lastIp ? ' · IP ' + esc(d.lastIp) : ''}</small>
                </div>
                <button type="button" class="quiet" data-revoke="${esc(d.id)}" style="color:var(--warning);">撤销</button>
              </div>`).join('')}
          </div>
        ` : '<p class="hint" style="margin-top:8px;">暂无已配对设备。点击上方按钮生成二维码，用手机扫码即可完成配对。</p>'}
      </section>

      <section class="phone-section">
        <h3>安全设置</h3>
        <label style="flex-direction:row;align-items:center;gap:8px;margin:6px 0 4px;">
          <input type="checkbox" id="phone-allow-sensitive" ${status.allowSensitiveRemote ? 'checked' : ''}>
          <span>允许手机端执行「重启 / 退出工作台」</span>
        </label>
        <p class="hint">默认关闭，避免在手机上误触导致电脑端 AI 小队退出。撤销设备授权后会立即断开对应手机连接。</p>
      </section>`;

    // Wire events
    const startBtn = body.querySelector('#phone-start-btn');
    if (startBtn) {
      startBtn.onclick = async () => {
        setError('');
        startBtn.disabled = true;
        try {
          const address = body.querySelector('#phone-addr').value;
          const port = Number(body.querySelector('#phone-port').value);
          await api['phone-start']({ displayAddress: address, port });
          status = await api['phone-pair']({ mode: 'lan', address });
          renderDialog();
          updateLaunchButton();
        } catch (err) {
          setError(err.message);
          startBtn.disabled = false;
        }
      };
    }

    const pairBtn = body.querySelector('#phone-pair-btn');
    if (pairBtn) {
      pairBtn.onclick = async () => {
        setError('');
        try {
          const address = body.querySelector('#phone-addr').value;
          const port = Number(body.querySelector('#phone-port').value);
          if (port !== status.port) {
            await api['phone-start']({ displayAddress: address, port });
          }
          status = await api['phone-pair']({ mode: 'lan', address });
          renderDialog();
          updateLaunchButton();
        } catch (err) {
          setError(err.message);
        }
      };
    }

    const stopBtn = body.querySelector('#phone-stop-btn');
    if (stopBtn) {
      stopBtn.onclick = async () => {
        setError('');
        try {
          status = await api['phone-stop']();
          renderDialog();
          updateLaunchButton();
        } catch (err) {
          setError(err.message);
        }
      };
    }

    const saveRemoteSettings = async (forceEnable = null) => {
      const publicBaseUrl = body.querySelector('#phone-public-url').value.trim();
      const remoteLocationId = body.querySelector('#phone-remote-location').value;
      const remoteEnabled = forceEnable === null
        ? body.querySelector('#phone-remote-enabled').checked
        : forceEnable;
      status = await api['phone-settings']({ publicBaseUrl, remoteLocationId, remoteEnabled });
      return status;
    };

    body.querySelector('#phone-remote-enabled')?.addEventListener('change', async () => {
      setError('');
      try {
        await saveRemoteSettings();
        renderDialog();
        updateLaunchButton();
      } catch (err) {
        setError(err.message);
      }
    });

    body.querySelector('#phone-remote-save-btn')?.addEventListener('click', async e => {
      setError('');
      try {
        await saveRemoteSettings();
        renderDialog();
        updateLaunchButton();
        const btn = dialogEl?.querySelector('#phone-remote-save-btn');
        if (btn) {
          btn.textContent = '已保存';
          setTimeout(() => { if (btn.isConnected) btn.textContent = '保存公网配置'; }, 1500);
        }
      } catch (err) {
        setError(err.message);
      }
    });

    body.querySelector('#phone-pair-public-btn')?.addEventListener('click', async () => {
      setError('');
      try {
        const publicBaseUrl = body.querySelector('#phone-public-url').value.trim();
        const remoteLocationId = body.querySelector('#phone-remote-location').value;
        if (!publicBaseUrl) throw new Error('请先填写你的 MCP 网关 HTTPS 域名（例如 https://mcp.example.com）。');
        await api['phone-settings']({ publicBaseUrl, remoteLocationId, remoteEnabled: true });
        status = await api['phone-pair']({ mode: 'public', baseUrl: publicBaseUrl });
        renderDialog();
        updateLaunchButton();
      } catch (err) {
        setError(err.message);
      }
    });

    body.querySelector('#phone-copy-url')?.addEventListener('click', async e => {
      await api.copy(pair.url);
      e.target.textContent = '已复制链接';
      setTimeout(() => { e.target.textContent = '复制配对链接'; }, 1500);
    });
    body.querySelector('#phone-copy-token')?.addEventListener('click', async e => {
      await api.copy(pair.token);
      e.target.textContent = '已复制配对码';
      setTimeout(() => { e.target.textContent = '仅复制配对码'; }, 1500);
    });

    body.querySelector('#phone-revoke-all')?.addEventListener('click', async () => {
      if (!window.confirm('确认注销所有已配对手机？所有手机都需要重新扫码。')) return;
      status = await api['phone-revoke']('all');
      renderDialog();
      updateLaunchButton();
    });

    body.querySelectorAll('[data-revoke]').forEach(btn => {
      btn.onclick = async () => {
        status = await api['phone-revoke'](btn.dataset.revoke);
        renderDialog();
        updateLaunchButton();
      };
    });

    body.querySelector('#phone-allow-sensitive')?.addEventListener('change', async e => {
      try {
        status = await api['phone-settings']({ allowSensitiveRemote: e.target.checked });
        updateLaunchButton();
      } catch (err) {
        setError(err.message);
      }
    });

    // Pairing expiry countdown
    clearInterval(countdownTimer);
    if (pair) {
      const updateCountdown = () => {
        const el = body.querySelector('#phone-pair-countdown');
        if (!el) return;
        const remainSec = Math.max(0, Math.floor((pair.expiresAt - Date.now()) / 1000));
        if (remainSec <= 0) {
          el.textContent = '配对码已过期，请点击上方按钮重新生成。';
          clearInterval(countdownTimer);
          return;
        }
        const m = Math.floor(remainSec / 60);
        const s = String(remainSec % 60).padStart(2, '0');
        el.textContent = `有效期剩余 ${m}:${s} · 配对成功后自动失效`;
      };
      updateCountdown();
      countdownTimer = setInterval(updateCountdown, 1000);
    }
  }

  async function openPhoneDialog() {
    ensureDialog();
    try {
      status = await api['phone-status']();
      renderDialog();
      updateLaunchButton();
      if (!dialogEl.open) dialogEl.showModal();
    } catch (err) {
      console.error('Failed to open phone connection dialog:', err);
    }
  }

  function init() {
    launchBtn = document.getElementById('phone-connect-open');
    if (launchBtn) {
      launchBtn.onclick = () => void openPhoneDialog();
    }
    api.on('state', snap => {
      if (snap?.phoneBridge && !snap.phoneBridge.remoteClient) {
        status = snap.phoneBridge;
        updateLaunchButton();
        if (dialogEl?.open && document.activeElement?.id !== 'phone-public-url') renderDialog();
      }
    });
    void api['phone-status']().then(s => {
      status = s;
      updateLaunchButton();
    }).catch(() => {});
  }

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
