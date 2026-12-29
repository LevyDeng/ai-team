const {group,forMachine} = require('./resource-ledger.cjs');
const {publicSample,peak} = require('./resource-metrics.cjs');
const {order} = require('./resource-policy.cjs');
const {report} = require('./resource-benchmark.cjs');

function userView(store) {
  return {user:true,projects:new Map(store.state.projects.map(p=>[p.id,p])),chats:store.state.chats,
    roles:store.state.roles,locations:store.state.locations};
}

function person(view,entry) {
  const chat=view.chats.find(c=>c.id===entry.chatId && c.projectId===entry.projectId && !c.disbandedAt);
  const project=view.projects.get(entry.projectId);
  const current=Boolean(chat && view.source?.id===chat.id);
  if (!project || !view.user && (!chat || !current && view.mode==='off')) return {anonymous:true};
  const role=(view.user || chat?.roleIds.includes(entry.roleId)) && view.roles.find(r=>r.id===entry.roleId);
  return {projectId:project.id,projectName:project.name,chatId:chat?.id,chatName:chat?.name,roleName:role?.name,current,kind:entry.kind};
}

function reservation(view,c) {
  const mine=Boolean(view.worker && view.worker===c.worker);
  const identity=person(view,c);
  const state={status:c.status,mine};
  if (identity.anonymous && !mine) return {...state,anonymous:true};
  const {id,type,resources,mode,created,started,expires,ended,priority,override,reasons,measuring,gpu,
    editor,instance,port,reason,vramMiB,memoryMiB}=c;
  return {...identity,...state,type,resources,mode,created,started,expires,ended,priority,override,gpu,
    ...(view.user && {locationName:view.locations.find(l=>l.id===c.locationId)?.name}),
    ...(mine && {locationId:c.locationId}),
    ...(mine || view.user ? {id,editor,instance,port,reason,vramMiB,memoryMiB,reasons,measuring} : {})};
}

function queue(s,host,view) {
  const entries=forMachine(s,host).claims;
  return {active:entries.filter(c=>c.status==='active').map(c=>reservation(view,c)),
    waiting:entries.filter(c=>c.status==='waiting').sort(order).map(c=>{
      const row=reservation(view,c);
      if (row.mine || view.user) row.blockers=entries.filter(item=>c.blockers.includes(item.id)).map(item=>person(view,item));
      return row;
    })};
}

function assessment(s,host,now) {
  return require('./resource-policy.cjs').assessment(forMachine(s,host),host,now);
}

function history(ledger,host,seconds=300,limit=60) {
  const items=ledger.history(host,seconds);
  if (items.length<=limit) return {aggregation:'raw',items};
  const width=Math.ceil((items.at(-1).at-items[0].at+1)/limit);
  const bins=new Map();
  for (const point of items) {
    const index=Math.floor((point.at-items[0].at)/width);
    const group=bins.get(index) || {from:point.at};
    group.at=point.at;
    for (const [key,value] of Object.entries(point)) if (key!=='at') group[key]=peak([group[key],value]);
    bins.set(index,group);
  }
  return {aggregation:'peak',items:[...bins.values()]};
}

function activity(s,host,view,now) {
  const latest=publicSample(s.samples[host],now);
  const rows=[];
  let anonymous=0;
  for (const w of s.workers) {
    if (s.endpoints[w.endpoint]?.host!==host || w.until<=now) continue;
    const who=person(view,w);
    if (who.anonymous) { anonymous++; continue; }
    const assigned=!latest?.stale && s.samples[host]?.groups[w.id];
    const {cpu,gpu,memoryMiB,ioMiB,vramMiB,processes}=assigned || {};
    const claim=s.claims.find(c=>c.worker===w.id && group(s,c.host)===group(s,host));
    rows.push({...who,mine:w.id===view.worker,created:w.created,task:claim?.type,status:claim?.status || 'running',
      usage:assigned ? {cpu,gpu,memoryMiB,ioMiB,vramMiB,processes} : null});
  }
  return {tasks:rows,anonymous,otherCpu:latest && !latest.stale ? latest.otherCpu : null,
    otherGpu:latest && !latest.stale ? latest.otherGpu : null};
}

function benchmark(ledger,s,item,view) {
  if (!item || item.type!=='benchmark' || item.started==null ||
      !view.user && (item.chatId!==view.source.id || item.roleId!==view.roleId || item.projectId!==view.source.projectId)) {
    throw new Error('未找到当前会话和角色的测试记录。');
  }
  const result=item.report || report(item,ledger.clock());
  const sources=item.report ? result.sources : ledger.sources(s,result.sources);
  return {...result,...person(view,item),reason:item.reason,override:item.override,status:item.status,
    sources:sources.map(source=>({...person(view,source),cpu:source.cpu,gpu:source.gpu}))};
}

function reports(ledger,s,host,view) {
  const live = s.claims.filter(c=>c.host===host && c.type==='benchmark' && c.started!=null);
  return [...live,...ledger.reports(host)].filter(item=>view.user || item.roleId===view.roleId &&
    item.chatId===view.source.id && item.projectId===view.source.projectId).map(c=>benchmark(ledger,s,c,view));
}

module.exports={userView,person,reservation,queue,assessment,activity,history,reports,benchmark};
