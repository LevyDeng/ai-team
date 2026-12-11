const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { SourceUpdate } = require('../workbench/source-update.cjs');
const { connectSourceGit } = require('../workbench/source-git-connect.cjs');

function git(dir, ...args) {
  return execFileSync('git', args, {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  }).trim();
}

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-team-git-update-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const origin = path.join(dir, 'official repo');
  const clone = path.join(dir, 'user checkout');
  await fs.mkdir(path.join(origin, 'desktop'), { recursive: true });
  git(origin, 'init', '-b', 'main');
  const commit = (where, message) => git(where, '-c', 'user.email=test@example.invalid', '-c', 'user.name=Fixture', '-c', 'commit.gpgsign=false', 'commit', '-m', message);
  const version = (where, v) => fs.writeFile(path.join(where, 'desktop/package.json'), JSON.stringify({ version: v }));
  await fs.writeFile(path.join(origin, '.gitignore'), '.runtime/\n.env\n');
  await fs.writeFile(path.join(origin, 'ai-team.command'), '#!/usr/bin/env bash\n');
  await version(origin, '0.1.0');
  git(origin, 'add', '.');
  commit(origin, 'initial release');
  git(origin, 'tag', 'v0.1.0');
  git(dir, 'clone', origin, clone);
  await fs.mkdir(path.join(clone, '.runtime'));
  await fs.writeFile(path.join(clone, '.runtime/user-data'), 'fixture database');
  await fs.writeFile(path.join(clone, '.env'), 'fixture config');
  await version(origin, '0.2.0');
  git(origin, 'add', '.');
  commit(origin, 'official update');
  git(origin, 'tag', 'v0.2.0');
  const release = git(origin, 'rev-parse', 'HEAD');
  await version(origin, '0.3.0');
  git(origin, 'add', '.');
  commit(origin, 'unreleased main');
  const url = git(clone, 'remote', 'get-url', 'origin');
  return { origin, clone, commit, release, version, updater: new SourceUpdate(clone, { test: value => value === url }) };
}

const target = { tag: 'v0.2.0', version: '0.2.0' };

test('Mac Git updater fast-forwards only to the official release tag without touching user data', async t => {
  const { clone, release, updater } = await fixture(t);
  const head = git(clone, 'rev-parse', 'HEAD');
  const plan = await updater.prepare(target);
  assert.deepEqual(plan, { head, target: release });
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
  assert.equal(git(clone, 'for-each-ref', 'refs/ai-team/update/'), '');
  updater.apply(plan);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), release);
  assert.equal(git(clone, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(await fs.readFile(path.join(clone, '.runtime/user-data'), 'utf8'), 'fixture database');
  assert.equal(await fs.readFile(path.join(clone, '.env'), 'utf8'), 'fixture config');
});

test('Mac Git updater leaves local changes alone before fetch and if they appear before the merge', async t => {
  const { clone, version, updater } = await fixture(t);
  const head = git(clone, 'rev-parse', 'HEAD');
  const plan = await updater.prepare(target);
  await version(clone, '0.1.1');
  await assert.rejects(updater.prepare(target), /未提交修改/);
  assert.throws(() => updater.apply(plan), /未提交修改/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
  assert.equal(JSON.parse(await fs.readFile(path.join(clone, 'desktop/package.json'), 'utf8')).version, '0.1.1');
});

test('Mac Git updater rejects diverged main, other branches, unapproved remotes and ZIP', async t => {
  const { clone, commit, updater, version } = await fixture(t);
  const zip = path.join(path.dirname(clone), 'ZIP');
  await fs.mkdir(zip);
  await assert.rejects(new SourceUpdate(zip).prepare(target), /源码 ZIP/);
  await assert.rejects(new SourceUpdate(clone).prepare(target), /官方/);
  git(clone, 'switch', '-c', 'dev');
  await assert.rejects(updater.prepare(target), /官方/);
  git(clone, 'switch', 'main');
  await version(clone, '0.1.1');
  git(clone, 'add', '.');
  commit(clone, 'user changes');
  const head = git(clone, 'rev-parse', 'HEAD');
  await assert.rejects(updater.prepare(target), /无法直接快进/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
});

test('Mac Git updater rejects a mismatched tag and refuses to replace an ignored local file', async t => {
  const { clone, origin, updater, version, commit } = await fixture(t);
  git(origin, 'tag', 'v0.3.1');
  await assert.rejects(updater.prepare({ tag: 'v0.3.1', version: '0.3.1' }), /版本不一致/);
  await version(origin, '0.4.0');
  await fs.writeFile(path.join(origin, '.env'), 'release collision');
  git(origin, 'add', '-f', '.env');
  git(origin, 'add', 'desktop/package.json');
  commit(origin, 'release with ignored file collision');
  git(origin, 'tag', 'v0.4.0');
  const plan = await updater.prepare({ tag: 'v0.4.0', version: '0.4.0' });
  assert.throws(() => updater.apply(plan), /无法快进/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), plan.head);
  assert.equal(await fs.readFile(path.join(clone, '.env'), 'utf8'), 'fixture config');
});

async function archiveFixture(t) {
  const base = await fixture(t);
  const zip = path.join(path.dirname(base.clone), 'unpacked archive');
  await fs.mkdir(path.join(zip, '.runtime'), { recursive: true });
  git(base.clone, 'checkout-index', '--all', '--prefix=' + zip.replaceAll('\\', '/') + '/');
  await fs.writeFile(path.join(zip, '.env'), 'unpacked config');
  await fs.writeFile(path.join(zip, '.runtime', 'user.sqlite'), 'unpacked database');
  return { ...base, zip, url: git(base.clone, 'remote', 'get-url', 'origin') };
}

test('ZIP conversion attaches the exact tagged tree and updates in place without touching local data', async t => {
  const { zip, url, release, origin } = await archiveFixture(t);
  const initial = await fs.readFile(path.join(zip, 'desktop/package.json'));
  const launcher = await fs.readFile(path.join(zip, 'ai-team.command'));
  assert.deepEqual(await connectSourceGit(zip, { url }), { version: '0.1.0' });
  assert.equal(git(zip, 'remote', 'get-url', 'origin'), url);
  assert.equal(git(zip, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main');
  assert.equal(git(zip, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'v0.1.0'));
  assert.equal(git(zip, 'status', '--porcelain'), '');
  assert.deepEqual(await fs.readFile(path.join(zip, 'desktop/package.json')), initial);
  assert.deepEqual(await fs.readFile(path.join(zip, 'ai-team.command')), launcher);
  assert(!(await fs.readdir(zip)).some(name => name.startsWith('.ai-team-git-')));
  const updater = new SourceUpdate(zip, { test: value => value === url });
  updater.apply(await updater.prepare(target));
  assert.equal(git(zip, 'rev-parse', 'HEAD'), release);
  assert.equal(await fs.readFile(path.join(zip, '.env'), 'utf8'), 'unpacked config');
  assert.equal(await fs.readFile(path.join(zip, '.runtime', 'user.sqlite'), 'utf8'), 'unpacked database');
});

test('ZIP conversion refuses a modified source archive and leaves no Git metadata behind', async t => {
  const { zip, url } = await archiveFixture(t);
  const file = path.join(zip, 'ai-team.command');
  await fs.appendFile(file, '# local edit\n');
  await assert.rejects(connectSourceGit(zip, { url }), /不一致/);
  assert(!(await fs.readdir(zip)).some(name => name === '.git' || name.startsWith('.ai-team-git-')));
  assert.match(await fs.readFile(file, 'utf8'), /local edit/);
});

test('ZIP conversion refuses a folder with existing Git metadata or an unrecognized release', async t => {
  const { zip, clone, url, version } = await archiveFixture(t);
  const initial = git(clone, 'rev-parse', 'HEAD');
  await assert.rejects(connectSourceGit(clone, { url }), /已有 Git/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), initial);
  await version(zip, '99.1.0');
  await assert.rejects(connectSourceGit(zip, { url }), /正式版本标签/);
  assert(!(await fs.readdir(zip)).some(name => name === '.git' || name.startsWith('.ai-team-git-')));
});
