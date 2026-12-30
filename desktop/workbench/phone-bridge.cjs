const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { networkInterfaces } = require('node:os');
const { upgradeWebSocket } = require('./ws-lite.cjs');
const { qrDataUrl } = require('./qr-svg.cjs');

const HTTP_SCHEME = 'http' + '://';
const HTTPS_SCHEME = 'https' + '://';
const LOOPBACK_BASE = HTTP_SCHEME + '127.0.0.1';

const DEFAULT_PORT = 18765;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DEVICE_DAYS = 30;
const DEFAULT_EXPIRY_REMINDER_DAYS = 7;
const MAX_DEVICES = 30;
const KEY_PREFIX = 'ait_';
const LAN_CACHE_TTL_MS = 15 * 1000;
const MAX_RPC_BODY = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const COOKIE_NAME = 'ai_team_device';
const COOKIE_MAX_AGE_SECONDS = 400 * DAY_MS / 1000;
const INVALID_DEVICE_MESSAGE = '连接授权无效、已过期或被撤销，请输入密钥或重新扫码。';

const BLOCKED_REMOTE_METHODS = new Set([
  'memory',
  'phone-status', 'phone-start', 'phone-stop', 'phone-pair', 'phone-revoke', 'phone-settings',
  'phone-key-create', 'phone-key-renew',
  'app-update-download', 'app-update-prepare', 'app-update-install', 'app-update-ready',
  'location-mcp-revoke-directories', 'location-mcp-revoke-commands', 'voice-dictation', 'ui-switch',
]);
const SENSITIVE_REMOTE_METHODS = new Set(['workbench-quit', 'workbench-restart']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const ALLOWED_STATIC_EXTS = new Set(['.js', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff2', '.webmanifest']);

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function timingSafeHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function expiryAfter(start, days) {
  const expiry = start + days * DAY_MS;
  if (!Number.isSafeInteger(days) || days < 1 || !Number.isSafeInteger(expiry) || expiry > 8.64e15) {
    throw new Error('有效期须填写可用的整天数，至少为 1 天。');
  }
  return expiry;
}

function isPrivateIpv4(address) {
  return /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address || '');
}

function normalizePublicDomain(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `${HTTPS_SCHEME}${trimmed}`;
  let parsed;
  try { parsed = new URL(withScheme); }
  catch { throw new Error('请输入有效的公网域名（例如 mcp.example.com）。'); }
  if (!['https:', 'http:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('公网域名仅支持 HTTPS 或 HTTP 地址。');
  }
  return parsed.origin;
}

function lanAddresses() {
  const list = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const item of entries || []) {
      if (item.family === 'IPv4' && !item.internal && isPrivateIpv4(item.address)) {
        list.push({ name, address: item.address });
      }
    }
  }
  return list;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch {}
    }
  }
  return out;
}

function readBodyBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > limit) {
        req.destroy();
        reject(Object.assign(new Error('请求内容超过大小限制。'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks, total)));
    req.on('error', reject);
  });
}

function jsonRes(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function deviceCookie(req, token) {
  const path = req.headers['x-forwarded-prefix'] === '/app' ? '/app' : '/';
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=${path}; Max-Age=${token ? COOKIE_MAX_AGE_SECONDS : 0}${secure ? '; Secure' : ''}`;
}

function decodeRpcArgs(rawArgs, undefinedIndexes) {
  const args = Array.isArray(rawArgs) ? rawArgs.slice() : [];
  if (Array.isArray(undefinedIndexes)) {
    for (const idx of undefinedIndexes) {
      if (Number.isInteger(idx) && idx >= 0 && idx < args.length) args[idx] = undefined;
    }
  }
  return args;
}

function safeFileName(raw) {
  const base = path.basename(String(raw || 'upload.bin')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return (base || 'upload.bin').slice(0, 120);
}

function inferDeviceName(userAgent = '') {
  const ua = String(userAgent);
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) {
    const m = /Android[^;]*;\s*([^;)]+)/i.exec(ua);
    return m ? m[1].trim().slice(0, 40) : 'Android 手机';
  }
  if (/Macintosh/i.test(ua)) return 'Mac 浏览器';
  if (/Windows/i.test(ua)) return 'Windows 浏览器';
  return '移动设备';
}

function atomicWriteJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

class VirtualSender extends EventEmitter {
  constructor(client, allowsAccess) {
    super();
    this.client = client;
    this.allowsAccess = allowsAccess;
  }
  isDestroyed() {
    return this.client.conn.closed || !this.allowsAccess();
  }
  send(channel, value) {
    if (!this.isDestroyed()) {
      this.client.conn.sendJson({ type: 'event', channel, value });
    }
  }
}

class PhoneBridge {
  constructor({
    data, desktopDir, handlers, snapshot, avatars, attachments, emit, store, mcpTunnels,
    listLanAddresses = lanAddresses, lanCacheTtlMs = LAN_CACHE_TTL_MS, useV2 = false,
  }) {
    Object.assign(this, {
      data, desktopDir, handlers, snapshot, avatars, attachments, emit, store, mcpTunnels,
      listLanAddresses, lanCacheTtlMs, useV2,
    });
    this.workbenchDir = path.join(desktopDir, 'workbench');
    this.uploadsDir = path.join(data, 'mobile-uploads');
    this.configFile = path.join(data, 'phone-bridge.json');
    this.config = this._loadConfig();
    this.server = null;
    this.listeningPort = null;
    this.listeningHost = null;
    this.clients = new Map();
    this.pairing = null;
    this.failedPairs = new Map();
    this._saveTimer = null;
    this._stateTimer = null;
    this._pendingState = false;
    this._lanCache = null;
    this._deviceTimer = null;
    if (this.config.devices.some(d => !Number.isFinite(d.expiresAt))) {
      const now = Date.now();
      this.config.devices = this.config.devices.map(d => Number.isFinite(d.expiresAt) ? d : {
        ...d, validFrom: now, expiresAt: expiryAfter(now, DEFAULT_DEVICE_DAYS),
      });
      this._saveConfig();
    }
    this._scheduleDeviceTimer();
  }

  _loadConfig() {
    const defaults = {
      enabled: false,
      port: DEFAULT_PORT,
      displayAddress: '',
      allowSensitiveRemote: false,
      remoteEnabled: false,
      publicBaseUrl: '',
      remoteLocationId: '',
      devices: [],
      expiryReminderEnabled: true,
      expiryReminderDays: DEFAULT_EXPIRY_REMINDER_DAYS,
    };
    if (!fs.existsSync(this.configFile)) return defaults;
    try {
      const raw = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
      const port = Number(raw.port);
      const rawDomain = typeof raw.publicBaseUrl === 'string' ? raw.publicBaseUrl : raw.publicDomain;
      let publicBaseUrl = '';
      if (typeof rawDomain === 'string' && rawDomain.trim()) {
        try { publicBaseUrl = normalizePublicDomain(rawDomain); }
        catch { publicBaseUrl = ''; }
      }
      return {
        enabled: raw.enabled === true,
        port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_PORT,
        displayAddress: typeof raw.displayAddress === 'string' ? raw.displayAddress : '',
        allowSensitiveRemote: raw.allowSensitiveRemote === true,
        remoteEnabled: raw.remoteEnabled === true || raw.publicEnabled === true,
        publicBaseUrl,
        remoteLocationId: typeof (raw.remoteLocationId ?? raw.publicLocationId) === 'string'
          ? (raw.remoteLocationId ?? raw.publicLocationId) : '',
        devices: Array.isArray(raw.devices) ? raw.devices.filter(d => d && d.id && d.tokenHash) : [],
        expiryReminderEnabled: raw.expiryReminderEnabled !== false,
        expiryReminderDays: Number.isSafeInteger(raw.expiryReminderDays) && raw.expiryReminderDays > 0
          ? raw.expiryReminderDays : DEFAULT_EXPIRY_REMINDER_DAYS,
      };
    } catch {
      return defaults;
    }
  }

  _saveConfig() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    try { atomicWriteJson(this.configFile, this.config); }
    catch (error) { console.error('Failed to save phone bridge config:', error); }
  }

  _scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => this._saveConfig(), 2000);
    this._saveTimer.unref();
  }

  _commitDeviceSettings(patch) {
    const next = { ...this.config, ...patch };
    try { atomicWriteJson(this.configFile, next); }
    catch { throw new Error('无法保存手机连接授权，请检查本机数据目录是否可写。'); }
    this.config = next;
    this._refreshDeviceAccess();
  }

  expiryPreferences() {
    return { enabled: this.config.expiryReminderEnabled, days: this.config.expiryReminderDays };
  }

  updateExpiryPreferences({ enabled, days } = {}) {
    if (typeof enabled !== 'boolean' || !Number.isSafeInteger(days) || days < 1) {
      throw new Error('请输入至少 1 天的提醒提前时间。');
    }
    this._commitDeviceSettings({ expiryReminderEnabled: enabled, expiryReminderDays: days });
    return this.expiryPreferences();
  }

  dismissExpiryReminders(reminders, deviceId) {
    if (!Array.isArray(reminders)) throw new Error('手机连接到期提醒无效。');
    const expiries = new Map(reminders.map(reminder => [reminder?.id, reminder?.expiresAt]));
    const now = Date.now();
    let changed = false;
    const devices = this.config.devices.map(device => {
      if ((deviceId && device.id !== deviceId) || expiries.get(device.id) !== device.expiresAt) return device;
      const { expiring, reminderDismissed } = this._deviceExpiry(device, now);
      if (!expiring || reminderDismissed) return device;
      changed = true;
      return { ...device, dismissedReminderExpiresAt: device.expiresAt };
    });
    if (changed) this._commitDeviceSettings({ devices });
  }

  _reminderAt(device) {
    if (!this.config.expiryReminderEnabled) return Infinity;
    return Math.max(device.validFrom, device.expiresAt - this.config.expiryReminderDays * DAY_MS);
  }

  _deviceExpiry(device, now = Date.now()) {
    return {
      id: device.id,
      expiresAt: device.expiresAt,
      expiring: this._reminderAt(device) <= now && now < device.expiresAt,
      reminderDismissed: device.dismissedReminderExpiresAt === device.expiresAt,
    };
  }

  _scheduleDeviceTimer() {
    clearTimeout(this._deviceTimer);
    const now = Date.now();
    let next = Infinity;
    for (const device of this.config.devices) {
      if (device.expiresAt <= now) continue;
      next = Math.min(next, device.expiresAt);
      const reminderAt = this._reminderAt(device);
      if (reminderAt > now) next = Math.min(next, reminderAt);
    }
    if (!Number.isFinite(next)) return;
    this._deviceTimer = setTimeout(() => this._refreshDeviceAccess(), Math.min(next - now, 2 ** 31 - 1));
    this._deviceTimer.unref();
  }

  _refreshDeviceAccess() {
    const now = Date.now();
    for (const [id, client] of this.clients) {
      const device = this.config.devices.find(d => d.id === client.deviceId);
      if (!device || device.expiresAt <= now) {
        this.clients.delete(id);
        client.conn.close(device ? 4002 : 4001, device ? 'Expired' : 'Revoked');
      } else {
        client.conn.sendJson({ type: 'event', channel: 'desk:phone-key-state', value: this._deviceExpiry(device, now) });
      }
    }
    this._scheduleDeviceTimer();
    this.emit?.();
  }

  async _syncPublicTunnel() {
    if (!this.mcpTunnels?.syncPhoneBridge) return;
    const enabled = Boolean(this.server && this.listeningPort && this.config.remoteEnabled);
    await this.mcpTunnels.syncPhoneBridge({
      enabled,
      localPort: this.listeningPort || 0,
      locationId: this.config.remoteLocationId || '',
    });
  }

  _activeDevicesById() {
    const map = new Map();
    for (const client of this.clients.values()) {
      map.set(client.deviceId, (map.get(client.deviceId) || 0) + 1);
    }
    return map;
  }

  _getLanAddresses(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && this._lanCache && (now - this._lanCache.at) < this.lanCacheTtlMs) {
      return this._lanCache.list.map(item => ({ ...item }));
    }
    const list = this.listLanAddresses();
    this._lanCache = { at: now, list: list.map(item => ({ ...item })) };
    return list;
  }

  _resolveDisplayAddress(preferred, addresses = null) {
    const list = addresses || this._getLanAddresses(false);
    if (preferred && list.some(item => item.address === preferred)) return preferred;
    if (this.config.displayAddress && list.some(item => item.address === this.config.displayAddress)) {
      return this.config.displayAddress;
    }
    return list[0]?.address || '127.0.0.1';
  }

  status({ refreshAddresses = false } = {}) {
    const running = Boolean(this.server && this.listeningPort);
    const activeMap = this._activeDevicesById();
    const addresses = this._getLanAddresses(refreshAddresses);
    const displayAddress = this._resolveDisplayAddress('', addresses);
    const validPairing = this.pairing && this.pairing.expiresAt > Date.now() ? {
      token: this.pairing.token,
      url: this.pairing.url,
      qr: this.pairing.qr,
      expiresAt: this.pairing.expiresAt,
      address: this.pairing.address,
      mode: this.pairing.mode || 'lan',
    } : null;
    if (!validPairing) this.pairing = null;

    const publicBaseUrl = this.config.publicBaseUrl || '';
    const remoteTunnel = this.mcpTunnels?.phoneTunnelStatus
      ? this.mcpTunnels.phoneTunnelStatus(this.config.remoteLocationId)
      : { ready: false, activeLocationId: '', activeLocationName: '', candidates: [] };

    return {
      running,
      enabled: this.config.enabled,
      port: this.listeningPort || this.config.port,
      preferredPort: this.config.port,
      displayAddress,
      lanUrl: running ? `${HTTP_SCHEME}${displayAddress}:${this.listeningPort}/workbench/` : '',
      addresses,
      allowSensitiveRemote: this.config.allowSensitiveRemote,
      remoteEnabled: this.config.remoteEnabled,
      remoteTunnelSupported: Boolean(this.mcpTunnels),
      publicBaseUrl,
      remoteLocationId: this.config.remoteLocationId,
      publicUrl: publicBaseUrl ? `${publicBaseUrl}/app/workbench/` : '',
      remoteTunnel,
      connectedCount: this.clients.size,
      pairing: validPairing,
      defaultDeviceDays: DEFAULT_DEVICE_DAYS,
      expiryPreferences: this.expiryPreferences(),
      devices: this.config.devices.map(d => ({
        name: d.name,
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
        lastIp: d.lastIp || '',
        online: activeMap.has(d.id),
        connections: activeMap.get(d.id) || 0,
        ...this._deviceExpiry(d),
      })),
    };
  }

  async startupAutoStart() {
    if (this.config.enabled) {
      try { await this.start({ persist: false }); }
      catch (error) { console.warn('Phone bridge auto-start failed:', error.message); }
    }
  }

  async start(options = {}) {
    if (options.port !== undefined && options.port !== 0) {
      const p = Number(options.port);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) {
        throw new Error('端口号须在 1024 到 65535 之间。');
      }
      this.config.port = p;
    }
    if (typeof options.displayAddress === 'string' && options.displayAddress.trim()) {
      this.config.displayAddress = options.displayAddress.trim();
    }
    if (this.server && this.listeningPort) {
      if (options.port && options.port !== this.listeningPort) {
        await this.stop({ persist: false });
      } else {
        if (options.persist !== false) {
          this.config.enabled = true;
          this._saveConfig();
        }
        await this._syncPublicTunnel();
        this.emit?.();
        return this.status({ refreshAddresses: true });
      }
    }

    const bindHost = options.bindHost || '0.0.0.0';
    const server = http.createServer((req, res) => {
      void this._handleHttp(req, res).catch(err => {
        if (!res.headersSent) jsonRes(res, err?.statusCode || 500, { error: err?.message || 'Internal error' });
      });
    });
    server.on('upgrade', (req, socket, head) => this._handleUpgrade(req, socket, head));

    const tryListen = port => new Promise((resolve, reject) => {
      const onError = err => { server.removeListener('listening', onListening); reject(err); };
      const onListening = () => { server.removeListener('error', onError); resolve(server.address().port); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, bindHost);
    });

    let boundPort = null;
    const basePort = options.port === 0 ? 0 : this.config.port;
    if (basePort === 0) {
      boundPort = await tryListen(0);
    } else {
      let lastErr;
      for (let offset = 0; offset < 12; offset++) {
        const candidate = basePort + offset <= 65535 ? basePort + offset : 0;
        try {
          boundPort = await tryListen(candidate);
          break;
        } catch (err) {
          lastErr = err;
          if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
        }
      }
      if (boundPort === null) {
        try { boundPort = await tryListen(0); }
        catch { throw lastErr || new Error('无法监听手机连接端口。'); }
      }
    }

    this.server = server;
    this.listeningPort = boundPort;
    this.listeningHost = bindHost;
    if (options.persist !== false) {
      this.config.enabled = true;
      this._saveConfig();
    }
    await this._syncPublicTunnel();
    this.emit?.();
    return this.status({ refreshAddresses: true });
  }

  async stop({ persist = true } = {}) {
    this.pairing = null;
    for (const client of this.clients.values()) {
      try { client.conn.close(1001, 'Bridge stopped'); } catch {}
    }
    this.clients.clear();
    const server = this.server;
    this.server = null;
    this.listeningPort = null;
    this.listeningHost = null;
    if (server) {
      await new Promise(resolve => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    }
    if (persist) {
      this.config.enabled = false;
      this._saveConfig();
    }
    await this._syncPublicTunnel();
    this.emit?.();
    return this.status();
  }

  async close() {
    clearTimeout(this._deviceTimer);
    clearTimeout(this._stateTimer);
    clearTimeout(this._saveTimer);
    await this.stop({ persist: false });
  }

  async createPairing(options = {}) {
    const mode = options.mode === 'public' ? 'public' : 'lan';
    if (mode === 'public' && !this.mcpTunnels) throw new Error('公网配对需要本机 Windows-MCP 反向隧道。请使用局域网配对。');
    if (!this.server || !this.listeningPort) {
      await this.start({ displayAddress: options.address });
    }
    const addresses = this._getLanAddresses(mode !== 'public');
    const address = this._resolveDisplayAddress(options.address, addresses);
    if (options.address) {
      this.config.displayAddress = address;
      this._saveConfig();
    }
    const token = crypto.randomBytes(16).toString('hex');
    let base;
    if (mode === 'public') {
      const rawUrl = options.baseUrl || options.publicDomain || this.config.publicBaseUrl;
      const origin = normalizePublicDomain(rawUrl);
      if (!origin) throw new Error('请先填写你的 MCP 网关 HTTPS 域名。');
      if (origin !== this.config.publicBaseUrl || !this.config.remoteEnabled) {
        this.config.publicBaseUrl = origin;
        this.config.remoteEnabled = true;
        this._saveConfig();
        await this._syncPublicTunnel();
      }
      base = `${origin}/app/workbench/`;
    } else if (options.baseUrl) {
      base = String(options.baseUrl).replace(/\/+$/, '') + '/workbench/';
    } else {
      base = `${HTTP_SCHEME}${address}:${this.listeningPort}/workbench/`;
    }
    const url = `${base}#pair=${token}`;
    const qr = qrDataUrl(url);
    this.pairing = {
      token,
      address: mode === 'public' ? base : address,
      url,
      qr,
      mode,
      expiresAt: Date.now() + PAIRING_TTL_MS,
    };
    this.emit?.();
    return this.status();
  }

  revokeDevice(deviceId) {
    const devices = deviceId === 'all' ? [] : this.config.devices.filter(d => d.id !== deviceId);
    this._commitDeviceSettings({ devices });
    return this.status();
  }

  _addDevice(token, name, days, now = Date.now()) {
    if (this.config.devices.length >= MAX_DEVICES) throw new Error('连接授权已达上限，请先撤销不再使用的授权。');
    const device = {
      id: crypto.randomUUID(), name,
      tokenHash: sha256Hex(token), createdAt: now, validFrom: now,
      expiresAt: expiryAfter(now, days), lastSeenAt: 0,
    };
    this._commitDeviceSettings({ devices: [device, ...this.config.devices] });
    return device;
  }

  createDeviceKey({ name, days = DEFAULT_DEVICE_DAYS } = {}) {
    name = typeof name === 'string' ? name.trim().slice(0, 60) : '';
    if (!name) throw new Error('请输入设备或密钥名称。');
    const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
    const { id, expiresAt } = this._addDevice(key, name, days);
    return { id, key, expiresAt };
  }

  renewDeviceKey(id, days = DEFAULT_DEVICE_DAYS) {
    const device = this.config.devices.find(d => d.id === id);
    if (!device) throw new Error('找不到要续期的连接授权。');
    const now = Date.now();
    const renewed = {
      ...device,
      validFrom: device.expiresAt > now ? device.validFrom : now,
      expiresAt: expiryAfter(Math.max(device.expiresAt, now), days),
    };
    this._commitDeviceSettings({ devices: this.config.devices.map(d => d === device ? renewed : d) });
    return this.status();
  }

  async updateSettings(patch = {}) {
    let tunnelChanged = false;
    if (typeof patch.allowSensitiveRemote === 'boolean') {
      this.config.allowSensitiveRemote = patch.allowSensitiveRemote;
    }
    if (typeof patch.displayAddress === 'string') {
      this.config.displayAddress = patch.displayAddress.trim();
    }
    const nextRemoteEnabled = patch.remoteEnabled ?? patch.publicEnabled;
    if (typeof nextRemoteEnabled === 'boolean') {
      if (this.config.remoteEnabled !== nextRemoteEnabled) tunnelChanged = true;
      this.config.remoteEnabled = nextRemoteEnabled;
    }
    const nextDomain = patch.publicBaseUrl ?? patch.publicDomain;
    if (typeof nextDomain === 'string') {
      this.config.publicBaseUrl = normalizePublicDomain(nextDomain);
    }
    const nextLoc = patch.remoteLocationId ?? patch.publicLocationId;
    if (typeof nextLoc === 'string') {
      const trimmedLoc = nextLoc.trim();
      if (this.config.remoteLocationId !== trimmedLoc) tunnelChanged = true;
      this.config.remoteLocationId = trimmedLoc;
    }
    if (patch.port !== undefined) {
      const p = Number(patch.port);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('端口号须在 1024 到 65535 之间。');
      this.config.port = p;
    }
    this._saveConfig();
    if (tunnelChanged) await this._syncPublicTunnel();
    this.emit?.();
    return this.status();
  }

  broadcast(channel, value) {
    if (!this.clients.size) return;
    if (channel === 'desk:state') {
      this._pendingState = true;
      if (this._stateTimer) return;
      this._stateTimer = setTimeout(() => {
        this._stateTimer = null;
        if (!this._pendingState || !this.clients.size) return;
        this._pendingState = false;
        const fresh = this._safeSnapshot();
        const payload = JSON.stringify({ type: 'event', channel: 'desk:state', value: fresh });
        this._sendToActiveClients(payload);
      }, 60);
      this._stateTimer.unref();
      return;
    }
    this._sendToActiveClients(JSON.stringify({ type: 'event', channel, value }));
  }

  _sendToActiveClients(payload) {
    const now = Date.now();
    for (const client of this.clients.values()) {
      if (this._hasDeviceAccess(client.deviceId, now)) client.conn.sendText(payload);
    }
  }

  _safeSnapshot(snap = this.snapshot()) {
    if (!snap?.phoneBridge) return snap;
    return { ...snap, phoneBridge: { running: snap.phoneBridge.running, remoteClient: true, expiryPreferences: this.expiryPreferences() } };
  }

  _requestToken(req) {
    const auth = String(req.headers.authorization || '');
    return auth.startsWith('Bearer ') ? auth.slice(7).trim() : parseCookies(req.headers.cookie)[COOKIE_NAME] || '';
  }

  _hasDeviceAccess(id, now = Date.now()) {
    return this.config.devices.some(d => d.id === id && d.expiresAt > now);
  }

  _authenticateRequest(req, raw = this._requestToken(req)) {
    if (!raw) return null;
    const hash = sha256Hex(raw);
    const now = Date.now();
    const device = this.config.devices.find(d => d.expiresAt > now && timingSafeHex(d.tokenHash, hash));
    if (!device) return null;
    device.lastSeenAt = now;
    device.lastIp = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    this._scheduleSave();
    return device;
  }

  _handleUpgrade(req, socket, head) {
    const url = new URL(req.url || '/', LOOPBACK_BASE);
    if (!url.pathname.endsWith('/api/ws')) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    const expectedOrigin = req.headers['x-forwarded-prefix'] === '/app'
      ? this.config.publicBaseUrl
      : `${req.socket.encrypted ? HTTPS_SCHEME : HTTP_SCHEME}${req.headers.host}`;
    if (origin && origin !== expectedOrigin) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const legacyToken = url.searchParams.get('token');
    const device = this._authenticateRequest(req, legacyToken === null ? this._requestToken(req)
      : /^[A-Za-z0-9_-]{43}$/.test(legacyToken) ? legacyToken : '');
    if (!device) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const conn = upgradeWebSocket(req, socket, head);
    if (!conn) return;

    const clientId = crypto.randomUUID();
    const client = { id: clientId, deviceId: device.id, conn, sender: null };
    client.sender = new VirtualSender(client, () => this._hasDeviceAccess(client.deviceId));
    this.clients.set(clientId, client);
    this.emit?.();

    conn.sendJson({
      type: 'hello',
      clientId,
      deviceId: device.id,
      deviceName: device.name,
      allowSensitiveRemote: this.config.allowSensitiveRemote,
      keyState: this._deviceExpiry(device),
    });

    conn.on('message', (data, isBinary) => {
      if (isBinary) return;
      if (!this._hasDeviceAccess(client.deviceId)) {
        this._refreshDeviceAccess();
        return;
      }
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg?.type === 'ping') {
        conn.sendJson({ type: 'pong', t: msg.t || Date.now() });
      } else if (msg?.type === 'rpc' && typeof msg.method === 'string') {
        void this._invokeMethod(msg.method, decodeRpcArgs(msg.args, msg.undefinedIndexes), client.sender, client.deviceId)
          .then(result => conn.sendJson(result === undefined ? { type: 'rpc-res', id: msg.id, ok: true } : { type: 'rpc-res', id: msg.id, ok: true, result }))
          .catch(error => conn.sendJson({ type: 'rpc-res', id: msg.id, ok: false, error: error?.message || '操作失败。' }));
      }
    });

    conn.on('close', () => {
      this.clients.delete(clientId);
      client.sender.emit('destroyed');
      this.emit?.();
    });
  }

  async _invokeMethod(name, args, sender, deviceId) {
    if (BLOCKED_REMOTE_METHODS.has(name)) {
      throw new Error('该管理操作仅限在电脑端执行。');
    }
    if (SENSITIVE_REMOTE_METHODS.has(name) && !this.config.allowSensitiveRemote) {
      throw new Error('当前未开启“允许手机端重启/退出工作台”，请在电脑端「手机连接」设置中开启。');
    }
    if (name === 'snapshot') return this._safeSnapshot();
    if (name === 'phone-expiry-dismiss') {
      if (!deviceId) throw new Error(INVALID_DEVICE_MESSAGE);
      return this.dismissExpiryReminders(args[0], deviceId);
    }
    if (name === 'file-explorer') {
      throw new Error('资源管理器只能在电脑本机打开，请在手机端直接点击文件查看内容。');
    }
    if (name === 'pick') {
      throw new Error('请使用手机端文件/目录选择界面。');
    }
    if (name === 'open') {
      const [filename, projectId, opts] = args;
      if (/^https?:\/\//i.test(String(filename || ''))) {
        return { mobileOpenUrl: String(filename) };
      }
      const replyVideo = require('./reply-video.cjs');
      if (typeof filename === 'string' && opts?.chatId && opts?.messageId && replyVideo.videoType(filename)) {
        return { replyVideo: await replyVideo.prepareReplyVideo(this.store, opts.chatId, opts.messageId, filename) };
      }
      const entry = this.handlers.get('open');
      if (!entry) throw new Error('未知操作：' + name);
      return await entry.fn(filename, projectId, { ...(opts || {}), inspect: true });
    }
    if (name === 'usage-guide') {
      const [roleId] = args;
      const role = this.store.get('roles', roleId);
      if (role?.engine === 'antigravity' && role.provider === 'native' && role.locationId === 'local') {
        const entry = this.handlers.get('usage-guide');
        if (!sender) throw new Error('需要活跃的实时连接才能打开原生额度面板。');
        return await entry.fn(sender, roleId);
      }
      throw new Error('外部网页额度入口请在电脑端打开。');
    }
    const entry = this.handlers.get(name);
    if (!entry) throw new Error('不支持的远程操作：' + name);
    if (entry.withSender) {
      if (!sender) throw new Error('实时连接尚未建立，请稍后重试。');
      return await entry.fn(sender, ...args);
    }
    const result = await entry.fn(...args);
    return name === 'account-usage' ? this._safeSnapshot(result) : result;
  }

  async _handleHttp(req, res) {
    const url = new URL(req.url || '/', LOOPBACK_BASE);
    const pathname = url.pathname;
    const forwardedPrefix = req.headers['x-forwarded-prefix'] === '/app' ? '/app' : '';
    const fetchSite = req.headers['sec-fetch-site'];
    if (pathname.startsWith('/api/') && fetchSite && !['same-origin', 'none'].includes(fetchSite)) {
      return jsonRes(res, 403, { error: '请从当前工作台页面发起请求。' });
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      return jsonRes(res, 200, { ok: true, app: 'ai-team' });
    }

    if (req.method === 'GET' && pathname === '/api/session') {
      const token = this._requestToken(req);
      const device = this._authenticateRequest(req, token);
      if (!device) return jsonRes(res, 200, { authenticated: false, app: 'ai-team' });
      return jsonRes(res, 200, {
        authenticated: true,
        app: 'ai-team',
        deviceId: device.id,
        deviceName: device.name,
        allowSensitiveRemote: this.config.allowSensitiveRemote,
        keyState: this._deviceExpiry(device),
      }, { 'Set-Cookie': deviceCookie(req, token) });
    }

    if (req.method === 'POST' && ['/api/pair', '/api/key-login'].includes(pathname)) {
      const keyLogin = pathname === '/api/key-login';
      if (keyLogin && forwardedPrefix && req.headers['x-forwarded-proto'] !== 'https' && !req.socket.encrypted) {
        return jsonRes(res, 403, { error: '公网密钥登录须使用 HTTPS 地址。' });
      }
      const remoteIp = String(req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown');
      const raw = (await readBodyBuffer(req, 16 * 1024)).toString('utf8');
      let body;
      try { body = JSON.parse(raw || '{}'); }
      catch { return jsonRes(res, 400, { error: '请求格式无效。' }); }
      const now = Date.now();
      const attempt = this.failedPairs.get(remoteIp);
      if (attempt && attempt.blockedUntil > now) {
        return jsonRes(res, 429, { error: '连接尝试次数过多，请 60 秒后再试。' });
      }
      const inputToken = String((keyLogin ? body?.key : body?.pairToken) || '').trim();
      const device = keyLogin && /^ait_[A-Za-z0-9_-]{43}$/.test(inputToken) ? this._authenticateRequest(req, inputToken) : null;
      const valid = keyLogin ? Boolean(device) : this.pairing?.expiresAt > now && timingSafeHex(inputToken, this.pairing.token);
      if (!valid) {
        const count = (attempt && !attempt.blockedUntil ? attempt.count : 0) + 1;
        this.failedPairs.set(remoteIp, { count, blockedUntil: count >= 10 ? now + 60_000 : 0 });
        return jsonRes(res, 403, { error: keyLogin ? '连接密钥无效、已过期或已被撤销。请在电脑端管理密钥。'
          : '配对码无效或已过期，请在电脑端重新生成配对二维码。' });
      }
      this.failedPairs.delete(remoteIp);
      const deviceToken = keyLogin ? inputToken : crypto.randomBytes(32).toString('base64url');
      if (!keyLogin && this.config.devices.length >= MAX_DEVICES) {
        return jsonRes(res, 409, { error: '连接授权已达上限，请先在电脑端撤销不再使用的授权。' });
      }
      const previousPairing = this.pairing;
      if (!keyLogin) this.pairing = null;
      let connected;
      try {
        connected = device || this._addDevice(deviceToken,
          String(body?.deviceName || '').trim().slice(0, 60) || inferDeviceName(req.headers['user-agent']), DEFAULT_DEVICE_DAYS, now);
      } catch (error) {
        this.pairing = previousPairing;
        throw error;
      }
      return jsonRes(res, 200, {
        ok: true, deviceId: connected.id, deviceName: connected.name, keyState: this._deviceExpiry(connected),
        ...(!keyLogin && body?.cookieOnly !== true ? { deviceToken } : {}),
      }, { 'Set-Cookie': deviceCookie(req, deviceToken) });
    }

    if (req.method === 'POST' && pathname === '/api/logout') {
      const device = this._authenticateRequest(req);
      if (device) this.revokeDevice(device.id);
      return jsonRes(res, 200, { ok: true }, {
        'Set-Cookie': deviceCookie(req, ''),
      });
    }

    if (req.method === 'POST' && pathname === '/api/rpc') {
      const device = this._authenticateRequest(req);
      if (!device) return jsonRes(res, 401, { error: INVALID_DEVICE_MESSAGE });
      const raw = (await readBodyBuffer(req, MAX_RPC_BODY)).toString('utf8');
      if (!this._hasDeviceAccess(device.id)) {
        return jsonRes(res, 401, { error: '连接授权已过期或已被撤销。' });
      }
      let body;
      try { body = JSON.parse(raw || '{}'); }
      catch { return jsonRes(res, 400, { error: '无效的 JSON 请求。' }); }
      if (typeof body.method !== 'string') return jsonRes(res, 400, { error: '缺少方法名。' });
      const clientId = String(req.headers['x-client-id'] || '');
      const client = clientId ? this.clients.get(clientId) : null;
      const sender = client && client.deviceId === device.id ? client.sender : null;
      try {
        const args = decodeRpcArgs(body.args, body.undefinedIndexes);
        const result = await this._invokeMethod(body.method, args, sender, device.id);
        return jsonRes(res, 200, result === undefined ? { ok: true } : { ok: true, result });
      } catch (error) {
        return jsonRes(res, 400, { ok: false, error: error?.message || '执行失败。' });
      }
    }

    if (['GET', 'HEAD'].includes(req.method) && pathname === '/api/reply-video') {
      const device = this._authenticateRequest(req);
      if (!device) return jsonRes(res, 401, { error: INVALID_DEVICE_MESSAGE });
      return require('./reply-video.cjs').serveReplyVideo(this.store, url.searchParams, req, res,
        () => this._hasDeviceAccess(device.id));
    }

    if (req.method === 'POST' && pathname === '/api/upload') {
      const device = this._authenticateRequest(req);
      if (!device) return jsonRes(res, 401, { error: INVALID_DEVICE_MESSAGE });
      const kind = String(req.headers['x-upload-kind'] || 'attachment');
      const chatId = String(req.headers['x-chat-id'] || '');
      let rawName = 'upload.bin';
      try { rawName = decodeURIComponent(String(req.headers['x-file-name'] || 'upload.bin')); } catch {}
      const fileName = safeFileName(rawName);
      const buffer = await readBodyBuffer(req, MAX_UPLOAD_BYTES);
      if (!this._hasDeviceAccess(device.id)) {
        return jsonRes(res, 401, { error: '连接授权已过期或已被撤销。' });
      }
      if (!buffer.length) return jsonRes(res, 400, { error: '上传文件为空。' });

      fs.mkdirSync(this.uploadsDir, { recursive: true });
      const savedPath = path.join(this.uploadsDir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${fileName}`);
      fs.writeFileSync(savedPath, buffer);

      try {
        if (kind === 'avatar') {
          const imported = this.avatars.import(savedPath);
          try { fs.unlinkSync(savedPath); } catch {}
          return jsonRes(res, 200, { ok: true, result: imported });
        }
        if (kind === 'attachment') {
          if (!chatId) throw new Error('缺少目标对话 ID。');
          const files = this.attachments.add(chatId, [savedPath]);
          this.emit?.();
          return jsonRes(res, 200, { ok: true, result: files, path: savedPath });
        }
        return jsonRes(res, 200, { ok: true, path: savedPath });
      } catch (error) {
        try { fs.unlinkSync(savedPath); } catch {}
        return jsonRes(res, 400, { ok: false, error: error?.message || '上传处理失败。' });
      }
    }

    if (req.method === 'GET' && pathname === '/api/browse-dirs') {
      const device = this._authenticateRequest(req);
      if (!device) return jsonRes(res, 401, { error: INVALID_DEVICE_MESSAGE });
      const requested = String(url.searchParams.get('path') || '').trim();
      if (!requested) {
        if (process.platform === 'win32') {
          const drives = [];
          for (let c = 65; c <= 90; c++) {
            const drive = String.fromCharCode(c) + ':\\';
            try { if (fs.existsSync(drive)) drives.push({ name: drive, path: drive, directory: true }); } catch {}
          }
          return jsonRes(res, 200, { ok: true, path: '', parent: '', entries: drives });
        }
        return jsonRes(res, 200, { ok: true, path: '/', parent: '', entries: this._listDirEntries('/') });
      }
      const resolved = path.resolve(requested);
      try {
        const entries = this._listDirEntries(resolved);
        const parent = path.dirname(resolved);
        return jsonRes(res, 200, {
          ok: true,
          path: resolved,
          parent: parent === resolved ? '' : parent,
          entries,
        });
      } catch (error) {
        return jsonRes(res, 400, { ok: false, error: '无法读取目录：' + error.message });
      }
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/workbench')) {
      const target = `${forwardedPrefix}/workbench/`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`<!doctype html><meta charset="utf-8"><script>location.replace(${JSON.stringify(target)} + location.search + location.hash);</script>`);
      return;
    }

    if (req.method === 'GET' && (pathname === '/workbench/' || pathname === '/workbench/index.html')) {
      const v2Entry = path.join(this.workbenchDir, 'ui-dist', 'index.html');
      const choice = url.searchParams.get('ui');
      const v2 = (choice === 'v2' || choice !== 'legacy' && this.useV2) && fs.existsSync(v2Entry);
      const htmlPath = v2 ? v2Entry : path.join(this.workbenchDir, 'index.html');
      let html = fs.readFileSync(htmlPath, 'utf8');
      const mobileCsp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; connect-src 'self' ws: wss:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'";
      html = html.replace(
        /<meta name="viewport"[^>]*>/i,
        '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">' +
        '<meta name="theme-color" content="#17a74e">' +
        '<meta name="mobile-web-app-capable" content="yes">' +
        '<meta name="apple-mobile-web-app-capable" content="yes">' +
        '<meta name="apple-mobile-web-app-status-bar-style" content="default">' +
        '<meta name="apple-mobile-web-app-title" content="AI 小队">' +
        '<link rel="icon" type="image/png" href="icons/app-icon-v2.png">' +
        '<link rel="apple-touch-icon" href="icons/app-icon-v2.png">' +
        '<link rel="manifest" href="manifest.webmanifest">'
      );
      html = html.replace(
        /<meta http-equiv="Content-Security-Policy"[^>]*>/i,
        `<meta http-equiv="Content-Security-Policy" content="${mobileCsp}">`
      );
      html = html.replace('</head>', '<link rel="stylesheet" href="reply-video.css"></head>');
      if (v2) {
        // Keep the shell at /workbench/ so paired sessions and relative API URLs are shared.
        html = html.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-mobile-workbench="v2">')
          .replace(/(src|href)="\.\/assets\//g, '$1="ui-dist/assets/')
          .replace('<script type="module"', '<script defer src="mobile-bridge.js"></script><script type="module"');
      } else {
        if (!html.includes('href="mobile.css"')) {
          html = html.replace(
            '<link rel="stylesheet" href="styles.css">',
            '<link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="mobile.css">'
          );
        }
        html = html.replace(
          '<script src="collaboration.js"></script>',
          '<script src="mobile-bridge.js"></script><script src="collaboration.js"></script>'
        );
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }

    if (req.method === 'GET') {
      const served = this._resolveStaticFile(pathname);
      if (served) {
        const ext = path.extname(served).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const isNoCache = ext === '.js' || ext === '.css' || ext === '.webmanifest';
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': isNoCache ? 'no-cache' : 'public, max-age=3600',
        });
        fs.createReadStream(served).pipe(res);
        return;
      }
    }

    jsonRes(res, 404, { error: 'Not found' });
  }

  _listDirEntries(dirPath) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    return entries
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('$'))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      .slice(0, 200)
      .map(entry => ({
        name: entry.name,
        path: path.join(dirPath, entry.name),
        directory: true,
      }));
  }

  _resolveStaticFile(pathname) {
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch { return null; }
    if (decoded.includes('\0') || decoded.includes('\\')) return null;

    const allowedRoots = [
      { prefix: '/workbench/', dir: this.workbenchDir },
      { prefix: '/assets/', dir: path.join(this.desktopDir, 'assets') },
      { prefix: '/node_modules/@xterm/', dir: path.join(this.desktopDir, 'node_modules', '@xterm') },
      { prefix: '/node_modules/marked/', dir: path.join(this.desktopDir, 'node_modules', 'marked') },
      { prefix: '/node_modules/dompurify/', dir: path.join(this.desktopDir, 'node_modules', 'dompurify') },
      { prefix: '/node_modules/drawflow/', dir: path.join(this.desktopDir, 'node_modules', 'drawflow') },
    ];
    const rootFiles = new Set(['/path-links.js', '/terminal-ui.js', '/markdown.js']);

    if (rootFiles.has(decoded)) {
      const candidate = path.join(this.desktopDir, decoded.slice(1));
      return fs.existsSync(candidate) ? candidate : null;
    }

    for (const { prefix, dir } of allowedRoots) {
      if (!decoded.startsWith(prefix)) continue;
      const rel = decoded.slice(prefix.length);
      if (!rel || rel.split('/').some(seg => seg === '..' || seg === '.')) return null;
      const full = path.resolve(dir, rel);
      const base = path.resolve(dir);
      if (full !== base && !full.startsWith(base + path.sep)) return null;
      const ext = path.extname(full).toLowerCase();
      if (!ALLOWED_STATIC_EXTS.has(ext)) return null;
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {
        return null;
      }
    }
    return null;
  }
}

module.exports = {
  PhoneBridge,
  lanAddresses,
  isPrivateIpv4,
  normalizePublicDomain,
  decodeRpcArgs,
  DEFAULT_PORT,
  LAN_CACHE_TTL_MS,
};
