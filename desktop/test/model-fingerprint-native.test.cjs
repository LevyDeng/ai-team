const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const child = require('node:child_process');

test('Native fingerprint uses ephemeral Codex and Claude turns without reading or writing a chat', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fingerprint-native-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const spawn = child.spawn;
  const calls = [];
  const fixture = path.join(dir, 'fixture.cjs');
  fs.writeFileSync(fixture, `
    const rl = require('node:readline');
    const args = process.argv.slice(2);
    const print = value => console.log(JSON.stringify(value));
    if (args.includes('login')) { console.log('Logged in using ChatGPT'); }
    else if (args.includes('app-server')) {
      rl.createInterface({input:process.stdin}).on('line', line => {
        const request = JSON.parse(line);
        if (request.id === 1) print({ id: 1, result: {} });
        if (request.id === 2) print({ id: 2, result: { config: { mcp_servers: { sample: {} } } } });
      });
    } else {
      const input = [];
      process.stdin.on('data', chunk => input.push(chunk));
      process.stdin.on('end', () => {
        const text = Buffer.concat(input).toString('utf8');
        if (args.includes('exec')) {
          print({ type: 'turn.started' });
          print({ type: 'item.completed', item: { type: 'agent_message', text } });
          print({ type: 'turn.completed' });
        } else {
          const prompt = JSON.parse(text).message.content[0].text;
          print({ type: 'result', result: prompt });
        }
      });
    }
  `);
  t.mock.method(child, 'spawn', (command, argv, options) => {
    calls.push({ command, argv, options });
    return spawn(process.execPath, [fixture, ...argv], options);
  });
  const { Agents } = require('../workbench/agents.cjs');
  const store = { directory: dir, get(kind) {
    assert.equal(kind, 'locations');
    return { id: 'local', type:'local' };
  } };
  const agents = new Agents(store, {}, {}, () => assert.fail('A detached probe may not emit chat data.'));
  const project = { directories: [{ locationId: 'local', path: dir }] };
  for (const engine of ['codex', 'claude']) {
    const result = await agents.run(null,
      { id:engine, engine, provider:'native', locationId:'local', executable:process.execPath, model:'fixture', permission:'danger-full-access' },
      project, AbortSignal.timeout(10000), false, { moderatorTask:{ kind:'model-fingerprint', prompt:'1, 23, 4' } });
    assert.equal(result.status, 'complete', result.note);
    assert.equal(result.text, '1, 23, 4');
  }
  const codex = calls.find(call => call.argv.includes('exec')).argv;
  assert(codex.includes('--ephemeral') && codex.includes('read-only'));
  assert(codex.includes('features.shell_tool=false'));
  assert(codex.includes('mcp_servers={"sample"={enabled=false}}'));
  const claude = calls.find(call => call.argv.includes('--input-format')).argv;
  assert(claude.includes('--no-session-persistence') && claude.includes('--strict-mcp-config'));
  assert.equal(claude[claude.indexOf('--tools') + 1], '');
  assert.equal(claude[claude.indexOf('--max-turns') + 1], '1');
  assert(calls.every(call => call.options.cwd === dir || call.argv.includes('login')));
});
