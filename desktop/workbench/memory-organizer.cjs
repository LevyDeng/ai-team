const { randomUUID } = require('node:crypto');
const { resolve } = require('./memory-policy.js');
const { configFor, transaction, sourceFor, suppressed, visible, secret, remember, digest, entriesFor, automatic } = require('./memory-library.cjs');
const reports = require('./memory-reports.cjs');
const {extraction,applyItems,record,references,binding}=require('./memory-extraction.cjs');
const {direct,sourceText}=require('./memory-evidence.cjs');

const day = () => new Date().toLocaleDateString('sv-SE');
const used = db => db.prepare('SELECT calls FROM memory_usage WHERE day=?').get(day())?.calls || 0;
const unavailable = '整理未完成，请检查整理角色的登录、模型、运行目录和额度。可在历史整理中重新选择会话。';

const maxRows = 24;
function* batches(rows) {
  let batch = [], bytes = 0;
  for (const row of rows) {
    if (!row.message) continue;
    const content = record(row,batch.length);
    if (!content.text) continue;
    const size = Buffer.byteLength(JSON.stringify(content));
    if (batch.length && (batch.length >= maxRows || bytes + size > 20000)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += size;
  }
  if (batch.length) yield batch;
}
function promptTokens(prompt) {
  let units=0;
  for (const ch of prompt) units+=ch.codePointAt(0)<=127 ? 1 : 4;
  return Math.ceil(units/4);
}

function estimate(groups, prior = () => []) {
  let messages=0,calls=0,inputTokens=0,reviewInputTokens=0;
  for (const rows of groups) {
    messages+=rows.length;
    for (const batch of batches(rows)) {
      calls++;
      const existing=prior(batch);
      inputTokens+=promptTokens(extraction(batch,existing).prompt);
      // The draft text, provider framing, and future changes in the library
      // are unknown. Show the second read separately rather than charging it.
      reviewInputTokens+=promptTokens(extraction(batch,existing,[]).prompt);
    }
  }
  return {messages,calls,inputTokens,reviewCalls:calls,reviewInputTokens};
}

// A lookaround contains only messages already admitted for this run or
// collected while this chat was enabled. Never fetch arbitrary chat history.
const pointer = row => ({source:row.task.source,eligible:row.task.eligible});
function connect(rows,previous=[]) {
  const all=[...previous,...rows.map(pointer)];
  for (const [n,row] of rows.entries()) {
    const i=n+previous.length;
    row.task.before=all.slice(Math.max(0,i-2),i);
    row.task.after=all.slice(i+1,i+3);
    row.before=rows.slice(Math.max(0,n-2),n);
    row.after=rows.slice(n+1,n+3);
  }
  return all.slice(-2);
}

// Manual summaries run in their own ephemeral, read-only CLI process. A regular
// local chat need not reserve the whole role when another slot is available.
function waitReason(role, manual, {running,terminals,maxJobs,login,installing,quitting}) {
  if (quitting) return '工作台正在关闭';
  if (login) return '正在等待角色登录完成';
  if (installing) return '正在等待 CLI 更新完成';
  const open = terminals.filter(t => t.state !== 'ended');
  if (running.size + open.length >= maxJobs) return '并发已满，正在等待空闲名额';
  if (open.some(t => t.roleId === role.id)) return '正在等待该角色的交互终端关闭';
  for (const job of running.values()) {
    if (job.roleId !== role.id && !job.roleIds.includes(role.id)) continue;
    const ordinary = job.localExecutor || job.phase === 'participant';
    if (manual && role.locationId === 'local' && ordinary && !job.workflow && !job.controller?.signal.aborted) continue;
    return '该角色正在执行其他任务，空闲后继续';
  }
  return '';
}

class Organizer {
  constructor(library, agents, busy = () => false) {
    this.library = library;
    this.agents = agents;
    this.busy = busy;
    this.store = library.store;
    this.notice = '';
    this.turns = new Map();
    this.recent = new Map();
    library.upgrade();
    reports.adoptPending(library,estimate);
    this.store.database.use(db=>transaction(db,()=>{
      for (const {id,data} of db.prepare('SELECT id,data FROM memory_tasks').all()) {
        const {source}=JSON.parse(data);
        const message=library.source(db,source);
        if (!sourceText(message)) db.prepare('DELETE FROM memory_tasks WHERE id=?').run(id);
      }
      for (const project of this.store.state.projects) library.maintain(db,project.id);
    }));
    library.onChange = config => this.invalidate(config);
  }
  status(projectId) {
    return this.store.database.use(db => ({
      used: used(db), pending: db.prepare('SELECT COUNT(*) AS n FROM memory_tasks').get().n,
      running: !!this.active, phase:this.active?.phase, notice: this.notice,
      reviews:db.prepare("SELECT COUNT(*) AS n FROM memory_tasks WHERE json_extract(data,'$.review') IS NOT NULL").get().n,
      ...(projectId && {reports:reports.recent(db,projectId).map(report => this.describe(report)),activeRun:this.active?.runId})
    }));
  }
  describe(report) {
    if (!report.remaining || report.paused) return report;
    if (this.active?.runId === report.id) {
      const source = this.active.rows[0].source;
      const chat = this.store.state.chats.find(c=>c.id===source.chatId && c.projectId===report.projectId);
      return {...report, batch:{name:chat?.name,phase:this.active.phase, size:this.active.rows.length,startedAt:this.active.startedAt}};
    }
    const role = this.store.state.roles.find(r=>r.id===report.roleId);
    const project = this.store.state.projects.find(p=>p.id===report.projectId);
    const reason = !this.canSummarize(role,project) ? '整理角色不可用或项目缺少对应运行目录' :
      this.active ? '正在等待另一批记忆整理完成' : this.busy(role.id,true);
    return {...report, waiting:reason === true ? '正在等待角色空闲' : reason || '已入队，等待调度'};
  }
  collect(chat, id, config) {
    const role = this.store.state.roles.find(r => r.id === id);
    return role && role.enabled !== false && resolve(config, {projectId:chat.projectId, chatId:chat.id, roleId:id, engine:role.engine}).collect;
  }
  // Capture the scope when a turn starts. Changes never enroll earlier messages retroactively.
  begin(chat, roleIds, user) {
    try {
      const config = this.library.config();
      const eligible = roleIds.filter(id => this.collect(chat, id, config));
      if (!eligible.length) return;
      if (user && direct(user.text) && !secret(user.text)) {
        this.store.database.use(db => transaction(db, () =>
          remember(db,chat.projectId,direct(user.text),sourceFor(chat,user))));
      }
      if (config.modelRoleId) this.turns.set(chat.id, { eligible, start: user ? chat.messages.indexOf(user) : chat.messages.length });
    } catch { this.notice = '本轮记忆整理不可用，聊天可以继续。'; }
  }
  finish(chat, workflow = false) {
    const turn = this.turns.get(chat.id);
    this.turns.delete(chat.id);
    if (!turn || this.closed) return;
    try {
      let messages = chat.messages.slice(turn.start).filter(m => !workflow || m.kind === 'assistant');
      if (workflow && chat.workflow) {
        const last = messages.findLast(m => m.workflowAttemptId && !m.workflowRunId && m.status === 'complete');
        messages = messages.filter(m => m.workflowResult || m === last && chat.workflow.status === 'complete');
      }
      this.enqueue(chat, messages, turn.eligible, workflow);
    } catch { this.notice = '未能加入记忆整理队列，聊天记录已保留。'; }
  }
  historyBlock(chat, config) {
    if (config.privateChats.includes(chat.id)) return '无记忆会话';
    if (!config.enabled && !config.collectWhileOff) return '总开关已关闭';
    if (chat.roleIds.some(id => this.collect(chat,id,config))) return '';
    const roles = this.store.state.roles.filter(r => chat.roleIds.includes(r.id) && r.enabled !== false);
    if (!roles.length) return '没有已启用的角色';
    if (roles.every(r => ['slack-chat','gemini-web'].includes(r.engine))) return '外部会话不支持整理';
    return '当前生效范围不允许整理';
  }
  canSummarize(role, project) {
    return !!role && role.enabled !== false && ['claude','codex'].includes(role.engine) &&
      !!project?.directories.some(d => d.locationId === role.locationId);
  }
  history(projectId, ids, historyRoleId = this.library.config().modelRoleId, {preview=false, fingerprint, limit=0, consolidate=false}={}) {
    const {project} = this.library.context({projectId});
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('本次调用上限请填正整数，留空或填 0 表示不限。');
    if (!historyRoleId) throw new Error('请先选择本次整理角色。');
    const role = this.store.state.roles.find(r => r.id === historyRoleId);
    if (!this.canSummarize(role, project)) throw new Error('本次整理角色不可用，请选择在本项目有运行目录的 Codex 或 Claude 角色。');
    if (!consolidate && (!Array.isArray(ids) || !ids.length)) throw new Error('请先选择会话。');
    const result = this.store.database.use(db => {
      // Consolidation looks up original evidence only for entries that can be managed automatically.
      const sources = new Map();
      if (consolidate) {
        for (const entry of entriesFor(db,projectId)) {
          if (entry.projectId!==projectId || !automatic(entry) || entry.kind==='summary' ||
              entry.status!=='active' && entry.archived!=='legacy' || !this.library.valid(db,entry)) continue;
          for (const source of entry.sources) {
            if (!sources.has(source.chatId)) sources.set(source.chatId,new Set());
            sources.get(source.chatId).add(source.id);
          }
        }
      }
      const chats = [...(consolidate ? sources.keys() : new Set(ids))].map(chatId => this.library.context({projectId,chatId}).chat);
      const groups = chats.map(chat => {
        const rows=consolidate ? chat.messages.filter(m=>sources.get(chat.id).has(m.id)) : chat.messages;
        const candidates=this.candidates(db,chat,rows,chat.roleIds,historyRoleId).rows;
        if (consolidate) for (const row of candidates) row.task.consolidate=true;
        connect(candidates);
        return candidates;
      });
      const plan = estimate(groups,batch=>references(this.library,db,project,role,
        chats.find(c=>c.id===batch[0].task.source.chatId),batch));
      const signature = digest([projectId,historyRoleId,role.model,role.effort,role.locationId,configFor(db).version,consolidate,plan,groups.map(rows=>rows.map(row=>row.task))]);
      if (preview === true) return {...plan,fingerprint:signature};
      if (fingerprint && fingerprint !== signature) throw new Error('可整理的消息已变化，请重新核对预估用量。');
      if (!plan.messages) throw new Error('没有新增的可整理消息。请检查会话是否为空、已在队列中或受生效范围限制。');
      return transaction(db,()=>{
        const report = reports.create(projectId,historyRoleId,plan);
        reports.save(db,{...report,limit,increment:limit,consolidate:!!consolidate});
        for (const rows of groups) this.insert(db,rows,0,report.id);
        return plan.messages;
      });
    });
    if (!preview) this.schedule();
    return result;
  }
  resume(projectId,runId) {
    this.library.context({projectId});
    this.store.database.use(db=>reports.resume(db,projectId,runId));
    this.notice = '';
    this.schedule();
  }
  candidates(db,chat,messages,roleIds,historyRoleId) {
    const config = configFor(db);
    const eligible = roleIds.filter(id => this.collect(chat, id, config));
    if (!eligible.length || chat.disbandedAt || !(historyRoleId || config.modelRoleId)) return {rows:[],queued:0};
    const existing = db.prepare('SELECT data FROM memory_tasks WHERE chat=?').all(chat.id).map(row => JSON.parse(row.data));
    const seen = new Set(existing.map(task => task.source.id));
    const positions = new Map(chat.messages.map((message,index) => [message,index]));
    const rows = [];
    for (const message of messages) {
      if (seen.has(message.id) || !visible(message,chat) || secret(message.text) || message.summary ||
          message.kind === 'user' && (message.workflowAttemptId || direct(message.text))) continue;
      if (message.workflowAttemptId && !message.workflowResult && (!chat.workflow || chat.workflow.status !== 'complete' ||
          chat.messages.findLast(m => m.workflowAttemptId && !m.workflowRunId && m.kind === 'assistant' && m.status === 'complete') !== message)) continue;
      if (message.kind === 'assistant' && !message.workflowResult &&
          (chat.relayReplies === false || !eligible.includes(message.roleId))) continue;
      if (!sourceText(message)) continue;
      const source = sourceFor(chat,message,positions.get(message));
      if (suppressed(db,source)) continue;
      rows.push({message,task:{source,historyRoleId,eligible:message.roleId ? [message.roleId] : eligible}});
    }
    return {rows,queued:existing.filter(task=>!task.historyRoleId).length};
  }
  insert(db,rows,due,runId) {
    const insert = db.prepare('INSERT INTO memory_tasks VALUES(?,?,?,?)');
    for (const {task} of rows) insert.run(randomUUID(),task.source.chatId,due,JSON.stringify({...task,runId}));
  }
  enqueue(chat, messages, roleIds, immediate) {
    const count = this.store.database.use(db => transaction(db, () => {
      const {rows,queued} = this.candidates(db,chat,messages,roleIds);
      const recent=connect(rows,this.recent.get(chat.id));
      this.recent.set(chat.id,recent);
      this.insert(db,rows,immediate ? 0 : Date.now()+60000);
      if (immediate || queued + rows.length >= 8) {
        db.prepare("UPDATE memory_tasks SET due=0 WHERE chat=? AND json_extract(data,'$.historyRoleId') IS NULL").run(chat.id);
      }
      return rows.length;
    }));
    this.schedule();
    return count;
  }
  invalidate(config) {
    this.recent.clear();
    const filter = (id, roles, historyRoleId) => {
      const chat = this.store.state.chats.find(c => c.id === id && !c.disbandedAt);
      return chat && (historyRoleId || config.modelRoleId) ? roles.filter(r => this.collect(chat,r,config)) : [];
    };
    if (this.active && (this.active.roleId !== (this.active.historyRoleId || config.modelRoleId) ||
        this.active.rows.some(row => !filter(row.source.chatId,row.eligible,this.active.historyRoleId).length))) this.active.controller.abort();
    for (const [id, turn] of this.turns) {
      turn.eligible = filter(id,turn.eligible);
      if (!turn.eligible.length) this.turns.delete(id);
    }
    this.store.database.use(db => transaction(db, () => {
      for (const row of db.prepare('SELECT * FROM memory_tasks').all()) {
        const task = JSON.parse(row.data);
        task.eligible = filter(row.chat,task.eligible,task.historyRoleId);
        for (const side of ['before','after']) {
          if (task[side]) task[side]=task[side].filter(ref=>{
            ref.eligible=filter(row.chat,ref.eligible,task.historyRoleId);
            return ref.eligible.length>0;
          });
        }
        if (!task.eligible.length) db.prepare('DELETE FROM memory_tasks WHERE id=?').run(row.id);
        else db.prepare('UPDATE memory_tasks SET data=? WHERE id=?').run(JSON.stringify(task),row.id);
      }
    }));
    this.schedule();
  }
  schedule(wait = 500) {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.pump(); }, wait);
    this.timer.unref();
  }
  permitted(db,chat,row,config) {
    if (!chat || !row.eligible.some(id=>this.collect(chat,id,config)) ||
        row.source.chatId!==chat.id || suppressed(db,row.source)) return;
    const message=this.library.source(db,row.source,chat.projectId);
    if (!sourceText(message) || secret(message.text) || message.summary ||
        message.kind==='user' && message.workflowAttemptId ||
        message.kind==='assistant' && !message.workflowResult &&
        (chat.relayReplies===false || !row.eligible.includes(message.roleId))) return;
    return message;
  }
  neighbors(db,chat,pointers,config) {
    return (pointers||[]).flatMap(row=>{
      const message=this.permitted(db,chat,row,config);
      return message ? [{...row,message}] : [];
    });
  }
  take(db,config,focus) {
    const limited=config.dailyLimit>0 && used(db)>=config.dailyLimit;
    const scope=limited ? " AND json_extract(data,'$.historyRoleId') IS NOT NULL" : '';
    const ready=db.prepare("SELECT id,chat,data,json_extract(data,'$.historyRoleId') AS historyRoleId,json_extract(data,'$.runId') AS runId FROM memory_tasks WHERE due<=?"+scope+" ORDER BY due,rowid");
    let first;
    const blocked=new Set();
    for (const next of ready.iterate(Date.now())) {
      if (focus && focus!==next.id || blocked.has(next.historyRoleId)) continue;
      const id=next.historyRoleId || config.modelRoleId;
      if (id && this.busy(id,Boolean(next.historyRoleId))) {
        blocked.add(next.historyRoleId);
        continue;
      }
      first=next;
      break;
    }
    if (!first) return;
    const roleId=first.historyRoleId || config.modelRoleId;
    const chat=this.store.state.chats.find(c=>c.id===first.chat);
    const group="chat=? AND json_extract(data,'$.historyRoleId') IS ? AND json_extract(data,'$.runId') IS ?";
    const params=[first.chat,first.historyRoleId,first.runId];
    const checkpoint=JSON.parse(first.data).review;
    const candidates=[];
    for (const row of db.prepare('SELECT * FROM memory_tasks WHERE '+group+' ORDER BY rowid LIMIT ?').all(...params,checkpoint?.size || maxRows)) {
      const task=JSON.parse(row.data);
      // Do not join a draft from another batch or bypass a paused job.
      if (row.due===null || task.review && first.id!==row.id) break;
      const message=this.permitted(db,chat,task,config);
      if (!message) {
        db.prepare('DELETE FROM memory_tasks WHERE id=?').run(row.id);
        continue;
      }
      candidates.push({...task,message,id:row.id});
    }
    const [rows]=batches(candidates);
    if (!rows) return;
    rows[0].before=this.neighbors(db,chat,rows[0].before,config);
    rows.at(-1).after=this.neighbors(db,chat,rows.at(-1).after,config);
    const role=this.store.state.roles.find(r=>r.id===roleId);
    const project=this.store.state.projects.find(p=>p.id===chat.projectId);
    if (!this.canSummarize(role,project)) {
      this.notice='整理角色不可用或项目没有对应运行目录，请检查记忆设置。';
      db.prepare('UPDATE memory_tasks SET due=? WHERE '+group).run(Date.now()+300000,...params);
      return;
    }
    const prior=references(this.library,db,project,role,chat);
    const signature=binding(rows,prior,role);
    const items=checkpoint?.signature===signature ? checkpoint.items : undefined;
    const startedDay=day();
    if (!first.historyRoleId) db.prepare('INSERT INTO memory_usage VALUES(?,1) ON CONFLICT(day) DO UPDATE SET calls=calls+1').run(startedDay);
    return {rows,role,project,historyRoleId:first.historyRoleId,runId:first.runId,startedDay,prior,signature,items};
  }
  validBatch(db,batch) {
    const {rows,project,role}=batch;
    const config=configFor(db);
    const chat=this.store.state.chats.find(c=>c.id===rows[0].source.chatId && c.projectId===project.id);
    const current=this.store.state.roles.find(r=>r.id===role.id);
    const currentProject=this.store.state.projects.find(p=>p.id===project.id);
    if (!chat || (batch.historyRoleId || config.modelRoleId)!==role.id || !this.canSummarize(current,currentProject)) return false;
    const eligible=[...rows,...rows[0].before,...rows.at(-1).after];
    if (!eligible.every(row=>this.permitted(db,chat,row,config))) return false;
    const queued=db.prepare('SELECT 1 FROM memory_tasks WHERE id=? AND chat=?');
    return rows.every(row=>queued.get(row.id,chat.id)) &&
      binding(rows,references(this.library,db,currentProject,current,chat),current)===batch.signature;
  }
  record(db,batch,result,outcome) {
    reports.record(db,batch,batch.startedDay,result,outcome);
    const remove = db.prepare('DELETE FROM memory_tasks WHERE id=?');
    for (const row of batch.rows) remove.run(row.id);
  }
  async pump(focus) {
    if (this.closed || this.active) return;
    clearTimeout(this.timer);
    let timeout, batch, controller, result, verify;
    let wait = 10000;
    try {
      const config = this.library.config();
      if (!(config.enabled || config.collectWhileOff) || !this.status().pending) return;
      batch = this.store.database.use(db => transaction(db, () => this.take(db,config,focus)));
      if (!batch) return;
      const {rows, role, project} = batch;
      const task = extraction(rows,batch.prior,batch.items);
      batch.phase=task.phase;
      controller = new AbortController();
      this.active = {controller,phase:task.phase,roleId:role.id, rows, historyRoleId:batch.historyRoleId,runId:batch.runId,startedAt:Date.now()};
      timeout = setTimeout(() => controller.abort(new Error('timeout')), 300000);
      result = await this.agents.run(null,role,project,controller.signal,false,{moderatorTask:task});
      if (controller.signal.aborted || this.closed) return;
      if (result.status !== 'complete') throw new Error('Unsuccessful extraction');
      this.store.database.use(db => transaction(db, () => {
        if (!this.validBatch(db,batch)) {
          this.record(db,batch,result,'skipped');
          return;
        }
        const items=task.decode(result.text);
        if (batch.phase==='extract' && items.length) {
          // A paused or restarted job must resume with the same sources and
          // snapshot. An unverified proposal can never reach memory_items.
          const checkpoint={signature:batch.signature,size:rows.length,items};
          db.prepare("UPDATE memory_tasks SET data=json_set(data,'$.review',json(?)) WHERE id=?")
            .run(JSON.stringify(checkpoint),rows[0].id);
          reports.record(db,batch,batch.startedDay,result,'proposed');
          verify=rows[0].id;
          return;
        }
        if (batch.phase==='verify') {
          batch.rejected=batch.items.length-items.length;
          batch.changes=applyItems(db,this.library,project.id,rows,items,batch.prior);
        } else batch.changes={added:0,merged:0,updated:0,archived:0};
        this.record(db,batch,result,'complete');
      }));
      batch = null;
      this.notice = '';
      wait = 1000;
    } catch {
      verify=undefined;
      this.notice = batch?.phase==='verify' ? '独立复核未完成，本批未写入记忆。请检查整理角色和额度。' : unavailable;
    } finally {
      clearTimeout(timeout);
      this.active = null;
      const timeoutExpired = controller?.signal.reason?.message === 'timeout';
      if (timeoutExpired) this.notice = unavailable;
      try {
        if (batch && !this.closed) this.store.database.use(db => transaction(db, () => {
          if (controller?.signal.aborted && !timeoutExpired) {
            if (result) reports.record(db,batch,batch.startedDay,result,'skipped');
          } else if (batch.runId && result && ['quota unavailable','quota_or_rate_limit','capacity','authentication']
              .includes(require('./workflow.cjs').unavailable(result))) {
            reports.record(db,batch,batch.startedDay,result,'blocked');
            this.notice = '历史整理已暂停，请在「整理进度」中查看原因并继续。';
          } else this.record(db,batch,result,'failed');
        }));
        if (!this.closed && this.status().pending) this.schedule(wait);
      } catch { this.notice = '无法更新整理队列，请检查工作区存储。'; }
    }
    // Enter through the normal scheduler again, including account and rate guards.
    if (verify && !this.closed) await this.pump(verify);
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.active?.controller.abort();
  }
}
module.exports = { Organizer, extraction, waitReason };
