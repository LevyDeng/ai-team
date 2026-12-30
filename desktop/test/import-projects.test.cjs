const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../workbench/store.cjs');
const {
  ProjectImporter,
  normalizeDirPath,
  sanitizeProjectName,
  findExactMatchingProjects,
} = require('../workbench/import-projects.cjs');

function writeJsonl(filePath, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

test('normalizeDirPath, sanitizeProjectName, and exact project path matching', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-import-match-'));
  const store = new Store(dir, dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  assert.equal(sanitizeProjectName('arpg (dev)（新）'), 'arpg dev 新');
  assert.equal(normalizeDirPath('E:/tools/my-app/', { type: 'local', os: 'windows' }), 'e:\\tools\\my-app');
  assert.equal(normalizeDirPath('e:\\tools\\MY-APP', { type: 'local', os: 'windows' }), 'e:\\tools\\my-app');
  assert.equal(normalizeDirPath('~/work/repo/', { type: 'ssh', os: 'linux' }, '/home/alice'), '/home/alice/work/repo');

  const sshLoc = store.saveLocation({
    name: 'Linux VPS',
    host: '10.0.0.5',
    username: 'alice',
    port: 22,
    os: 'linux',
    control: 'ssh',
  });

  const localPath = path.join(dir, 'repo-a');
  fs.mkdirSync(localPath, { recursive: true });

  const singleDirProject = store.saveProject({
    name: 'Repo A 已有',
    directories: [{ locationId: 'local', path: localPath }],
    roleIds: [store.state.roles[0].id],
  });
  // Multi-directory project does NOT have identical path settings to a single-directory import
  store.saveProject({
    name: 'Repo A 多目录',
    directories: [
      { locationId: 'local', path: localPath },
      { locationId: sshLoc.id, path: '/home/alice/repo-a' },
    ],
    roleIds: [store.state.roles[0].id],
  });

  const localLoc = store.get('locations', 'local');
  const matches = findExactMatchingProjects(store, localLoc, localPath + path.sep);
  assert.deepEqual(matches, [{ id: singleDirProject.id, name: 'Repo A 已有' }]);

  const remoteProject = store.saveProject({
    name: 'VPS Repo',
    directories: [{ locationId: sshLoc.id, path: '~/repo-vps/' }],
    roleIds: [],
  });
  const remoteMatches = findExactMatchingProjects(store, sshLoc, '/home/alice/repo-vps', '/home/alice');
  assert.deepEqual(remoteMatches, [{ id: remoteProject.id, name: 'VPS Repo' }]);
});

test('ProjectImporter scans local Codex & Claude projects, supports merge vs new project, and keeps sessions independent', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-import-local-'));
  const store = new Store(dir, dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const codexHome = path.join(dir, 'fake-codex');
  const claudeDir = path.join(dir, 'fake-claude');
  const projAlpha = path.join(dir, 'workspace', 'alpha');
  const projBeta = path.join(dir, 'workspace', 'beta (v2)');
  fs.mkdirSync(projAlpha, { recursive: true });
  fs.mkdirSync(projBeta, { recursive: true });

  // Existing AI Team project with exact same path as projAlpha + an existing chat
  const existingAlpha = store.saveProject({
    name: 'Alpha 现有项目',
    directories: [{ locationId: 'local', path: projAlpha }],
    roleIds: [store.state.roles[0].id],
  });
  const existingChat = store.createChat({
    projectId: existingAlpha.id,
    name: '原本的讨论',
    roleIds: [store.state.roles[0].id],
  });
  store.message(existingChat.id, { kind: 'user', text: '原本的消息', status: 'accepted' });

  // Seed a Codex session in projAlpha
  writeJsonl(path.join(codexHome, 'sessions', '2026', '11', '30', 'rollout-2026-11-30-11111111-1111-1111-1111-111111111111.jsonl'), [
    { timestamp: '2026-11-30T10:00:00.000Z', type: 'session_meta', payload: { id: '11111111-1111-1111-1111-111111111111', cwd: projAlpha } },
    { timestamp: '2026-11-30T10:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>ignore me</environment_context>' }] } },
    { timestamp: '2026-11-30T10:00:02.000Z', type: 'event_msg', payload: { type: 'user_message', message: '帮我修一下构建脚本' } },
    { timestamp: '2026-11-30T10:00:05.000Z', type: 'event_msg', payload: { type: 'agent_message', message: '已修复构建脚本中的路径问题。' } },
  ]);

  // Seed a Claude session in projAlpha (same project, different engine) + a sidechain that should be skipped
  const claudeAlphaDir = path.join(claudeDir, 'projects', 'alpha-encoded');
  fs.mkdirSync(claudeAlphaDir, { recursive: true });
  fs.writeFileSync(path.join(claudeAlphaDir, 'sessions-index.json'), JSON.stringify({
    version: 1,
    entries: [{
      sessionId: '22222222-2222-2222-2222-222222222222',
      projectPath: projAlpha,
      summary: '重构登录鉴权',
      created: '2026-11-30T11:00:00.000Z',
      modified: '2026-11-30T11:05:00.000Z',
      isSidechain: false,
    }],
  }));
  writeJsonl(path.join(claudeAlphaDir, '22222222-2222-2222-2222-222222222222.jsonl'), [
    { type: 'user', uuid: 'u1', cwd: projAlpha, sessionId: '22222222-2222-2222-2222-222222222222', timestamp: '2026-11-30T11:00:00.000Z', message: { role: 'user', content: '把鉴权中间件拆分一下' } },
    { type: 'assistant', uuid: 'a1', cwd: projAlpha, sessionId: '22222222-2222-2222-2222-222222222222', timestamp: '2026-11-30T11:02:00.000Z', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: '好的，已拆分。' }] } },
    { type: 'user', isSidechain: true, uuid: 'u2', cwd: projAlpha, timestamp: '2026-11-30T11:03:00.000Z', message: { role: 'user', content: 'sidechain ignored' } },
  ]);

  // Seed a Codex session in projBeta (folder name has parentheses)
  writeJsonl(path.join(codexHome, 'sessions', '2026', '11', '29', 'rollout-2026-11-29-33333333-3333-3333-3333-333333333333.jsonl'), [
    { timestamp: '2026-11-29T09:00:00.000Z', type: 'session_meta', payload: { id: '33333333-3333-3333-3333-333333333333', cwd: projBeta } },
    { timestamp: '2026-11-29T09:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: '初始化 Beta 项目' } },
    { timestamp: '2026-11-29T09:00:04.000Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Beta 初始化完成。' } },
  ]);

  let emits = 0;
  const importer = new ProjectImporter({
    store,
    locations: {},
    agents: { desktopHome: () => codexHome, environment: () => ({ CODEX_HOME: codexHome }) },
    emit: () => { emits++; },
  });

  const scanned = await importer.scan({ locationId: 'local', engines: ['codex', 'claude'], codexHome, claudeDir });
  assert.equal(scanned.projects.length, 2);

  const alphaGroup = scanned.projects.find(p => p.cwd === projAlpha);
  const betaGroup = scanned.projects.find(p => p.cwd === projBeta);
  assert.ok(alphaGroup && betaGroup);
  assert.equal(alphaGroup.codexCount, 1);
  assert.equal(alphaGroup.claudeCount, 1);
  assert.deepEqual(alphaGroup.existingMatches, [{ id: existingAlpha.id, name: 'Alpha 现有项目' }]);
  assert.equal(betaGroup.name, 'beta v2');
  assert.deepEqual(betaGroup.existingMatches, []);

  // Import alpha merged into existingAlpha, and beta as a new project
  const imported = await importer.importProjects({
    locationId: 'local',
    codexHome,
    claudeDir,
    projects: [
      {
        cwd: projAlpha,
        name: alphaGroup.name,
        mergeProjectId: existingAlpha.id,
        sessions: alphaGroup.sessions,
      },
      {
        cwd: projBeta,
        name: betaGroup.name,
        mergeProjectId: '',
        sessions: betaGroup.sessions,
      },
    ],
  });

  assert.equal(imported.mergedProjects.length, 1);
  assert.equal(imported.createdProjects.length, 1);
  assert.equal(imported.createdChats.length, 3);
  assert.ok(emits > 0);

  // Verify existing chat in Alpha was NOT touched (sessions never merged)
  const reloadedExisting = store.get('chats', existingChat.id);
  assert.equal(reloadedExisting.messages.length, 1);
  assert.equal(reloadedExisting.messages[0].text, '原本的消息');

  // Alpha now has 3 independent chats (1 original + 1 Codex + 1 Claude)
  const alphaChats = store.state.chats.filter(c => c.projectId === existingAlpha.id);
  assert.equal(alphaChats.length, 3);
  const importedClaude = alphaChats.find(c => c.importedSession?.engine === 'claude');
  assert.equal(importedClaude.name, '重构登录鉴权');
  assert.deepEqual(importedClaude.messages.map(m => [m.kind, m.text]), [
    ['user', '把鉴权中间件拆分一下'],
    ['assistant', '好的，已拆分。'],
  ]);

  // Attempting to merge Beta into existingAlpha (different path) must fail
  await assert.rejects(
    importer.importProjects({
      locationId: 'local',
      codexHome,
      claudeDir,
      projects: [{ cwd: projBeta, name: 'Bad', mergeProjectId: existingAlpha.id, sessions: [] }],
    }),
    /路径设置不完全一致/
  );

  // Re-scan marks previously imported sessions as alreadyImported
  const rescan = await importer.scan({ locationId: 'local', engines: ['codex', 'claude'], codexHome, claudeDir });
  const alphaAgain = rescan.projects.find(p => p.cwd === projAlpha);
  assert.ok(alphaAgain.sessions.every(s => s.alreadyImported === true));

  // Verify option to NOT merge even when existingMatches is present creates a brand-new project
  const beforeCount = store.state.projects.length;
  const separate = await importer.importProjects({
    locationId: 'local',
    codexHome,
    claudeDir,
    projects: [{ cwd: projAlpha, name: 'Alpha 独立副本', mergeProjectId: '', sessions: [] }],
  });
  assert.equal(separate.createdProjects.length, 1);
  assert.equal(store.state.projects.length, beforeCount + 1);
});

test('ProjectImporter scans and imports from a Linux SSH location', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-import-ssh-'));
  const store = new Store(dir, dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const vps = store.saveLocation({
    name: 'My VPS',
    host: '10.0.0.9',
    username: 'dev',
    port: 22,
    os: 'linux',
    control: 'ssh',
  });

  const remoteCalls = [];
  const locations = {
    async connect(id) {
      assert.equal(id, vps.id);
      return {
        sftp(cb) {
          cb(null, {
            fastPut(_src, _dst, _opts, done) { done(null); },
            end() {},
          });
        },
      };
    },
    async exec(_id, cmd) {
      remoteCalls.push(cmd);
      if (cmd === 'printf %s "$HOME"') return '/home/dev';
      if (cmd.includes('scan-cli-projects.py') && cmd.includes(' scan ')) {
        return JSON.stringify({
          home: '/home/dev',
          codexHome: '/home/dev/.codex',
          claudeDir: '/home/dev/.claude',
          sessions: [{
            engine: 'claude',
            sessionId: '44444444-4444-4444-4444-444444444444',
            cwd: '/home/dev/srv-api',
            filePath: '/home/dev/.claude/projects/srv/44444444-4444-4444-4444-444444444444.jsonl',
            title: '修复 Linux 端口占用',
            preview: '已释放 8080 端口。',
            messageCount: 2,
            createdAt: 1700000000000,
            updatedAt: 1700000005000,
          }],
        });
      }
      if (cmd.includes('scan-cli-projects.py') && cmd.includes(' read')) {
        return JSON.stringify({
          sessions: {
            '0:claude:44444444-4444-4444-4444-444444444444': {
              title: '修复 Linux 端口占用',
              updatedAt: 1700000005000,
              truncated: false,
              messages: [
                { role: 'user', text: '看看 8080 被谁占了', at: 1700000001000 },
                { role: 'assistant', text: '已释放 8080 端口。', at: 1700000005000 },
              ],
            },
          },
        });
      }
      return '';
    },
  };

  const importer = new ProjectImporter({ store, locations, agents: {}, emit: () => {} });
  const scanned = await importer.scan({ locationId: vps.id, engines: ['codex', 'claude'] });
  assert.equal(scanned.projects.length, 1);
  assert.equal(scanned.projects[0].cwd, '/home/dev/srv-api');

  const imported = await importer.importProjects({
    locationId: vps.id,
    projects: [{
      cwd: '/home/dev/srv-api',
      name: 'srv-api',
      mergeProjectId: '',
      sessions: scanned.projects[0].sessions,
    }],
  });
  assert.equal(imported.createdProjects.length, 1);
  assert.equal(imported.createdChats.length, 1);

  const createdProject = store.get('projects', imported.createdProjects[0]);
  assert.deepEqual(createdProject.directories, [{ locationId: vps.id, path: '/home/dev/srv-api' }]);
  const createdChat = store.get('chats', imported.createdChats[0]);
  assert.equal(createdChat.messages.length, 2);
  assert.equal(createdChat.importedSession.locationId, vps.id);
  assert.ok(remoteCalls.some(c => c.includes('scan-cli-projects.py')));
});

test('Antigravity scan and import isolate source history, native resume and fork',async t=>{
  const agy=require('../workbench/agy-import.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-test-'));
  const store=new Store(dir,dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const importer=new ProjectImporter({store});
  const rows=['history','resume','fork'].map(sessionId=>({sessionId,cwd:dir,title:sessionId}));
  const client={capabilities:{sessionCapabilities:{fork:{}}},call:async method=>method==='session/list'?{sessions:rows}:{sessionId:'copy'}};
  const read=agy.read;
  t.mock.method(agy,'scan',async()=>[...(await agy.list(client)).values()]);
  t.mock.method(agy,'read',(items,mode)=>read(items,mode,fn=>fn(client)));
  t.mock.method(os,'homedir',()=>dir);
  const {projects}=await importer.scan({engines:['antigravity']});
  assert.equal(projects[0].sessions.length,3);
  for (const s of projects[0].sessions) {
    writeJsonl(path.join(dir,'.gemini','antigravity-cli','brain',s.sessionId,'.system_generated','logs','transcript_full.jsonl'),[
      {type:'USER_INPUT',content:'<USER_REQUEST>hello</USER_REQUEST>metadata'},
      {type:'SYSTEM_MESSAGE',content:'internal'},
      {type:'PLANNER_RESPONSE',content:'reply',thinking:'private'}
    ]);
    const options={agyMode:s.sessionId,projects:[{cwd:dir,sessions:[s]}]};
    const result=await importer.importProjects(options);
    const chat=store.get('chats',result.createdChats[0]);
    assert.deepEqual(chat.messages.map(x=>x.text),['hello','reply']);
    assert.equal(chat.nativeSessions?.[chat.roleIds[0]]?.id,({resume:'resume',fork:'copy'})[s.sessionId]);
    await assert.rejects(importer.importProjects(options),/已导入/);
  }
});

test('Antigravity loads missing logs through ACP without importing other sessions or internal events',async()=>{
  const agy=require('../workbench/agy-import.cjs');
  const entry={sessionId:'fixture-missing-log',cwd:process.cwd(),key:'k'};
  const client={capabilities:{loadSession:true},async call(method){
    if (method==='session/list') return {sessions:[entry]};
    assert.equal(method,'session/load');
    for (const [sessionId,sessionUpdate,text] of [
      ['other','user_message_chunk','unrelated'],[entry.sessionId,'user_message_chunk','hello'],
      [entry.sessionId,'agent_thought_chunk','internal'],[entry.sessionId,'agent_message_chunk','answer']
    ]) this.notification({method:'session/update',params:{sessionId,update:{sessionUpdate,content:{type:'text',text}}}});
  }};
  const data=await agy.read([entry],'history',fn=>fn(client));
  assert.deepEqual(data.k.messages.map(m=>m.text),['hello','answer']);
});
