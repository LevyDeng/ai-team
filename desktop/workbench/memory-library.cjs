const { randomUUID, createHash } = require('node:crypto');
const { privateRuns, publicMessage } = require('./conversations.cjs');
const policy = require('./memory-policy.js');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = message => { throw new Error(message); };
const transaction = (db, action) => {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
};
const defaults = { version: 0, enabled: false, collectWhileOff: false, mode: 'full', preferences: false,
  overrides: {}, privateChats: [], modelRoleId: '', dailyLimit: 20, endpoint: '', embeddingModel: '' };
const configFor = db => JSON.parse(db.prepare('SELECT data FROM memory_config WHERE id=1').get()?.data || 'null') || defaults;
const entryFor = (db, id) => JSON.parse(db.prepare('SELECT data FROM memory_items WHERE id=?').get(id)?.data || 'null');
const entriesFor = (db, projectId) => db.prepare("SELECT data FROM memory_items WHERE project=? OR project=''").all(projectId)
  .map(row => JSON.parse(row.data));
const put = (db, entry) => db.prepare('INSERT OR REPLACE INTO memory_items(id,project,data) VALUES(?,?,?)')
  .run(entry.id, entry.projectId, JSON.stringify(entry));
const sourceKey = (chatId, id) => digest([chatId, id]);
function visible(message, chat) {
  return !!(message?.text?.trim() && !message.moderatorTask && !message.branchContext && !message.nativeTerminalId &&
    publicMessage(message, privateRuns(chat)) && (!message.workflowRunId || message.workflowResult) &&
    (message.kind === 'user' && message.status === 'accepted' || message.kind === 'assistant' && message.status === 'complete'));
}
function sourceFor(chat, message, position = chat.messages.indexOf(message)) {
  return { chatId: chat.id, id: message.id, position,
    hash: digest([message.kind, message.roleId, message.text]) };
}
function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, '');
}
function tokens(value) {
  const result = new Set();
  for (const word of value.normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|[\p{Script=Latin}\p{N}_]+/gu) || []) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1));
    } else result.add(word);
  }
  return result;
}
function overlap(first, second) {
  let count = 0;
  for (const token of first) if (second.has(token)) count++;
  return count;
}
const secret = text => /(?:\b(?:password|api[_-]?key|authorization|token|secret)|密码|密钥)\s*[:=：]|-----BEGIN [\w ]*PRIVATE KEY|(?:sk-|xox[bpa]-)[\w-]{12,}/i.test(text);
function suppressed(db, source) {
  return db.prepare('SELECT 1 FROM memory_skipped WHERE key=?').get(sourceKey(source.chatId, source.id));
}
function suppress(db, entry) {
  for (const source of entry.sources) db.prepare('INSERT OR IGNORE INTO memory_skipped VALUES(?)').run(sourceKey(source.chatId, source.id));
  // A digest may repeat an assertion that was corrected or forgotten.
  if (entry.sources.length && entry.kind !== 'summary') {
    const changed = new Set(entry.sources.map(s => sourceKey(s.chatId,s.id)));
    for (const row of db.prepare("SELECT data FROM memory_items WHERE json_extract(data,'$.kind')='summary'").all()) {
      const summary = JSON.parse(row.data);
      if (summary.author === 'auto' && summary.sources.some(s => changed.has(sourceKey(s.chatId,s.id)))) {
        db.prepare('DELETE FROM memory_items WHERE id=?').run(summary.id);
      }
    }
  }
}
function validateBody(value) {
  const text = typeof value.text === 'string' ? value.text.trim() : '';
  if (!text || [...text].length > 240) fail('记忆正文请填写 1 到 240 个字。');
  if (secret(text)) fail('请先去掉疑似密钥或密码的内容。');
  const tags = [...new Set(value.tags || [])];
  if (tags.length > 4 || tags.some(t => typeof t !== 'string' || !t.trim() || secret(t) || [...t].length > 24)) fail('最多填写 4 个不含密钥的标签，每个标签 1 到 24 个字。');
  return { text, tags: tags.map(tag => tag.trim()) };
}
function insertExtracted(db, projectId, { text, tags, sources, kind, confirmed }) {
  if (!sources.length || sources.some(source => suppressed(db, source)) || secret(text)) return;
  const scope = kind === 'summary' ? 'topic' : 'team';
  const existing = entriesFor(db, projectId).filter(item => item.projectId === projectId && !item.roleId);
  const parts = tokens(text);
  let related;
  for (const entry of existing) {
    if (normalize(entry.text) === normalize(text)) {
      if (entry.author === 'auto' && entry.status !== 'inactive' && entry.kind === kind) {
        const additional = sources.filter(s => !entry.sources.some(previous => previous.chatId === s.chatId && previous.id === s.id));
        if (additional.length && entry.sources.length < 24) {
          entry.sources.push(...additional.slice(0,24-entry.sources.length));
          entry.version++;
          entry.updatedAt = Date.now();
          put(db,entry);
        }
      }
      return;
    }
    if (scope === 'topic' || entry.scope === 'topic' || entry.status !== 'active') continue;
    const other = tokens(entry.text);
    const common = overlap(parts, other);
    if (common >= 2 && common >= Math.min(parts.size, other.size) * 0.5 ||
        tags.some(tag => entry.tags.includes(tag))) {
      confirmed = false;
      related = {id:entry.id,version:entry.version};
    }
  }
  const now = Date.now();
  const entry = { id: randomUUID(), projectId, scope, kind, ...validateBody({text, tags}), sources, related,
    version: 1, pinned: false, status: confirmed ? 'active' : 'pending', author: 'auto', createdAt: now, updatedAt: now };
  put(db, entry);
  if (scope === 'topic') {
    const older = existing.filter(e => e.kind === 'summary' && e.author === 'auto' && e.status === 'active' &&
      e.sources[0]?.chatId === sources[0].chatId).sort((a,b) => b.updatedAt - a.updatedAt);
    for (const item of older.slice(7)) put(db,{...item,status:'inactive',version:item.version+1,updatedAt:now});
  }
  return entry;
}

class MemoryLibrary {
  constructor({ store, vault, fetch = globalThis.fetch, readOnly = false }) {
    Object.assign(this, {store, vault, fetch, readOnly});
    if (!readOnly) store.database.use(db => db.exec([
      'CREATE TABLE IF NOT EXISTS memory_config (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS memory_items (id TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL, vectors TEXT)',
      'CREATE INDEX IF NOT EXISTS memory_by_project ON memory_items(project)',
      'CREATE TABLE IF NOT EXISTS memory_requests (id TEXT PRIMARY KEY, hash TEXT NOT NULL, result TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS memory_skipped (key TEXT PRIMARY KEY)',
      'CREATE TABLE IF NOT EXISTS memory_tasks (id TEXT PRIMARY KEY, chat TEXT NOT NULL, due INTEGER, data TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS memory_usage (day TEXT PRIMARY KEY, calls INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS memory_reports (id TEXT PRIMARY KEY, project TEXT NOT NULL, updated INTEGER NOT NULL, data TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS memory_report_project ON memory_reports(project,updated)'
    ].join(';\n')));
  }
  config() { return this.store.database.use(configFor); }
  context({ chatId, projectId, roleId } = {}) {
    const { chats, projects, roles } = this.store.state;
    const chat = chatId && chats.find(c => c.id === chatId);
    if (chatId && (!chat || projectId && chat.projectId !== projectId)) fail('找不到对应会话，请刷新。');
    const project = projects.find(p => p.id === (projectId || chat?.projectId));
    if (!project) fail('请先选择项目。');
    const role = roleId && roles.find(r => r.id === roleId);
    if (roleId && !role) fail('找不到对应角色，请刷新。');
    return { project, chat, role, projectId: project.id, chatId: chat?.id, roleId: role?.id, engine: role?.engine };
  }
  configure(input) {
    const updated = this.store.database.use(db => transaction(db, () => {
      const current = configFor(db);
      if (input.version !== current.version) fail('设置已变化，请刷新后重新设置。');
      const value = structuredClone(current);
      const { scope, mode } = input;
      if (scope === 'private') {
        const {chat} = this.context(input);
        if (!chat || typeof input.private !== 'boolean') fail('请指定会话。');
        value.privateChats = value.privateChats.filter(id => id !== chat.id);
        if (input.private) value.privateChats.push(chat.id);
      } else if (scope === 'global') {
        if (!Object.hasOwn(policy.modes, mode) ||
            ['enabled','collectWhileOff','preferences'].some(field => typeof input[field] !== 'boolean')) fail('请选择有效的记忆模式。');
        if (!Number.isInteger(input.dailyLimit) || input.dailyLimit < 0 || input.dailyLimit > 500) fail('每日自动整理上限为 1 到 500 次，填 0 表示不限。');
        if (input.modelRoleId && input.modelRoleId !== current.modelRoleId &&
            !this.store.state.roles.some(r => r.id === input.modelRoleId && ['codex','claude'].includes(r.engine) && r.enabled !== false)) fail('请选择可用的 Codex 或 Claude 整理角色。');
        const endpoint = input.endpoint?.trim() || '', embeddingModel = input.embeddingModel?.trim() || '';
        if (!!endpoint !== !!embeddingModel) fail('请同时填写向量接口和模型，或同时留空。');
        if (endpoint) {
          const url = URL.parse(endpoint);
          if (!url || url.username || url.password || url.search || url.hash ||
              !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) fail('向量接口请使用 HTTPS 或本机回环地址，不要在地址内填写密钥。');
        }
        if (endpoint !== current.endpoint || embeddingModel !== current.embeddingModel) db.exec('UPDATE memory_items SET vectors=NULL');
        if (input.apiKey?.trim()) this.vault.set('memory:' + digest(endpoint), input.apiKey.trim());
        else if (input.removeKey) this.vault.remove('memory:' + digest(endpoint));
        Object.assign(value, {mode, enabled: input.enabled, collectWhileOff: input.collectWhileOff, preferences: input.preferences,
          modelRoleId: input.modelRoleId || '', dailyLimit: input.dailyLimit, endpoint, embeddingModel});
      } else {
        const ctx = this.context(input);
        if (!['chatRole','chat','project','role'].includes(scope) ||
            (['chatRole','chat'].includes(scope) && !ctx.chat) ||
            (['chatRole','role'].includes(scope) && !ctx.role) ||
            (scope === 'chatRole' && !ctx.chat.roleIds.includes(ctx.roleId)) ||
            (mode !== '' && !Object.hasOwn(policy.modes, mode))) fail('请选择有效的记忆范围和模式。');
        const key = policy.key(scope, ctx);
        if (mode) value.overrides[key] = mode;
        else delete value.overrides[key];
      }
      value.version++;
      db.prepare('INSERT OR REPLACE INTO memory_config VALUES(1,?)').run(JSON.stringify(value));
      return value;
    }));
    this.onChange?.(updated);
    return updated;
  }
  // Source history stays in the workspace. The local executor only receives the current chat.
  source(db, source, projectId) {
    const { chatId, id, position, hash } = source;
    let chat = this.store.state.chats.find(c => c.id === chatId);
    let message;
    if (this.readOnly) {
      chat = JSON.parse(db.prepare('SELECT data FROM chats WHERE id=?').get(chatId)?.data || 'null');
      message = JSON.parse(db.prepare('SELECT data FROM messages WHERE chat_id=? AND position=?').get(chatId, position)?.data || 'null');
    } else message = chat?.messages[position] || null;
    if (!chat || chat.disbandedAt || projectId && chat.projectId !== projectId) return;
    if (message?.id !== id) message = chat.messages?.find(item => item.id === id);
    if (visible(message, chat) && digest([message.kind, message.roleId, message.text]) === hash) return message;
  }
  valid(db, entry) {
    return entry.sources.every(source => this.source(db, source, entry.projectId)) &&
      (!entry.roleId || this.store.state.roles.some(role => role.id === entry.roleId));
  }
  list(projectId) {
    this.context({projectId});
    return this.store.database.use(db => entriesFor(db, projectId).map(entry =>
      this.valid(db, entry) ? entry : { id: entry.id, version: entry.version, projectId: entry.projectId,
        status: 'invalid', sources: [], text: '来源已变化或不可用，已停止使用。', tags: [] }));
  }
  change(input) {
    const {project, chat, role} = this.context(input);
    const { action, requestId, id, version, scope } = input;
    if (typeof requestId !== 'string' || !requestId || requestId.length > 96) fail('缺少操作标识，请重试。');
    const result = this.store.database.use(db => transaction(db, () => {
      const hash = digest(input);
      const prior = db.prepare('SELECT * FROM memory_requests WHERE id=?').get(requestId);
      if (prior) return prior.hash === hash ? prior.result : fail('操作已变化，请重新提交。');
      const previous = id && entryFor(db, id);
      if (id && (!previous || previous.projectId && previous.projectId !== project.id || previous.version !== version)) fail('这条记忆已被修改或删除，请刷新后重新选择。');
      const key = id || randomUUID();
      if (action === 'delete' && previous) {
        suppress(db, previous);
        db.prepare('DELETE FROM memory_items WHERE id=?').run(id);
      } else {
        if (action !== 'save' || !['team','role','preference','topic'].includes(scope)) fail('请选择记忆范围。');
        if (scope === 'role' && (!role || !project.roleIds.includes(role.id) || ['slack-chat','gemini-web'].includes(role.engine))) fail('请选择本项目的 AI 角色。');
        const config = configFor(db);
        let sources = previous?.sources || [];
        if (previous && !this.valid(db, previous)) fail('原文已变化，请重新选择来源。');
        if (!previous && input.messageId) {
          const message = chat?.messages.find(m => m.id === input.messageId);
          if (!visible(message, chat) || chat.disbandedAt || config.privateChats.includes(chat.id)) fail('此消息不可保存，请检查会话和原文。');
          sources = [sourceFor(chat, message)];
        }
        if (scope === 'topic' && !sources.length) fail('话题记忆需要关联原始消息。');
        if (scope !== 'preference' && previous?.scope === 'preference' &&
            sources.some(s => !this.source(db,s,project.id))) fail('请在原消息所属的项目中调整范围。');
        const now = Date.now();
        const entry = { id: key, projectId: scope === 'preference' ? '' : project.id, scope,
          ...validateBody(input), ...(scope === 'role' && {roleId: role.id}), sources,
          version: (previous?.version || 0) + 1, author: 'user', kind: previous?.kind || 'manual',
          pinned: input.pinned === true, status: ['inactive','pending'].includes(input.status) ? input.status : 'active',
          createdAt: previous?.createdAt || now, updatedAt: now };
        if (entry.pinned && entry.status === 'active') {
          const pins = entriesFor(db, project.id).filter(e => e.id !== key && e.projectId === entry.projectId &&
            e.roleId === entry.roleId && e.pinned && e.status === 'active');
          if (pins.length >= (entry.roleId || !entry.projectId ? 1 : 2)) fail('置顶已满，请先取消其他置顶。每项目全队可置顶两条，个人偏好和每个角色各一条。');
        }
        if (previous && previous.related && input.replaceRelated) {
          const old = entryFor(db,previous.related.id);
          if (!old || old.version !== previous.related.version || old.projectId !== project.id ||
              old.status !== 'active' || entry.scope !== 'team' || entry.status !== 'active') fail('原记忆已变化，请刷新后重新核对。');
          suppress(db,old);
          put(db,{ ...old, author:'user', status:'inactive', version:old.version+1, updatedAt:now });
        }
        if (previous && (entry.status === 'inactive' || entry.text !== previous.text || entry.scope !== previous.scope ||
            entry.roleId !== previous.roleId)) suppress(db, previous);
        put(db, entry);
      }
      db.prepare('INSERT INTO memory_requests VALUES(?,?,?)').run(requestId, hash, key);
      return key;
    }));
    return result;
  }
  cleanup() {
    this.store.database.use(db => transaction(db, () => {
      for (const row of db.prepare('SELECT data FROM memory_items').all()) {
        const entry = JSON.parse(row.data);
        if ((entry.projectId && !this.store.state.projects.some(project => project.id === entry.projectId)) ||
            !this.valid(db, entry)) db.prepare('DELETE FROM memory_items WHERE id=?').run(entry.id);
      }
    }));
  }
}
module.exports = { MemoryLibrary, configFor, entryFor, entriesFor, put, transaction, sourceFor, suppressed, insertExtracted,
  visible, normalize, tokens, overlap, secret, digest };
