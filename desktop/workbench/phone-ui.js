// Desktop "手机连接" management modal (local Electron workbench only).
(() => {
  if (!window.desk || window.desk.isMobileWeb) return;
  const api = window.desk;
  const HTTP_SCHEME = 'http' + '://';
  const HTTPS_SCHEME = 'https' + '://';
  const GATEWAY_LOOPBACK = '127.0.0.1:18080';
  const GATEWAY_LOOPBACK_URL = HTTP_SCHEME + GATEWAY_LOOPBACK;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  function formatTime(ts) {
    if (!ts) return '未知';
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function resolveGuideDomain() {
    const raw = (dialogEl?.querySelector('#phone-public-url')?.value || status?.publicBaseUrl || '').trim();
    const fallbackOrigin = `${HTTPS_SCHEME}mcp.example.com`;
    if (!raw) return { host: 'mcp.example.com', origin: fallbackOrigin };
    try {
      const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `${HTTPS_SCHEME}${raw}`);
      if (parsed.hostname) return { host: parsed.hostname, origin: parsed.origin };
    } catch {}
    return { host: 'mcp.example.com', origin: fallbackOrigin };
  }

  let status = null;
  let dialogEl = null;
  let guideDialogEl = null;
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

  function ensureGuideDialog() {
    if (guideDialogEl) return guideDialogEl;
    guideDialogEl = document.createElement('dialog');
    guideDialogEl.id = 'phone-guide-dialog';
    guideDialogEl.setAttribute('aria-labelledby', 'phone-guide-title');
    guideDialogEl.innerHTML = `
      <header class="dialog-header">
        <h2 id="phone-guide-title">公网远程访问自建指引</h2>
        <button type="button" id="phone-guide-close" class="icon-button" title="关闭" aria-label="关闭">×</button>
      </header>
      <div id="phone-guide-body"></div>`;
    guideDialogEl.querySelector('#phone-guide-close').onclick = () => guideDialogEl.close();
    document.body.appendChild(guideDialogEl);
    return guideDialogEl;
  }

  function renderCodeBlock(title, code, id) {
    return `
      <div class="phone-guide-code">
        <div class="phone-guide-code-head">
          <span>${esc(title)}</span>
          <button type="button" class="quiet phone-guide-copy" data-copy-target="${esc(id)}">复制</button>
        </div>
        <pre id="${esc(id)}"><code>${esc(code)}</code></pre>
      </div>`;
  }

  function openGuideDialog() {
    ensureGuideDialog();
    const { host, origin } = resolveGuideDomain();
    const body = guideDialogEl.querySelector('#phone-guide-body');

    const nodeQuickCmd = [
      'mkdir -p ~/mcp-gateway',
      '# 将本仓库的 server/mcp-oauth-gateway/gateway.cjs 上传到 ~/mcp-gateway/gateway.cjs',
      `ISSUER="${origin}" \\`,
      'LISTEN_HOST="127.0.0.1" \\',
      'LISTEN_PORT="18080" \\',
      'PHONE_BRIDGE_ENABLED="1" \\',
      'STATE_FILE="$HOME/mcp-gateway/oauth-state.json" \\',
      'TUNNEL_ENV_FILE="$HOME/.windows-mcp/tunnel.env" \\',
      'node ~/mcp-gateway/gateway.cjs',
    ].join('\n');

    const systemdUnit = [
      '[Unit]',
      'Description=AI Team Remote Gateway',
      'After=network-online.target',
      '',
      '[Service]',
      'Type=simple',
      'User=<你的SSH用户名>',
      'WorkingDirectory=/home/<你的SSH用户名>/mcp-gateway',
      `Environment=ISSUER=${origin}`,
      'Environment=LISTEN_HOST=127.0.0.1',
      'Environment=LISTEN_PORT=18080',
      'Environment=PHONE_BRIDGE_ENABLED=1',
      'Environment=STATE_FILE=/home/<你的SSH用户名>/mcp-gateway/oauth-state.json',
      'Environment=TUNNEL_ENV_FILE=/home/<你的SSH用户名>/.windows-mcp/tunnel.env',
      '# 如同时使用远程 MCP OAuth 接入外部 AI，再补充 AUTH_PASSWORD_HASH=<密码的SHA256>',
      'ExecStart=/usr/bin/node /home/<你的SSH用户名>/mcp-gateway/gateway.cjs',
      'Restart=always',
      'RestartSec=3',
      '',
      '[Install]',
      'WantedBy=multi-user.target',
    ].join('\n');

    const caddyConfig = [
      `${host} {`,
      `    reverse_proxy ${GATEWAY_LOOPBACK}`,
      '}',
    ].join('\n');

    const nginxConfig = [
      'server {',
      '    listen 443 ssl http2;',
      `    server_name ${host};`,
      '    ssl_certificate     /path/to/fullchain.pem;',
      '    ssl_certificate_key /path/to/privkey.pem;',
      '',
      '    location / {',
      `        proxy_pass ${GATEWAY_LOOPBACK_URL};`,
      '        proxy_http_version 1.1;',
      '        proxy_set_header Upgrade $http_upgrade;',
      '        proxy_set_header Connection "upgrade";',
      '        proxy_set_header Host $host;',
      '        proxy_set_header X-Real-IP $remote_addr;',
      '        proxy_set_header X-Forwarded-Proto $scheme;',
      '        proxy_read_timeout 3600s;',
      '    }',
      '}',
    ].join('\n');

    body.innerHTML = `
      <section class="phone-section phone-guide-intro">
        <h3>整体原理</h3>
        <p class="hint">
          本机 AI 小队通过 SSH 反向隧道将本地手机桥接端口同步到服务器上的 <code>~/.windows-mcp/tunnel.env</code>；
          服务器运行 <code>gateway.cjs</code>（仅监听 <code>${esc(GATEWAY_LOOPBACK)}</code>），再由 HTTPS 反向代理把
          <code>/app/</code> 与 WebSocket 暴露给手机浏览器访问。不绑定任何特定云厂商或域名商，按你顺手的组件自由替换即可。
        </p>
      </section>

      <section class="phone-section phone-guide-step">
        <h3>准备工作（通用条件）</h3>
        <ul class="phone-guide-list">
          <li><strong>一台可连外网的 Linux 服务器</strong>：任意支持 SSH 登录并可公网访问的 Linux 环境均可（云主机、轻量应用服务器、自有公网主机或具备内网穿透出口的主机皆可）。</li>
          <li><strong>一个域名或子域名</strong>（示例：<code>${esc(host)}</code>）：在任意 DNS 服务商后台添加一条 <strong>A 记录</strong>指向服务器公网 IPv4（如用 IPv6 则加 AAAA；如使用 CDN / 隧道平台则按对应方式配置 CNAME），不限定供应商。</li>
          <li><strong>服务器运行环境</strong>：安装 <strong>Node.js 20+</strong>（推荐 22）即可直接运行；也可改用 Docker 容器运行。</li>
        </ul>
        <p class="hint phone-guide-alt">
          <strong>免服务器 / 免域名替代方案：</strong>如果不需要公网 HTTPS 域名，也可以用 <strong>Tailscale / ZeroTier</strong> 等异地组网工具把手机和电脑放进同一虚拟局域网，然后直接用「局域网连接服务」配对访问。
        </p>
      </section>

      <section class="phone-section phone-guide-step">
        <h3>步骤 1：在服务器启动网关（通用示例：Node.js）</h3>
        <p class="hint">
          建议使用与 AI 小队「位置」中<strong>相同的 SSH 用户</strong>运行网关，这样可以直接读取 <code>~/.windows-mcp/tunnel.env</code>（权限 600）而无需额外改权限。
        </p>
        ${renderCodeBlock('快速启动测试（命令行）', nodeQuickCmd, 'pg-code-node')}
        <details class="phone-guide-details">
          <summary>常驻后台示例（systemd 服务配置）</summary>
          <p class="hint" style="margin:6px 0;">
            保存为 <code>/etc/systemd/system/ai-team-gateway.service</code>，替换 <code>&lt;你的SSH用户名&gt;</code> 后执行
            <code>sudo systemctl enable --now ai-team-gateway</code>：
          </p>
          ${renderCodeBlock('/etc/systemd/system/ai-team-gateway.service', systemdUnit, 'pg-code-systemd')}
        </details>
        <p class="hint phone-guide-alt">
          <strong>可替代方案：</strong>可用 <code>pm2</code> / <code>supervisor</code> 托管，也可用仓库 <code>server/mcp-oauth-gateway/Dockerfile</code> 构建 Docker 容器运行（需使用 <code>--network host</code> 并挂载目录 <code>~/.windows-mcp:/run/windows-mcp:ro</code>，注意挂载目录而非单个文件，确保隧道更新时不丢失句柄）。
        </p>
      </section>

      <section class="phone-section phone-guide-step">
        <h3>步骤 2：配置 HTTPS 与 WebSocket 反向代理（最简示例：Caddy）</h3>
        <p class="hint">
          反代只需将你的域名转发到 <code>${esc(GATEWAY_LOOPBACK)}</code>，并提供 HTTPS 与 WebSocket 支持。以 <strong>Caddy</strong> 为例（自动申请并续期 HTTPS 证书、原生支持 WebSocket，服务器需放行 80 / 443 端口）：
        </p>
        ${renderCodeBlock('Caddyfile 示例', caddyConfig, 'pg-code-caddy')}
        <details class="phone-guide-details">
          <summary>Nginx 替代配置示例</summary>
          <p class="hint" style="margin:6px 0;">
            若使用 Nginx，证书可用 Certbot / acme.sh 签发或上传已有证书，重点保留 <code>Upgrade</code> 与 <code>Connection</code> 头以支持实时消息推送：
          </p>
          ${renderCodeBlock('Nginx site 配置示例', nginxConfig, 'pg-code-nginx')}
        </details>
        <p class="hint phone-guide-alt">
          <strong>可替代方案：</strong>Traefik、宝塔 / 1Panel 面板自带的网站反向代理（记得开启 WebSocket），或 Cloudflare Tunnel（免开放 80/443 端口，直接将域名路由到 <code>${esc(GATEWAY_LOOPBACK_URL)}</code>）。
        </p>
      </section>

      <section class="phone-section phone-guide-step">
        <h3>步骤 3：在 AI 小队中连接隧道并扫码配对</h3>
        <ol class="phone-guide-list">
          <li>在 AI 小队左侧打开 <strong>「位置」</strong>，添加该 Linux 服务器的 SSH 连接，勾选 <strong>「同步远端配置（tunnel.env）」</strong> 并启动隧道。</li>
          <li>回到 <strong>「手机连接 → 公网远程访问」</strong>，勾选通过反向隧道在 <code>/app/</code> 暴露手机工作台，填入域名 <code>${esc(origin)}</code>，选择对应位置（或自动选择）。</li>
          <li>点击 <strong>「生成公网 HTTPS 配对二维码」</strong>，用手机相机扫码即可直达并安装为全屏 PWA。</li>
        </ol>
      </section>

      <section class="phone-section phone-guide-step">
        <h3>步骤 4：自检与常见排查</h3>
        <p class="hint">
          在浏览器访问 <code>${esc(origin)}/healthz</code>，返回 JSON 中同时出现 <code>"ok": true</code> 和
          <code>"phoneBridgeConfigured": true</code> 即表示链路已全部打通。
        </p>
        <ul class="phone-guide-list" style="margin-top:8px;">
          <li><strong><code>phoneBridgeConfigured</code> 为 <code>false</code>：</strong>确认本机「局域网连接服务」与「公网远程访问」均已开启，「位置」中的隧道已连接且勾选了配置同步，并核对网关的 <code>TUNNEL_ENV_FILE</code> 路径与 SSH 用户一致。</li>
          <li><strong>打开域名报 502 / 503：</strong>检查服务器网关进程是否在运行、反代目标是否为 <code>${esc(GATEWAY_LOOPBACK)}</code>，以及服务器安全组/防火墙是否放行了 80/443。</li>
          <li><strong>页面能打开但消息不实时刷新：</strong>检查反向代理是否放行了 WebSocket（<code>Upgrade</code> / <code>Connection</code> 头）且未设置过短的读取超时。</li>
        </ul>
      </section>

      <div class="dialog-actions" style="margin-top:12px;">
        <button type="button" id="phone-guide-done" class="primary">我知道了</button>
      </div>`;

    body.querySelector('#phone-guide-done').onclick = () => guideDialogEl.close();
    body.querySelectorAll('.phone-guide-copy').forEach(btn => {
      btn.addEventListener('click', async () => {
        const target = body.querySelector(`#${btn.dataset.copyTarget}`);
        if (!target) return;
        await api.copy(target.textContent || '');
        btn.textContent = '已复制';
        setTimeout(() => { if (btn.isConnected) btn.textContent = '复制'; }, 1500);
      });
    });

    if (!guideDialogEl.open) guideDialogEl.showModal();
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
        <div class="phone-section-head">
          <h3>公网远程访问（自建网关）</h3>
          <button type="button" id="phone-guide-btn" class="quiet phone-guide-trigger">查看自建指引</button>
        </div>
        <div class="phone-status-row">
          <span class="phone-dot ${status.remoteEnabled && remote.ready ? 'online' : ''}"></span>
          <strong>${
            !status.remoteEnabled
              ? '未开启'
              : remote.ready
                ? `隧道已打通（${esc(remote.activeLocationName)}）`
                : '等待反向隧道连接（请先在「位置」启动已同步配置的隧道）'
          }</strong>
        </div>
        <label style="flex-direction:row;align-items:center;gap:8px;margin:10px 0 4px;">
          <input type="checkbox" id="phone-remote-enabled" ${status.remoteEnabled ? 'checked' : ''}>
          <span>允许通过已连接的反向隧道在 <code>/app/</code> 暴露手机网页工作台</span>
        </label>
        <div class="phone-grid-remote">
          <label>公网网关 HTTPS 域名
            <input id="phone-public-url" type="url" placeholder="${HTTPS_SCHEME}mcp.example.com" value="${esc(status.publicBaseUrl || '')}">
          </label>
          <label>隧道位置（Linux SSH）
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
          出门用 4G/5G 也能直接访问，且 HTTPS 下可直接安装为全屏 PWA。需在可连外网的 Linux 服务器上部署最新 <code>server/mcp-oauth-gateway/gateway.cjs</code>，详细步骤与替代方案可点右上角「查看自建指引」。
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
    body.querySelector('#phone-guide-btn')?.addEventListener('click', openGuideDialog);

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
        if (!publicBaseUrl) throw new Error(`请先填写你的公网网关 HTTPS 域名（例如 ${HTTPS_SCHEME}mcp.example.com）。`);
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
