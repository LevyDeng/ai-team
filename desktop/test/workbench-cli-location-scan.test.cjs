const assert = require('node:assert/strict');
const test = require('node:test');
const { CliLocationScan } = require('../workbench/cli-location-scan.cjs');

const vps = { id: 'bwg', type: 'ssh', os: 'linux', control: 'ssh', host: 'fixture.invalid' };
const launch = "/opt/My Agent's/claude";
const roles = [
  { id: 'c1', locationId: 'bwg', name: 'Claude main', engine: 'claude', executable: launch },
  { id: 'c2', locationId: 'bwg', name: 'Claude backup', engine: 'claude', executable: launch },
  { id: 'a1', locationId: 'bwg', name: 'AGY', engine: 'antigravity', executable: '~/.local/bin/agy' },
  { id: 'o1', locationId: 'bwg', name: 'Open', engine: 'opencode', executable: '/opt/open/opencode' },
  { id: 'c3', locationId: 'other', name: 'Other Codex', engine: 'codex' },
];
const lookupLine = (index, file) => ['AI_TEAM_CLI_SCAN', index, file].join('\t');

test('a location check verifies exact remote launchers, groups duplicates, and discovers unconfigured Agents', async () => {
  const commands = [];
  const requests = [];
  const store = { state: { locations: [vps], roles } };
  const scan = new CliLocationScan({
    store, resolveLocal: () => '', changed: () => {},
    locations: { exec: async (id, command) => {
      assert.equal(id, 'bwg');
      commands.push(command);
      if (command.includes('uname -m')) {
        assert.match(command, /\/opt\/My Agent/);
        assert.match(command, /entry="\$HOME"\/'\.local\/bin\/agy'/);
        return [
          'ignored banner',
          lookupLine('platform', 'linux_arm64'),
          lookupLine(0, '/usr/local/bin/codex'),
          lookupLine(1, launch), lookupLine(2, launch),
          lookupLine(4, '/opt/open/opencode'),
          lookupLine(6, '/home/fixture/.local/bin/agy'),
          lookupLine(7, '/home/fixture/.local/bin/agy'),
          lookupLine(9, '/usr/local/bin/cursor-agent'),
          lookupLine('complete', '1'),
        ].join('\n');
      }
      assert.match(command, /^env .* --version 2>&1$/);
      if (command.includes('/opt/open/opencode')) throw new Error('timed out');
      if (command.includes('claude')) {
        assert.ok(command.includes("'/opt/My Agent'\"'\"'s/claude' --version"));
        return '2.1.10 (Claude Code)\n';
      }
      if (command.includes('/agy')) {
        assert.match(command, /AGY_CLI_DISABLE_AUTO_UPDATE='true'/);
        return 'Antigravity CLI v1.5.10\n';
      }
      assert.match(command, /\/usr\/local\/bin\/codex/);
      return 'codex-cli 1.2.3\n';
    } },
    fetchLocal: async () => async url => {
      requests.push(url);
      if (url.endsWith('/manifests/linux_arm64.json')) return { ok: true, text: async () => JSON.stringify({
        version: '1.5.20', url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/example.tar.gz',
        sha512: 'a'.repeat(128),
      }) };
      const name = decodeURIComponent(new URL(url).pathname.split('/')[1]);
      assert.ok(['@openai/codex', '@anthropic-ai/claude-code'].includes(name));
      return { ok: true, json: async () => ({ name, version: '2.2.0' }) };
    },
  });

  await scan.check('bwg');
  const { status, rows } = scan.snapshot().bwg;
  assert.equal(status, 'complete');
  const row = id => rows.find(r => r.engine === id);
  assert.deepEqual(row('claude').roles, ['Claude main', 'Claude backup']);
  assert.equal(row('claude').file, launch);
  assert.equal(row('claude').available, true);
  assert.equal(row('opencode').status, 'version_unknown');
  assert.equal(row('codex').unconfigured, true);
  assert.equal(row('antigravity').latest, '1.5.20');
  assert.equal(row('antigravity').unconfigured, false);
  assert.equal(row('cursor').unconfigured, true);
  assert.equal(row('cursor').supported, false);
  assert.equal(commands.length, 5);
  assert.equal(requests.length, 3);
});

test('connection failures are isolated and stale results are not shown after switching host', async () => {
  const store = { state: { locations: [{ ...vps }], roles: [] } };
  const scan = new CliLocationScan({ store, changed: () => {},
    locations: { exec: async () => { throw new Error('SSH unreachable'); } },
  });
  await scan.check('bwg');
  assert.equal(scan.snapshot().bwg.status, 'failed');
  store.state.locations[0].host = 'different.invalid';
  assert.equal(scan.snapshot().bwg, undefined);
  store.state.locations[0].os = 'windows';
  await assert.rejects(scan.check('bwg'), /不支持/);
});

test('local discovery keeps configured external and unconfigured installed choices separate', async () => {
  const base = process.platform === 'win32' ? 'C:/fixture' : '/fixture';
  const configured = base + '/claude';
  const store = { state: { locations: [{ id: 'local', type: 'local' }],
    roles: [{ id: 'c1', locationId: 'local', engine: 'claude', name: 'My Claude', executable: configured }] } };
  const scan = new CliLocationScan({ store, changed: () => {},
    locations: { exec: async () => assert.fail('local check should not use SSH') },
    resolveLocal: ({ engine, executable }) => engine === 'custom-acp' ? '' : executable || (engine === 'claude' || engine === 'dsh' ? base + '/bin/' + engine : ''),
    probeLocal: async file => file === configured ? 'v1.1.0' : file.endsWith('/dsh') ? 'dsh v0.2.2-rc.5' : 'v1.2.0',
    fetchLocal: async () => async () => { throw new Error('registry unavailable'); },
  });
  await scan.check('local');
  const { rows } = scan.snapshot().local;
  assert.deepEqual(rows.map(r => [r.engine, r.installed, r.unconfigured]), [
    ['claude', '1.1.0', false], ['claude', '1.2.0', true], ['dsh', '0.2.2-rc.5', true],
  ]);
});


test('the read-only SSH probe works through a shell with a space in the executable path', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'bin', 'bash.exe') : '/bin/bash';
  if (!fs.existsSync(bash)) return t.skip('POSIX shell unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-cli-scan-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bin = path.join(directory, 'Agent Tools');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), "#!/bin/sh\n[ \"$DISABLE_AUTOUPDATER\" = 1 ] && [ \"$1\" = --version ] && printf '%s\\n' '2.1.10 (Claude Code)'\n", { mode: 0o755 });
  const setup = 'cd "$1" || exit 1\nexport PATH="$PWD/Agent Tools"\nuname() { echo x86_64; }\nldd() { :; }\ngrep() { return 1; }\nenv() { /usr/bin/env "$@"; }\n';
  const scan = new CliLocationScan({
    store: { state: { locations: [vps], roles: [] } }, changed: () => {},
    locations: { exec: async (_, command) => execFileSync(bash, ['--noprofile', '--norc', '-c', setup + command, 'fixture', directory], { encoding: 'utf8', timeout: 5000 }) },
    fetchLocal: async () => async () => ({ ok: false }),
  });
  await scan.check('bwg');
  const scanResult = scan.snapshot().bwg;
  assert.equal(scanResult.status, 'complete');
  assert.deepEqual(scanResult.rows.map(r => [r.engine, r.installed, r.unconfigured]), [['claude', '2.1.10', true]]);
  assert.match(scanResult.rows[0].file, /\/Agent Tools\/claude$/);
});


test('a bulk scan skips disabled versions, discovers unconfigured CLIs and preserves rows on a manual Agent check', async () => {
  const base = process.platform === 'win32' ? 'C:/fixture' : '/fixture';
  const state = { locations: [{ id: 'local', type: 'local' }], roles: [
    { id: 'k1', locationId: 'local', name: 'My Kimi', engine: 'kimi', enabled: false },
  ] };
  const probes = [];
  const scan = new CliLocationScan({
    store: { state }, changed: () => {},
    resolveLocal: ({ engine }) => ['kimi', 'codex'].includes(engine) ? base + '/' + engine : '',
    probeLocal: async file => { probes.push(file); return 'v1.1.0'; },
    fetchLocal: async () => async () => ({ ok: false }),
  });
  await scan.check('local');
  assert.deepEqual(probes, [base + '/codex']);
  let { rows } = scan.snapshot().local;
  assert.deepEqual(rows.map(r => [r.engine, r.disabled, r.unconfigured, r.installed]), [
    ['codex', false, true, '1.1.0'], ['kimi', true, false, undefined],
  ]);
  await scan.check('local', 'kimi');
  assert.deepEqual(probes, [base + '/codex', base + '/kimi']);
  rows = scan.snapshot().local.rows;
  assert.deepEqual(rows.map(r => [r.engine, r.installed]), [['codex', '1.1.0'], ['kimi', '1.1.0']]);
});
