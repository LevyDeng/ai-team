const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { AcpClient } = require('../workbench/acp-client.cjs');
const { Approvals } = require('../workbench/codex-app-server.cjs');

function createAcpFixture(role = { name: 'Gemini', engine: 'antigravity', permission: 'workspace-write' }) {
  const child = Object.assign(new EventEmitter(), { stdin: new EventEmitter(), stdout: new EventEmitter() });
  const sent = [];
  child.stdin.write = line => { sent.push(JSON.parse(line)); return true; };
  const approvals = new Approvals();
  const state = { text: '' };
  const client = new AcpClient(child, state, () => {}, role, { approvals, chatId: 'chat-1', redact: x => x });
  const emitFromServer = msg => child.stdout.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'));
  return { child, sent, approvals, state, client, emitFromServer };
}

test('ACP initialize advertises form elicitation when interactive approvals are attached', async () => {
  const { sent, client, emitFromServer } = createAcpFixture();
  const initPromise = client.initialize();
  assert.deepEqual(sent[0].params.clientCapabilities.elicitation, { form: {} });
  emitFromServer({ id: sent[0].id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'Antigravity ACP Server' } } });
  await initPromise;
  client.close();
});

test('ACP elicitation/create renders single-select, multi-select, and boolean questions and returns typed content', () => {
  const { sent, approvals, state, client, emitFromServer } = createAcpFixture();
  emitFromServer({
    id: 42,
    method: 'elicitation/create',
    params: {
      mode: 'form',
      message: '请确认本次发布选项',
      requestedSchema: {
        type: 'object',
        required: ['env', 'checks'],
        properties: {
          env: {
            title: '环境',
            description: '选择部署目标环境',
            type: 'string',
            oneOf: [
              { const: 'staging', title: '预发环境', description: '先在预发验证' },
              { const: 'prod', title: '生产环境', description: '直接发布上线' },
            ],
          },
          checks: {
            title: '检查项',
            description: '勾选需要执行的检查',
            type: 'array',
            items: { type: 'string', enum: ['build', 'test', 'lint'] },
          },
          notify: {
            title: '通知',
            description: '发布后发送通知？',
            type: 'boolean',
          },
          secretKey: {
            title: '密钥',
            description: '输入发布口令',
            type: 'string',
            format: 'password',
          },
        },
      },
    },
  });

  const [card] = approvals.list('chat-1');
  assert.equal(card.kind, 'question');
  assert.equal(card.blocking, true);
  assert.equal(card.role, 'Gemini');
  assert.equal(card.questions.length, 4);
  assert.equal(card.questions[1].multiSelect, true);
  assert.equal(card.questions[2].optional, true);
  assert.equal(card.questions[3].isSecret, true);

  assert.equal(approvals.decide('chat-1', card.id, {
    answers: { env: ['预发环境'], checks: ['build', 'test'], notify: ['是'], secretKey: ['top-secret-pass'] },
  }), true);
  assert.deepEqual(sent.at(-1), {
    jsonrpc: '2.0',
    id: 42,
    result: { action: 'accept', content: { env: 'staging', checks: ['build', 'test'], notify: true, secretKey: 'top-secret-pass' } },
  });

  // Decline returns action: decline and records skipped interaction
  emitFromServer({
    id: 43,
    method: 'elicitation/create',
    params: { mode: 'form', message: '确认删除缓存？', requestedSchema: { type: 'object', properties: {} } },
  });
  const [confirmCard] = approvals.list('chat-1');
  assert.equal(confirmCard.kind, 'approval');
  assert.equal(approvals.decide('chat-1', confirmCard.id, false), true);
  assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', id: 43, result: { action: 'decline' } });

  // Closing client clears pending elicitation cleanly without recording an interaction
  emitFromServer({
    id: 44,
    method: 'elicitation/create',
    params: { mode: 'form', message: '继续吗？', requestedSchema: { type: 'object', properties: {} } },
  });
  assert.equal(approvals.list('chat-1').length, 1);
  client.close();
  assert.deepEqual(approvals.list('chat-1'), []);

  assert.deepEqual(state.interactions, [
    {
      title: '交互提问',
      status: 'answered',
      items: [
        { header: '环境', question: '选择部署目标环境', answers: ['预发环境'] },
        { header: '检查项', question: '勾选需要执行的检查', answers: ['build', 'test'] },
        { header: '通知', question: '发布后发送通知？', answers: ['是'] },
        { header: '密钥', question: '输入发布口令', answers: ['••••••'], secret: true },
      ],
    },
    {
      title: '确认操作',
      status: 'skipped',
      items: [
        { question: '确认删除缓存？', answers: [] },
      ],
    },
  ]);
  assert.ok(!JSON.stringify(state.interactions).includes('top-secret-pass'));
});

test('ACP session/request_permission presents interactive options when not danger-full-access', () => {
  const { sent, approvals, state, client, emitFromServer } = createAcpFixture({ name: 'Gemini', engine: 'antigravity', permission: 'workspace-write' });
  emitFromServer({
    id: 50,
    method: 'session/request_permission',
    params: {
      toolCall: { title: '运行部署脚本 deploy.sh' },
      options: [
        { optionId: 'allow_once', name: '允许本次', kind: 'allow_once' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
      ],
    },
  });
  const [card] = approvals.list('chat-1');
  assert.equal(card.kind, 'question');
  assert.equal(card.questions[0].question, '运行部署脚本 deploy.sh');
  assert.equal(approvals.decide('chat-1', card.id, { answers: { permission: ['允许本次'] } }), true);
  assert.deepEqual(sent.at(-1), { jsonrpc: '2.0', id: 50, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });
  assert.deepEqual(state.interactions, [
    {
      title: '操作确认',
      status: 'answered',
      items: [{ header: '权限选择', question: '运行部署脚本 deploy.sh', answers: ['允许本次'] }],
    },
  ]);
  client.close();
});

test('ACP captures live plan updates from both plan sessionUpdate and update_steps tool_call rawInput', () => {
  const { state, client, emitFromServer } = createAcpFixture();
  emitFromServer({
    method: 'session/update',
    params: {
      update: {
        sessionUpdate: 'plan',
        entries: [
          { content: '检查现有代码', status: 'completed' },
          { content: '接入任务步骤条', status: 'in_progress' },
          { content: '运行回归测试', status: 'pending' },
        ],
      },
    },
  });
  assert.deepEqual(state.plan, [
    { title: '检查现有代码', status: 'done' },
    { title: '接入任务步骤条', status: 'in_progress' },
    { title: '运行回归测试', status: 'pending' },
  ]);

  emitFromServer({
    method: 'session/update',
    params: {
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc_steps',
        title: 'Run update_steps',
        status: 'in_progress',
        rawInput: {
          steps: [
            { title: '构建前端', status: 'done' },
            { title: '截图验证', status: 'in_progress' },
          ],
        },
      },
    },
  });
  assert.deepEqual(state.plan, [
    { title: '构建前端', status: 'done' },
    { title: '截图验证', status: 'in_progress' },
  ]);
  client.close();
});

test('installed agy acp accepts initialize with clientCapabilities.elicitation.form', { skip: !process.env.TEST_AGY_ACP }, async t => {
  const child = spawn('agy', ['acp'], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { try { child.kill(); } catch {} });
  const approvals = new Approvals();
  const client = new AcpClient(child, { text: '' }, () => {}, { name: 'Gemini', engine: 'antigravity' }, { approvals, chatId: 'live-chat' });
  t.after(() => client.close());
  const result = await client.initialize();
  assert.equal(result.protocolVersion, 1);
  assert.ok(result.agentInfo?.name);
});
