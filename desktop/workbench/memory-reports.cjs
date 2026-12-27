const {randomUUID} = require('node:crypto');
const {emptyUsage,addUsage,replyUsage} = require('./role-usage.cjs');
const {transaction} = require('./memory-library.cjs');

function create(projectId,roleId,estimate) {
  return {id:randomUUID(),projectId,roleId,createdAt:Date.now(),...estimate,
    completed:0, failed:0, usage:emptyUsage()};
}
function save(db,report) {
  db.prepare('INSERT OR REPLACE INTO memory_reports VALUES(?,?,?,?)')
    .run(report.id,report.projectId,Date.now(),JSON.stringify(report));
}
function record(db,batch,day,result,outcome) {
  const {project,role,runId,rows} = batch;
  const id = runId || JSON.stringify([project.id,day,role.id]);
  const saved = db.prepare('SELECT data FROM memory_reports WHERE id=?').get(id);
  const report = saved ? JSON.parse(saved.data) : {...create(project.id,role.id),id,day};
  const usage=replyUsage(result || {});
  addUsage(report.usage,usage);
  const stage=batch.phase==='verify'?'verification':'extraction';
  report[stage] ??= emptyUsage();
  addUsage(report[stage],usage);
  if (batch.rejected) report.rejected=(report.rejected||0)+batch.rejected;
  if (batch.changes) {
    report.changes ??= {added:0,merged:0,updated:0,archived:0};
    for (const key of Object.keys(report.changes)) report.changes[key]+=batch.changes[key];
  }
  if (outcome === 'complete') report.completed += rows.length;
  if (outcome === 'failed') report.failed += rows.length;
  if (runId && (outcome === 'blocked' || report.limit && report.usage.replies >= report.limit)) {
    report.paused = outcome === 'blocked' ? '请检查整理角色的账号、额度和服务可用性。' : '已达到本次调用上限。';
    db.prepare("UPDATE memory_tasks SET due=NULL WHERE json_extract(data,'$.runId')=?").run(runId);
  }
  save(db,report);
}

function resume(db,projectId,id) {
  return transaction(db,()=>{
    const saved = db.prepare('SELECT data FROM memory_reports WHERE project=? AND id=?').get(projectId,id);
    const report = saved && JSON.parse(saved.data);
    if (!report?.paused || !db.prepare("UPDATE memory_tasks SET due=0 WHERE due IS NULL AND json_extract(data,'$.runId')=?").run(id).changes) {
      throw new Error('该任务已结束或已在队列中，请刷新。');
    }
    delete report.paused;
    if (report.limit && report.usage.replies >= report.limit) report.limit += report.increment;
    save(db,report);
  });
}

function recent(db,projectId) {
  const pending = new Map(db.prepare("SELECT json_extract(data,'$.runId') AS run, COUNT(*) AS n, COUNT(json_extract(data,'$.review')) AS reviews FROM memory_tasks GROUP BY run").all()
    .map(row => [row.run,row]));
  const results = [];
  let finished = 0;
  for (const row of db.prepare('SELECT data,updated FROM memory_reports WHERE project=? ORDER BY updated DESC').iterate(projectId)) {
    const report = JSON.parse(row.data);
    const {n:remaining=0,reviews=0} = pending.get(report.id) || {};
    if (!remaining && ++finished > 5) continue;
    results.push({...report,remaining,reviews,updatedAt:row.updated});
  }
  return results;
}

// Before per-submission accounting, queued manual jobs only had a project and role.
// Count only remaining rows, without changing their due times or enqueueing a second copy.
function adoptPending(library,estimate) {
  const {store} = library;
  store.database.use(db => {
    const legacy = db.prepare("SELECT id,chat,data FROM memory_tasks WHERE json_extract(data,'$.historyRoleId') IS NOT NULL AND json_extract(data,'$.runId') IS NULL ORDER BY rowid").all();
    if (!legacy.length) return;
    const groups = new Map();
    for (const row of legacy) {
      const chat = store.state.chats.find(c=>c.id===row.chat);
      if (!chat) continue;
      const task = JSON.parse(row.data);
      const key = JSON.stringify([chat.projectId,task.historyRoleId]);
      if (!groups.has(key)) groups.set(key,{projectId:chat.projectId,roleId:task.historyRoleId,chats:new Map()});
      const group = groups.get(key);
      if (!group.chats.has(chat.id)) group.chats.set(chat.id,[]);
      group.chats.get(chat.id).push({id:row.id,task,message:library.source(db,task.source,chat.projectId)});
    }
    transaction(db,()=>{
      const update = db.prepare('UPDATE memory_tasks SET data=? WHERE id=?');
      for (const {projectId,roleId,chats} of groups.values()) {
        const report = create(projectId,roleId,estimate([...chats.values()]));
        save(db,{...report,migrated:true});
        for (const rows of chats.values()) for (const row of rows) {
          update.run(JSON.stringify({...row.task,runId:report.id}),row.id);
        }
      }
    });
  });
}
module.exports = {create,save,record,recent,adoptPending,resume};
