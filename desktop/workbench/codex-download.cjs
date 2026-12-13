const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { stableVersion } = require('./cli-release.cjs');

const registry = 'https://registry.npmjs.org';
const packageName = '@openai/codex';
const maxArtifactBytes = 1024 ** 3;

async function platformArtifact(version, request = fetch, {
  platform = process.platform, arch = process.arch, signal,
} = {}) {
  if (!stableVersion.test(version) || !['win32', 'darwin', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
    throw new Error('Unsupported Codex CLI release or platform.');
  }
  const variant = [version, platform, arch].join('-');
  const url = registry + '/@openai/codex/-/codex-' + variant + '.tgz';
  const timeout = AbortSignal.timeout(20000);
  const response = await request(registry + '/' + encodeURIComponent(packageName) + '/' + variant, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error',
  });
  if (!response.ok) throw new Error('Could not read the official Codex platform package.');
  const pkg = await response.json();
  const integrity = pkg?.dist?.integrity;
  if (pkg?.name !== packageName || pkg.version !== variant || pkg.dist?.tarball !== url ||
      typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) {
    throw new Error('Unexpected official Codex platform package metadata.');
  }
  return { url, digest: Buffer.from(integrity.slice(7), 'base64') };
}

async function matchesDigest(file, digest, signal) {
  const hash = createHash('sha512');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest().equals(digest);
}

function byteLength(value) {
  if (!value || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > maxArtifactBytes) throw new Error('Codex download exceeds the supported size.');
  return n;
}

class RetryDownload extends Error {}

async function downloadArtifact({ url, digest }, cache, request = fetch, {
  signal, idleMs = 90000, maxStalls = 5, retryDelay = 1500, onProgress,
} = {}) {
  await fs.promises.mkdir(cache, { recursive: true });
  const file = path.join(cache, 'codex-' + digest.toString('hex') + '.tgz');
  const size = async () => {
    try { return (await fs.promises.stat(file)).size; }
    catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
  };
  const saved = await size();
  if (saved > maxArtifactBytes) throw new Error('Codex download exceeds the supported size.');
  if (saved && await matchesDigest(file, digest, signal)) return file;
  let stalls = 0;
  let repaired = false;
  let expectedTotal = null;
  for (;;) {
    signal?.throwIfAborted();
    const start = await size();
    if (start > maxArtifactBytes) throw new Error('Codex download exceeds the supported size.');
    const controller = new AbortController();
    const transfer = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    let idle;
    let body;
    let reader;
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => controller.abort(new Error('Codex download stopped receiving data.')), idleMs);
      idle.unref?.();
    };
    try {
      armIdle();
      let response;
      try {
        response = await request(url, {
          headers: start ? { Range: 'bytes=' + start + '-' } : {},
          signal: transfer, redirect: 'error', cache: 'no-store',
        });
      } catch (error) { throw new RetryDownload(error.message); }
      body = response.body;
      if (response.status === 416 && start) {
        if (await matchesDigest(file, digest, signal)) return file;
        if (repaired) throw new Error('Codex package integrity verification failed.');
        repaired = true;
        expectedTotal = null;
        await fs.promises.truncate(file, 0);
        continue;
      }
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new RetryDownload('Codex package download returned HTTP ' + response.status + '.');
      }
      if (!body || ![200, 206].includes(response.status)) throw new Error('Codex package download returned HTTP ' + response.status + '.');
      if (response.headers.get('content-encoding') && response.headers.get('content-encoding') !== 'identity') {
        throw new Error('The Codex package server returned an unsupported transfer encoding.');
      }
      let offset;
      let end;
      let total;
      if (response.status === 206) {
        const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
        if (!parts) throw new Error('Invalid resume response for the Codex package.');
        const [, first, last, length] = parts.map((value, index) => index ? byteLength(value) : value);
        if (first !== start || last < first || last >= length || (expectedTotal !== null && expectedTotal !== length)) {
          throw new Error('Invalid resume response for the Codex package.');
        }
        offset = first; end = last + 1; total = length;
      } else {
        offset = 0; end = total = byteLength(response.headers.get('content-length'));
      }
      expectedTotal = total;
      reader = body.getReader();
      const handle = await fs.promises.open(file, offset ? 'r+' : 'w');
      let written = offset;
      try {
        for (;;) {
          armIdle();
          let next;
          try { next = await reader.read(); }
          catch (error) { throw new RetryDownload(error.message); }
          clearTimeout(idle);
          if (next.done) break;
          if (written + next.value.byteLength > Math.min(end ?? maxArtifactBytes, maxArtifactBytes)) {
            throw new Error('Unexpected Codex package download length.');
          }
          const chunk = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
          for (let position = 0; position < chunk.length;) {
            const { bytesWritten } = await handle.write(chunk, position, chunk.length - position, written);
            if (!bytesWritten) throw new Error('Could not save the Codex download.');
            position += bytesWritten;
            written += bytesWritten;
          }
          onProgress?.({ received: written, total });
        }
      } finally { await handle.close(); }
      if (end !== null && written < end) throw new RetryDownload('Codex package download was interrupted.');
      if (total !== null && written < total) {
        stalls = 0;
        continue;
      }
      if (await matchesDigest(file, digest, signal)) return file;
      await fs.promises.truncate(file, 0);
      if (repaired || !offset) throw new Error('Codex package integrity verification failed.');
      repaired = true;
      expectedTotal = null;
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof RetryDownload)) throw error;
      stalls = (await size()) > start ? 0 : stalls + 1;
      if (stalls >= maxStalls) throw Object.assign(
        new Error('Codex package download was interrupted; progress was saved for the next attempt.'),
        { code: 'CLI_DOWNLOAD_INTERRUPTED' });
      await delay(retryDelay * Math.max(stalls, 1), undefined, { signal });
    } finally {
      clearTimeout(idle);
      controller.abort();
      if (reader) await reader.cancel().catch(() => {});
      else if (body) await body.cancel().catch(() => {});
    }
  }
}

module.exports = { platformArtifact, downloadArtifact };
