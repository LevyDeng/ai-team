const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { shellQuote } = require('../config.cjs');
const { desktopHome, usesDesktopLogin } = require('./desktop-login.cjs');
const nativeSessions = require('./native-sessions.cjs');
const { findExecutable } = require('./agents.cjs');

const agy = require('./agy-import.cjs');
const label = engine => ({codex:'Codex',claude:'Claude',antigravity:'Antigravity'})[engine];
const MAX_SCAN_FILE_BYTES = 50 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 50000;
const MAX_MESSAGES_PER_SESSION = 200;
const MAX_SCAN_SESSIONS = 500;

const UUID_RE = /([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i;

const BOILERPLATE_PREFIXES = [
  '# AGENTS.md',
  '<environment_context>',
  '<permissions instructions>',
  '<INSTRUCTIONS>',
  '<user_instructions>',
  '<collaboration_mode>',
  '<local-command-caveat>',
];

function parseTimestamp(value, fallbackMs = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    if (Number.isFinite(ms)) return ms;
  }
  return Math.round(fallbackMs || 0);
}

function cleanTitle(text, fallback) {
  if (typeof text !== 'string') return fallback;
  for (const line of text.split(/\r?\n/)) {
    const s = line.replace(/\s+/g, ' ').trim();
    if (s) return s.slice(0, 80);
  }
  return fallback;
}

function isBoilerplate(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  for (const prefix of BOILERPLATE_PREFIXES) {
    if (t.startsWith(prefix)) return true;
  }
  if (t.startsWith('<command-name>') && t.includes('</command-name>') && t.length < 300) {
    return true;
  }
  return false;
}

function sanitizeProjectName(raw, fallback = '导入项目') {
  const cleaned = String(raw || '')
    .replace(/[()（）]/g, ' ')
    .replace(/[\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return cleaned || fallback;
}

function defaultProjectNameFromPath(cwd, isLinux = false) {
  const trimmed = String(cwd || '').trim().replace(/[\\/]+$/, '');
  const base = isLinux ? path.posix.basename(trimmed) : path.win32.basename(trimmed);
  return sanitizeProjectName(base || trimmed, '导入项目');
}

function normalizeDirPath(rawPath, location, remoteHome = '') {
  let value = String(rawPath || '').trim();
  if (!value) return '';
  if (location?.os === 'linux') {
    if (value === '~' && remoteHome) value = remoteHome;
    else if (value.startsWith('~/') && remoteHome) {
      value = remoteHome.replace(/\/+$/, '') + '/' + value.slice(2);
    }
    value = value.replace(/\/{2,}/g, '/');
    if (value.length > 1) value = value.replace(/\/+$/, '');
    return value;
  }
  // Windows or local Windows path normalization
  if (value.startsWith('\\\\?\\')) value = value.slice(4);
  if (location?.os === 'windows' || (location?.type === 'local' && process.platform === 'win32')) {
    value = path.win32.normalize(value.replace(/\//g, '\\'));
    if (value.length > 3 && !/^\\\\[^\\]+\\[^\\]+\\?$/.test(value)) {
      value = value.replace(/\\+$/, '');
    }
    return value.toLowerCase();
  }
  value = path.posix.normalize(value);
  if (value.length > 1) value = value.replace(/\/+$/, '');
  return value;
}

function findExactMatchingProjects(store, location, cwd, remoteHome = '') {
  const targetNorm = normalizeDirPath(cwd, location, remoteHome);
  if (!targetNorm) return [];
  return store.state.projects
    .filter(project => {
      if (!Array.isArray(project.directories) || project.directories.length !== 1) return false;
      const dir = project.directories[0];
      if (dir.locationId !== location.id) return false;
      return normalizeDirPath(dir.path, location, remoteHome) === targetNorm;
    })
    .map(project => ({ id: project.id, name: project.name }));
}

function isSafeInside(target, root) {
  try {
    const realRoot = fs.realpathSync(root);
    const realTarget = fs.realpathSync(target);
    if (process.platform === 'win32') {
      const a = realTarget.toLowerCase();
      const b = realRoot.toLowerCase();
      return a === b || a.startsWith(b + path.sep);
    }
    return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
  } catch {
    return false;
  }
}

function readJsonlObjects(filename) {
  const stat = fs.statSync(filename);
  if (stat.size > MAX_SCAN_FILE_BYTES) return { stat, rows: null };
  const raw = fs.readFileSync(filename, 'utf8');
  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.length > 4 * 1024 * 1024) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') rows.push(parsed);
    } catch {}
  }
  return { stat, rows };
}

function parseCodexFile(filename, { includeMessages = false } = {}) {
  const { stat, rows } = readJsonlObjects(filename);
  if (!rows) return null;

  let sessionId = '';
  let cwd = '';
  let firstTs = null;
  let lastTs = null;
  const fallbackMs = Math.round(stat.mtimeMs);
  const eventMsgs = [];
  const responseMsgs = [];

  for (const row of rows) {
    const ts = parseTimestamp(row.timestamp, 0);
    if (ts) {
      if (firstTs === null) firstTs = ts;
      lastTs = ts;
    }
    const kind = row.type;
    const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};

    if (kind === 'session_meta') {
      if (!sessionId && typeof payload.id === 'string') sessionId = payload.id.trim();
      if (!cwd && typeof payload.cwd === 'string') cwd = payload.cwd.trim();
      const metaTs = parseTimestamp(payload.timestamp, 0);
      if (metaTs && firstTs === null) firstTs = metaTs;
    } else if (kind === 'turn_context') {
      if (!cwd && typeof payload.cwd === 'string') cwd = payload.cwd.trim();
    } else if (kind === 'event_msg' && (payload.type === 'user_message' || payload.type === 'agent_message')) {
      const role = payload.type === 'user_message' ? 'user' : 'assistant';
      const body = typeof payload.message === 'string' ? payload.message.trim() : '';
      if (body) eventMsgs.push({ role, text: body.slice(0, MAX_MESSAGE_CHARS), at: ts || fallbackMs });
    } else if (kind === 'response_item' && payload.type === 'message') {
      const role = payload.role;
      if (role === 'user' || role === 'assistant') {
        let body = '';
        if (Array.isArray(payload.content)) {
          body = payload.content
            .filter(p => p && typeof p === 'object' && ['input_text', 'output_text', 'text'].includes(p.type) && typeof p.text === 'string' && p.text.trim())
            .map(p => p.text)
            .join('\n\n')
            .trim();
        } else if (typeof payload.content === 'string') {
          body = payload.content.trim();
        }
        if (body && !(role === 'user' && isBoilerplate(body))) {
          responseMsgs.push({ role, text: body.slice(0, MAX_MESSAGE_CHARS), at: ts || fallbackMs });
        }
      }
    }
  }

  if (!sessionId) {
    const base = path.basename(filename);
    const m = UUID_RE.exec(base);
    sessionId = m ? m[1] : path.parse(base).name;
  }
  if (!cwd || !path.isAbsolute(cwd)) return null;

  const chosen = eventMsgs.length ? eventMsgs : responseMsgs;
  const deduped = [];
  for (const item of chosen) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.role === item.role && prev.text === item.text) continue;
    deduped.push(item);
  }
  if (!deduped.length) return null;

  const firstUser = deduped.find(m => m.role === 'user')?.text || '';
  const lastMsg = deduped[deduped.length - 1].text;
  const result = {
    engine: 'codex',
    sessionId,
    cwd,
    filePath: filename,
    title: cleanTitle(firstUser, 'Codex 会话 ' + sessionId.slice(0, 8)),
    preview: cleanTitle(lastMsg, '').slice(0, 120),
    messageCount: deduped.length,
    createdAt: firstTs || fallbackMs,
    updatedAt: lastTs || fallbackMs,
  };
  if (includeMessages) {
    result.truncated = deduped.length > MAX_MESSAGES_PER_SESSION;
    result.messages = deduped.slice(-MAX_MESSAGES_PER_SESSION);
  }
  return result;
}

function parseClaudeFile(filename, { indexEntry = null, includeMessages = false } = {}) {
  const { stat, rows } = readJsonlObjects(filename);
  if (!rows) return null;

  const fallbackMs = Math.round(stat.mtimeMs);
  let sessionId = indexEntry?.sessionId || path.parse(filename).name;
  let cwd = indexEntry?.projectPath || '';
  let summary = indexEntry?.summary || '';
  let createdAt = parseTimestamp(indexEntry?.created, fallbackMs);
  let updatedAt = parseTimestamp(indexEntry?.modified, fallbackMs);
  let firstTs = null;
  let lastTs = null;

  const messages = [];
  const msgIndexByKey = new Map();

  for (const row of rows) {
    const ts = parseTimestamp(row.timestamp, 0);
    if (ts) {
      if (firstTs === null) firstTs = ts;
      lastTs = ts;
    }
    if (!cwd && typeof row.cwd === 'string' && row.cwd.trim()) cwd = row.cwd.trim();
    if (typeof row.sessionId === 'string' && row.sessionId.trim()) sessionId = row.sessionId.trim();

    if (row.type === 'summary' && typeof row.summary === 'string' && row.summary.trim()) {
      summary = row.summary.trim();
      continue;
    }
    if (row.isMeta || row.isCompactSummary || row.isSidechain || row.parent_tool_use_id) continue;
    if (row.type !== 'user' && row.type !== 'assistant') continue;

    const msg = row.message && typeof row.message === 'object' ? row.message : {};
    const role = msg.role || row.type;
    if (role !== 'user' && role !== 'assistant') continue;

    let body = '';
    if (typeof msg.content === 'string') {
      body = msg.content.trim();
    } else if (Array.isArray(msg.content)) {
      body = msg.content
        .filter(p => p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string' && p.text.trim())
        .map(p => p.text)
        .join('\n\n')
        .trim();
    }
    if (!body || (role === 'user' && isBoilerplate(body))) continue;
    body = body.slice(0, MAX_MESSAGE_CHARS);

    const msgId = msg.id || row.uuid;
    if (msgId) {
      const dedupKey = `${role}:${msgId}`;
      if (msgIndexByKey.has(dedupKey)) {
        const idx = msgIndexByKey.get(dedupKey);
        if (body.length >= messages[idx].text.length) {
          messages[idx].text = body;
          if (ts) messages[idx].at = ts;
        }
        continue;
      }
      msgIndexByKey.set(dedupKey, messages.length);
    }

    const prev = messages[messages.length - 1];
    if (prev && prev.role === role && prev.text === body) continue;
    messages.push({ role, text: body, at: ts || updatedAt });
  }

  if (!cwd || !path.isAbsolute(cwd) || !messages.length) return null;

  const firstUser = messages.find(m => m.role === 'user')?.text || '';
  const lastMsg = messages[messages.length - 1].text;
  createdAt = firstTs || createdAt;
  updatedAt = lastTs || updatedAt;

  const result = {
    engine: 'claude',
    sessionId,
    cwd,
    filePath: filename,
    title: cleanTitle(summary || firstUser, 'Claude 会话 ' + sessionId.slice(0, 8)),
    preview: cleanTitle(lastMsg, '').slice(0, 120),
    messageCount: messages.length,
    createdAt,
    updatedAt,
  };
  if (includeMessages) {
    result.truncated = messages.length > MAX_MESSAGES_PER_SESSION;
    result.messages = messages.slice(-MAX_MESSAGES_PER_SESSION);
  }
  return result;
}

function walkJsonlFiles(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return out; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsonlFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

function scanLocalCodex(codexHome) {
  const sessions = [];
  if (!codexHome || !fs.existsSync(codexHome)) return sessions;
  for (const sub of ['sessions', 'archived_sessions']) {
    const dir = path.join(codexHome, sub);
    if (!fs.existsSync(dir)) continue;
    for (const file of walkJsonlFiles(dir)) {
      try {
        const parsed = parseCodexFile(file, { includeMessages: false });
        if (parsed) sessions.push(parsed);
      } catch {}
    }
  }
  return sessions;
}

function scanLocalClaude(claudeDir) {
  const sessions = [];
  const projectsRoot = path.join(claudeDir || '', 'projects');
  if (!claudeDir || !fs.existsSync(projectsRoot)) return sessions;
  let dirs;
  try { dirs = fs.readdirSync(projectsRoot, { withFileTypes: true }); }
  catch { return sessions; }

  for (const entry of dirs) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const projDir = path.join(projectsRoot, entry.name);
    const indexMap = new Map();
    const indexFile = path.join(projDir, 'sessions-index.json');
    try {
      if (fs.existsSync(indexFile) && !fs.lstatSync(indexFile).isSymbolicLink()) {
        const idxData = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        for (const item of idxData?.entries || []) {
          if (item && typeof item === 'object' && item.sessionId && !item.isSidechain) {
            indexMap.set(item.sessionId, item);
          }
        }
      }
    } catch {}

    let files;
    try { files = fs.readdirSync(projDir, { withFileTypes: true }); }
    catch { continue; }
    for (const fileEntry of files) {
      if (!fileEntry.isFile() || fileEntry.isSymbolicLink()) continue;
      if (!fileEntry.name.endsWith('.jsonl') || fileEntry.name.startsWith('agent-')) continue;
      const full = path.join(projDir, fileEntry.name);
      const sid = path.parse(fileEntry.name).name;
      try {
        const parsed = parseClaudeFile(full, { indexEntry: indexMap.get(sid), includeMessages: false });
        if (parsed) sessions.push(parsed);
      } catch {}
    }
  }
  return sessions;
}

function defaultLocalDirs({ codexHome = '', claudeDir = '' } = {}) {
  return {
    codexHome: String(codexHome || '').trim() ? path.resolve(String(codexHome).trim()) : desktopHome(),
    claudeDir: String(claudeDir || '').trim()
      ? path.resolve(String(claudeDir).trim())
      : path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')),
  };
}

function existingImportedSessionKeys(store) {
  const keys = new Set();
  for (const chat of store.state.chats || []) {
    const imp = chat.importedSession;
    if (imp?.locationId && imp.engine && imp.sessionId) {
      keys.add(`${imp.locationId}::${imp.engine}::${imp.sessionId}`);
    }
    const project = store.state.projects.find(p => p.id === chat.projectId);
    for (const [roleId, rec] of Object.entries(chat.nativeSessions || {})) {
      if (!rec?.id || !rec.engine) continue;
      const role = store.state.roles.find(r => r.id === roleId);
      const locId = role?.locationId || project?.directories?.[0]?.locationId;
      if (locId) keys.add(`${locId}::${rec.engine}::${rec.id}`);
    }
  }
  return keys;
}

function groupSessionsIntoProjects(store, location, sessions, remoteHome = '') {
  const importedKeys = existingImportedSessionKeys(store);
  const byKey = new Map();

  for (const s of sessions || []) {
    if (!s || !['codex', 'claude', 'antigravity'].includes(s.engine) || !s.cwd || !s.sessionId) continue;
    const norm = normalizeDirPath(s.cwd, location, remoteHome);
    if (!norm) continue;
    let group = byKey.get(norm);
    if (!group) {
      group = {
        key: norm,
        cwd: s.cwd,
        name: defaultProjectNameFromPath(s.cwd, location.os === 'linux'),
        updatedAt: 0,
        codexCount: 0,
        claudeCount: 0,
        existingMatches: findExactMatchingProjects(store, location, s.cwd, remoteHome),
        sessions: [],
        seenIds: new Set(),
      };
      byKey.set(norm, group);
    }
    const dedup = `${s.engine}:${s.sessionId}`;
    if (group.seenIds.has(dedup)) continue;
    group.seenIds.add(dedup);

    const alreadyImported = importedKeys.has(`${location.id}::${s.engine}::${s.sessionId}`);
    group.sessions.push({
      engine: s.engine,
      sessionId: s.sessionId,
      filePath: s.filePath,
      title: s.title || `${s.engine} 会话`,
      preview: s.preview || '',
      messageCount: Number(s.messageCount) || 0,
      createdAt: Number(s.createdAt) || 0,
      updatedAt: Number(s.updatedAt) || 0,
      alreadyImported,
    });
    if (s.engine === 'codex') group.codexCount++;
    else if (s.engine==='antigravity') group.antigravityCount=(group.antigravityCount||0)+1;
    else group.claudeCount++;
    if ((s.updatedAt || 0) > group.updatedAt) group.updatedAt = s.updatedAt || 0;
  }

  return [...byKey.values()]
    .map(({ seenIds, ...group }) => {
      group.sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return group;
    })
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function deployRemoteScanner(locations, locationId) {
  const client = await locations.connect(locationId);
  const home = (await locations.exec(locationId, 'printf %s "$HOME"')).trim();
  const directory = home + '/.local/share/relay-desk';
  await locations.exec(locationId, 'umask 077; mkdir -p ' + shellQuote(directory));
  const target = directory + '/scan-cli-projects.py';
  const temporary = target + '.' + crypto.randomUUID();
  const sftp = await new Promise((resolve, reject) => client.sftp((error, value) => error ? reject(error) : resolve(value)));
  try {
    await new Promise((resolve, reject) =>
      sftp.fastPut(path.join(__dirname, 'scan-cli-projects.py'), temporary, { mode: 0o700 }, error => error ? reject(error) : resolve())
    );
  } finally {
    sftp.end();
  }
  await locations.exec(locationId, 'mv -f -- ' + shellQuote(temporary) + ' ' + shellQuote(target));
  return { home, script: target };
}

function validateRemoteDataDir(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (!/^(?:\/|~\/)[^\0\r\n]+$/.test(trimmed)) {
    throw new Error('Linux 数据目录必须以 / 或 ~/ 开头。');
  }
  return trimmed;
}

class ProjectImporter {
  constructor({ store, locations, agents, emit }) {
    Object.assign(this, { store, locations, agents, emit });
  }

  async scan({ locationId = 'local', engines = ['codex', 'claude'], codexHome = '', claudeDir = '' } = {}) {
    const location = this.store.get('locations', locationId);
    const wanted = [...new Set((Array.isArray(engines) ? engines : ['codex', 'claude']).filter(e => e === 'codex' || e === 'claude' || (location.type==='local' && e==='antigravity')))];
    if (!wanted.length) throw new Error('请至少选择一个可用的会话来源。');

    if (location.type === 'local') {
      const dirs = defaultLocalDirs({ codexHome, claudeDir });
      let sessions = wanted.includes('antigravity') ? await agy.scan() : [];
      if (wanted.includes('codex')) sessions.push(...scanLocalCodex(dirs.codexHome));
      if (wanted.includes('claude')) sessions.push(...scanLocalClaude(dirs.claudeDir));
      sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      sessions = sessions.slice(0, MAX_SCAN_SESSIONS);
      return {
        locationId: location.id,
        codexHome: dirs.codexHome,
        claudeDir: dirs.claudeDir,
        projects: groupSessionsIntoProjects(this.store, location, sessions),
      };
    }

    if (location.os !== 'linux') {
      throw new Error('远程扫描目前仅支持 Linux SSH 位置。');
    }
    const remoteCodex = validateRemoteDataDir(codexHome);
    const remoteClaude = validateRemoteDataDir(claudeDir);
    const { home, script } = await deployRemoteScanner(this.locations, location.id);
    const args = ['python3', shellQuote(script), 'scan', '--engines', shellQuote(wanted.join(','))];
    if (remoteCodex) args.push('--codex-home', shellQuote(remoteCodex));
    if (remoteClaude) args.push('--claude-dir', shellQuote(remoteClaude));

    const output = await this.locations.exec(location.id, args.join(' '), 40000);
    const parsed = JSON.parse(output);
    return {
      locationId: location.id,
      codexHome: parsed.codexHome || (home + '/.codex'),
      claudeDir: parsed.claudeDir || (home + '/.claude'),
      projects: groupSessionsIntoProjects(this.store, location, parsed.sessions || [], parsed.home || home),
    };
  }

  _resolveRoleForEngine(location, engine, requestedRoleId) {
    if (requestedRoleId && requestedRoleId !== '__auto__') {
      const explicit = this.store.state.roles.find(r => r.id === requestedRoleId && r.enabled !== false);
      if (explicit) return explicit;
    }
    const candidates = this.store.state.roles.filter(r => r.enabled !== false && r.locationId === location.id && r.engine === engine);
    if (engine === 'codex' && location.type === 'local') {
      const desktopRole = candidates.find(r => r.provider === 'native' && r.codexLoginSource === 'desktop');
      if (desktopRole) return desktopRole;
    }
    const nativeRole = candidates.find(r => r.provider === 'native');
    if (nativeRole) return nativeRole;
    if (candidates[0]) return candidates[0];

    // Create a clean default native role for this location + engine
    const baseName = location.type === 'local'
      ? (label(engine))
      : `${location.name} ${label(engine)}`;
    let name = baseName;
    for (let i = 2; this.store.state.roles.some(r => r.name === name); i++) {
      name = `${baseName} ${i}`;
    }
    return this.store.saveRole({
      name,
      description: `导入 ${label(engine)} 项目自动创建的角色`,
      engine,
      provider: 'native',
      locationId: location.id,
      permission: 'workspace-write',
      ...(engine === 'codex' && location.type === 'local' ? { codexLoginSource: 'desktop' } : {}),
    });
  }

  async _readSessionMessages(location, items, { codexHome = '', claudeDir = '' } = {}) {
    if (!items.length) return {};

    if (location.type === 'local') {
      const dirs = defaultLocalDirs({ codexHome, claudeDir });
      const out = {};
      for (const item of items) {
        const root = item.engine === 'codex' ? dirs.codexHome : dirs.claudeDir;
        if (!item.filePath || !fs.existsSync(item.filePath) || !isSafeInside(item.filePath, root)) continue;
        try {
          const parsed = item.engine === 'codex'
            ? parseCodexFile(item.filePath, { includeMessages: true })
            : parseClaudeFile(item.filePath, { includeMessages: true });
          if (parsed) out[item.key] = parsed;
        } catch {}
      }
      return out;
    }

    const remoteCodex = validateRemoteDataDir(codexHome);
    const remoteClaude = validateRemoteDataDir(claudeDir);
    const { script } = await deployRemoteScanner(this.locations, location.id);
    const args = ['python3', shellQuote(script), 'read'];
    if (remoteCodex) args.push('--codex-home', shellQuote(remoteCodex));
    if (remoteClaude) args.push('--claude-dir', shellQuote(remoteClaude));
    const payload = JSON.stringify(items.map(({ key, engine, sessionId, filePath }) => ({ key, engine, sessionId, filePath })));
    const cmd = 'printf %s ' + shellQuote(payload) + ' | ' + args.join(' ');
    const output = await this.locations.exec(location.id, cmd, 60000);
    return JSON.parse(output)?.sessions || {};
  }

  _trySeedNativeSession(chat, role, project, location, sessionId, localCodexHome) {
    // Only bind native session directly when AI Team runs that role against the exact same CLI state directory
    const isAgy = role.engine === 'antigravity' && role.provider==='native';
    if (location.type !== 'local' || (!isAgy && (role.engine !== 'codex' || !usesDesktopLogin(role)))) return;
    if (!nativeSessions.validId(sessionId)) return;
    const expectedHome = this.agents?.desktopHome ? this.agents.desktopHome() : desktopHome();
    if (!isAgy && normalizeDirPath(localCodexHome, location) !== normalizeDirPath(expectedHome, location)) return;
    const directory = project.directories.find(d => d.locationId === location.id);
    if (!directory) return;

    let executable = '';
    try { executable = findExecutable(role); } catch {}
    const env = this.agents?.environment ? this.agents.environment(role) : { CODEX_HOME: expectedHome };
    const plan = nativeSessions.plan({
      store: this.store,
      chatId: chat.id,
      role,
      project,
      location,
      directory,
      executable,
      desktopHome: isAgy ? '' : expectedHome,
      env,
      relayReplies: chat.relayReplies,
    });
    plan.identify(sessionId);
    for (const msg of chat.messages) {
      plan.record.seen[msg.id] = nativeSessions.messageHash(msg, chat.omitHistoryNotes);
    }
    plan.record.status = 'ready';
    plan.record.updatedAt = Date.now();
  }

  async importProjects({ locationId = 'local', codexHome = '', claudeDir = '', roleMap = {}, agyMode = 'history', projects = [] } = {}) {
    const location = this.store.get('locations', locationId);
    if (!Array.isArray(projects) || !projects.length) {
      throw new Error('请至少选择一个要导入的项目。');
    }

    const remoteHome = location.type === 'ssh' && location.os === 'linux'
      ? (await this.locations.exec(location.id, 'printf %s "$HOME"')).trim()
      : '';
    const localDirs = location.type === 'local' ? defaultLocalDirs({ codexHome, claudeDir }) : null;

    // Collect all requested sessions to batch-read their transcripts once
    const readItems = [];
    projects.forEach((proj, pIdx) => {
      for (const s of proj.sessions || []) {
        if (!['codex', 'claude', 'antigravity'].includes(s.engine) || !s.sessionId) continue;
        const key = `${pIdx}:${s.engine}:${s.sessionId}`;
        readItems.push({ key, engine: s.engine, sessionId: s.sessionId, filePath: s.filePath, cwd:proj.cwd });
      }
    });
    const agyItems=readItems.filter(i=>i.engine==='antigravity');
    const transcripts = await this._readSessionMessages(location, readItems.filter(i=>i.engine!=='antigravity'), { codexHome, claudeDir });
    if (agyItems.length) {
      if (!localDirs || !['history','resume','fork'].includes(agyMode)) throw new Error('请选择本机 Antigravity 导入方式。');
      const seen=existingImportedSessionKeys(this.store);
      for (const item of agyItems) {
        const key=location.id+'::antigravity::'+item.sessionId;
        if (seen.has(key)) throw new Error('该 Antigravity 会话已导入，请取消重复选择。');
        seen.add(key);
      }
      const id=roleMap.antigravity;
      if (id && id!=='__auto__' && !this.store.state.roles.some(r=>r.id===id && r.engine==='antigravity' && r.locationId===location.id && r.provider==='native' && r.enabled!==false))
        throw new Error('请选择本机 Antigravity 角色。');
      Object.assign(transcripts,await agy.read(agyItems,agyMode));
    }

    const createdProjects = [];
    const mergedProjects = [];
    const createdChats = [];
    const projectIds = [];

    for (let pIdx = 0; pIdx < projects.length; pIdx++) {
      const spec = projects[pIdx];
      const cwd = String(spec.cwd || '').trim();
      if (!cwd) continue;

      const selectedSessions = (spec.sessions || []).filter(s => ['codex', 'claude', 'antigravity'].includes(s.engine) && s.sessionId);
      const enginesNeeded = [...new Set(selectedSessions.map(s => s.engine))];
      const rolesByEngine = new Map();
      for (const eng of enginesNeeded) {
        rolesByEngine.set(eng, this._resolveRoleForEngine(location, eng, roleMap?.[eng]));
      }
      if (!rolesByEngine.size) {
        const fallbackRole = this.store.state.roles.find(r => r.enabled !== false && r.locationId === location.id)
          || this._resolveRoleForEngine(location, 'codex', roleMap?.codex);
        rolesByEngine.set(fallbackRole.engine, fallbackRole);
      }

      const roleIdsForProject = [...new Set([...rolesByEngine.values()].map(r => r.id))];
      let project;

      if (spec.mergeProjectId) {
        const exactMatches = findExactMatchingProjects(this.store, location, cwd, remoteHome);
        if (!exactMatches.some(m => m.id === spec.mergeProjectId)) {
          throw new Error(`项目路径「${cwd}」与目标已有项目的路径设置不完全一致，无法合并。`);
        }
        project = this.store.get('projects', spec.mergeProjectId);
        project.roleIds = [...new Set([...(project.roleIds || []), ...roleIdsForProject])];
        mergedProjects.push(project.id);
      } else {
        const name = sanitizeProjectName(spec.name, defaultProjectNameFromPath(cwd, location.os === 'linux'));
        project = this.store.saveProject({
          name,
          directories: [{ locationId: location.id, path: cwd }],
          roleIds: roleIdsForProject,
        });
        createdProjects.push(project.id);
      }
      if (!projectIds.includes(project.id)) projectIds.push(project.id);

      // Sessions are NEVER merged: each imported session creates its own independent chat.
      for (const s of selectedSessions) {
        const key = `${pIdx}:${s.engine}:${s.sessionId}`;
        const transcript = transcripts[key];
        const role = rolesByEngine.get(s.engine);
        const chatName = String(s.title || transcript?.title || `${label(s.engine)} 会话`).trim().slice(0, 100);
        const rawMessages = Array.isArray(transcript?.messages) ? transcript.messages : [];
        const baseAt = Number(s.updatedAt || transcript?.updatedAt || Date.now());

        const messages = rawMessages.map((m, idx) => {
          const at = Number(m.at) || (baseAt - (rawMessages.length - idx) * 1000);
          if (m.role === 'user') {
            return {
              id: crypto.randomUUID(),
              kind: 'user',
              text: String(m.text || '').slice(0, MAX_MESSAGE_CHARS),
              status: 'accepted',
              at,
            };
          }
          return {
            id: crypto.randomUUID(),
            kind: 'assistant',
            roleId: role.id,
            roleName: role.name,
            locationId: role.locationId,
            text: String(m.text || '').slice(0, MAX_MESSAGE_CHARS),
            status: 'complete',
            at,
          };
        });

        if (transcript?.truncated) {
          messages.unshift({
            id: crypto.randomUUID(),
            kind: 'system',
            status: 'complete',
            text: `此会话原记录较长，已导入最近 ${messages.length} 条对话消息。`,
            at: (messages[0]?.at || baseAt) - 1,
          });
        }

        const chat = this.store.createChat(
          { projectId: project.id, name: chatName, roleIds: [role.id] },
          {
            messages,
            updatedAt: messages.length ? messages[messages.length - 1].at : baseAt,
            importedSession: {
              locationId: location.id,
              engine: s.engine,
              sessionId: s.sessionId,
              cwd,
              importedAt: Date.now(),
            },
          }
        );

        if (s.engine==='antigravity' && agyMode!=='history') {
          this._trySeedNativeSession(chat,role,project,location,transcript.sessionId);
        }
        if (localDirs && s.engine === 'codex') {
          try {
            this._trySeedNativeSession(chat, role, project, location, s.sessionId, localDirs.codexHome);
          } catch {}
        }
        createdChats.push(chat.id);
      }
    }

    if (projectIds[0]) {
      this.store.state.settings.lastProjectId = projectIds[0];
    }
    this.store.save();
    this.emit?.();
    return { createdProjects, mergedProjects, createdChats, projectIds };
  }
}

module.exports = {
  ProjectImporter,
  normalizeDirPath,
  sanitizeProjectName,
  findExactMatchingProjects,
  parseCodexFile,
  parseClaudeFile,
  scanLocalCodex,
  scanLocalClaude,
  groupSessionsIntoProjects,
};
