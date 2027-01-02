const { providerUrl } = require('./api/endpoint.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { settings: proxySettings } = require('./proxy.cjs');
const conversations = require('./conversations.cjs');
const {resolveCacheTtl,supportsCodexSpeed,validNativeCompaction,nativeCompactionTokens,modelOverrides} = require('./chat-settings.js');
const {workflowTotals} = require('./prompt-cache.cjs');
const {isVendor,supportsRemote,customSettings}=require('./vendor-agents.cjs');
const {engine:geminiWebEngine}=require('./gemini-web.cjs');
const {engine:slackChatEngine, conversationId:slackConversationId}=require('./slack-chat.cjs');
const workflowPriorities = require('./workflow-ratings.js');
const roleFolders = require('./role-folders.cjs');
const collaboration = require('./collaboration.js');
const themes = require('./themes.js');
const { WorkspaceDatabase, messageView } = require('./workspace-db.cjs');
const { messageText } = require('./attachment-text.js');
const { overviewMode } = require('./workspace-overview.cjs');
const projectOrders = ['recent', 'name', 'created', 'manual'];
const id = () => crypto.randomUUID();
function atomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.' + id();
  try { fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { try { fs.unlinkSync(temporary); } catch {} }
}
function normalizeMcpTunnel(value, os, previous) {
  if (os !== 'linux') return undefined;
  const raw = value && typeof value === 'object' ? value : previous && typeof previous === 'object' ? previous : null;
  const remotePort = raw?.remotePort === undefined || raw?.remotePort === '' ? 18111 : Number(raw.remotePort);
  if (!Number.isInteger(remotePort) || remotePort < 1024 || remotePort > 65535) {
    throw new Error('MCP 反向隧道端口必须是 1024 到 65535 之间的整数。');
  }
  return {
    enabled: Boolean(raw?.enabled),
    remotePort,
    autoStart: Boolean(raw?.autoStart),
    syncRemoteEnv: raw?.syncRemoteEnv !== false,
  };
}
function text(value, limit = 200) { return typeof value === 'string' ? value.trim().slice(0, limit) : ''; }
function modelSyncTargets(chats, role) {
  const targets = modelOverrides(chats, role.id, role.model);
  // Queued and scheduled messages capture the effective model, including for guest roles.
  function addMessage(value) {
    const settings = value?.roleSettings?.[role.id];
    if (settings && settings.model !== role.model) targets.push(settings);
  }
  for (const chat of chats) {
    if (chat.disbandedAt) continue;
    for (const entry of chat.inputQueue || []) if (entry.state === 'pending') addMessage(entry.value);
    for (const task of chat.scheduledTasks || []) if (task.kind === 'message') addMessage(task.value);
  }
  return targets;
}
function cloneRoleName(roles, name, limit) {
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? '（副本）' : '（副本 ' + index + '）';
    let prefix = name.slice(0, limit - suffix.length);
    if (/[\uD800-\uDBFF]$/.test(prefix)) prefix = prefix.slice(0, -1);
    const candidate = prefix + suffix;
    if (!roles.some(role => role.name === candidate)) return candidate;
  }
}
function searchChatMessages(chats, query, offset, includeChat = false) {
  const {privateRuns,publicMessage}=require('./conversations.cjs');
  const needle = String(query).trim().slice(0, 300).toLowerCase();
  const start = Number.isInteger(offset) ? Math.max(0, offset) : 0;
  const matches = [];
  let total = 0;
  if (!needle) return { matches, total };
  for (const chat of chats) {
    const hidden=privateRuns(chat);
    for (let position = chat.messages.length - 1; position >= 0; position--) {
      const message = chat.messages[position];
      if (!publicMessage(message,hidden)) continue;
      const value = messageText(message);
      const index = value.toLowerCase().indexOf(needle);
      if (index < 0) continue;
      if (total >= start && matches.length < 30) {
        matches.push({
          id: message.id, at: message.at, roleName: message.roleName, kind: message.kind,
          excerpt: (index > 42 ? '…' : '') + value.slice(Math.max(0, index - 42), index + needle.length + 75) + (index + needle.length + 75 < value.length ? '…' : ''),
          ...(includeChat ? { chatId: chat.id, projectId: chat.projectId } : {}),
        });
      }
      total++;
    }
  }
  return { matches, total };
}
class Store {
  constructor(directory, root, options) {
    this.directory = directory;
    fs.mkdirSync(directory, { recursive: true });
    this.file = path.join(directory, 'workspace.sqlite');
    this.database = new WorkspaceDatabase(this.file, options);
    const legacy = path.join(directory, 'workspace.json');
    try {
      this.state = this.database.load();
      const imported = !this.state;
      if (!this.state && fs.existsSync(legacy)) this.state = JSON.parse(fs.readFileSync(legacy, 'utf8'));
      if (!this.state) {
        let old; try { old = JSON.parse(fs.readFileSync(path.join(root, '.runtime/desktop/state.json'), 'utf8')); } catch {}
        let connection;
        if (process.platform === 'win32') {
          try { connection = require('../config.cjs').connectionSettings(root); } catch {}
        }
        const remote = connection ? { id: 'relay-server', name: 'Relay VPS', type: 'ssh', os: 'linux', control: 'ssh', managed: true,
          host: connection.target.split('@')[1], username: connection.target.split('@')[0], port: connection.sshPort, keyPath: connection.keyPath } : null;
        const roles = [
          { id: id(), name: '铃音', avatar: 0, description: '开发搭档', persona: '', examples: '', engine: 'codex', provider: 'native', locationId: 'local', model: '', effort: 'medium', permission: 'workspace-write', executable: '' },
          { id: id(), name: '代码专家', avatar: 1, description: '代码审查与实现', persona: '', examples: '', engine: 'claude', provider: 'native', locationId: remote?.id || 'local', model: '', effort: '', permission: 'acceptEdits', executable: '' },
          { id: id(), name: '游戏顾问', avatar: 2, description: '玩法与系统讨论', persona: '', examples: '', engine: 'codex', provider: 'native', locationId: 'local', model: '', effort: 'medium', permission: 'workspace-write', executable: '' },
        ];
        const projects = (old?.projects || []).map(p => ({ id: p.id, name: p.name, createdAt: p.createdAt, roleIds: roles.map(r => r.id), directories: (p.locations || [{ kind: 'local', path: p.localPath }, { kind: 'remote', path: p.path }]).filter(d => d.path && (d.kind === 'local' || remote)).map(d => ({ locationId: d.kind === 'local' ? 'local' : remote.id, path: d.path })), legacy: true }));
        if (!projects.length) projects.push({ id: id(), name: '我的项目', createdAt: Date.now(), roleIds: roles.map(r => r.id), directories: [{ locationId: 'local', path: root }] });
        this.state = { version: 1, projects, roles, locations: [{ id: 'local', name: '本机', type: 'local', control: 'ssh' }, ...(remote ? [remote] : [])], chats: [], settings: { keepAwake: true, maxJobs: 3 } };
      }
      const local = this.state.locations.find(location => location.id === 'local');
      if (local) local.os = process.platform === 'win32' ? 'windows' : process.platform;
      this.state.workflowPriorities ??= workflowPriorities.migrate(this.state.roles, id);
      this.state.settings.replySound = this.state.settings.replySound === true;
      if (!themes.isValid(this.state.settings.theme)) this.state.settings.theme = 'system';
      for (const chat of this.state.chats) {
        require('./native-sessions.cjs').markInterrupted(chat);
        conversations.initialize(chat, this.state.roles);
        require('./input-queue.cjs').initialize(chat);
        for (const message of chat.messages) if (message.status === 'running' && (!chat.localTask || message.localTaskId !== chat.localTask.id)) { message.status = 'interrupted'; message.note = 'App closed before completion. The partial response is preserved.'; }
        for (const message of chat.messages) if (message.status === 'submitting') { message.status='unconfirmed';message.note='CLI submission was not confirmed. Restore this message to retry.'; }
      }
      this.save();
      if (imported) this.state = this.database.load();
    } catch (error) {
      this.database.close();
      throw error;
    }
  }
  save(beforeCommit) {
    this.database.save(this.state, beforeCommit);
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }
  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try { this.save(); }
      catch (error) { console.error('Could not save the workspace:', error); this.scheduleSave(); }
    }, 700);
    this.saveTimer.unref();
  }
  close() {
    try { this.save(); }
    finally { this.database.close(); }
  }
  persisted() { return this.database.load({cache:false, eager:true}); }
  snapshot() { return structuredClone(this.state); }
  summary() {
    const {privateRuns,publicMessage}=require('./conversations.cjs');
    const { chats, gitWorktreeOrigins, ...workspace } = this.state;
    return structuredClone({ ...workspace, chats: chats.map(chat => {
      const hidden=privateRuns(chat);
      const { messages, gitWorktreeHistory, nativeSessions, interactiveTerminals, moderatorMemory, nativeHandoffs, voice, roleVoices, workflowRuns, workflow, scheduledTasks, ...metadata } = chat;
      const historyVersion = this.database.historyVersion(chat.id);
      const cache = workflow || workflowRuns?.length ? workflowTotals(messages,historyVersion) : null;
      const {nativeSessions:workflowSessions,batchSessions:workflowBatchSessions,batchCheckpoints:workflowCheckpoints,sourceSnapshots:workflowSources,
        batchLessons:workflowLessons,itemOutcomes:workflowOutcomes,assignedItems:workflowAssigned,...workflowOptions} = workflow || {};
      return {
        ...metadata,
        ...(workflow?{workflow:{...workflowOptions,cacheUsage:cache.get('')}}:{}),
        ...(scheduledTasks?.length ? {scheduledTasks:scheduledTasks.map(require('./scheduled-tasks.cjs').view)} : {}),
        ...(workflowRuns?{workflowRuns:workflowRuns.map(flow=>{
          const cacheUsage = cache.get(flow.id);
          if (flow.type==='goal') return {...require('./goal-workflow.cjs').summary(flow),cacheUsage};
          const {baseSnapshot,sourceSnapshots,visits,activeSources,attempts,nativeSessions,batchSessions,batchCheckpoints,batchLessons,itemOutcomes,assignedItems,workflowInputBriefs,...run}=flow;
          return {...run,attempts:attempts.slice(-1),cacheUsage};
        })}:{}),
        historyVersion,
        nativeSessions: nativeSessions && Object.fromEntries(Object.entries(nativeSessions).map(([id, {seen, ...record}]) => [id, record])),
        lastMessage: messagePreview(messages.findLast(message => !message.moderatorTask&&publicMessage(message,hidden))),
      };
    }) });
  }
  selectProject(projectId) {
    const project = this.get('projects', projectId);
    const { settings } = this.state;
    const previous = [settings.lastProjectId, project.lastUsedAt];
    settings.lastProjectId = projectId;
    project.lastUsedAt = Date.now();
    try { this.save(); }
    catch (error) { [settings.lastProjectId, project.lastUsedAt] = previous; throw error; }
    return project.lastUsedAt;
  }
  sortProjects(order, direction) {
    if (!projectOrders.includes(order)) throw new Error('请选择有效的项目排序方式。');
    if (direction !== undefined && (order === 'manual' || !['asc', 'desc'].includes(direction))) {
      throw new Error('请选择有效的项目排序方向。');
    }
    const { settings } = this.state;
    const previous = [settings.projectOrder, settings.projectOrderDirections];
    settings.projectOrder = order;
    if (direction !== undefined) settings.projectOrderDirections = { ...settings.projectOrderDirections, [order]: direction };
    try { this.save(); }
    catch (error) { [settings.projectOrder, settings.projectOrderDirections] = previous; throw error; }
    return { projectOrder: order, projectOrderDirections: settings.projectOrderDirections };
  }
  saveDraft(chat, draft) {
    this.database.saveDraft(chat.id, draft);
    chat.draft = draft;
  }
  messagePage(chatId, { before, after, around } = {}) {
    const chat=this.get('chats',chatId), {privateRuns,publicMessage}=require('./conversations.cjs');
    const hidden=privateRuns(chat);
    const messages = chat.messages.filter(message=>publicMessage(message,hidden));
    const limit = 40;
    const last = Math.max(0, messages.length - limit);
    const anchor = before ?? after ?? around;
    const position = anchor === undefined ? -1 : messages.findIndex(message => message.id === anchor);
    let start = last;
    let end = messages.length;
    if (position >= 0) {
      if (before !== undefined) { start = Math.max(0, position - limit); end = position; }
      else {
        start = after !== undefined ? position + 1 : Math.max(0, Math.min(last, position - Math.floor(limit / 2)));
        end = Math.min(messages.length, start + limit);
      }
    }
    const page = messages.slice(start, end).map(messageView);
    return { messages: page, older: start > 0, newer: end < messages.length };
  }
  searchProject(projectId, query) {
    const needle = String(query).trim().slice(0, 300).toLowerCase();
    if (!needle) return [];
    const {privateRuns,publicMessage}=require('./conversations.cjs');
    return this.state.chats.filter(chat => {
      if (chat.projectId!==projectId) return false;
      const hidden=privateRuns(chat);
      return chat.messages.some(message=>publicMessage(message,hidden)&&messageText(message).toLowerCase().includes(needle));
    }).map(chat => chat.id);
  }
  searchMessages(chatId, query, offset = 0) {
    return searchChatMessages([this.get('chats', chatId)], query, offset);
  }
  searchOtherChats(chatId, query, offset = 0) {
    const { projectId } = this.get('chats', chatId);
    const chats = this.state.chats.filter(chat => chat.id !== chatId).sort((a, b) =>
      Number(b.projectId === projectId) - Number(a.projectId === projectId) ||
      (b.updatedAt || 0) - (a.updatedAt || 0));
    return searchChatMessages(chats, query, offset, true);
  }
  updateWorkflowPriority(ruleId, value) {
    const previous = this.state.workflowPriorities;
    if (ruleId && !previous.some(rule => rule.id === ruleId)) throw new Error('此规则已被移除，请刷新后再试。');
    let updated = previous.filter(rule => rule.id !== ruleId);
    if (value) {
      const rule = workflowPriorities.normalizeRule(value);
      if (workflowPriorities.findRule(updated, rule)) throw new Error('这组场景和职责已存在，请编辑原有规则。');
      if (rule.candidates.some(candidate => !this.state.roles.some(role => role.id === candidate.roleId && ![geminiWebEngine,slackChatEngine].includes(role.engine)))) {
        throw new Error('请选择可自动运行的角色，或移除已删除的角色。');
      }
      const next = { ...rule, id: ruleId || id() };
      updated = ruleId ? previous.map(item => item.id === ruleId ? next : item) : [...updated, next];
    }
    this.state.workflowPriorities = updated;
    try { this.save(); }
    catch (error) { this.state.workflowPriorities = previous; throw error; }
    return updated;
  }
  get(kind, value) {
    const item = this.state[kind]?.find(x => x.id === value);
    if (!item) throw new Error('The selected item no longer exists.');
    return item;
  }
  #checkRoleRemoval(roles, busyRole) {
    const blocked = [];
    const names = list => list.slice(0, 3).map(chat => '「' + chat.name + '」').join('、') + (list.length > 3 ? '等' : '');
    for (const role of roles) {
      if (busyRole?.(role.id)) blocked.push('请先结束「' + role.name + '」的任务和交互终端。');
      const chats = this.state.chats.filter(chat => !chat.disbandedAt && chat.roleIds.includes(role.id));
      const groups = chats.filter(chat => chat.roleIds.length > 1);
      const direct = chats.filter(chat => chat.roleIds.length === 1);
      if (groups.length) blocked.push('请先从群聊' + names(groups) + '中移除「' + role.name + '」。');
      if (direct.length) blocked.push('「' + role.name + '」仍在单聊' + names(direct) + '中，可先将单聊删除并归档。');
    }
    if (blocked.length) {
      throw new Error('未删除任何内容。\n' + blocked.slice(0, 4).join('\n') + (blocked.length > 4 ? '\n还有其他角色正在使用。' : ''));
    }
  }
  deleteRole(roleId, options = {}) {
    const role = this.get('roles', roleId);
    this.#checkRoleRemoval([role], options.busyRole);
    this.#removeRoles({ roles: [role], folders: [] }, options);
  }
  #removeRoles({ roles, folders }, { removeCredentials }) {
    const removed = new Set(roles.map(role => role.id));
    const folderIds = new Set(folders.map(folder => folder.id));
    const next = {};
    if (folderIds.size) next.roleFolders = this.state.roleFolders.filter(item => !folderIds.has(item.id));
    if (removed.size) {
      next.roles = this.state.roles.filter(role => !removed.has(role.id));
      next.projects = this.state.projects.map(project => {
        const roleIds = project.roleIds.filter(id => !removed.has(id));
        const roleDuties = project.roleDuties && Object.fromEntries(
          Object.entries(project.roleDuties).filter(([id]) => !removed.has(id)));
        return { ...project, roleIds, ...(roleDuties && { roleDuties }) };
      });
      next.workflowPriorities = this.state.workflowPriorities.map(rule => ({
        ...rule, candidates: rule.candidates.filter(item => !removed.has(item.roleId)),
      })).filter(rule => rule.candidates.length);
    }
    const previous = Object.fromEntries(Object.keys(next).map(key => [key, this.state[key]]));
    const restoreCredentials = removed.size ? removeCredentials?.([...removed]) : undefined;
    Object.assign(this.state, next);
    try { this.save(); }
    catch (error) {
      Object.assign(this.state, previous);
      restoreCredentials?.();
      throw error;
    }
  }
  updateRoleFolders(command, options = {}) {
    if (command?.action === 'preview-delete' || command?.action === 'delete') {
      const contents = roleFolders.contents(this.state, command.id);
      this.#checkRoleRemoval(contents.roles, options.busyRole);
      if (command.action === 'preview-delete') return contents;
      if (!command.preview) throw new Error('删除文件夹会同时删除其中的角色，请刷新页面后重新确认。');
      if (!isDeepStrictEqual(command.preview, contents)) {
        throw new Error('文件夹内容已变化，请重新确认删除范围。');
      }
      return this.#removeRoles(contents, options);
    }
    const previous = { roleFolders: this.state.roleFolders, roles: this.state.roles };
    const next = roleFolders.change(this.state, command, id);
    Object.assign(this.state, next);
    try { this.save(); }
    catch (error) { Object.assign(this.state, previous); throw error; }
  }
  saveRole(value, { syncModel = false } = {}) {
    const previous = value.id ? this.get('roles', value.id) : { id: id() };
    const isGeminiWeb = value.engine === geminiWebEngine;
    const isSlackChat = value.engine === slackChatEngine;
    if (!['codex', 'claude', 'opencode', geminiWebEngine, slackChatEngine].includes(value.engine) && !isVendor(value.engine)) throw new Error('Choose a supported agent.');
    if (!['native', 'openai', 'gemini', 'deepseek','moonshot'].includes(value.provider)) throw new Error('Choose a supported provider.');
    if (value.provider !== 'native' && value.engine !== 'codex') throw new Error('API providers currently use the Codex adapter.');
    const location = this.get('locations', value.locationId);
    if(isGeminiWeb && location.id !== 'local') throw new Error('Gemini Web uses the local browser.');
    if (isSlackChat && location.id !== 'local') throw new Error('Slack 私信角色仅支持本机运行。');
    if (isVendor(value.engine) && location.type !== 'local' && !supportsRemote(value.engine, location)) {
      throw new Error(value.engine === 'antigravity' ? 'Antigravity 需要使用本机或可通过 SSH 连接的 Linux VPS。' : '此角色引擎目前仅支持本机运行。');
    }
    const executable = text(value.executable, 2000);
    if (supportsRemote(value.engine, location) && executable && !/^(?:\/|~\/)[^\0\r\n]+$/.test(executable)) {
      throw new Error('VPS 上的 agy 路径必须以 / 或 ~/ 开头。留空可自动检测。');
    }
    if (value.provider !== 'native' && location.type !== 'local') throw new Error('API providers currently run locally. Native agents support SSH.');
    if (!text(value.name)) throw new Error('Enter a role name.');
    const permission = value.permission || (previous.engine === value.engine && (['codex','claude'].includes(previous.engine) || isVendor(previous.engine)) ? previous.permission : '') || 'workspace-write';
    const allowedPermissions=value.engine==='claude'?['read-only','workspace-write','danger-full-access','acceptEdits']:['read-only','workspace-write','danger-full-access'];
    if ((['codex','claude'].includes(value.engine) || isVendor(value.engine)) && !allowedPermissions.includes(permission)) throw new Error('Choose a supported agent permission mode.');
    const avatarId = value.avatarId === undefined ? (previous.avatarId || '') : value.avatarId;
    if (typeof avatarId !== 'string' || (avatarId && !/^(?:[a-f0-9]{32}|preset-[a-z0-9-]{1,40})$/.test(avatarId))) throw new Error('Choose a valid local avatar.');
    const next = { ...previous, name: text(value.name, 60), description: text(value.description), avatar: Math.max(0, Math.min(2, Number(value.avatar) || 0)), persona: text(value.persona, 30000), examples: text(value.examples, 30000), engine: value.engine, provider: value.provider, locationId: location.id, model: text(value.model), effort: text(value.effort, 32), executable, baseUrl: text(value.baseUrl, 2000), permission: value.engine === 'codex' ? permission : 'acceptEdits' };
    if (!value.id && value.folderId) {
      roleFolders.checkParent(this.state.roleFolders || [], value.folderId);
      next.folderId = value.folderId;
    }
    if(value.engine==='claude'||isVendor(value.engine))next.permission=permission;
    if(['cursor','zcode'].includes(value.engine))next.effort='';
    if(value.engine==='zcode')next.model='';
    if (value.engine === 'custom-acp') {
      if (!executable) throw new Error('请输入 ACP 启动命令或可执行文件路径。');
      Object.assign(next, customSettings({
        acpArgs: value.acpArgs === undefined ? previous.acpArgs : value.acpArgs,
        acpEnv: value.acpEnv === undefined ? previous.acpEnv : value.acpEnv,
      }));
      next.baseUrl = '';
    } else {
      delete next.acpArgs;
      delete next.acpEnv;
    }
    next.allowLocationTools = value.engine !== 'zcode' && value.allowLocationTools !== false;
    if (value.workflowRatings !== undefined) next.workflowRatings = require('./workflow-ratings.js').normalize(value.workflowRatings);
    if (value.defaultDuty !== undefined) next.defaultDuty = collaboration.normalizeDuty(value.defaultDuty);
    if (isGeminiWeb || isSlackChat) Object.assign(next, {model:'', effort:'', executable:'', baseUrl:'', permission:'read-only', allowLocationTools:false});
    if (isSlackChat) next.slackChannel = slackConversationId(value.slackChannel ?? previous.slackChannel);
    else delete next.slackChannel;
    next.avatarId = avatarId;
    next.proxyMode = value.proxyMode ?? previous.proxyMode ?? 'inherit';
    if (!['inherit', 'direct', 'proxy'].includes(next.proxyMode)) throw new Error('Choose a supported role proxy mode.');
    const supportsDesktopLogin = next.engine === 'codex' && next.provider === 'native' && location.type === 'local';
    const source = value.codexLoginSource ?? (supportsDesktopLogin ? previous.codexLoginSource : 'isolated') ?? 'isolated';
    if (!['isolated','desktop'].includes(source) || (source === 'desktop' && !supportsDesktopLogin)) throw new Error('Desktop login reuse requires a local native Codex role.');
    next.codexLoginSource = source;
    const desktopTools=value.codexDesktopTools??previous.codexDesktopTools??true;
    if(typeof desktopTools!=='boolean')throw new Error('Choose whether to inherit desktop MCP servers and plugins.');
    next.codexDesktopTools=desktopTools;
    const codexSpeed = value.codexSpeed ?? previous.codexSpeed;
    if (value.codexSpeed !== undefined && (!['', 'default', 'fast'].includes(value.codexSpeed) ||
        value.codexSpeed && !supportsCodexSpeed(next))) throw new Error('请选择有效的 Codex 速度。');
    if (supportsCodexSpeed(next) && codexSpeed) next.codexSpeed = codexSpeed;
    else delete next.codexSpeed;
    delete next.contextRolloverTokens;
    if(value.nativeCompactTokens!==undefined&&!validNativeCompaction(next,value.nativeCompactTokens))
      throw new Error('请输入此 CLI 支持范围内的整数，0 为 CLI 默认。');
    next.nativeCompactTokens=nativeCompactionTokens({...next,nativeCompactTokens:value.nativeCompactTokens??previous.nativeCompactTokens});
    if (!next.nativeCompactTokens) delete next.nativeCompactTokens;
    if (next.baseUrl) providerUrl(next.baseUrl);
    const cacheTtl = resolveCacheTtl(next,value.promptCacheTtl ?? previous.promptCacheTtl);
    if (value.promptCacheTtl !== undefined && value.promptCacheTtl !== '' &&
        !resolveCacheTtl(next,value.promptCacheTtl)) throw new Error('请选择有效的缓存保鲜时长。');
    if (cacheTtl) next.promptCacheTtl = cacheTtl;
    else delete next.promptCacheTtl;
    const index = this.state.roles.findIndex(r => r.id === next.id);
    if (syncModel && (index < 0 || isGeminiWeb || isSlackChat || next.engine === 'zcode')) {
      throw new Error('请选择已保存且支持指定模型的角色。');
    }
    if (syncModel && (typeof value.model !== 'string' || value.model.trim().length > 200 ||
        /[\0\r\n]/.test(value.model) || (!next.model && next.provider !== 'native'))) {
      throw new Error('请填写有效的模型 ID 后再同步。');
    }
    const targets = syncModel ? modelSyncTargets(this.state.chats, next) : [];
    const previousModels = targets.map(settings => settings.model);
    if (index < 0) this.state.roles.push(next); else this.state.roles[index] = next;
    for (const settings of targets) settings.model = next.model;
    try { this.save(); }
    catch (error) {
      if (index < 0) this.state.roles.pop(); else this.state.roles[index] = previous;
      targets.forEach((settings, i) => { settings.model = previousModels[i]; });
      throw error;
    }
    return next;
  }
  cloneRole(roleId) {
    const source = this.state.roles.find(role => role.id === roleId);
    if (!source) throw new Error('该角色已被删除，请刷新后再试。');
    const next = {
      ...structuredClone(source),
      id: id(),
      name: cloneRoleName(this.state.roles, source.name, 60),
    };
    this.state.roles.push(next);
    try { this.save(); }
    catch (error) { this.state.roles.pop(); throw error; }
    return next;
  }
  setRoleEnabled(roleId, enabled) {
    if (typeof enabled !== 'boolean') throw new Error('请选择启用或禁用角色。');
    const previous = this.get('roles', roleId);
    const index = this.state.roles.indexOf(previous);
    const next = { ...previous, enabled };
    this.state.roles[index] = next;
    try { this.save(); }
    catch (error) { this.state.roles[index] = previous; throw error; }
    return next;
  }
  prepareLocation(value) {
    if (value.id === 'local') throw new Error('The built-in local location cannot be edited.');
    const previous = value.id ? this.get('locations', value.id) : { id: id() };
    if (!text(value.name) || !/^[a-zA-Z0-9._:-]+$/.test(value.host || '') || !/^[a-zA-Z0-9._-]+$/.test(value.username || '') || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535) throw new Error('Enter a name, SSH host, user, and valid port.');
    if (!['ssh', 'windows-mcp'].includes(value.control) || !['linux', 'windows'].includes(value.os)) throw new Error('Choose the operating system and control method.');
    if (value.control === 'windows-mcp' && value.os !== 'windows') throw new Error('Windows-MCP requires a Windows desktop location.');
    const next = { ...previous, name: text(value.name, 60), type: 'ssh', host: value.host, username: value.username, port: value.port, keyPath: text(value.keyPath, 2000), os: value.os, control: value.control, mcpUrl: text(value.mcpUrl, 2000) };
    if (next.control === 'windows-mcp') {
      const u = new URL(next.mcpUrl); if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw new Error('Enter the Windows-MCP HTTP endpoint without embedded credentials.');
    }
    // A managed location is bound to the original .env, never silently retarget it.
    if (previous.managed && ['host', 'username', 'port', 'keyPath'].some(key => next[key] !== previous[key])) throw new Error('Edit the original Relay server connection from the classic interface. Add a new location for another server.');
    if (value.mcpTunnel !== undefined || previous.mcpTunnel !== undefined) {
      const tunnel = normalizeMcpTunnel(value.mcpTunnel, next.os, previous.mcpTunnel);
      if (tunnel) next.mcpTunnel = tunnel;
      else delete next.mcpTunnel;
    }
    next.proxy = proxySettings(value.proxy ?? previous.proxy);
    return next;
  }
  saveLocation(value) {
    return this.commitLocation(this.prepareLocation(value));
  }
  commitLocation(next) {
    const index = this.state.locations.findIndex(l => l.id === next.id);
    const previous = this.state.locations[index];
    if (index < 0) this.state.locations.push(next); else this.state.locations[index] = next;
    try {
      this.save();
    } catch (error) {
      if (index < 0) this.state.locations.pop(); else this.state.locations[index] = previous;
      throw error;
    }
    return next;
  }
  saveLocationProxy(id, value) { const location = this.get('locations', id); location.proxy = proxySettings(value); this.save(); return location; }
  saveSettings(value) {
    const previous = this.state.settings;
    const maxJobs = Number(value.maxJobs);
    if (!Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 8) throw new Error('同时运行的讨论上限须为 1 到 8。');
    const theme = value.theme ?? previous.theme;
    if (!themes.isValid(theme)) throw new Error('请选择可用的界面主题。');
    const next = { ...previous, maxJobs, theme, keepAwake: value.keepAwake === true };
    if (value.aiInvites !== undefined) next.aiInvites = collaboration.normalizePolicy(value.aiInvites);
    if (value.workspaceOverview !== undefined) next.workspaceOverview = overviewMode(value.workspaceOverview);
    this.state.settings = next;
    try { this.save(); }
    catch (error) { this.state.settings = previous; throw error; }
  }
  saveProject(value) {
    const previous = value.id ? this.get('projects', value.id) : { id: id(), createdAt: Date.now() };
    if (value.allowGuestMentions !== undefined && typeof value.allowGuestMentions !== 'boolean') {
      throw new Error('请选择是否允许点名未入群的项目角色。');
    }
    if (value.overviewPrivate !== undefined && typeof value.overviewPrivate !== 'boolean') {
      throw new Error('请选择是否将此项目设为总览中的私有项目。');
    }
    const name = text(value.name, 100);
    if (!name || /[()（）]/.test(name)) throw new Error('请填写项目名称，名称中不能包含括号。');
    if (!Array.isArray(value.directories) || !value.directories.length || value.directories.length > 12) throw new Error('请为项目配置 1 到 12 个工作目录。');
    const directories = value.directories.map(d => {
      const location = this.get('locations', d.locationId); const folder = text(d.path, 2000);
      if (!folder || /[\0\r\n]/.test(folder) || (location.type === 'local' && !path.isAbsolute(folder)) || (location.type === 'ssh' && location.os === 'linux' && !/^(?:\/|~\/)/.test(folder))) throw new Error('Enter an absolute project directory for each location.');
      const prior = previous.directories?.find(dir => dir.locationId === location.id && dir.path === folder);
      return { locationId: location.id, path: folder, ...require('./project-directories.cjs').gitDirectorySettings(d, location, prior) };
    });
    if (this.state.chats.some(chat => chat.projectId === previous.id && !chat.disbandedAt && chat.gitWorktrees?.some(binding =>
      !directories.some(dir => dir.locationId === binding.locationId && dir.path === binding.projectPath)))) {
      throw new Error('有对话绑定了该目录的工作树，请先在 Git 面板解除绑定，再修改或移除目录。');
    }
    const next = { ...previous, name, directories,
      allowGuestMentions: value.allowGuestMentions ?? previous.allowGuestMentions ?? true,
      overviewPrivate: value.overviewPrivate ?? previous.overviewPrivate ?? false,
      roleIds: [...new Set(value.roleIds || [])].filter(r => this.state.roles.some(x => x.id === r)) };
    if (value.aiInvites !== undefined) next.aiInvites = collaboration.normalizePolicy(value.aiInvites);
    if (value.roleDuties !== undefined || next.roleDuties) {
      next.roleDuties = collaboration.normalizeDuties(value.roleDuties ?? next.roleDuties, next.roleIds);
    }
    const index = this.state.projects.findIndex(p => p.id === next.id);
    if (index < 0) this.state.projects.push(next); else this.state.projects[index] = next;
    try { this.save(); }
    catch (error) {
      if (index < 0) this.state.projects.pop(); else this.state.projects[index] = previous;
      throw error;
    }
    return next;
  }
  createChat(value, seed = {}) {
    const project = this.get('projects', value.projectId);
    const roleIds = this.chatRoles(value.roleIds);
    const defaultReplyRoleIds = conversations.defaultReplies(value.defaultReplyRoleIds, roleIds);
    const chat = { id: id(), projectId: project.id, name: text(value.name, 100) || (roleIds.length > 1 ? '项目讨论组' : this.get('roles', roleIds[0]).name), roleIds, ...require('./moderator.cjs').settings(value,null,roleIds), messages: [], draft: '', unread: false, updatedAt: Date.now() };
    chat.defaultReplyRoleIds = defaultReplyRoleIds;
    Object.assign(chat, seed);
    if (value.aiInvites !== undefined) chat.aiInvites = collaboration.normalizePolicy(value.aiInvites);
    conversations.initialize(chat, this.state.roles);
    const previousRoles = project.roleIds;
    project.roleIds = [...new Set([...previousRoles, ...roleIds])];
    this.state.chats.unshift(chat);
    try {
      const withoutMemory = value.withoutMemory === true;
      this.save(withoutMemory || chat.sourceChatId
        ? db => require('./memory-library.cjs').initializeChatMemory(db, chat, withoutMemory)
        : undefined);
    } catch (error) {
      this.state.chats.shift();
      project.roleIds = previousRoles;
      throw new Error('未能保存新会话及其设置，请检查本机存储后重试。', { cause: error });
    }
    return chat;
  }
  chatRoles(values, retained = []) {
    if (!Array.isArray(values) || !values.length || values.length > 100 || values.some(value => typeof value !== 'string' || !this.state.roles.some(role => role.id === value))) throw new Error('Choose at least one existing role.');
    if (values.some(id => !retained.includes(id) && this.get('roles', id).enabled === false)) throw new Error('请先启用该角色，再将其加入对话。');
    return [...new Set(values)];
  }
  saveChat(value) {
    const chat = this.get('chats', value.id);
    const project = this.get('projects', chat.projectId);
    const roleIds = this.chatRoles(value.roleIds, chat.roleIds);
    const defaultReplyRoleIds = conversations.defaultReplies(value.defaultReplyRoleIds, roleIds, chat.defaultReplyRoleIds);
    const moderation=require('./moderator.cjs').settings(value,chat,roleIds);
    const aiInvites = value.aiInvites === undefined ? chat.aiInvites : collaboration.normalizePolicy(value.aiInvites);
    if(moderation.moderatorRoleId!==chat.moderatorRoleId)delete chat.moderatorMemory;
    Object.assign(chat,moderation);
    chat.name = text(value.name, 100) || chat.name;
    for (const id of chat.roleIds.filter(id => !roleIds.includes(id))) {
      delete chat.rolePersonas?.[id];
      delete chat.roleVoices?.[id];
      delete chat.roleDuties?.[id];
    }
    chat.roleIds = roleIds;
    chat.defaultReplyRoleIds = defaultReplyRoleIds;
    if (aiInvites !== undefined) chat.aiInvites = aiInvites;
    conversations.initialize(chat, this.state.roles);
    project.roleIds = [...new Set([...project.roleIds, ...roleIds])];
    this.save(); return chat;
  }
  message(chatId, value) {
    const chat = this.get('chats', chatId); const message = { id: id(), at: Date.now(), ...value };
    chat.messages.push(message); if (!message.taskOutputOnly) chat.updatedAt = message.at; this.save(); return message;
  }
  saveChatRole(chatId, roleId, value) {
    const chat = this.get('chats', chatId);
    if (!chat.roleIds.includes(roleId)) throw new Error('Choose a participant in this chat.');
    if (typeof value.model !== 'string' || value.model.length > 200 || /[\0\r\n]/.test(value.model) || typeof value.effort !== 'string' || !/^(?:[a-z][a-z0-9_-]{0,31})?$/.test(value.effort)) throw new Error('Enter a valid model and effort.');
    const roleDuty = value.roleDuty == null ? value.roleDuty : collaboration.normalizeDuty(value.roleDuty);
    if (value.codexSpeed !== undefined && (!['', 'default', 'fast'].includes(value.codexSpeed) ||
        value.codexSpeed && !supportsCodexSpeed(this.get('roles',roleId)))) throw new Error('请选择有效的 Codex 速度。');
    conversations.initialize(chat, this.state.roles);
    const codexSpeed = value.codexSpeed ?? chat.roleSettings[roleId].codexSpeed;
    const promptCacheTtl = value.promptCacheTtl ?? chat.roleSettings[roleId].promptCacheTtl ?? '';
    if (value.promptCacheTtl !== undefined && value.promptCacheTtl !== '' &&
        !resolveCacheTtl(this.get('roles',roleId),value.promptCacheTtl)) throw new Error('请选择有效的缓存保鲜时长。');
    const role=this.get('roles',roleId), requested=value.nativeCompactTokens;
    const compact=requested===undefined?chat.roleSettings[roleId].nativeCompactTokens:requested;
    if(requested!=null&&requested!==''&&!validNativeCompaction(role,requested))
      throw new Error('请输入此 CLI 支持范围内的压缩设置，留空或填 0 跟随角色默认。');
    chat.roleSettings[roleId] = { model: value.model.trim(), effort: value.effort };
    if(compact>0&&validNativeCompaction(role,compact))chat.roleSettings[roleId].nativeCompactTokens=compact;
    if (codexSpeed) chat.roleSettings[roleId].codexSpeed = codexSpeed;
    if (promptCacheTtl) chat.roleSettings[roleId].promptCacheTtl = promptCacheTtl;
    if (value.persona !== undefined) chat.rolePersonas[roleId] = conversations.copyPersona({
      persona: text(value.persona, 30000), examples: text(value.examples, 30000)
    });
    if (roleDuty === null) delete chat.roleDuties?.[roleId];
    else if (roleDuty !== undefined) chat.roleDuties = {...chat.roleDuties, [roleId]: roleDuty};
    this.save(); return chat;
  }
  saveChatFlow(chatId, relayReplies) {
    if (typeof relayReplies !== 'boolean') throw new Error('Choose a conversation flow.');
    const chat = this.get('chats', chatId); chat.relayReplies = relayReplies; this.save(); return chat;
  }
  saveChatDiscussion(chatId,value){
    const maxRounds=require('./discussion.cjs').limit(value.maxRounds);if(typeof value.autoStop!=='boolean')throw new Error('Choose whether AI may end the discussion early.');
    const chat=this.get('chats',chatId);chat.maxRounds=maxRounds;chat.autoStop=value.autoStop;this.save();return chat;
  }
  saveChatDefaultReplies(chatId, roleIds) {
    const chat = this.get('chats', chatId);
    if (!Array.isArray(roleIds)) throw new Error('请选择此群聊中的默认回复角色。');
    if (roleIds.some(id => !chat.roleIds.includes(id) || !this.state.roles.some(role => role.id === id && role.enabled !== false)))
      throw new Error('只能选择此群聊中已启用的角色。');
    chat.defaultReplyRoleIds = conversations.defaultReplies(roleIds, chat.roleIds);
    this.save(); return chat;
  }
  saveChatOrder(chatId, roleIds) {
    const chat = this.get('chats', chatId);
    if (!Array.isArray(roleIds) || roleIds.length !== chat.roleIds.length || new Set(roleIds).size !== roleIds.length || roleIds.some(id => !chat.roleIds.includes(id))) throw new Error('Reorder existing participants only.');
    chat.roleIds = [...roleIds]; this.save(); return chat;
  }
}
function messagePreview(message) {
  return message && { id: message.id, kind: message.kind, text: message.text?.slice(0, 240).replace(/[#*`\n]/g, '').slice(0, 55), status: message.status, skillName: message.skillName };
}
module.exports = { Store, atomic, cloneRoleName, id, messagePreview };
