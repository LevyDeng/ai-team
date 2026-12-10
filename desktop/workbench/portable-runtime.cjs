const fs = require('node:fs');
const files = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const manifestPath = 'resources/app/desktop/portable-runtime.json';
const depsPath = 'resources/app/desktop/node_modules';
const sha256 = /^[0-9a-f]{64}$/;
const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');

function safePath(relative) {
  if (typeof relative !== 'string' || relative.length > 512 || !relative.split('/').every(part =>
    part && !/[\\<>:"|?*\x00-\x1f]|[. ]$|^\.{1,2}$|^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))) return false;
  return relative.startsWith(depsPath + '/') || relative.startsWith('locales/') || /^[\w.-]+$/.test(relative) && relative !== manifestPath;
}

async function hashFile(file, size, signal) {
  if (size <= 1024 * 1024) return hashBytes(await files.readFile(file, { signal }));
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

// Bound disk work and wait for in-flight tasks before a failed stage is cleaned up.
async function batchEach(items, work) {
  for (let i = 0; i < items.length; i += 16) {
    const results = await Promise.allSettled(items.slice(i, i + 16).map(work));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

// Hash the installed bytes, not just the Electron version or npm lockfile.
async function writeRuntimeManifest(root) {
  const entries = [], inputs = [];
  async function record(relative, entry) {
    // npm's cache includes the application version and is not needed at runtime.
    if (relative === depsPath + '/.package-lock.json') return;
    const file = path.join(root, relative);
    const kind = entry || await files.lstat(file);
    if (kind.isDirectory()) {
      for (const child of await files.readdir(file, { withFileTypes: true })) await record(relative + '/' + child.name, child);
    } else {
      if (!kind.isFile() || !safePath(relative)) throw new Error('Unexpected portable runtime path: ' + relative);
      inputs.push(relative);
    }
  }
  for (const entry of await files.readdir(root, { withFileTypes: true })) if (entry.isFile()) await record(entry.name);
  await record('locales');
  await record(depsPath);
  await batchEach(inputs, async relative => {
    const file = path.join(root, relative);
    entries.push([relative, await hashFile(file, (await files.lstat(file)).size)]);
  });
  entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const bytes = Buffer.from(JSON.stringify({ format: 1, entries }));
  await files.writeFile(path.join(root, manifestPath), bytes);
  return hashBytes(bytes);
}

async function readRuntimeManifest(root) {
  const name = path.join(root, manifestPath);
  const stat = await files.lstat(name);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('Invalid portable runtime manifest.');
  return files.readFile(name);
}

async function runtimeId(root) {
  try { return hashBytes(await readRuntimeManifest(root)); } catch { return undefined; }
}

async function stageRuntime(root, staged, id, signal) {
  const bytes = await readRuntimeManifest(root);
  if (!sha256.test(id) || hashBytes(bytes) !== id || !(await readRuntimeManifest(staged)).equals(bytes))
    throw new Error('The application-only update does not match the installed runtime.');
  const { format, entries } = JSON.parse(bytes);
  if (format !== 1 || !Array.isArray(entries) || entries.length > 100000) throw new Error('Invalid portable runtime manifest.');
  const seen = new Set();
  const dirs = new Map();
  await batchEach(entries, async entry => {
    signal?.throwIfAborted();
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid portable runtime entry.');
    const [relative, expected] = entry;
    if (!safePath(relative) || !sha256.test(expected) || seen.has(relative.toLowerCase())) throw new Error('Invalid portable runtime entry.');
    seen.add(relative.toLowerCase());
    const parts = relative.split('/');
    for (let n = 1; n < parts.length; n++) {
      const dir = path.join(root, ...parts.slice(0, n));
      if (!dirs.has(dir)) dirs.set(dir, files.lstat(dir));
      if (!(await dirs.get(dir)).isDirectory()) throw new Error('Invalid installed runtime path.');
    }
    const source = path.join(root, relative);
    const stat = await files.lstat(source);
    if (!stat.isFile()) throw new Error('Invalid installed runtime file.');
    let checked = source;
    if (relative.startsWith(depsPath + '/')) {
      checked = path.join(staged, relative);
      await files.mkdir(path.dirname(checked), { recursive: true });
      await files.copyFile(source, checked, fs.constants.COPYFILE_EXCL);
    }
    if (await hashFile(checked, stat.size, signal) !== expected) throw new Error('Installed runtime failed verification.');
  });
  if (!seen.has('ai-team.exe') || !seen.has('resources.pak') || !seen.has('locales/en-us.pak') ||
      !seen.has(depsPath + '/node-pty/package.json')) throw new Error('Incomplete portable runtime manifest.');
}

module.exports = { manifestPath, depsPath, writeRuntimeManifest, runtimeId, stageRuntime };
