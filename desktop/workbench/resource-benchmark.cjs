const {peak,percent} = require('./resource-metrics.cjs');

const labels = {
  stable:'环境稳定', caution:'轻微干扰', contention:'明显竞争', unknown:'数据不足',
};
const advice = {
  stable:'可在相同场景和设置下对比多次测量结果。',
  caution:'存在负载波动。请记录条件，并在空闲时复测后再判断。',
  contention:'暂缓性能归因。请等其他负载下降，在相同设置下复测，避免依据本次结果修改代码。',
  unknown:'无法确认测试环境。请核对被测进程和采样范围，在可比环境下复测，暂勿据此优化。',
};

function record(item,sample,workers,peers) {
  const start = item.measuring || item.started;
  if (item.type !== 'benchmark' || item.status !== 'active' || !(sample.at > start) || sample.at>item.expires) return;
  const stats = item.stats ??= {count:0,usable:0,gap:0,major:0,minor:0,seen:0,peaks:{},sources:{}};
  if (sample.at <= stats.last) return;
  stats.gap = Math.max(stats.gap,sample.at-(stats.last || start));
  stats.last = sample.at;
  stats.count++;
  const own = sample.groups[item.target ? item.id : item.worker];
  const gpu = item.focus !== 'cpu';
  const field = (group,name) => item.gpu != null ? group?.devices[item.gpu]?.[name] : group?.[name];
  const devices = sample.gpus.filter(d=>item.gpu == null || item.gpu===d.index);
  const ownGpu = field(own,'gpu');
  const otherGpu = field(own,'externalGpu');
  const otherCpu = own?.externalCpu;
  const vram = peak(devices.map(d=>d.totalMiB && d.usedMiB!=null ? percent(d.usedMiB/d.totalMiB*100) : null));
  const values = {cpu:sample.cpu,gpu:peak(devices.map(d=>d.usage)),disk:sample.disk,memory:sample.memory,vram,
    ownCpu:own?.cpu,ownGpu,otherCpu,otherGpu};
  for (const [key,value] of Object.entries(values)) stats.peaks[key]=peak([value,stats.peaks[key]]);
  if (own && (gpu ? ownGpu>0 : own.cpu>0)) stats.seen++;
  const usable = own?.complete && otherCpu!=null && sample.memory!=null && sample.disk!=null &&
    (!gpu || otherGpu!=null && devices.length>0 && devices.every(d=>d.usage!=null &&
      (d.usage<5 || own.devices[d.index]?.externalGpu!=null)));
  if (usable) stats.usable++;
  let competingCpu = 0, competingGpu = 0;
  for (const [id,group] of [sample,...peers].flatMap(row=>Object.entries(row.groups))) {
    if (id === item.worker || id === item.id) continue;
    const cpu = group.cpu || 0, busy = gpu ? (sample.groups[id] ? field(group,'gpu') : group.gpu) || 0 : 0;
    competingCpu+=cpu;
    competingGpu=Math.max(competingGpu,busy);
    if ((cpu >= 8 || busy >= 8) && (stats.sources[id] || Object.keys(stats.sources).length<8)) {
      const source = stats.sources[id] ??= {cpu:0,gpu:0};
      const worker=workers.find(w=>w.id===id);
      if (worker) Object.assign(source,{projectId:worker.projectId,chatId:worker.chatId,roleId:worker.roleId});
      source.cpu = Math.max(source.cpu,cpu);
      source.gpu = Math.max(source.gpu,busy);
    }
  }
  // An untracked game can look exactly like an unrelated process. Never call
  // total GPU saturation interference unless the test workload was observed.
  if (competingCpu>=30 || competingGpu>=30) stats.otherTask = true;
  if (otherCpu>=35 || gpu && otherGpu>=30) stats.major++;
  else if (otherCpu>=15 || gpu && otherGpu>=10 || competingCpu>=15 || competingGpu>=10 ||
    sample.disk>=75 || sample.memory>=90 || gpu && vram>=93) stats.minor++;
}

function report(item,at) {
  const {count=0,usable=0,seen=0,last,gap=0,major=0,minor=0,peaks={},sources={},otherTask} = item.stats || {};
  const start = item.measuring || item.started;
  const end = item.ended || Math.min(at,item.expires);
  const reasons = [];
  if (count<3 || end-start<5000) reasons.push('采样时段过短');
  if (count && (gap>7500 || end-last>7500)) reasons.push('采样中断');
  if (!seen) reasons.push('未确认被测任务的进程负载');
  if (!usable || usable<count*.8) reasons.push('进程归属或关键计数器不完整');
  if (item.override) reasons.push('用户跳过了负载检查');
  if (item.status === 'expired' || item.status === 'abandoned') reasons.push('预约过期或任务意外结束');
  if (item.status === 'ended') reasons.push('任务结束时未确认测量完成');
  const incomplete = reasons.length>0;
  if (otherTask) reasons.push('其他会话存在较高负载');
  if (major && seen) reasons.push('被测进程树以外存在较高负载');
  if (minor) reasons.push('有负载波动或内存、显存、磁盘压力');
  const grade = otherTask || seen && major>=2 && usable>=2 ? 'contention' :
    incomplete ? 'unknown' : major || minor ? 'caution' : 'stable';
  return {id:item.id,focus:item.focus || 'gpu',scope:item.target?'process':'task',start,end,live:item.status==='active',count,usable,peaks,sources,
    grade,label:labels[grade],advice:advice[grade],reasons,metrics:item.metrics};
}

module.exports = {record,report};
