const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { listenHttp, forwardHttp } = require('../http-ports.cjs');
const { expose, route } = require('../reverse-routes.cjs');

test('A local HTTP listener releases blocked ephemeral ports before retrying', async () => {
  const ports = [6000, 6679, 10080, 34567], released = [];
  const server = Object.assign(new EventEmitter(), {
    listen(port, host) {
      assert.equal(host, '127.0.0.1');
      assert.equal(port, 0);
      assert.equal(this.port, undefined);
      this.port = ports.shift();
      queueMicrotask(() => this.emit('listening'));
    },
    address() { return { port: this.port }; },
    close(done) { released.push(this.port); this.port = undefined; done(); },
  });
  assert.equal(await listenHttp(server), 34567);
  assert.deepEqual(released, [6000, 6679, 10080]);
  assert.equal(server.listenerCount('error'), 0);
  assert.equal(server.listenerCount('listening'), 0);
});

test('Only the usable forwarded port receives a route and each allocation is released once', async () => {
  const released = [], ports = [5061, 34227];
  const client = {
    forwardIn(host, port, done) {
      assert.equal(host, '127.0.0.1');
      assert.equal(port, 0);
      done(null, ports.shift());
    },
    unforwardIn(host, port, done) { released.push(port); done(); },
  };
  let closed = 0;
  const server = await expose(client, { url:'http://127.0.0.1:45678/rpc', close:() => closed++ });
  assert.equal(server.url, 'http://127.0.0.1:34227/rpc');
  assert.deepEqual(released, [5061]);
  assert.equal(route(client, { destPort:5061 }, assert.fail, assert.fail), false);
  server.close();
  server.close();
  assert.deepEqual(released, [5061, 34227]);
  assert.equal(closed, 1);
  assert.equal(route(client, { destPort:34227 }, assert.fail, assert.fail), false);
});

test('Repeatedly blocked SSH allocations are bounded and real forwarding errors propagate', async () => {
  let releases = 0;
  const client = {
    forwardIn(_host, _port, done) { done(null, 6667); },
    unforwardIn(_host, _port, done) { releases++; done(); },
  };
  await assert.rejects(forwardHttp(client), /服务端口/);
  assert.equal(releases, 8);
  client.forwardIn = (_host, _port, done) => done(new Error('Disconnected'));
  await assert.rejects(forwardHttp(client), /Disconnected/);
  assert.equal(releases, 8);
});
