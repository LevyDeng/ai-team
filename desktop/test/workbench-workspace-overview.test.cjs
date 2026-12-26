const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Store } = require('../workbench/store.cjs');
const { Agents } = require('../workbench/agents.cjs');
const { createTools } = require('../workbench/mcp-tools.cjs');
const { createOverviewTools } = require('../workbench/workspace-overview.cjs');
const { readOverview } = require('../workbench/workspace-db.cjs');
const { Skills } = require('../workbench/skills.cjs');
const { expose, route } = require('../reverse-routes.cjs');
const moderator = require('../workbench/moderator.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-overview-'));
  const store = new Store(directory, directory);
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  const [first, second] = store.state.roles;
  Object.assign(first, { name: 'Planner', persona: 'HIDDEN_PERSONA' });
  Object.assign(second, { name: 'Tester' });
  const home = store.saveProject({ ...store.state.projects[0], name: 'Home' });
  const project = (name, overviewPrivate = false) => store.saveProject({ name, roleIds: [first.id, second.id],
    directories: [{ locationId: 'local', path: path.join(directory, 'HIDDEN_PATH') }], overviewPrivate });
  const other = project('Design');
  const empty = project('Research');
  const hidden = project('HIDDEN_PROJECT', true);
  const add = (project, name, roleIds = [first.id]) => store.createChat({ projectId: project.id, name, roleIds });
  const source = add(home, 'Source');
  const target = add(other, 'Design review', [second.id, first.id]);
  const closed = add(other, 'HIDDEN_DISBANDED');
  closed.disbandedAt = 1;
  const privateChat = add(hidden, 'HIDDEN_CHAT');
  store.message(target.id, { kind: 'user', status: 'accepted', text: 'HIDDEN_TEXT' });
  store.message(target.id, { kind: 'assistant', status: 'complete', text: 'HIDDEN_RESPONSE', roleId: second.id,
    note: 'HIDDEN_NOTE', terminal: 'HIDDEN_TERMINAL', activities: [{ title: 'HIDDEN_ACTIVITY' }] });
  Object.assign(target, {
    draft: 'HIDDEN_DRAFT', roleDuties: { [first.id]: 'HIDDEN_DUTY' },
    scheduledTasks: [{ kind: 'message', value: { text: 'HIDDEN_SCHEDULE' } }],
    inputQueue: [{ state: 'pending', value: { text: 'HIDDEN_QUEUE' } }],
    lastDiscussion: { state: 'answered', rounds: 1, maxRounds: 1, reason: 'HIDDEN_REASON', at: 1 },
    workflowRuns: [{ type: 'goal', status: 'running', round: 2, maxRounds: 5, title: 'Goal title',
      goal: 'HIDDEN_GOAL', baseSnapshot: { messages: [{ text: 'HIDDEN_BACKGROUND' }] },
      tasks: [{ status: 'done', title: 'HIDDEN_DONE' }, { status: 'blocked', title: 'Need feedback', note: 'HIDDEN_TASK_NOTE' }] }],
    updatedAt: 300,
  });
  source.updatedAt = 100;
  store.save();
  const controller = new AbortController();
  const tools = (db = store, chat = source, roleId = first.id) => createOverviewTools({
    store: db, projectId: chat.projectId, chatId: chat.id, roleId, signal: controller.signal,
  });
  const settings = mode => store.saveSettings({ ...store.state.settings, workspaceOverview: mode });
  return { store, directory, first, second, home, other, empty, hidden, source, target, privateChat, closed, add, tools, settings, controller };
}

function executor(store) {
  return {
    state: structuredClone(store.state),
    readOverview(action) {
      const db = new DatabaseSync(store.file, { readOnly: true });
      try { return readOverview(db, action); } finally { db.close(); }
    },
  };
}

function discussion(store, chat, text) {
  store.message(chat.id, { kind: 'user', status: 'accepted', summary: true, text: 'HIDDEN_SUMMARY_REQUEST' });
  return store.message(chat.id, { kind: 'assistant', status: 'complete', text, roleId: chat.roleIds[0] });
}

function checkRedaction(value) {
  assert.doesNotMatch(JSON.stringify(value), /HIDDEN_/);
}

test('overview pages visible projects, includes empty projects, and searches active conversations by name and role', t => {
  const { store, other, empty, target, source, tools, first, second } = fixture(t);
  second.enabled = false;
  store.save();
  const previous = JSON.stringify(store.state);
  for (const view of [tools(), tools(executor(store))]) {
    const firstPage = view.call('workspace_overview', { limit: 1 });
    assert.equal(firstPage.mode, 'metadata');
    assert.equal(firstPage.total, 3);
    assert.equal(firstPage.nextOffset, 1);
    assert.deepEqual(firstPage.projects, [{ projectId: other.id, name: other.name, current: false, chatCount: 1, updatedAt: 300 }]);
    const next = view.call('workspace_overview', { offset: firstPage.nextOffset });
    assert.equal(next.nextOffset, null);
    assert.equal(next.projects[0].current, true);
    assert.equal(next.projects[1].projectId, empty.id);
    assert.equal(next.projects[1].chatCount, 0);
    assert.equal(next.projects[1].updatedAt, null);
    assert.deepEqual(view.call('workspace_overview', { query: ' reSeArCh ' }).projects, [next.projects[1]]);
    assert.deepEqual(view.call('project_chats', { projectId: empty.id }).chats, []);
    const matches = view.call('project_chats', { query: 'TESTER' });
    assert.equal(matches.total, 1);
    assert.equal(matches.chats[0].chatId, target.id);
    assert.equal(matches.chats[0].status, 'running');
    assert.deepEqual(matches.chats[0].participants, [{ id: second.id, name: 'Tester', enabled: false },
      { id: first.id, name: 'Planner', enabled: true }]);
    assert.equal(view.call('project_chats', { query: 'review', projectId: other.id }).total, 1);
    assert.equal(view.call('project_chats', { query: 'hidden' }).total, 0);
    const list = view.call('project_chats', { limit: 1 });
    const last = view.call('project_chats', { limit: 1, offset: list.nextOffset });
    assert.equal(last.chats[0].chatId, source.id);
    assert.equal(last.chats[0].current, true);
    const info = view.call('chat_overview', { chatId: target.id });
    assert.equal(info.pendingInputs, 1);
    assert.equal(info.scheduledTasks, 1);
    assert.equal(info.workflow.completedTasks, 1);
    assert.equal(info.workflow.taskCount, 2);
    assert.equal(info.workflow.openTasks, undefined);
    assert.equal(info.workflow.title, undefined);
    assert.equal(info.summary, undefined);
    checkRedaction([firstPage, next, list, last, matches, info]);
  }
  assert.equal(JSON.stringify(store.state), previous);
});

test('summary access is explicit and only exposes bounded dedicated summaries and unfinished goal titles', t => {
  const { store, target, tools, settings } = fixture(t);
  const text = 'Reviewed designs. ' + '🌐'.repeat(900);
  const reply = discussion(store, target, text);
  store.message(target.id, { kind: 'user', status: 'accepted', text: 'HIDDEN_RECENT' });
  const views = [tools(), tools(executor(store))];
  const details = view => view.call('chat_overview', { chatId: target.id });
  const search = (view, query) => view.call('project_chats', { query }).chats.map(chat => chat.chatId);
  for (const view of views) {
    assert.equal(details(view).summary, undefined);
    assert.deepEqual(search(view, 'reviewed designs'), []);
  }
  settings('summary');
  for (const view of views) {
    const info = details(view);
    assert.equal(info.summary.source, 'discussion');
    assert.equal(info.summary.at, reply.at);
    assert.equal(info.summary.text, [...text].slice(0, 799).join('') + '…');
    assert.deepEqual(info.workflow.openTasks, [{ status: 'blocked', title: 'Need feedback' }]);
    assert.equal(info.workflow.title, 'Goal title');
    assert.deepEqual(search(view, 'reviewed designs'), [target.id]);
    assert.deepEqual(search(view, 'HIDDEN_RECENT'), []);
    const list = view.call('project_chats', { projectId: target.projectId });
    assert.equal(list.chats[0].summary.text, [...text].slice(0, 159).join('') + '…');
    checkRedaction([list, info]);
  }
  target.relayReplies = false;
  store.save();
  for (const view of views) {
    assert.equal(details(view).summary, undefined);
    assert.deepEqual(search(view, 'reviewed designs'), []);
    assert.equal(details(view).workflow.openTasks, undefined);
  }
  target.relayReplies = true;
  for (const invalid of [{ status: 'failed' }, { branchContext: true }, { nativeTerminalId: 'terminal' },
    { moderatorTask: 'review' }, { kind: 'skill' }, { taskOutputOnly: true }, { workflowRunId: 'internal' },
    { text: 'password: HIDDEN_PASSWORD' }]) {
    const prior = { ...reply };
    Object.assign(reply, invalid);
    store.save();
    for (const view of views) assert.equal(details(view).summary, null);
    for (const key of Object.keys(invalid)) delete reply[key];
    Object.assign(reply, prior);
  }
});

test('moderator summaries require valid public sources and current compression permissions', t => {
  const { store, target, first, tools, settings } = fixture(t);
  target.moderatorRoleId = first.id;
  for (let i = 0; i < 14; i++) store.message(target.id, { kind: 'user', status: 'accepted', text: 'HIDDEN_ORIGINAL'.repeat(350) });
  const plan = moderator.plan('compact', first, target);
  moderator.commit(target, plan, { summary: 'Verified prior decisions' }, first.id);
  settings('summary');
  const views = [tools(), tools(executor(store))];
  const summary = view => view.call('chat_overview', { chatId: target.id }).summary;
  for (const view of views) assert.deepEqual(summary(view), {
    source: 'moderator', at: target.moderatorMemory.at, text: 'Verified prior decisions',
  });
  target.moderatorCompression = false;
  store.save();
  for (const view of views) assert.equal(summary(view), null);
  target.moderatorCompression = true;
  target.messages[0].text = 'Edited source';
  store.save();
  for (const view of views) assert.equal(summary(view), null);
});

test('scope, disbandment, private projects and cancellation are rechecked on open bridges and disconnected executor snapshots', t => {
  const { store, home, other, first, source, target, privateChat, hidden, closed, tools, settings, controller } = fixture(t);
  const worker = executor(store);
  const views = [tools(), tools(worker)];
  for (const view of views) {
    assert.throws(() => view.call('project_chats', { projectId: hidden.id }), /不存在或不可见/);
    for (const chatId of [closed.id, privateChat.id, 'unknown']) {
      assert.throws(() => view.call('chat_overview', { chatId }), /不存在或不可见/);
    }
    assert.equal(view.call('workspace_overview').total, 3);
  }
  assert.deepEqual(tools(store, source, 'guest').list(), []);
  assert.equal(tools(store, source, 'guest').instruction, '');
  assert.deepEqual(tools(worker, privateChat).call('workspace_overview').projects.map(p => p.projectId), [hidden.id]);
  store.saveProject({ ...other, overviewPrivate: true });
  for (const view of views) assert.throws(() => view.call('chat_overview', { chatId: target.id }), /不可见/);
  store.saveProject({ ...home, overviewPrivate: true });
  for (const view of views) assert.equal(view.call('workspace_overview').total, 1);
  settings('off');
  assert.equal(tools().instruction, '');
  const forbidden = () => {
    for (const view of views) {
      assert.deepEqual(view.list(), []);
      assert.throws(() => view.call('workspace_overview'), /无法查看/);
    }
  };
  forbidden();
  settings('metadata');
  first.enabled = false;
  store.save();
  forbidden();
  first.enabled = true;
  source.roleIds = [];
  store.save();
  forbidden();
  source.roleIds = [first.id];
  store.save();
  controller.abort();
  forbidden();
});

test('strict schemas reject unsupported lookups and invalid pages', t => {
  const view = fixture(t).tools();
  for (const args of [null, [], 'raw', { limit: 0 }, { limit: 21 }, { offset: -1 }, { offset: 0.2 },
    { query: 'a'.repeat(101) }, { query: [] }, { includeMessages: true }, { chatId: 'x' }]) {
    assert.throws(() => view.call('workspace_overview', args), /参数无效/);
  }
  for (const args of [{}, { chatId: '' }, { chatId: 3 }, { chatId: 'x', offset: 1 }]) {
    assert.throws(() => view.call('chat_overview', args), /参数无效/);
  }
  assert.throws(() => view.call('project_chats', { projectId: ' ' }), /参数无效/);
  assert.throws(() => view.call('chat_history_read'), /参数无效/);
});

test('live MCP discovery works without skills and uses the same read-only scope over a forwarded connection', async t => {
  const { store, tools, target, other, settings } = fixture(t);
  const bridge = await createTools({ directories: [] }, store, {}, { overview: tools() });
  t.after(() => bridge.close());
  const sockets = new Set();
  const client = {
    forwardIn(host, port, done) {
      this.server = net.createServer(socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        route(client, { destIP: host, destPort: this.server.address().port }, () => socket, () => socket.destroy());
      });
      this.server.listen(port, host, () => done(null, this.server.address().port));
    },
    unforwardIn(_host, _port, done) { this.server.close(done); },
  };
  const forwarded = await expose(client, bridge);
  t.after(() => {
    forwarded.close();
    for (const socket of sockets) socket.destroy();
  });
  async function rpc(server, method, params) {
    const response = await fetch(server.url, { method: 'POST',
      headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  }
  for (const server of [bridge, forwarded]) {
    const { tools: listed } = await rpc(server, 'tools/list');
    assert.deepEqual(listed.map(item => item.name), ['workspace_overview', 'project_chats', 'chat_overview']);
    assert(listed.every(item => item.annotations.readOnlyHint && !item.inputSchema.additionalProperties));
    for (const [name, args] of [['workspace_overview', {}], ['project_chats', { projectId: other.id }], ['chat_overview', { chatId: target.id }]]) {
      const result = await rpc(server, 'tools/call', { name, arguments: args });
      assert.deepEqual(JSON.parse(result.content[0].text), JSON.parse(JSON.stringify(tools().call(name, args))));
      checkRedaction(result);
    }
  }
  settings('off');
  assert.deepEqual((await rpc(bridge, 'tools/list')).tools, []);
  assert.equal((await rpc(forwarded, 'tools/call', { name: 'workspace_overview' })).isError, true);
  assert.equal(await createTools({ directories: [] }, store, {}, { overview: tools() }), null);
});

test('a real ACP participant queries the workspace on demand without receiving project listings in the prompt', async t => {
  const { store, source, first, home, controller } = fixture(t);
  const role = store.saveRole({ ...first, id: undefined, name: 'Workspace fixture', engine: 'codebuddy', provider: 'native',
    executable: path.join(__dirname, 'fixtures/acp-agent.cjs'), model: 'fixture-model', permission: 'read-only',
    codexLoginSource: 'isolated', allowLocationTools: false });
  store.saveChat({ ...source, roleIds: [role.id] });
  const user = store.message(source.id, { kind: 'user', status: 'accepted', text: 'WORKSPACE_OVERVIEW_FIXTURE' });
  const agents = new Agents(store, { get: () => '' }, {}, () => {});
  try {
    const result = await agents.run(source.id, role, home, controller.signal, false, { taskId: user.id });
    assert.equal(result.status, 'complete', result.note);
    assert.equal(result.text, 'Design / Design review / running');
  } finally { agents.close(); }
});

test('handoff respects both sides of project privacy, guessed IDs and retries without consuming the discovery budget', async t => {
  const { store, source, target, home, other, first, second, tools, settings, add } = fixture(t);
  const local = add(home, 'Home review');
  const service = new Skills({ store, vault: { has: () => false, get: () => '' } });
  t.after(() => service.close());
  const scope = service.scope(source.id, first.id, 'task');
  const search = () => service.call(scope, 'skill_handoff_targets', { query: 'review' });
  const lookup = () => service.call(scope, 'skill_handoff_targets', { targetChatId: target.id });
  const prepare = (requestId, chat = target, role = second) => service.call(scope, 'skill_handoff_prepare', {
    requestId, targetChatId: chat.id, recipientIds: [role.id], prompt: 'Verify the design.',
  });
  assert.equal((await search()).targets.length, 2);
  for (let index = 0; index < 20; index++) add(home, 'Design review');
  assert(!(await search()).targets.some(chat => chat.chatId === target.id));
  assert.deepEqual((await lookup()).targets.map(chat => chat.chatId), [target.id]);
  for (let i = 0; i < 5; i++) tools().call('project_chats');
  assert.equal(service.begin(scope.taskId).used, 0);
  const proposed = await prepare('first');
  assert.equal(proposed.status, 'ready_for_review');
  assert.equal(target.draft, 'HIDDEN_DRAFT');
  assert.equal(target.messages.length, 2);
  store.saveProject({ ...other, overviewPrivate: true });
  assert.deepEqual((await lookup()).targets, []);
  await assert.rejects(prepare('first'), /不可见/);
  await assert.rejects(prepare('guessed'), /不可见/);
  store.saveProject({ ...other, overviewPrivate: false });
  store.saveProject({ ...home, overviewPrivate: true });
  await assert.rejects(prepare('from-private'), /不可见/);
  store.saveProject({ ...home, overviewPrivate: false });
  settings('off');
  await assert.rejects(prepare('disabled'), /不可见/);
  assert.equal(service.begin(scope.taskId).used, 1);
  assert.equal((await prepare('internal', local, first)).status, 'ready_for_review');
  assert.equal(source.messages.length, 2);
});

test('visibility changes persist, survive partial preference edits and roll back on failure', t => {
  const { directory, store, settings, other } = fixture(t);
  settings('summary');
  store.saveSettings({ keepAwake: false, maxJobs: 2 });
  const updated = store.saveProject({ ...other, overviewPrivate: true });
  const { overviewPrivate, ...partial } = updated;
  assert.equal(overviewPrivate, true);
  store.saveProject(partial);
  for (const value of [null, 'enabled', 1, {}]) {
    assert.throws(() => settings(value), /总览/);
    assert.throws(() => store.saveProject({ ...other, overviewPrivate: value }), /私有项目/);
  }
  const save = store.save;
  store.save = () => { throw new Error('Fixture write failure'); };
  assert.throws(() => settings('off'), /Fixture write failure/);
  assert.throws(() => store.saveProject({ ...other, overviewPrivate: false }), /Fixture write failure/);
  store.save = save;
  const restored = new Store(directory, directory);
  try {
    for (const current of [store, restored]) {
      assert.equal(current.state.settings.workspaceOverview, 'summary');
      assert.equal(current.state.settings.maxJobs, 2);
      assert.equal(current.get('projects', other.id).overviewPrivate, true);
    }
  } finally { restored.close(); }
});
