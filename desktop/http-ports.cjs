const { once } = require('node:events');

// The OS can assign a port that Fetch rejects, including on loopback.
// https://fetch.spec.whatwg.org/#port-blocking
const blocked = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

async function allocate(bind, release) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const port = await bind();
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('未能获取有效的服务端口，请检查连接后重试。');
    if (!blocked.has(port)) return port;
    await release(port);
  }
  throw new Error('未能分配浏览器可用的服务端口，请稍后重试。');
}

function listenHttp(server, host = '127.0.0.1', port = 0) {
  const bind = async () => {
    server.listen(port, host);
    await once(server, 'listening');
    return server.address().port;
  };
  if (port) return bind();
  return allocate(bind, () => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections?.();
  }));
}

function forwardHttp(client) {
  const host = '127.0.0.1';
  return allocate(
    () => new Promise((resolve, reject) =>
      client.forwardIn(host, 0, (error, port) => error ? reject(error) : resolve(port))),
    port => new Promise((resolve, reject) =>
      client.unforwardIn(host, port, error => error ? reject(error) : resolve())),
  );
}

module.exports = { listenHttp, forwardHttp, blockedHttpPort: port => blocked.has(port) };
