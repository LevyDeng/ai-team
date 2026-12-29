// Reservations are cooperative. No action here suspends a process or takes control of a device.
const hardware = ['cpu', 'memory', 'disk', 'gpu', 'vram'];
const devices = ['desktop', 'keyboard', 'mouse', 'screen', 'camera', 'microphone', 'audio'];
const presets = {
  benchmark: hardware, build: ['cpu','memory','disk'], game: ['cpu','gpu','vram','memory'],
  render: ['gpu','vram'], inference: ['gpu','vram'], recording: ['gpu','disk','screen','audio'],
  desktop: ['desktop'], editor: [], port: [], custom: [],
};
const types = Object.keys(presets);
const resources = [...hardware, ...devices];
const maxAge = 15000;
const maxWait = 30 * 60 * 1000;

function specification(input) {
  const {type, editor, instance, port, gpu, vramMiB, memoryMiB, mode, durationSeconds = 180, reason = ''} = input;
  if (!types.includes(type)) throw new Error('请选择有效的任务类型。');
  if (type === 'editor' && !editor || instance && !editor) throw new Error('请提供编辑器名称。');
  if (type === 'port' && !port) throw new Error('请指定需要预约的端口号。');
  const base=type==='benchmark' && input.focus==='cpu' ? ['cpu','memory','disk'] : presets[type];
  const requested = [...new Set([...base, ...(input.resources || []),
    ...(gpu != null ? ['gpu'] : []), ...(vramMiB ? ['vram'] : []), ...(memoryMiB ? ['memory'] : [])])];
  if (!requested.length && !editor && !port) throw new Error('请至少指定一项资源。');
  if (requested.some(item => !resources.includes(item))) throw new Error('资源名称无效。');
  const locks = [...new Set(requested.map(item => ['mouse','screen','keyboard'].includes(item) ? 'desktop' :
    item === 'vram' ? 'gpu' : item))];
  if (editor) locks.push('editor');
  if (port) locks.push('port');
  return {type, focus:input.focus, resources:requested, locks, editor:editor?.trim().toLowerCase(), instance:instance?.trim().toLowerCase(),
    port, gpu, vramMiB, memoryMiB, mode:type === 'benchmark' || mode === 'exclusive' || !locks.some(k => hardware.includes(k))
      ? 'exclusive' : 'shared', durationSeconds, reason};
}

function overlaps(a,b,key) {
  if (!b.locks.includes(key)) return false;
  // GPU numbers are local to an OS. A shared VM may call the host's GPU 1 GPU 0.
  if (key === 'gpu') return a.host!==b.host || a.gpu == null || b.gpu == null || a.gpu === b.gpu;
  if (key === 'editor') return a.editor === b.editor && (!a.instance || !b.instance || a.instance === b.instance);
  return key !== 'port' || a.port === b.port;
}

function conflicts(a,b) {
  return a.locks.some(key => overlaps(a,b,key) &&
    (!hardware.includes(key) || a.mode === 'exclusive' || b.mode === 'exclusive'));
}
function shares(a,b) {
  return a.locks.some(key=>overlaps(a,b,key));
}

function pressure(request, sample, active, now) {
  const has = key => request.locks.includes(key);
  const fresh = sample && now >= sample.at && now - sample.at <= maxAge;
  const reasons = [];
  if (request.port) {
    if (!fresh || !Array.isArray(sample.ports)) reasons.push('端口状态不可用');
    else if (sample.at<=request.recheckPortAfter) reasons.push('正在复核端口状态');
    else if (sample.ports.includes(request.port)) reasons.push('端口已被占用');
  }
  if (!request.locks.some(key => hardware.includes(key))) return reasons;
  if (!fresh) return [...reasons, '等待最新的机器采样'];
  const benchmark = request.type === 'benchmark';
  const gpus = (sample.gpus || []).filter(g => request.gpu == null || request.gpu === g.index);
  if (request.gpu != null && !gpus.length) reasons.push('未检测到指定的显卡');
  // Subtract promised capacity not yet reflected in the sample. A pair of
  // callers can otherwise both see the same free memory before either starts.
  function promised(key,field,device) {
    let held=0;
    for (const item of active) {
      if (!item[field] || !overlaps(request,item,key)) continue;
      const usage=item.host===request.host && sample.groups?.[item.worker];
      const used=device ? usage?.devices[device.index]?.vramMiB : usage?.memoryMiB;
      const before=device ? item.baseline?.devices?.[device.index] : item.baseline?.memoryMiB;
      const consumed=used!=null && before!=null ? Math.max(0,used-before) : 0;
      held+=Math.max(0,item[field]-consumed);
    }
    return held;
  }
  const maxShared = request.mode === 'shared' && request.locks.some(k => hardware.includes(k) &&
    active.filter(a => overlaps(request,a,k)).length >= 2);
  if (maxShared) reasons.push('共享任务已达并发上限');
  const own=benchmark && sample.groups?.[request.worker];
  const cpu=own?.complete ? own.externalCpu ?? sample.cpu : sample.cpu;
  if (has('cpu') && cpu >= (benchmark ? 30 : 85)) reasons.push('CPU 负载较高');
  if (has('disk') && sample.disk >= (benchmark ? 45 : 90)) reasons.push('磁盘繁忙');
  if (has('memory') && (sample.memory >= (benchmark ? 88 : 92) ||
      request.memoryMiB && (sample.totalMiB == null || sample.availableMiB == null ||
        sample.availableMiB < request.memoryMiB + promised('memory','memoryMiB')))) {
    reasons.push('可用内存不足或无法核实');
  }
  if (has('gpu')) {
    if (gpus.some(g => (own?.devices?.[g.index]?.externalGpu ?? g.usage) >= (benchmark ? 25 : 85))) reasons.push('GPU 负载较高');
    if (gpus.some(g => g.totalMiB > 0 && g.usedMiB / g.totalMiB >= (benchmark ? .90 : .95)) ||
        request.vramMiB && !gpus.some(g => g.totalMiB > 0 && g.usedMiB != null &&
          g.totalMiB - g.usedMiB >= request.vramMiB + promised('gpu','vramMiB',g))) {
      reasons.push('可用显存不足或无法核实');
    }
  }
  return reasons;
}

function order(a,b) {
  return Number(!!b.priority) - Number(!!a.priority) || a.created - b.created;
}

function checks(request,machine,active,now) {
  const reasons=pressure(request,machine.samples[request.host],active,now);
  for (const host of machine.members) {
    const peer=machine.samples[host];
    if (host===request.host || now-peer.at>maxAge || now<peer.at) continue;
    // Shared OS instances have different device numbering and memory limits.
    // Keep capacity checks on the requested OS, and consider measured load on both.
    if (request.port && peer.ports?.includes(request.port)) reasons.push('共享机器的端口已被占用');
    const alias={...request,gpu:undefined,vramMiB:undefined,memoryMiB:undefined,port:undefined};
    for (const reason of pressure(alias,peer,[],now)) reasons.push('共享机器的'+reason);
  }
  return [...new Set(reasons)];
}

// Called only under a shared write transaction. A queued writer holds its place
// ahead of later readers, but waits for independent devices never block them.
function schedule(state, now) {
  const active = state.claims.filter(item => item.status === 'active');
  const ahead = [];
  for (const item of state.claims.filter(item => item.status === 'waiting').sort(order)) {
    const busy = active.filter(a => conflicts(item, a));
    const earlier = ahead.filter(a => conflicts(item, a));
    const reasons = checks(item,state,active,now);
    if (busy.length) reasons.unshift('已有任务占用所需资源');
    if (earlier.length) reasons.push('前面有冲突的预约');
    item.blockers = [...busy, ...earlier].map(a => a.id);
    item.reasons = reasons;
    if (reasons.length) { ahead.push(item); continue; }
    grant(item,now,state.samples[item.host]);
    active.push(item);
  }
}

function grant(item,now,sample,override=false) {
  const used=sample?.groups?.[item.worker];
  if (item.memoryMiB || item.vramMiB) item.baseline={memoryMiB:used?.memoryMiB,devices:used?.devices.map(d=>d.vramMiB)};
  Object.assign(item, {status:'active', started:now, expires:now + item.durationSeconds * 1000,
    override, reasons:[], blockers:[]});
}

function startNow(state,item,now) {
  const active = state.claims.filter(c => c.status === 'active');
  if (active.some(c => conflicts(item,c))) throw new Error('另一个任务持有独占资源，请等它释放后再试。');
  const reason = checks(item,state,active,now).find(s => /端口|未检测到指定/.test(s));
  if (reason) throw new Error(reason + '，请检查后重试。');
  grant(item,now,state.samples[item.host],true);
}

function assessment(machine,host,now) {
  const active=machine.claims.filter(c=>c.status==='active');
  const waiting=machine.claims.filter(c=>c.status==='waiting');
  const sample=machine.samples[host];
  const test={...specification({type:'benchmark'}),host};
  if (!sample || now-sample.at>maxAge || now<sample.at) return {grade:'unknown',title:'尚无实时采样',detail:'等待最新数据后再安排测试。'};
  const issues=checks(test,machine,active,now);
  if (active.some(c=>conflicts(c,test))) issues.unshift('已有计算任务预约');
  if (issues.length) return {grade:'caution',title:'建议暂缓新的性能测试',detail:issues.join('、')+'。可先处理不受影响的工作。'};
  if (sample.cpu==null || sample.memory==null || sample.gpu==null || sample.disk==null)
    return {grade:'unknown',title:'部分指标不可用',detail:'无法确认当前环境是否适合测帧。请结合测试期间的负载记录判断。'};
  if (waiting.some(c=>conflicts(c,test))) return {grade:'info',title:'已有任务等待资源',detail:'工作台会按队列顺序安排新的性能测试。'};
  return {grade:'stable',title:'当前负载较低',detail:'正式测帧前请先预约，结束后在测试记录中核对外部干扰。'};
}

module.exports = {types, resources, specification, conflicts, shares, pressure, order, schedule, startNow, assessment, maxWait, maxAge};
