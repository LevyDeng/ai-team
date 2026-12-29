// A process is identified by its PID and birth time. A recycled PID or an
// incomplete ancestry chain must never confer ownership of an unrelated process.
const numeric = value => Number.isFinite(value) && value >= 0;
const round = value => numeric(value) ? Math.round(value * 10) / 10 : null;
const percent = value => Number.isFinite(value) ? round(Math.max(0,Math.min(100,value))) : null;
const peak = values => values.some(numeric) ? Math.max(...values.filter(numeric)) : null;
const sameBirth = (a,b) => numeric(a) && numeric(b) && Math.abs(a-b) <= 100;
const key = id => String(id).toLowerCase();

function owners(raw,workers,at) {
  const processes = new Map();
  for (const row of raw.rows || []) {
    if (!Array.isArray(row) || !Number.isSafeInteger(row[0]) || row[0] < 1 || !numeric(row[2])) continue;
    const [pid,parent,start,cpu,memory,io] = row;
    processes.set(pid,{pid,parent,start,cpu,memory,io});
  }
  const roots = new Map();
  for (const worker of workers) {
    const root = processes.get(worker.pid);
    if (!root) continue;
    if (worker.birth == null) {
      // A local PID can only be registered by the workbench that launched it.
      if (!worker.spawned || !numeric(raw.now) || Math.abs(at - worker.spawned - (raw.now-root.start)) > 2500) continue;
      worker.birth = root.start;
    }
    if (sameBirth(worker.birth,root.start)) roots.set(worker.pid,worker.id);
  }
  const result = new Map();
  for (const row of processes.values()) {
    let ancestor = row;
    for (let depth = 0; depth < 80; depth++) {
      const owner = roots.get(ancestor.pid);
      if (owner) { result.set(row.pid,owner); break; }
      const parent = processes.get(ancestor.parent);
      if (!parent || parent === ancestor || parent.start > ancestor.start + 100) break;
      ancestor = parent;
    }
  }
  return {processes, result};
}

function engineKind(label) {
  if (/^3d|graphics/i.test(label)) return 'graphics';
  if (/compute|cuda/i.test(label)) return 'compute';
  if (/encode/i.test(label)) return 'encode';
  if (/decode/i.test(label)) return 'decode';
  if (/copy/i.test(label)) return 'copy';
  return 'other';
}

function graphics(raw,byPid) {
  const grouped = new Map();
  // Each engine has its own time budget. Adding the percentages of unrelated
  // engines (or subtracting two GPU-wide peaks) misidentifies interference.
  for (const [pid,device,id,kind,value] of raw.engines || []) {
    if (!numeric(value)) continue;
    const owner = byPid.get(pid);
    const index = key(device)+'/'+id;
    if (!grouped.has(index)) grouped.set(index,{device:key(device),kind:engineKind(kind),sum:0,usage:new Map()});
    const engine = grouped.get(index);
    engine.sum += value;
    engine.usage.set(owner,(engine.usage.get(owner)||0)+value);
  }
  const adapters = (raw.devices || []).slice(0,32).sort((a,b)=>key(a.id).localeCompare(key(b.id),'en',{numeric:true}));
  return adapters.map((d,index) => {
    const measured = Array.isArray(raw.engines) && (!raw.measured || raw.measured.includes(d.id));
    const engines = [...grouped.values()].filter(e => e.device === key(d.id));
    const usage = numeric(d.usage) ? percent(d.usage) : measured ? percent(Math.max(0,...engines.map(e=>e.sum))) : null;
    const kinds = {};
    for (const kind of ['graphics','compute','encode','decode','copy','other']) {
      const selected = engines.filter(e=>e.kind === kind);
      const total = numeric(d[kind]) ? percent(d[kind]) : measured && (!raw.measured || selected.length)
        ? percent(Math.max(0,...selected.map(e=>e.sum))) : null;
      if (total != null) kinds[kind] = total;
    }
    function share(owner,external) {
      if (!measured) return null;
      // On Linux pmon and the whole-device query are distinct samples. A large
      // unattributed remainder cannot be counted as evidence of a quiet test.
      if (external && raw.measured && usage>Math.max(0,...engines.map(e=>e.sum))+15) return null;
      return percent(Math.max(0,...engines.map(e => {
        const own = e.usage.get(owner)||0;
        if (external) return e.sum-own;
        return own;
      })));
    }
    function allocated(owner) {
      if (!Array.isArray(raw.allocated) || raw.measured && !measured) return null;
      return round(raw.allocated.reduce((sum,[pid,id,n]) => key(id) === key(d.id) &&
        byPid.get(pid) === owner && numeric(n) ? sum+n : sum,0));
    }
    return {device:{index,name:typeof d.name === 'string' ? d.name.slice(0,100) : '',usage,
      totalMiB:d.totalMiB > 0 ? round(d.totalMiB) : null,usedMiB:round(d.usedMiB),...kinds},share,allocated};
  });
}

function summarize(raw,workers,at) {
  if (!raw || !Array.isArray(raw.rows) || raw.rows.length>10000 || !Array.isArray(raw.devices)) {
    throw new Error('机器采样格式不正确。');
  }
  const {processes,result} = owners(raw,workers,at);
  const gpus = graphics(raw,result);
  const groups = {};
  let knownCpu = 0;
  for (const worker of workers) {
    const rows = [...processes.values()].filter(row => result.get(row.pid) === worker.id);
    if (!rows.length) continue;
    const sum = field => rows.some(r=>numeric(r[field])) ? round(rows.reduce((n,r)=>n+(numeric(r[field]) ? r[field] : 0),0)) : null;
    const cpu = percent(sum('cpu'));
    knownCpu += cpu || 0;
    const devices = gpus.map(g=>({gpu:g.share(worker.id),externalGpu:g.share(worker.id,true),vramMiB:g.allocated(worker.id)}));
    groups[worker.id] = {cpu, memoryMiB:sum('memory'),ioMiB:sum('io'), processes:rows.length,
      members:rows.map(r=>[r.pid,r.start]),
      gpu:peak(devices.map(d=>d.gpu)),vramMiB:devices.some(d=>d.vramMiB != null) ?
        round(devices.reduce((sum,d)=>sum+(d.vramMiB||0),0)) : null, devices,
      externalCpu:numeric(cpu) && numeric(raw.cpu) ? percent(raw.cpu-cpu) : null,
      externalGpu:peak(devices.map(d=>d.externalGpu)), complete:!raw.truncated && rows.every(row=>numeric(row.cpu))};
  }
  return {at,cpu:percent(raw.cpu),totalMiB:round(raw.totalMiB), availableMiB:round(raw.availableMiB),
    memory:raw.totalMiB>0 && numeric(raw.availableMiB) ? percent(100*(1-raw.availableMiB/raw.totalMiB)) : null,
    disk:percent(raw.disk),readMiB:round(raw.readMiB),writeMiB:round(raw.writeMiB),
    gpu:peak(gpus.map(g=>g.device.usage)),gpus:gpus.map(g=>g.device),groups,
    otherCpu:numeric(raw.cpu) ? percent(raw.cpu-knownCpu) : null,otherGpu:peak(gpus.map(g=>g.share(undefined))),
    ports:Array.isArray(raw.ports) ? raw.ports.filter(n=>Number.isInteger(n)&&n>=1&&n<=65535) : null};
}

function point({at,cpu,memory,disk,gpu,gpus,readMiB,writeMiB}) {
  const vram = peak(gpus.map(g=>g.totalMiB && g.usedMiB!=null ? percent(g.usedMiB/g.totalMiB*100) : null));
  return {at,cpu,memory,disk,gpu,vram,readMiB,writeMiB};
}

function publicSample(latest,now) {
  if (!latest) return null;
  const {ports,groups,...sample} = latest;
  return {...sample,stale:now-latest.at>15000 || now<latest.at};
}

module.exports = {summarize,point,publicSample,peak,percent,round};
