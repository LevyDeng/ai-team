const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { PhoneBridge, normalizePublicDomain, decodeRpcArgs } = require('../workbench/phone-bridge.cjs');
const { formatTunnelEnv } = require('../workbench/mcp-tunnels.cjs');
const { createGatewayServer } = require('../../server/mcp-oauth-gateway/gateway.cjs');

const HTTP = 'http' + '://';
const HTTPS = 'https' + '://';
const LOCAL_HOST = '127.0.0.1';
// WHATWG Fetch blocks these ports even on loopback, which can flake ephemeral port:0 tests.
const FETCH_BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6697, 10080,
]);

async function startFetchableBridge(bridge, options = {}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    await bridge.start({ port: 0, bindHost: LOCAL_HOST, ...options });
    if (!FETCH_BLOCKED_PORTS.has(bridge.listeningPort)) return;
    await bridge.stop({ persist: false });
  }
  throw new Error('Could not bind a fetch-compatible ephemeral port.');
}

async function drain(res) {
  await res.body?.cancel().catch(() => {});
  return res;
}

function openRawWebSocket(port, reqPath, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.connect({ host: LOCAL_HOST, port }, () => {
      const lines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${LOCAL_HOST}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
      ];
      socket.write(lines.join('\r\n') + '\r\n\r\n');
    });
    let buffer = Buffer.alloc(0);
    let upgraded = false;
    const messages = [];
    const waiters = [];
    let closedInfo = null;
    const closeWaiters = [];

    function notifyClose(info) {
      if (closedInfo) return;
      closedInfo = info;
      while (closeWaiters.length) closeWaiters.shift()(closedInfo);
    }

    function parseFrames() {
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        const lenByte = buffer[1] & 0x7f;
        let offset = 2;
        let length = lenByte;
        if (lenByte === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (lenByte === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        if (buffer.length < offset + length) return;
        const payload = buffer.subarray(offset, offset + length);
        buffer = buffer.subarray(offset + length);
        if (opcode === 0x1) {
          const text = payload.toString('utf8');
          if (waiters.length) waiters.shift()(text);
          else messages.push(text);
        } else if (opcode === 0x8) {
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
          notifyClose({ code });
        }
      }
    }

    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const sep = buffer.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const head = buffer.subarray(0, sep).toString('utf8');
        buffer = buffer.subarray(sep + 4);
        if (!/^HTTP\/1\.1 101 /i.test(head)) {
          socket.destroy();
          reject(new Error(head.split('\r\n')[0]));
          return;
        }
        upgraded = true;
        parseFrames();
        resolve({
          socket,
          nextMessage() {
            if (messages.length) return Promise.resolve(messages.shift());
            return new Promise(res => waiters.push(res));
          },
          waitClose() {
            if (closedInfo) return Promise.resolve(closedInfo);
            return new Promise(res => closeWaiters.push(res));
          },
          close() { socket.destroy(); },
        });
      } else {
        parseFrames();
      }
    });
    socket.on('close', () => notifyClose({ code: 1006 }));
    socket.on('error', err => {
      if (!upgraded) reject(err);
      else notifyClose({ code: 1006 });
    });
  });
}

function createTestBridge(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-phone-bridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const handlers = new Map([
    ['chat-messages', {
      withSender: false,
      fn: (chatId, cursor = { limit: 50 }) => {
        calls.push({ method: 'chat-messages', chatId, cursor });
        return { chatId, limit: cursor.limit, items: [] };
      },
    }],
    ['echo-args', {
      withSender: false,
      fn: (a = 'defA', b = 'defB', c = 'defC') => ({ a, b, c }),
    }],
    ['workflow-group-goal-start', {withSender:false,fn:(chatId,input)=>{
      calls.push({method:'workflow-group-goal-start',chatId,input});return 'goal-run';
    }}],
    ['workflow-group-goal-accept', {withSender:false,fn:(chatId,runId)=>{
      calls.push({method:'workflow-group-goal-accept',chatId,runId});return {runId,acceptedAt:123};
    }}],
    ['workflow-group-records', {withSender:false,fn:(chatId,runId,cursor)=>{
      if(chatId!=='chat-1'||runId!=='goal-run')throw new Error('Run is outside the requested conversation.');
      return {runId,cursor,records:[]};
    }}],
    ['workbench-quit', {
      withSender: false,
      fn: () => ({ quit: true }),
    }],
    ['open', {
      withSender: false,
      fn: (filename, projectId, opts) => ({ filename, projectId, opts }),
    }],
  ]);
  const bridge = new PhoneBridge({
    data: dir,
    desktopDir: path.resolve(__dirname, '..'),
    handlers,
    snapshot: () => ({ ok: true, phoneBridge: bridge.status() }),
    avatars: { import: () => ({ id: 'a1' }) },
    attachments: { add: () => [] },
    emit: () => {},
    store: { get: () => ({}) },
    ...extra,
  });
  t.after(() => bridge.close());
  return { bridge, dir, calls };
}

test('PhoneBridge caches LAN address enumeration across status() calls and refreshes on demand', async t => {
  let probeCount = 0;
  let currentList = [{ name: 'WLAN', address: '192.168.1.50' }];
  const { bridge } = createTestBridge(t, {
    listLanAddresses: () => {
      probeCount++;
      return currentList;
    },
    lanCacheTtlMs: 40,
  });

  const first = bridge.status();
  assert.equal(probeCount, 1);
  assert.deepEqual(first.addresses, [{ name: 'WLAN', address: '192.168.1.50' }]);
  first.addresses[0].address = 'mutated';

  const second = bridge.status();
  assert.equal(probeCount, 1);
  assert.deepEqual(second.addresses, [{ name: 'WLAN', address: '192.168.1.50' }]);

  currentList = [{ name: 'WLAN', address: '192.168.1.99' }];
  const forced = bridge.status({ refreshAddresses: true });
  assert.equal(probeCount, 2);
  assert.deepEqual(forced.addresses, [{ name: 'WLAN', address: '192.168.1.99' }]);

  await new Promise(resolve => setTimeout(resolve, 55));
  currentList = [{ name: 'Ethernet', address: '10.0.0.15' }];
  const expired = bridge.status();
  assert.equal(probeCount, 3);
  assert.deepEqual(expired.addresses, [{ name: 'Ethernet', address: '10.0.0.15' }]);
});

test('PhoneBridge pairing, undefined RPC arg restoration, method guards, and WebSocket revocation', async t => {
  const { bridge, calls } = createTestBridge(t);
  await startFetchableBridge(bridge);
  const port = bridge.listeningPort;
  const base = `${HTTP}${LOCAL_HOST}:${port}`;

  // Unauthenticated RPC is rejected
  const unauthRpc = await drain(await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'snapshot', args: [] }),
  }));
  assert.equal(unauthRpc.status, 401);

  // Create one-time pairing code and redeem
  const pairedStatus = await bridge.createPairing({ mode: 'lan' });
  const token = pairedStatus.pairing.token;
  assert.ok(token && pairedStatus.pairing.qr.startsWith('data:image/svg+xml'));

  // Wrong pairing token fails with 403
  const wrongRes = await drain(await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairToken: '00000000000000000000000000000000' }),
  }));
  assert.equal(wrongRes.status, 403);

  // Valid pairing succeeds and invalidates one-time token
  const pairRes = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairToken: token, deviceName: 'Test Phone' }),
  });
  assert.equal(pairRes.status, 200);
  const pairData = await pairRes.json();
  assert.equal(pairData.ok, true);
  assert.ok(pairData.deviceToken && pairData.deviceId);

  const reuseRes = await drain(await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairToken: token }),
  }));
  assert.equal(reuseRes.status, 403);

  const authHeaders = {
    Authorization: `Bearer ${pairData.deviceToken}`,
    'Content-Type': 'application/json',
  };

  // RPC with undefined argument (trailing omitted & middle undefinedIndexes restored)
  const msgRes = await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ method: 'chat-messages', args: ['chat-1'] }),
  }).then(r => r.json());
  assert.equal(msgRes.ok, true);
  assert.equal(msgRes.result.limit, 50);
  assert.equal(calls[0].chatId, 'chat-1');

  const midUndef = await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ method: 'echo-args', args: ['x', null, 'z'], undefinedIndexes: [1] }),
  }).then(r => r.json());
  assert.deepEqual(midUndef.result, { a: 'x', b: 'defB', c: 'z' });

  const goalInput = {requestId:crypto.randomUUID(),goal:'Improve the fixture',leaderId:'lead',criteria:['One observable condition'],maxRounds:2};
  const goalRpc = (method,args) => fetch(`${base}/api/rpc`, {
    method:'POST',headers:authHeaders,body:JSON.stringify({method,args}),
  }).then(r=>r.json());
  assert.equal((await goalRpc('workflow-group-goal-start',['chat-1',goalInput])).result,'goal-run');
  assert.deepEqual((await goalRpc('workflow-group-goal-accept',['chat-1','goal-run'])).result,{runId:'goal-run',acceptedAt:123});
  assert.deepEqual(calls.slice(-2),[
    {method:'workflow-group-goal-start',chatId:'chat-1',input:goalInput},
    {method:'workflow-group-goal-accept',chatId:'chat-1',runId:'goal-run'},
  ]);
  assert.deepEqual((await goalRpc('workflow-group-records',['chat-1','goal-run',{offset:30}])).result,
    {runId:'goal-run',cursor:{offset:30},records:[]});
  assert.match((await goalRpc('workflow-group-records',['another-chat','goal-run',{}])).error,/outside/);

  // Blocked admin method & sensitive method guard
  const blocked = await drain(await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ method: 'phone-pair', args: [] }),
  }));
  assert.equal(blocked.status, 400);

  const quitBlocked = await drain(await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ method: 'workbench-quit', args: [] }),
  }));
  assert.equal(quitBlocked.status, 400);

  await bridge.updateSettings({ allowSensitiveRemote: true });
  const quitAllowed = await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ method: 'workbench-quit', args: [] }),
  }).then(r => r.json());
  assert.deepEqual(quitAllowed.result, { quit: true });

  // Snapshot redacts pairing & device list for mobile clients
  const snap = await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ method: 'snapshot', args: [] }),
  }).then(r => r.json());
  assert.equal(snap.result.phoneBridge.remoteClient, true);
  assert.equal(snap.result.phoneBridge.devices, undefined);

  // Static traversal & disallowed extension blocked
  assert.equal((await drain(await fetch(`${base}/workbench/phone-bridge.cjs`))).status, 404);
  assert.equal((await drain(await fetch(`${base}/workbench/../package.json`))).status, 404);
  assert.equal((await drain(await fetch(`${base}/workbench/sw.js`))).status, 200);
  assert.equal((await drain(await fetch(`${base}/workbench/voice-input.js`))).status, 200);

  // WebSocket connects, receives hello, and disconnects with 4001 on revoke
  const ws = await openRawWebSocket(port, `/api/ws?token=${encodeURIComponent(pairData.deviceToken)}`);
  t.after(() => ws.close());
  const hello = JSON.parse(await ws.nextMessage());
  assert.equal(hello.type, 'hello');
  assert.equal(hello.deviceId, pairData.deviceId);

  const closePromise = ws.waitClose();
  bridge.revokeDevice(pairData.deviceId);
  const closed = await closePromise;
  assert.equal(closed.code, 4001);

  const afterRevoke = await drain(await fetch(`${base}/api/rpc`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ method: 'snapshot', args: [] }),
  }));
  assert.equal(afterRevoke.status, 401);
});

test('PhoneBridge public tunnel sync and MCP gateway /app/ HTTP + WebSocket proxy', async t => {
  const syncedTargets = [];
  const fakeMcpTunnels = {
    async syncPhoneBridge(target) { syncedTargets.push(target); },
    phoneTunnelStatus() {
      return {
        ready: Boolean(syncedTargets.at(-1)?.enabled),
        activeLocationId: 'loc-vps',
        activeLocationName: 'VPS',
        candidates: [{ id: 'loc-vps', name: 'VPS', state: 'ready', syncedRemoteEnv: true, phoneForwarded: true }],
      };
    },
  };
  const { bridge, dir } = createTestBridge(t, { mcpTunnels: fakeMcpTunnels });
  await startFetchableBridge(bridge);

  // Configure public domain & generate public HTTPS pairing URL
  const domain = `${HTTPS}mcp.example.invalid`;
  assert.equal(normalizePublicDomain('mcp.example.invalid/'), domain);
  await bridge.updateSettings({ remoteEnabled: true, publicBaseUrl: domain, remoteLocationId: 'loc-vps' });
  assert.equal(syncedTargets.at(-1).enabled, true);
  assert.equal(syncedTargets.at(-1).localPort, bridge.listeningPort);

  const pubStatus = await bridge.createPairing({ mode: 'public' });
  assert.equal(pubStatus.pairing.mode, 'public');
  assert.ok(pubStatus.pairing.url.startsWith(`${domain}/app/workbench/#pair=`));

  // Verify formatTunnelEnv writes PHONE_BRIDGE_URL
  const envText = formatTunnelEnv(18111, 'abc', null, false, `${HTTP}${LOCAL_HOST}:${bridge.listeningPort}`);
  assert.ok(envText.includes(`PHONE_BRIDGE_URL=${HTTP}${LOCAL_HOST}:${bridge.listeningPort}`));

  // Start MCP OAuth gateway pointing at tunnel.env
  const tunnelEnvFile = path.join(dir, 'tunnel.env');
  const gw = createGatewayServer({
    issuer: domain,
    tunnelEnvFile,
    stateFile: path.join(dir, 'gw-state.json'),
    phoneBridgeEnabled: true,
  });
  gw.listen(0, LOCAL_HOST);
  await once(gw, 'listening');
  t.after(() => new Promise(resolve => {
    gw.close(() => resolve());
    gw.closeAllConnections();
  }));
  const gwPort = gw.address().port;
  const gwBase = `${HTTP}${LOCAL_HOST}:${gwPort}`;

  // When PHONE_BRIDGE_URL is absent, /app/ returns 503 offline page/JSON
  const offlineHtml = await fetch(`${gwBase}/app/workbench/`, { headers: { Accept: 'text/html' } });
  assert.equal(offlineHtml.status, 503);
  assert.match(await offlineHtml.text(), /电脑端 AI 小队当前离线/);

  const offlineApi = await drain(await fetch(`${gwBase}/app/api/health`));
  assert.equal(offlineApi.status, 503);

  // Write PHONE_BRIDGE_URL into tunnel.env -> gateway proxies HTTP & WebSocket
  fs.writeFileSync(tunnelEnvFile, envText);
  const healthz = await fetch(`${gwBase}/healthz`).then(r => r.json());
  assert.equal(healthz.phoneBridgeEnabled, true);
  assert.equal(healthz.phoneBridgeConfigured, true);

  const appHealth = await fetch(`${gwBase}/app/api/health`).then(r => r.json());
  assert.deepEqual(appHealth, { ok: true, app: 'ai-team' });

  // Pair through gateway /app/api/pair -> cookie scoped to Path=/app and Secure
  const pairRes = await fetch(`${gwBase}/app/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairToken: pubStatus.pairing.token, deviceName: 'Public Phone' }),
  });
  assert.equal(pairRes.status, 200);
  const setCookie = pairRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /Path=\/app/);
  assert.match(setCookie, /Secure/);
  const { deviceToken } = await pairRes.json();

  // WebSocket upgrade proxied via /app/api/ws
  const ws = await openRawWebSocket(gwPort, `/app/api/ws?token=${encodeURIComponent(deviceToken)}`);
  t.after(() => ws.close());
  const hello = JSON.parse(await ws.nextMessage());
  assert.equal(hello.type, 'hello');
  assert.equal(hello.deviceName, 'Public Phone');

  const { key } = bridge.createDeviceKey({ name: 'Gateway Key' });
  const keyResponse = await fetch(`${gwBase}/app/api/key-login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }),
  });
  assert.equal(keyResponse.status, 200);
  const keyCookie = keyResponse.headers.get('set-cookie');
  assert.match(keyCookie, /Path=\/app;.*Secure/);
  assert.equal((await keyResponse.json()).deviceToken, undefined);
  const keySocket = await openRawWebSocket(gwPort, '/app/api/ws', { Cookie: keyCookie.split(';')[0], Origin: domain });
  t.after(() => keySocket.close());
  assert.equal(JSON.parse(await keySocket.nextMessage()).deviceName, 'Gateway Key');

  // decodeRpcArgs unit check
  assert.deepEqual(decodeRpcArgs(['a', null, 'c'], [1]), ['a', undefined, 'c']);
});

test('PhoneBridge keys survive a restart, warn before expiry, and renew without changing their value', { timeout: 10000 }, async t => {
  const { bridge, dir } = createTestBridge(t);
  const configFile = path.join(dir, 'phone-bridge.json');
  const day = 86400000;
  assert.deepEqual(bridge.expiryPreferences(), { enabled: true, days: 7 });
  const { id, key, expiresAt } = bridge.createDeviceKey({ name: 'Fixture Phone' });
  assert.match(key, /^ait_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(bridge.createDeviceKey({ name: 'Second Phone' }).key, key);
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const device = config.devices.find(row => row.id === id);
  assert.equal(expiresAt - device.createdAt, 30 * day);
  assert.equal(device.tokenHash, crypto.createHash('sha256').update(key).digest('hex'));
  assert.equal(JSON.stringify(bridge.status()).includes(key), false);
  await bridge.close();

  const { bridge: restarted } = createTestBridge(t, { data: dir });
  await startFetchableBridge(restarted);
  const port = restarted.listeningPort;
  const base = `${HTTP}${LOCAL_HOST}:${port}`;
  const login = value => fetch(`${base}/api/key-login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: value }),
  });
  const response = await login(key);
  assert.equal(response.status, 200);
  const session = await response.json();
  assert.deepEqual(session.keyState, { id, expiring: false, expiresAt, reminderDismissed: false });
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const remoteRenew = await fetch(`${base}/api/rpc`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'phone-key-renew', args: [id, 30] }),
  });
  assert.equal(remoteRenew.status, 400);
  assert.equal(restarted.status().devices.find(row => row.id === id).expiresAt, expiresAt);
  await assert.rejects(openRawWebSocket(port, '/api/ws', { Cookie: cookie, Origin: 'https://untrusted.invalid' }), /403/);
  await assert.rejects(openRawWebSocket(port, `/api/ws?token=${key}`), /401/);
  const ws = await openRawWebSocket(port, '/api/ws', { Cookie: cookie, Origin: base });
  t.after(() => ws.close());
  assert.equal(JSON.parse(await ws.nextMessage()).keyState.expiring, false);
  restarted.config.devices.find(row => row.id === id).expiresAt = Date.now() + day + 350;
  restarted.updateExpiryPreferences({ enabled: true, days: 1 });
  assert.equal(JSON.parse(await ws.nextMessage()).value.expiring, false);
  assert.equal(JSON.parse(await ws.nextMessage()).value.expiring, true);
  assert.equal(restarted.status().devices.find(row => row.id === id).expiring, true);

  restarted.config.devices.find(row => row.id === id).expiresAt = Date.now() + 350;
  restarted.updateExpiryPreferences({ enabled: false, days: 7 });
  assert.equal(JSON.parse(await ws.nextMessage()).value.expiring, false);
  assert.equal(restarted.status().devices.find(row => row.id === id).expiring, false);
  assert.equal((await ws.waitClose()).code, 4002);
  assert.equal((await drain(await login(key))).status, 403);
  assert.equal((await fetch(`${base}/api/session`, { headers: { Cookie: cookie } }).then(res => res.json())).authenticated, false);

  const beforeRenew = Date.now();
  const renewed = restarted.renewDeviceKey(id).devices.find(row => row.id === id);
  assert.ok(renewed.expiresAt >= beforeRenew + 30 * day - 100);
  const extended = restarted.renewDeviceKey(id, 2).devices.find(row => row.id === id);
  assert.equal(extended.expiresAt - renewed.expiresAt, 2 * day);
  assert.equal((await drain(await login(key))).status, 200);
  restarted.revokeDevice(id);
  assert.equal((await drain(await login(key))).status, 403);
});

test('PhoneBridge dismisses only the displayed expiry and limits phones to their own authorization', async t => {
  const { bridge, dir } = createTestBridge(t);
  const { key, ...phone } = bridge.createDeviceKey({ name: 'Fixture Phone', days: 1 });
  const { id, expiresAt } = bridge.createDeviceKey({ name: 'Other Phone', days: 1 });
  const other = { id, expiresAt };
  const notice = (instance, id) => instance.status().devices.find(device => device.id === id);
  await startFetchableBridge(bridge);
  const port = bridge.listeningPort;
  const base = `${HTTP}${LOCAL_HOST}:${port}`;
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const ws = await openRawWebSocket(port, '/api/ws', headers);
  t.after(() => ws.close());
  assert.equal(JSON.parse(await ws.nextMessage()).keyState.expiring, true);

  const response = await fetch(`${base}/api/rpc`, {
    method: 'POST', headers,
    body: JSON.stringify({ method: 'phone-expiry-dismiss', args: [[phone, other]] }),
  });
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(JSON.parse(await ws.nextMessage()).value.reminderDismissed, true);
  assert.equal(notice(bridge, phone.id).reminderDismissed, true);
  assert.equal(notice(bridge, other.id).reminderDismissed, false);

  ws.close();
  await bridge.close();
  const { bridge: restarted } = createTestBridge(t, { data: dir });
  assert.equal(notice(restarted, phone.id).reminderDismissed, true);
  assert.equal(restarted.expiryPreferences().enabled, true);
  restarted.dismissExpiryReminders([other]);
  assert.equal(notice(restarted, other.id).reminderDismissed, true);

  restarted.renewDeviceKey(phone.id, 10);
  const renewed = notice(restarted, phone.id);
  assert.equal(renewed.expiring, false);
  assert.equal(renewed.reminderDismissed, false);
  t.mock.method(Date, 'now', () => renewed.expiresAt - 86400000);
  restarted.dismissExpiryReminders([phone]);
  assert.equal(notice(restarted, phone.id).expiring, true);
  assert.equal(notice(restarted, phone.id).reminderDismissed, false);
});

test('PhoneBridge migrates existing device credentials to a fixed expiry', async t => {
  const { dir } = createTestBridge(t);
  const configFile = path.join(dir, 'phone-bridge.json');
  const token = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(configFile, JSON.stringify({ devices: [{
    id: 'existing-device', name: 'Existing Phone', tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
  }] }));
  const { bridge } = createTestBridge(t, { data: dir });
  const [device] = bridge.status().devices;
  assert.ok(device.expiresAt > Date.now());
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).devices[0].expiresAt, device.expiresAt);
  await startFetchableBridge(bridge);
  const response = await fetch(`${HTTP}${LOCAL_HOST}:${bridge.listeningPort}/api/session`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal((await response.json()).deviceId, device.id);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);
});

test('Paired phones stream only videos linked by replies in local project roots', async t => {
  const state = { projects: [], chats: [] };
  const { bridge, dir } = createTestBridge(t, { store: { state, get: () => ({}) } });
  const root = path.join(dir, 'project');
  fs.mkdirSync(root);
  const sample = Buffer.from('000000186674797069736f6d010203040506070809', 'hex');
  fs.writeFileSync(path.join(root, 'clip.mp4'), sample);
  fs.writeFileSync(path.join(root, 'unlinked.mp4'), sample);
  fs.writeFileSync(path.join(root, 'invalid.mp4'), 'This is not a video');
  fs.writeFileSync(path.join(dir, 'outside.mp4'), sample);
  state.projects.push({ id: 'p', directories: [{ locationId: 'local', path: root }] });
  state.chats.push({ id: 'c', projectId: 'p', messages: [
    { id: 'm', kind: 'assistant', text: 'Result [clip](clip.mp4) [bad](invalid.mp4) [outside](../outside.mp4)' },
    { id: 'other', kind: 'assistant', text: 'No video here.' },
  ] });
  await startFetchableBridge(bridge);
  const base = HTTP + LOCAL_HOST + ':' + bridge.listeningPort;
  const pairing = await bridge.createPairing({ mode: 'lan' });
  const paired = await fetch(base + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairToken: pairing.pairing.token, cookieOnly: true }) });
  const { deviceId } = await paired.json();
  const Cookie = paired.headers.get('set-cookie').split(';')[0];
  const rpc = value => fetch(base + '/api/rpc', { method: 'POST', headers: { Cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'open', args: [value, 'p', { chatId: 'c', messageId: 'm' }] }) });
  const url = (key, message = 'm') => base + '/api/reply-video?' + new URLSearchParams({ chat: 'c', message, key });
  const keyFor = reference => crypto.createHash('sha256').update(reference).digest('hex');
  for (const value of ['unlinked.mp4', '../outside.mp4', 'invalid.mp4']) {
    assert.equal((await drain(await rpc(value))).status, 400);
  }
  const { result: { replyVideo } } = await (await rpc('clip.mp4')).json();
  assert.deepEqual(replyVideo, { key: keyFor('clip.mp4'), name: 'clip.mp4' });
  const media = url(replyVideo.key);
  assert.equal((await drain(await fetch(media))).status, 401);
  assert.equal((await drain(await fetch(media, { headers: { Cookie, 'Sec-Fetch-Site': 'cross-site' } }))).status, 403);
  assert.equal((await drain(await fetch(url(replyVideo.key, 'other'), { headers: { Cookie } }))).status, 404);
  assert.equal((await drain(await fetch(url(keyFor('../outside.mp4')), { headers: { Cookie } }))).status, 404);
  const whole = await fetch(media, { headers: { Cookie } });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('Content-Type'), 'video/mp4');
  assert.equal(whole.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), sample);
  for (const [Range, start, end] of [['bytes=0-1', 0, 1], ['bytes=8-', 8, sample.length - 1],
    ['bytes=-4', sample.length - 4, sample.length - 1]]) {
    const partial = await fetch(media, { headers: { Cookie, Range } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/' + sample.length);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), sample.subarray(start, end + 1));
  }
  const head = await fetch(media, { method: 'HEAD', headers: { Cookie } });
  assert.equal(head.headers.get('Content-Length'), String(sample.length));
  assert.equal(head.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(await head.text(), '');
  const invalidRange = await drain(await fetch(media, { headers: { Cookie, Range: 'bytes=500-' } }));
  assert.equal(invalidRange.status, 416);
  assert.equal(invalidRange.headers.get('Content-Range'), 'bytes */' + sample.length);
  bridge.revokeDevice(deviceId);
  assert.equal((await drain(await fetch(media, { headers: { Cookie, Range: 'bytes=0-1' } }))).status, 401);
});
