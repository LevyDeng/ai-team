const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { listenHttp } = require('../http-ports.cjs');
const { platformArtifact, downloadArtifact } = require('../workbench/codex-download.cjs');

const payload = Buffer.from('first fragment | second fragment | third fragment');
const digest = createHash('sha512').update(payload).digest();
const npmArtifact = 'https://registry.npmjs.org/@openai/codex/-/codex-1.2.3-win32-x64.tgz';

async function fixture(t, handle) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-download-'));
  const server = http.createServer(handle);
  await listenHttp(server);
  t.after(async () => {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, artifact: { url: 'http://127.0.0.1:' + server.address().port, digest } };
}

test('validates the exact official platform asset before download', async () => {
  const pkg = {
    name: '@openai/codex', version: '1.2.3-win32-x64',
    dist: { tarball: npmArtifact, integrity: 'sha512-' + digest.toString('base64') },
  };
  const platform = { platform: 'win32', arch: 'x64' };
  const request = async (url, options) => {
    assert.equal(url, 'https://registry.npmjs.org/%40openai%2Fcodex/1.2.3-win32-x64');
    assert.equal(options.redirect, 'error');
    return Response.json(pkg);
  };
  assert.deepEqual(await platformArtifact('1.2.3', request, platform), { url: npmArtifact, digest });
  pkg.dist.tarball = 'https://example.test/other.tgz';
  await assert.rejects(platformArtifact('1.2.3', request, platform), /metadata/);
});

test('an interrupted response resumes at the persisted byte offset and reuses verified bytes', async t => {
  const ranges = [];
  const cut = 16;
  const { dir, artifact } = await fixture(t, (req, res) => {
    ranges.push(req.headers.range);
    if (!req.headers.range) {
      res.writeHead(200, { 'content-length': payload.length });
      res.flushHeaders();
      res.write(payload.subarray(0, cut));
      // Keep the socket alive until the client reports the bytes in its progress callback.
      pendingSocket = res.socket;
    } else {
      assert.equal(req.headers.range, 'bytes=' + cut + '-');
      res.writeHead(206, { 'content-range': 'bytes ' + cut + '-' + (payload.length - 1) + '/' + payload.length });
      res.end(payload.subarray(cut));
    }
  });
  let pendingSocket;
  const file = await downloadArtifact(artifact, dir, fetch, {
    retryDelay: 1,
    onProgress({ received }) { if (received === cut) pendingSocket.destroy(); },
  });
  assert.deepEqual(await fs.readFile(file), payload);
  assert.deepEqual(ranges, [undefined, 'bytes=' + cut + '-']);
  assert.equal(await downloadArtifact(artifact, dir, () => assert.fail('verified file should be reused')), file);
});

test('resumes after the current updater closes, without discarding saved bytes', async t => {
  const cut = 12;
  const abort = new AbortController();
  const ranges = [];
  const { dir, artifact } = await fixture(t, (req, res) => {
    ranges.push(req.headers.range);
    if (!req.headers.range) {
      res.writeHead(200, { 'content-length': payload.length });
      res.write(payload.subarray(0, cut));
    } else {
      res.writeHead(206, { 'content-range': 'bytes ' + cut + '-' + (payload.length - 1) + '/' + payload.length });
      res.end(payload.subarray(cut));
    }
  });
  await assert.rejects(downloadArtifact(artifact, dir, fetch, {
    signal: abort.signal, onProgress: () => abort.abort(),
  }), { name: 'AbortError' });
  const file = await downloadArtifact(artifact, dir);
  assert.deepEqual(await fs.readFile(file), payload);
  assert.deepEqual(ranges, [undefined, 'bytes=' + cut + '-']);
});

test('long transfer can continue as long as data is arriving', async t => {
  const { dir, artifact } = await fixture(t, async (_req, res) => {
    res.writeHead(200, { 'content-length': payload.length });
    for (const chunk of [payload.subarray(0, 12), payload.subarray(12, 24), payload.subarray(24, 36)]) {
      res.write(chunk);
      await delay(65);
    }
    res.end(payload.subarray(36));
  });
  const file = await downloadArtifact(artifact, dir, fetch, { idleMs: 170, maxStalls: 1 });
  assert.deepEqual(await fs.readFile(file), payload);
});

test('a server ignoring Range restarts rather than appending a full response', async t => {
  const { dir, artifact } = await fixture(t, (req, res) => {
    assert.equal(req.headers.range, 'bytes=7-');
    res.writeHead(200, { 'content-length': payload.length });
    res.end(payload);
  });
  await fs.writeFile(path.join(dir, 'codex-' + digest.toString('hex') + '.tgz'), payload.subarray(0, 7));
  const file = await downloadArtifact(artifact, dir);
  assert.deepEqual(await fs.readFile(file), payload);
});

test('rejects mismatched ranges and package hashes before installation', async t => {
  const { dir, artifact } = await fixture(t, (req, res) => {
    if (req.headers.range) {
      res.writeHead(206, { 'content-range': 'bytes 8-' + (payload.length - 1) + '/' + payload.length });
      res.end(payload.subarray(8));
    } else {
      res.end(Buffer.alloc(payload.length, 'x'));
    }
  });
  const file = path.join(dir, 'codex-' + digest.toString('hex') + '.tgz');
  await fs.writeFile(file, payload.subarray(0, 7));
  await assert.rejects(downloadArtifact(artifact, dir), /Invalid resume response/);
  assert.equal((await fs.stat(file)).size, 7);
  await fs.truncate(file, 0);
  await assert.rejects(downloadArtifact(artifact, dir), /integrity verification failed/);
  assert.equal((await fs.stat(file)).size, 0);
});


test('a busy CLI keeps its old runtime and skips publication', async t => {
  const { replacePackage } = require('../workbench/managed-npm.cjs');
  const { dir } = await fixture(t, () => assert.fail('no network is used for activation'));
  const target = path.join(dir, 'runtime');
  const packageFile = path.join(dir, 'verified.tgz');
  const installed = path.join(target, 'old.exe');
  await fs.mkdir(target);
  await fs.writeFile(installed, 'previous CLI');
  await fs.writeFile(packageFile, 'verified package');
  await assert.rejects(replacePackage({
    target, packageFile,
    verify: async staging => path.join(staging, 'new.exe'),
    publish: () => assert.fail('busy CLI must not be published'),
    canActivate: () => false,
  }, async options => {
    assert.equal(options.pkg, packageFile);
    assert.equal(options.offline, true);
    await fs.writeFile(path.join(options.directory, 'new.exe'), 'next CLI');
  }), { code: 'CLI_ACTIVATION_DEFERRED' });
  assert.equal(await fs.readFile(installed, 'utf8'), 'previous CLI');
  assert.equal(await fs.readFile(packageFile, 'utf8'), 'verified package');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['runtime', 'verified.tgz']);
});
