const {DatabaseSync} = require('node:sqlite');
const {randomUUID} = require('node:crypto');
const {summarize,point} = require('./resource-metrics.cjs');
const benchmark = require('./resource-benchmark.cjs');
const policy = require('./resource-policy.cjs');

// The workbench and its detached executors share this small database. The
// workspace snapshot is intentionally not rewritten when a counter changes.
const heartbeat = 25000;
const retained = 15 * 60 * 1000;
const identity = ({projectId,chatId,roleId,kind}) => ({projectId,chatId,roleId,kind});
const group = (s,host) => s.links[host] || host;
function forMachine(s,host) {
  const members=Object.keys(s.samples).filter(h=>group(s,h)===group(s,host));
  return {claims:s.claims.filter(c=>group(s,c.host)===group(s,host)),samples:s.samples,members};
}
function owner(s,id) {
  const worker = s.workers.find(w=>w.id === id);
  if (!worker) throw new Error('此任务已经结束，请重新申请资源。');
  return worker;
}
function owned(s,worker,id) {
  const item=s.claims.find(c=>c.id===id && c.worker===worker);
  if (!item) throw new Error('预约已结束，或不属于本次任务。');
  return item;
}

class ResourceLedger {
  constructor(file,{clock=Date.now}={}) {
    this.clock=clock;
    this.client=randomUUID();
    this.db=new DatabaseSync(file);
    this.db.exec("PRAGMA busy_timeout=1200; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;" +
      "CREATE TABLE IF NOT EXISTS active (id INTEGER PRIMARY KEY, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS history (host TEXT, at INTEGER, data TEXT NOT NULL, PRIMARY KEY(host,at)) WITHOUT ROWID;" +
      "CREATE TABLE IF NOT EXISTS finished (id TEXT PRIMARY KEY, host TEXT, at INTEGER, data TEXT NOT NULL, benchmark INTEGER);" +
      "CREATE INDEX IF NOT EXISTS by_host ON finished(host,at);");
    const empty = {workers:[],claims:[],links:{},samples:{},endpoints:{},samplers:{}};
    this.db.prepare('INSERT OR IGNORE INTO active VALUES(1,?)').run(JSON.stringify(empty));
  }
  read() {
    const state=JSON.parse(this.db.prepare('SELECT data FROM active WHERE id=1').get().data);
    const now=this.clock();
    if (state.claims.some(c=>c.expires<=now) || state.workers.some(w=>w.until<now || w.until>now+heartbeat+5000)) {
      return this.transaction(s=>s);
    }
    return state;
  }

  // Never await inside this section. Admission, expiry and wake-up are one
  // serializable update even for two concurrent executors on different projects.
  transaction(fn) {
    const db=this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = this.clock();
      const row=db.prepare('SELECT data FROM active WHERE id=1').get();
      const s=JSON.parse(row.data);
      this.sweep(s,now);
      const result=fn(s,now);
      this.pump(s,now);
      const data=JSON.stringify(s);
      if (data!==row.data) db.prepare('UPDATE active SET data=? WHERE id=1').run(data);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  pump(s,now) {
    for (const host of new Set(s.claims.map(c=>group(s,c.host)))) policy.schedule(forMachine(s,host),now);
  }
  sweep(s,now) {
    const stale = new Set(s.workers.filter(w=>now>w.until || w.until>now+heartbeat+5000).map(w=>w.id));
    for (const c of [...s.claims]) {
      if (stale.has(c.worker)) this.finish(s,c,'abandoned',now);
      else if (now>=c.expires) this.finish(s,c,'expired',c.expires);
    }
    s.workers=s.workers.filter(w=>!stale.has(w.id));
    for (const [host,sample] of Object.entries(s.samples)) {
      if (now-sample.at>retained || sample.at>now+5000) delete s.samples[host];
    }
    for (const [host,sampler] of Object.entries(s.samplers)) if (sampler.until<now || sampler.until>now+heartbeat+5000) delete s.samplers[host];
    for (const [key,entry] of Object.entries(s.endpoints)) if (now-entry.at>86400000 && !s.workers.some(w=>w.endpoint===key)) delete s.endpoints[key];
  }
  finish(s,item,status,now,metrics) {
    if (item.port && item.status==='active') {
      for (const other of forMachine(s,item.host).claims) {
        if (other.port===item.port && other.status==='waiting') other.recheckPortAfter=now;
      }
    }
    Object.assign(item,{status,ended:now,metrics,reasons:[],blockers:[]});
    s.claims.splice(s.claims.indexOf(item),1);
    if (item.type==='benchmark' && item.started!=null) {
      item.report=benchmark.report(item,now);
      item.report.sources=this.sources(s,item.report.sources);
    }
    delete item.stats;
    delete item.target;
    delete item.baseline;
    this.db.prepare('INSERT INTO finished VALUES(?,?,?,?,?)').run(item.id,item.host,now,JSON.stringify(item),item.report?1:0);
    this.db.prepare('DELETE FROM finished WHERE at<? OR id IN (SELECT id FROM finished WHERE benchmark=? ORDER BY at DESC LIMIT -1 OFFSET 200)')
      .run(now-7*86400000,item.report?1:0);
    return item;
  }
  sources(s,items) {
    return Object.entries(items).map(([id,values])=>{
      const worker=s.workers.find(w=>w.id===id);
      return {...(worker ? identity(worker) : {}),...values};
    });
  }
  past(id) {
    const row=this.db.prepare('SELECT data FROM finished WHERE id=?').get(id);
    return row ? JSON.parse(row.data) : undefined;
  }
  reports(host) {
    return this.db.prepare('SELECT data FROM finished WHERE host=? AND benchmark=1 AND at>=? ORDER BY at DESC LIMIT 50')
      .all(host,this.clock()-7*86400000).map(row=>JSON.parse(row.data));
  }
  history(host,seconds=300) {
    return this.db.prepare('SELECT data FROM history WHERE host=? AND at>=? ORDER BY at')
      .all(host,this.clock()-seconds*1000).map(row=>JSON.parse(row.data));
  }
  register(info) {
    const id=randomUUID();
    this.transaction((s,now)=>{
      s.workers.push({...identity(info),id,endpoint:info.endpoint,locationId:info.locationId,client:this.client,created:now,until:now+heartbeat});
    });
    return id;
  }
  track(id,pid,birth) {
    if (!Number.isSafeInteger(pid) || pid<1) return;
    this.transaction((s,now)=>{
      const w=owner(s,id);
      if (w.client===this.client) Object.assign(w,{pid,spawned:now,birth});
    });
  }
  heartbeat(live=[]) {
    this.transaction((s,now)=>{
      for (const w of s.workers) if (w.client===this.client) w.until=now+heartbeat;
      // Resume a still-open process after OS sleep. Its old claims have already
      // expired in sweep() and must not be revived over another owner's grant.
      for (const w of live) if (!s.workers.some(row=>row.id===w.id)) {
        s.workers.push({...w,client:this.client,until:now+heartbeat});
      }
    });
  }
  detach(id,keep=false) {
    this.transaction((s,now)=>{
      const ids=new Set(s.workers.filter(w=>w.client===this.client && (!id || w.id===id)).map(w=>w.id));
      for (const c of [...s.claims]) if (ids.has(c.worker)) this.finish(s,c,c.started==null?'cancelled':'ended',now);
      if (!keep) s.workers=s.workers.filter(w=>!ids.has(w.id));
    });
  }
  request(worker,host,input) {
    const spec=policy.specification(input);
    return this.transaction((s,now)=>{
      const w=owner(s,worker);
      const existing=s.claims.find(c=>c.worker===worker && group(s,c.host)===group(s,host));
      if (existing) {
        if (existing.host===host && Object.keys(spec).every(k=>JSON.stringify(existing[k])===JSON.stringify(spec[k]))) return existing;
        throw new Error('本次任务在这台机器已有预约，请先释放或一次申请所需的全部资源。');
      }
      const c={...identity(w),...spec,id:randomUUID(),worker,host,locationId:input.locationId || w.locationId,
        created:now,status:'waiting',expires:now+policy.maxWait};
      s.claims.push(c);
      return c;
    });
  }
  change(worker,id,action,args={}) {
    return this.transaction((s,now)=>{
      const c=owned(s,worker,id);
      if (action==='release') return this.finish(s,c,c.status==='waiting'?'cancelled':'released',now,args.metrics);
      if (c.status!=='active') throw new Error('预约尚未生效，请先等待资源分配。');
      if (action==='measure' && c.type==='benchmark') {
        if (c.measuring!=null) throw new Error('已经开始记录正式测量时段。');
        if (args.targetPid) {
          const sample=s.samples[c.host];
          const row=sample?.groups[worker]?.members.find(([pid])=>pid===args.targetPid);
          if (!row || now-sample.at>policy.maxAge) {
            throw new Error('未在本次任务的进程树中确认被测进程。请等待采样，检查进程号后重试。');
          }
          c.target={pid:row[0],birth:row[1]};
        }
        c.measuring=now;
        delete c.stats;
      } else if (action==='renew') {
        const expires=Math.max(c.expires,now+args.durationSeconds*1000);
        if (expires>c.expires && forMachine(s,c.host).claims.some(a=>a.status==='waiting' && policy.shares(a,c))) {
          throw new Error('其他任务正在等待相同资源，请先完成本次任务并释放预约。');
        }
        c.expires=expires;
      } else throw new Error('此预约不支持该操作。');
      return c;
    });
  }
  control(host,id,action) {
    return this.transaction((s,now)=>{
      const machine=forMachine(s,host);
      const item=machine.claims.find(c=>c.id===id && c.status==='waiting');
      if (!item) throw new Error('预约已变更，请刷新队列后重试。');
      if (action==='cancel') return this.finish(s,item,'cancelled',now);
      if (action==='priority') item.priority=!item.priority;
      else if (action==='start') policy.startNow(machine,item,now);
      else throw new Error('无法识别资源队列操作。');
      return item;
    });
  }
  link(host,target) {
    this.transaction(s=>{
      const old=group(s,host), next=target?group(s,target):host;
      if (s.claims.some(c=>[old,next].includes(group(s,c.host)))) throw new Error('请等相关机器的预约和排队任务全部结束后再修改共享范围。');
      if (target) {
        if (Object.values(s.links).includes(host)) throw new Error('请先解除其他位置与这台机器的共享。');
        if (host===next) throw new Error('这两个位置已经使用同一台机器。');
        s.links[host]=next;
      } else delete s.links[host];
    });
  }
  // A single sampler per host survives UI restarts through lease handoff.
  elect(endpoint,host,limited=false) {
    return this.transaction((s,now)=>{
      const previous=s.endpoints[endpoint]?.host;
      if (limited && previous) host=previous;
      if (previous && previous!==host && s.claims.some(c=>c.host===previous)) {
        throw new Error('机器身份已改变，请等待原预约结束后重新连接。');
      }
      s.endpoints[endpoint]={host,at:now};
      if (s.samplers[host] && s.samplers[host].client!==this.client) return {host,leader:false};
      s.samplers[host]={client:this.client,until:now+heartbeat,limited};
      return {host,leader:true};
    });
  }
  requestSample(host) {
    this.transaction(s=>{if (s.samplers[host]) s.samplers[host].requested=true;});
  }
  sample(host,raw) {
    return this.transaction((s,now)=>{
      if (s.samplers[host]?.client!==this.client) return false;
      const workers=s.workers.filter(w=>s.endpoints[w.endpoint]?.host===host);
      const latest=summarize(raw,workers,now);
      s.samples[host]=latest;
      s.samplers[host].until=now+heartbeat;
      delete s.samplers[host].requested;
      for (const item of s.claims) {
        if (item.host!==host || item.status!=='active' || item.type!=='benchmark') continue;
        // Pin only a verified descendant. A sibling build launched by the same
        // CLI then counts as external to the game, without changing activity attribution.
        const sample=item.target ? summarize(raw,[...workers,{...item.target,id:item.id}],now) : latest;
        const peers=forMachine(s,host).members.filter(h=>h!==host && now-s.samples[h].at<=policy.maxAge)
          .map(h=>s.samples[h]);
        benchmark.record(item,sample,s.workers,peers);
      }
      this.db.prepare('INSERT OR REPLACE INTO history VALUES(?,?,?)').run(host,now,JSON.stringify(point(latest)));
      this.db.prepare('DELETE FROM history WHERE at<? OR at>?').run(now-retained,now+5000);
      this.db.prepare('DELETE FROM finished WHERE at<?').run(now-7*86400000);
      return true;
    });
  }
  relinquish(host) {
    this.transaction(s=>{
      for (const [key,entry] of Object.entries(s.samplers)) if (entry.client===this.client && (!host || host===key)) delete s.samplers[key];
    });
  }
  close() {
    if (!this.db) return;
    try { this.detach(); this.relinquish(); }
    finally { this.db.close(); this.db=null; }
  }
}

module.exports = {ResourceLedger,group,forMachine,heartbeat};
