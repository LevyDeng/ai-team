const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { AppReleaseUpdate, portableBoot } = require('../workbench/app-release-update.cjs');

const apiUrl = 'https://api.github.com/repos/LevyDeng/ai-team/releases/latest';
const downloads = 'https://github.com/LevyDeng/ai-team/releases/download/';

function asset(tag, version, options = {}) {
  const name = `ai-team-${version}-win-x64.zip`;
  return { name, state: 'uploaded', browser_download_url: downloads + tag + '/' + name, ...options };
}

function release(tag, assets) {
  return { tag_name: tag, draft: false, prerelease: false, assets };
}

test('app update compares the published executable package version independently of the release tag', async () => {
  const update = new AppReleaseUpdate({
    version: '0.1.0',
    request: async (url, options) => {
      assert.equal(url, apiUrl);
      assert.equal(options.redirect, 'error');
      return Response.json(release('1.0.0', [asset('1.0.0', '0.1.0')]));
    },
    open: () => assert.fail('The current package must not be opened.'),
  });
  assert.deepEqual(await update.check(), { status: 'current', version: '0.1.0' });
  await assert.rejects(update.download());
});

test('app update opens only the approved official Windows x64 asset after an explicit download', async () => {
  const opened = [];
  const valid = asset('v0.2.0', '0.2.0');
  let requests = 0;
  const update = new AppReleaseUpdate({
    version: '0.1.0',
    request: async () => {
      requests++;
      return Response.json(release('v0.2.0', [
        asset('v0.2.0', '0.3.0', { browser_download_url: 'https://example.com/other.zip' }),
        asset('v0.2.0', '0.4.0', { state: 'new' }),
        valid,
      ]));
    },
    open: async url => opened.push(url),
  });
  await assert.rejects(update.download());
  const expected = { status: 'available', version: '0.2.0', direct: false };
  assert.deepEqual(await Promise.all([update.check(), update.check()]), [expected, expected]);
  assert.equal(requests, 1);
  assert.deepEqual(opened, []);
  await update.download();
  assert.deepEqual(opened, [valid.browser_download_url]);
});

test('app update distinguishes no release, no package and a failed check', async () => {
  let response;
  const update = new AppReleaseUpdate({ version: '0.1.0', request: async () => response });
  response = new Response(null, { status: 404 });
  assert.deepEqual(await update.check(), { status: 'no-release' });
  response = Response.json(release('v0.2.0', []));
  assert.deepEqual(await update.check(), { status: 'no-package' });
  response = Response.json(release('v0.2.0', [asset('v0.2.0', '0.2.0')]));
  assert.equal((await update.check()).status, 'available');
  response = new Response(null, { status: 403 });
  await assert.rejects(update.check(), /HTTP 403/);
  await assert.rejects(update.download());
});

test('a rate-limited update check can still open the official releases page', async () => {
  const opened = [];
  const update = new AppReleaseUpdate({
    request: async () => new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
    open: async url => opened.push(url),
  });
  await assert.rejects(update.check(), /\u68c0\u67e5\u9891\u7387/);
  await assert.rejects(update.download());
  await update.openReleases();
  assert.deepEqual(opened, ['https://github.com/LevyDeng/ai-team/releases']);
});

test('one-click updating requires a supported package and GitHub verification metadata', async () => {
  const unverified = asset('v0.2.0', '0.2.0', { size: 42 });
  let next = unverified;
  const update = new AppReleaseUpdate({
    version: '0.1.1', directory: 'portable-folder',
    request: async () => Response.json(release('v0.2.0', [next])),
  });
  assert.equal((await update.check()).direct, false);
  await assert.rejects(update.prepare());
  next = { ...unverified, digest: 'sha256:' + '0'.repeat(64), size: 1024 ** 3 + 1 };
  assert.equal((await update.check()).direct, false);
  next = { ...next, size: 42 };
  assert.equal((await update.check()).direct, true);
});

test('updater streams verified bytes from the GitHub asset CDN and rejects tampered assets', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-team-update-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const body = Buffer.from('valid zip fixture bytes');
  const digest = createHash('sha256').update(body).digest('hex');
  const url = asset('v0.2.0', '0.2.0').browser_download_url;
  let destination = 'https://release-assets.githubusercontent.com/example';
  const update = new AppReleaseUpdate({ request: async (input, options) => {
    assert.equal(options.redirect, 'manual');
    return input === url ? new Response(null, { status: 302, headers: { Location: destination } }) : new Response(body);
  } });
  const target = { url, digest, size: body.length };
  const file = path.join(directory, 'valid.zip');
  await update.fetchPackage(target, file);
  assert.deepEqual(await fs.readFile(file), body);
  await assert.rejects(update.fetchPackage({ ...target, digest: '0'.repeat(64) }, path.join(directory, 'invalid.zip')), /verification/);
  await assert.rejects(update.fetchPackage({ ...target, size: body.length - 1 }, path.join(directory, 'too-big.zip')), /size/);
  destination = 'https://example.com/asset.zip';
  await assert.rejects(update.fetchPackage(target, path.join(directory, 'untrusted.zip')), /redirect/);
});

test('pending update claims only its own restarted app and records acceptance durably', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-team-update-boot-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const id = 'a1a1a1a1-1111-1111-1111-a1a1a1a1a1a1';
  const base = path.join(directory, '.ai-team-update');
  await fs.mkdir(base);
  await fs.writeFile(path.join(base, 'active.json'), JSON.stringify({ id }));
  assert.ok(portableBoot(directory, []).recovery);
  const boot = portableBoot(directory, ['--portable-update=' + id]);
  assert.equal(boot.accepted(), false);
  await fs.writeFile(path.join(base, 'result.json'), JSON.stringify({ status: 'installed', id: 'other' }));
  assert.equal(boot.accepted(), false);
  await fs.writeFile(path.join(base, 'result.json'), JSON.stringify({ status: 'installed', id }));
  assert.equal(boot.accepted(), true);
});

const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { manifestPath, depsPath, writeRuntimeManifest, stageRuntime } = require('../workbench/portable-runtime.cjs');

const specAsset = (tag, name, bytes) => ({
  name, state: 'uploaded', browser_download_url: downloads + tag + '/' + name,
  size: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
});
async function put(root, relative, bytes) {
  const name = path.join(root, relative);
  await fs.mkdir(path.dirname(name), { recursive: true });
  await fs.writeFile(name, bytes);
}
async function fixtureRuntime(directory) {
  for (const [name, bytes] of Object.entries({
    'ai-team.exe': randomBytes(32768),
    'resources.pak': 'portable runtime',
    'locales/en-US.pak': 'runtime locale',
    [depsPath + '/node-pty/package.json']: '{"name":"node-pty"}',
  })) await put(directory, name, bytes);
  return writeRuntimeManifest(directory);
}
test('Runtime reuse checks actual bytes, copies only listed dependencies, and rejects a mismatched manifest', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-team-runtime-check-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const old = path.join(dir, 'old'), stage = path.join(dir, 'stage');
  const id = await fixtureRuntime(old);
  await put(old, depsPath + '/.package-lock.json', '{"version":"0.1.16"}');
  assert.equal(await writeRuntimeManifest(old), id);
  await put(old, depsPath + '/not-in-release.txt', 'do not copy');
  await put(stage, manifestPath, await fs.readFile(path.join(old, manifestPath)));
  await stageRuntime(old, stage, id);
  assert.match(await fs.readFile(path.join(stage, depsPath, 'node-pty/package.json'), 'utf8'), /node-pty/);
  await assert.rejects(fs.access(path.join(stage, depsPath, 'not-in-release.txt')));
  await assert.rejects(stageRuntime(old, stage, '0'.repeat(64)), /does not match/);
  const damagedStage = path.join(dir, 'damaged');
  await put(damagedStage, manifestPath, await fs.readFile(path.join(old, manifestPath)));
  await put(old, depsPath + '/node-pty/package.json', '{"name":"changed"}');
  await assert.rejects(stageRuntime(old, damagedStage, id), /verification/);
});

test('Windows staging skips versions with a complete app-only snapshot and falls back for old or damaged runtimes', { skip: process.platform !== 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-team-skip-update-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const installed = path.join(dir, 'installed');
  const id = await fixtureRuntime(installed);
  const manifest = await fs.readFile(path.join(installed, manifestPath));
  const version = '0.1.20', tag = 'v' + version, name = 'ai-team-' + version + '-win-x64';
  const source = path.join(dir, 'build', name);
  const app = 'resources/app/';
  await put(source, manifestPath, manifest);
  await put(source, app + 'package.json', JSON.stringify({ name: 'ai-team', main: 'desktop/workbench/main.cjs', version }));
  await put(source, app + 'desktop/package.json', JSON.stringify({ name: 'ai-team', version }));
  await put(source, app + 'desktop/workbench/main.cjs', 'new application');
  await put(source, app + 'desktop/workbench/portable-update.ps1', '# updater');
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  async function zip(label) {
    const zipFile = path.join(dir, label + '.zip');
    execFileSync(tar, ['-a', '-cf', zipFile, '-C', path.dirname(source), name]);
    return fs.readFile(zipFile);
  }
  const small = await zip('small');
  for (const p of ['ai-team.exe', 'resources.pak', 'locales/en-US.pak', depsPath + '/node-pty/package.json'])
    await put(source, p, await fs.readFile(path.join(installed, p)));
  const full = await zip('full');
  const fullAsset = specAsset(tag, name + '.zip', full);
  const liteAsset = specAsset(tag, name + '-app-' + id + '.zip', small);
  const calls = [];
  const update = new AppReleaseUpdate({ directory: installed, version: '0.1.9', request: async url => {
    if (url === apiUrl) return Response.json(release(tag, [fullAsset, liteAsset]));
    calls.push(url);
    if (url === fullAsset.browser_download_url) return new Response(full);
    if (url === liteAsset.browser_download_url) return new Response(small);
    assert.fail('Unexpected download');
  } });
  const save = async expected => {
    assert.deepEqual(await update.check(), { status: 'available', version, direct: true });
    await update.prepare();
    const folder = path.join(update.prepared.job, name);
    const paths = (await fs.readFile(path.join(update.prepared.job, 'paths.txt'), 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/);
    assert.equal(paths.includes('ai-team.exe'), expected === 'full');
    assert.ok(paths.includes('resources/app/desktop'));
    assert.equal(await fs.readFile(path.join(folder, app, 'desktop/workbench/main.cjs'), 'utf8'), 'new application');
    assert.match(await fs.readFile(path.join(folder, depsPath, 'node-pty/package.json'), 'utf8'), /node-pty/);
    await update.close();
    update.prepared = undefined;
  };
  await put(installed, app + '.runtime/workbench/workspace.sqlite', 'original user database');
  await put(installed, app + '.env', 'original user config');
  await save('small');
  assert.deepEqual(calls.splice(0), [liteAsset.browser_download_url]);
  const exe = path.join(installed, 'ai-team.exe');
  await fs.writeFile(exe, 'bad runtime bytes');
  await save('full');
  assert.deepEqual(calls.splice(0), [liteAsset.browser_download_url, fullAsset.browser_download_url]);
  await fs.unlink(path.join(installed, manifestPath));
  await save('full');
  assert.deepEqual(calls, [fullAsset.browser_download_url]);
  assert.equal(await fs.readFile(path.join(installed, app + '.runtime/workbench/workspace.sqlite'), 'utf8'), 'original user database');
  assert.equal(await fs.readFile(path.join(installed, app + '.env'), 'utf8'), 'original user config');
});

test('The updater prefers the full asset with the new name and still recognizes the legacy alias', async () => {
  const opened = [];
  const tag = 'v0.1.20', version = '0.1.20';
  const legacy = asset(tag, version);
  const full = specAsset(tag, 'ai-team-0.1.20-full.zip', Buffer.from('verified'));
  const mac = specAsset(tag, 'ai-team-0.1.99-macos-arm64-full.zip', Buffer.from('another platform'));
  let assets = [legacy, mac, full];
  const update = new AppReleaseUpdate({
    version: '0.1.15',
    request: async () => Response.json(release(tag, assets)),
    open: async url => opened.push(url),
  });
  assert.equal((await update.check()).version, version);
  await update.download();
  assets = [full, legacy];
  await update.check();
  await update.download();
  assets = [legacy];
  await update.check();
  await update.download();
  assert.deepEqual(opened, [full.browser_download_url, full.browser_download_url, legacy.browser_download_url]);
});

test('Mac source update checks the stable release tag even without any Windows assets', async () => {
  const statuses = [], opened = [];
  let requests = 0;
  let published = release('v0.2.0', []);
  const update = new AppReleaseUpdate({
    version: '0.1.9', sourceBuild: 'zip',
    request: async url => { assert.equal(url, apiUrl); requests++; return Response.json(published); },
    open: async url => opened.push(url), changed: () => statuses.push(update.sourceStatus.status),
  });
  assert.deepEqual(await Promise.all([update.check(), update.check()]), [
    { status: 'available', version: '0.2.0' }, { status: 'available', version: '0.2.0' },
  ]);
  assert.equal(requests, 1);
  assert.deepEqual(statuses, ['checking', 'available']);
  await assert.rejects(update.download());
  await assert.rejects(update.prepare());
  assert.deepEqual(opened, []);
  await update.openReleases();
  assert.deepEqual(opened, ['https://github.com/LevyDeng/ai-team/releases']);
  published = { ...release('v1.0.0', []), prerelease: true };
  assert.deepEqual(await update.check(), { status: 'no-release' });
  published = release('v0.1.8', []);
  assert.deepEqual(await update.check(), { status: 'current', version: '0.1.8' });
});

test('startup checks Mac source once and surfaces network failure without opening or staging anything', async () => {
  let requests = 0;
  const checked = Promise.withResolvers();
  const update = new AppReleaseUpdate({
    version: '0.1.9', sourceBuild: 'git', open: () => assert.fail('Background check opened a link'),
    request: async () => { requests++; throw new Error('offline'); },
    changed: () => { if (update.sourceStatus.status === 'error') checked.resolve(update.sourceStatus); },
  });
  // The real startup timer is intentionally unreferenced.
  const keepAlive = setTimeout(() => checked.reject(new Error('startup check did not finish')), 2000);
  try {
    update.scheduleSourceCheck(0);
    update.scheduleSourceCheck(0);
    assert.match((await checked.promise).error, /GitHub/);
    assert.equal(requests, 1);
  } finally { clearTimeout(keepAlive); await update.close(); }
});
