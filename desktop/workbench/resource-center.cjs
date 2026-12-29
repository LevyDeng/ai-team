const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {ResourceLedger,group} = require('./resource-ledger.cjs');
const {openProbe,endpoint} = require('./resource-probe.cjs');
const {publicSample} = require('./resource-metrics.cjs');
const views = require('./resource-view.cjs');

const unavailable='资源监测暂不可用，请检查系统计数器或 SSH 连接后重试。';

class ResourceCenter {
  constructor({store,locations,foreground=true,probe=openProbe,ledger,timers=true}) {
    this.ledger=ledger || new ResourceLedger(path.join(store.directory,'resources.sqlite'));
    Object.assign(this,{store,locations,foreground,probe});
    this.watches=new Map();
    this.sessions=new Map();
    this.lastBeat=0;
    if (timers) {
      this.timer=setInterval(()=>this.safe(()=>this.tick()),1000);
      this.timer.unref();
      if (foreground) this.watch('local');
    }
  }
  safe(action) {
    if (this.closed) return;
    try { return action(); }
    catch (error) {
      if (!this.warned) console.warn('Unable to update resource coordination:',error.message);
      this.warned=true;
    }
  }
  location(id) {
    const l=this.store.state.locations.find(row=>row.id===id);
    if (!l || l.type!=='local' && l.control!=='ssh') throw new Error('请选择本机或已配置 SSH 的运行位置。');
    return l;
  }
  getWatch(id) {
    const location=this.location(id);
    const key=endpoint(location);
    let w=this.watches.get(key);
    if (!w) {
      w={id,key,until:0};
      this.watches.set(key,w);
    }
    w.until=this.ledger.clock()+45000;
    return w;
  }
  watch(id) {
    this.safe(()=>{
      const w=this.getWatch(id);
      void this.refresh(w).catch(()=>{});
    });
  }
  async ensure(id,{fresh=false}={}) {
    if (this.closed) throw new Error('工作台正在退出。');
    const w=this.getWatch(id);
    const started=this.ledger.clock();
    await this.refresh(w,fresh);
    // A detached executor may share a sampler with the UI. A port or target
    // PID must be checked against a new frame, not the pre-launch cache.
    if (fresh && !this.closed && w.host && !(this.ledger.read().samples[w.host]?.at>=started)) {
      this.ledger.requestSample(w.host);
      const deadline=performance.now()+6000;
      while (!this.closed && !(this.ledger.read().samples[w.host]?.at>=started)) {
        if (performance.now()>=deadline) throw new Error('等待最新采样超时，请检查位置连接后重试。');
        await delay(150);
      }
    }
    if (!w.host || this.closed || endpoint(this.location(id))!==w.key) throw new Error(unavailable);
    return w.host;
  }
  refresh(w,fresh=false) {
    if (w.pending) return w.pending;
    const run = async () => {
      const {ledger}=this;
      const now=ledger.clock();
      const state=ledger.read();
      const host=state.endpoints[w.key]?.host;
      const leader=state.samplers[host];
      if (leader && leader.until>now && (leader.client!==ledger.client ||
          [...this.watches.values()].some(other=>other!==w && other.host===host && other.sensor))) {
        if (w.sensor) { w.sensor.close(); delete w.sensor; }
        w.host=host;
        w.error='';
        return;
      }
      const location=this.location(w.id);
      if (endpoint(location)!==w.key) throw new Error(unavailable);
      if (w.sensor && !leader) {
        const elected=ledger.elect(w.key,w.sensor.host,w.sensor.limited);
        w.host=elected.host;
        if (!elected.leader) {w.sensor.close();delete w.sensor;return;}
      }
      if (!w.sensor) {
        const sensor=await this.probe(location,this.locations);
        if (this.closed || !this.watches.has(w.key)) {sensor.close();throw new Error(unavailable);}
        w.sensor=sensor;
        const result=ledger.elect(w.key,sensor.host,sensor.limited);
        w.host=result.host;
        if (!result.leader || [...this.watches.values()].some(other=>other!==w && other.host===w.host && other.sensor)) {
          sensor.close();
          delete w.sensor;
          return;
        }
        // Let delta counters warm up without blocking task launch.
        await delay(350);
      } else if (!fresh && state.samples[w.host] && now-state.samples[w.host].at<1200) return;
      if (this.closed || !w.sensor) return;
      const raw=await w.sensor.sample();
      if (this.closed || !w.sensor) return;
      if (!ledger.sample(w.host,raw)) {
        w.sensor.close();
        delete w.sensor;
      }
      w.error='';
    };
    w.pending=run().catch(()=>{
      this.stop(w);
      w.error=unavailable;
      w.retry=this.ledger.clock()+15000;
      throw new Error(unavailable);
    }).finally(()=>{delete w.pending;});
    return w.pending;
  }
  stop(w) {
    if (w.sensor) {
      w.sensor.close();
      delete w.sensor;
      if (w.host) this.safe(()=>this.ledger.relinquish(w.host));
    }
  }
  tick() {
    const {ledger}=this;
    const now=ledger.clock();
    if (now-this.lastBeat>=5000 || now<this.lastBeat) {
      ledger.heartbeat(this.sessions.values());
      this.lastBeat=now;
    }
    const s=ledger.read();
    for (const w of this.watches.values()) {
      const location=this.store.state.locations.find(l=>l.id===w.id);
      const host=s.endpoints[w.key]?.host;
      const active=s.workers.some(row=>row.endpoint===w.key) || s.claims.some(c=>c.host===host);
      if (!location || endpoint(location)!==w.key || !active && w.until<now && (w.id!=='local' || !this.foreground)) {
        this.stop(w);
        this.watches.delete(w.key);
        continue;
      }
      if (w.pending || w.retry>now || (w.error && w.id!=='local' && !active)) continue;
      if (w.id!=='local' && this.locations.status?.()[w.id]==='offline' && !w.sensor) continue;
      const next=active || w.panelUntil>now ? 2000 : 6000;
      const requested=s.samplers[host]?.requested===true;
      if (!requested && s.samplers[host]?.until>now && now-s.samples[host]?.at<next) continue;
      void this.refresh(w,requested).catch(()=>{});
    }
  }
  track(info) {
    return this.safe(()=>{
      const location=this.location(info.locationId);
      const {chatId,projectId,roleId,locationId,kind}=info;
      const record={chatId,projectId,roleId,locationId,kind,endpoint:endpoint(location),created:this.ledger.clock()};
      const id=record.id=this.ledger.register(record);
      this.sessions.set(id,record);
      if (location.type==='local' || this.locations.status?.()[info.locationId]==='ready') this.watch(info.locationId);
      let closed=false,turn=0;
      const close=()=>{
        if (closed) return;
        closed=true;
        this.sessions.delete(id);
        info.signal?.removeEventListener('abort',close);
        this.safe(()=>this.ledger.detach(id));
      };
      if (info.signal?.aborted) close();
      else info.signal?.addEventListener('abort',close,{once:true});
      return {id,close,get closed(){return closed;},get turn(){return turn;},
        process:(pid,birth)=>{
          if (closed || !Number.isSafeInteger(pid) || pid<1) return;
          Object.assign(record,{pid,birth,spawned:this.ledger.clock()});
          this.safe(()=>this.ledger.track(id,pid,birth));
          this.watch(info.locationId);
        },
        endTurn:()=>{
          turn++;
          if (!closed) this.safe(()=>this.ledger.detach(id,true));
        },
      };
    });
  }
  async rpc(input={}) {
    if (!input || Array.isArray(input) || typeof input!=='object') throw new Error('资源中心请求无效。');
    const {action='overview',locationId='local',id,targetId,confirm,chatId}=input;
    if (this.closed) throw new Error('工作台正在退出。');
    const l=this.location(locationId), key=endpoint(l);
    if (action==='watch') await this.ensure(locationId,{fresh:true});
    const {ledger}=this;
    const now=ledger.clock();
    const state=ledger.read();
    const host=state.endpoints[key]?.host;
    const latest=publicSample(state.samples[host],now);
    if (action==='badge') {
      const waiting=state.claims.filter(c=>c.status==='waiting');
      const mine=waiting.find(c=>c.chatId===chatId);
      const firstWaiting=waiting.length && this.store.state.locations.find(m=>
        state.endpoints[endpoint(m)]?.host===(mine || waiting[0]).host)?.id;
      return {sample:latest,waiting:waiting.length,active:state.claims.filter(c=>c.status==='active').length,
        firstWaiting,delay:mine && {locationId:firstWaiting,
          type:mine.type,reason:mine.reasons[0],created:mine.created,roleName:this.store.state.roles.find(r=>r.id===mine.roleId)?.name}};
    }
    if (['priority','cancel','start','link','unlink'].includes(action)) {
      if (!host || confirm!==true) throw new Error('请先连接并确认资源操作。');
      if (action==='link' || action==='unlink') {
        const target=action==='link' && state.endpoints[endpoint(this.location(targetId))]?.host;
        if (action==='link' && (!target || latest?.stale || !state.samplers[host] || !state.samplers[target])) {
          throw new Error('请先采集这两个位置的资源状态。');
        }
        ledger.link(host,target);
      } else ledger.control(host,id,action);
      return {ok:true};
    }
    if (action!=='overview' && action!=='watch') throw new Error('资源中心操作无效。');
    if (locationId==='local' || this.watches.has(key) && !this.watches.get(key).error) this.getWatch(locationId).panelUntil=now+10000;
    const view=views.userView(this.store);
    const machines=this.store.state.locations.filter(m=>m.type==='local' || m.control==='ssh').map(m=>{
      const h=state.endpoints[endpoint(m)]?.host;
      const sample=state.samples[h];
      return {id:m.id,name:m.name,local:m.type==='local',ready:!!state.samplers[h] && !!sample && now-sample.at<=15000,
        same:!!host && h===host,shared:!!host && !!h && group(state,h)===group(state,host),
        cpu:sample?.cpu,gpu:sample?.gpu,waiting:state.claims.filter(c=>c.host===h && c.status==='waiting').length};
    });
    const rows=host ? views.activity(state,host,view,now) : {tasks:[]};
    const queue=host ? views.queue(state,host,view) : {active:[],waiting:[]};
    const assessment=views.assessment(state,host,now);
    return {machines,locationId,linked:!!state.links[host],sample:latest,limited:state.samplers[host]?.limited,
      error:this.watches.get(key)?.error,assessment,...rows,...queue,
      history:host ? ledger.history(host,900) : [],reports:host ? views.reports(ledger,state,host,view) : []};
  }
  close() {
    if (this.closed) return;
    clearInterval(this.timer);
    this.closed=true;
    for (const w of this.watches.values()) this.stop(w);
    this.watches.clear();
    this.sessions.clear();
    try { this.ledger.close(); } catch (error) { console.warn('Resource cleanup failed:',error.message); }
  }
}

function createResources(options) {
  try { return new ResourceCenter(options); }
  catch (error) { console.warn('Resource monitoring unavailable:',error.message); }
}

module.exports={ResourceCenter,createResources,unavailable};
