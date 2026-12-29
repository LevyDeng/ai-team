const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Worker} = require('node:worker_threads');
const {once} = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {ResourceLedger} = require('../workbench/resource-ledger.cjs');
const {summarize} = require('../workbench/resource-metrics.cjs');
const {receiver} = require('../workbench/resource-remote.cjs');

function raw(at,options={}) {
  const {other=0,own=0,cpu=8,ports=[],rows,engines,devices}=options;
  return {now:at,cpu,disk:5,readMiB:2,writeMiB:1,totalMiB:32000,availableMiB:16000,ports,
    rows:rows || [[10,1,100000,2,10,0],[11,10,101000,5,30,1],[12,11,101000,1,20,0],[20,1,100000,0,21,0]],
    devices:devices || [{id:'card',name:'Graphics',totalMiB:8000,usedMiB:3000}],
    allocated:[[12,'card',2800],[20,'card',200]],
    engines:engines===undefined ? [[12,'card',0,'3D',own],[20,'card',0,'3D',other]] : engines};
}

function fixture(t) {
  let now=102000;
  const ledger=new ResourceLedger(':memory:',{clock:()=>now});
  t.after(()=>ledger.close());
  ledger.elect('local','machine');
  function add(pid) {
    const id=ledger.register({chatId:'chat'+pid,roleId:'role'+pid,projectId:'project'+pid,endpoint:'local'});
    if (pid) ledger.track(id,pid,100000);
    return id;
  }
  const a=add(10), b=add(20), c=add(30), d=add(40);
  const tick=(ms=2000,options={})=>{now+=ms;ledger.sample('machine',raw(now,options));};
  tick(0);
  return {ledger,add,a,b,c,d,tick,advance(ms){now+=ms;},request:(id,spec)=>ledger.request(id,'machine',spec),
    status:id=>ledger.read().claims.find(item=>item.worker===id)?.status};
}

test('exclusive benchmark blocks overlapping tasks without blocking unrelated editors, ports and desktops',t=>{
  const {a,b,c,d,add,request,status,ledger}=fixture(t);
  const render=request(a,{type:'render'});
  const benchmark=request(b,{type:'benchmark'});
  const late=request(c,{type:'build'});
  assert.equal(benchmark.status,'waiting');
  assert.equal(late.status,'waiting');
  assert.equal(request(d,{type:'editor',editor:'Unity',instance:'project A'}).status,'active');
  assert.equal(request(add(50),{type:'editor',editor:'UNITY',instance:'Project B'}).status,'active');
  assert.equal(request(add(60),{type:'editor',editor:'unity'}).status,'waiting');
  assert.equal(request(add(70),{type:'desktop'}).status,'active');
  assert.equal(request(add(80),{type:'custom',resources:['keyboard']}).status,'waiting');
  assert.equal(request(add(90),{type:'custom',resources:['mouse','screen']}).status,'waiting');
  assert.equal(request(add(100),{type:'port',port:8000}).status,'active');
  assert.equal(request(add(110),{type:'port',port:8000}).status,'waiting');
  assert.equal(request(add(120),{type:'port',port:8001}).status,'active');
  assert.throws(()=>ledger.change(b,render.id,'release'),/不属于/);
  assert.throws(()=>ledger.control('machine',benchmark.id,'start'),/独占/);
  assert.throws(()=>ledger.change(a,render.id,'renew',{durationSeconds:300}),/等待/);
  ledger.change(a,render.id,'release');
  assert.equal(status(b),'active');
  assert.equal(status(c),'waiting');
  ledger.change(b,benchmark.id,'release');
  assert.equal(status(c),'active');
});

test('system pressure, memory budgets, listener conflicts, cancellation and explicit user override',t=>{
  const {a,b,c,d,add,request,status,ledger,tick}=fixture(t);
  tick(1000,{ports:[8111],cpu:92,other:97});
  const queued=request(a,{type:'benchmark'});
  assert.match(queued.reasons.join(' '),/CPU.*GPU/);
  const blocked=request(b,{type:'port',port:8111});
  assert.equal(blocked.status,'waiting');
  assert.throws(()=>ledger.control('machine',blocked.id,'start'),/端口/);
  ledger.control('machine',queued.id,'start');
  assert.equal(status(a),'active');
  ledger.change(a,queued.id,'release');
  tick();
  assert.equal(status(b),'active');
  const big=request(a,{type:'inference',vramMiB:6500});
  assert.equal(big.status,'waiting');
  ledger.control('machine',big.id,'cancel');
  assert.equal(ledger.past(big.id).status,'cancelled');
  const first=request(c,{type:'render',vramMiB:4500});
  const second=request(d,{type:'inference',vramMiB:4500});
  assert.equal(first.status,'active');
  assert.equal(second.status,'waiting');
  assert.equal(request(add(55),{type:'build',memoryMiB:19000}).status,'waiting');
  ledger.detach(c);
  assert.equal(status(d),'active');
});

test('queue priority, lease renewal, expiry and crash recovery are bounded and isolated',t=>{
  const {a,b,c,d,request,status,ledger,advance}=fixture(t);
  const first=request(a,{type:'desktop',durationSeconds:10});
  assert.equal(ledger.change(a,first.id,'renew',{durationSeconds:12}).expires,114000);
  request(b,{type:'desktop'});
  const promoted=request(c,{type:'desktop',durationSeconds:10});
  ledger.control('machine',promoted.id,'priority');
  advance(12100);
  ledger.heartbeat();
  assert.equal(status(c),'active');
  assert.equal(ledger.past(first.id).status,'expired');
  assert.equal(status(b),'waiting');
  request(d,{type:'desktop'});
  advance(10100);
  ledger.heartbeat();
  assert.equal(status(b),'active');
  advance(26000);
  ledger.heartbeat();
  assert.equal(ledger.read().claims.length,0);
  assert.equal(ledger.read().workers.length,0);
  assert.throws(()=>request(a,{type:'desktop'}),/已经结束/);
});

test('two jobs cannot promise the same free memory before either starts using it',t=>{
  const {a,b,c,d,request,ledger,status}=fixture(t);
  const first=request(a,{type:'render',vramMiB:3100});
  assert.equal(request(b,{type:'render',vramMiB:2500}).status,'waiting');
  ledger.change(a,first.id,'release');
  assert.equal(status(b),'active');
  const build=request(c,{type:'build',memoryMiB:9500});
  assert.equal(request(d,{type:'build',memoryMiB:9000}).status,'waiting');
  assert.throws(()=>ledger.change(c,build.id,'renew',{durationSeconds:500}),/等待/);
  ledger.change(c,build.id,'release');
  assert.equal(status(d),'active');
});

test('a released port is rechecked before waking its waiter, even if the previous service outlives its claim',t=>{
  const {a,b,request,ledger,tick,status}=fixture(t);
  const first=request(a,{type:'port',port:8091});
  const next=request(b,{type:'port',port:8091});
  ledger.change(a,first.id,'release');
  assert.equal(status(b),'waiting');
  assert.throws(()=>ledger.control('machine',next.id,'start'),/端口/);
  tick(1000,{ports:[8091]});
  assert.equal(status(b),'waiting');
  tick();
  assert.equal(status(b),'active');
});

test('independent hosts, aliases, opt-in shared hardware and pinned active groups',t=>{
  const {a,b,c,ledger,request}=fixture(t);
  ledger.elect('alias','machine');
  ledger.elect('container','linux');
  const first=request(a,{type:'desktop'});
  assert.equal(ledger.request(b,'linux',{type:'desktop'}).status,'active');
  assert.equal(ledger.request(c,ledger.read().endpoints.alias.host,{type:'desktop'}).status,'waiting');
  assert.throws(()=>ledger.link('linux','machine'),/预约/);
  ledger.detach(c);
  ledger.change(a,first.id,'release');
  ledger.detach(b);
  ledger.link('linux','machine');
  request(a,{type:'desktop'});
  const other=ledger.register({endpoint:'container'});
  assert.equal(ledger.request(other,'linux',{type:'desktop'}).status,'waiting');
  assert.throws(()=>ledger.link('linux',false),/预约/);
});

test('process trees include grandchildren, split GPU engines and reject recycled PID ancestry',()=>{
  const now=110000;
  const workers=[{id:'a',pid:10,birth:100000},{id:'b',pid:20,birth:100000}];
  const sample=summarize(raw(now,{cpu:50,engines:[[11,'card',2,'3D',91],[20,'card',2,'3D',5],
    [20,'card',3,'VideoEncode',43],[333,'card',3,'VideoEncode',10]]}),workers,now);
  assert.equal(sample.gpu,96);
  assert.equal(sample.gpus[0].encode,53);
  assert.equal(sample.groups.a.processes,3);
  assert.equal(sample.groups.a.memoryMiB,60);
  assert.equal(sample.groups.a.cpu,8);
  assert.equal(sample.groups.a.externalCpu,42);
  assert.equal(sample.groups.a.vramMiB,2800);
  assert.equal(sample.groups.a.externalGpu,53);
  assert.equal(sample.otherGpu,10);
  const later=raw(now);
  later.rows[0][2]=105000;
  assert.equal(summarize(later,workers,now).groups.a,undefined);
  workers[0].birth=105000;
  assert.equal(summarize(later,workers,now).groups.a.processes,1);
});

test('a VM respects host pressure and cannot bypass a shared GPU by assigning it a different index',t=>{
  const {ledger,a,b,request,tick,advance,status}=fixture(t);
  ledger.elect('virtual','guest');
  ledger.sample('guest',raw(ledger.clock(),{devices:[{id:'a'},{id:'card'}]}));
  ledger.link('guest','machine');
  tick(2000,{other:91});
  const high=ledger.request(a,'guest',{type:'render',gpu:1,mode:'exclusive'});
  assert.equal(high.status,'waiting');
  assert.match(high.reasons.join(' '),/共享机器.*GPU/);
  tick();
  assert.equal(status(a),'active');
  assert.equal(request(b,{type:'render',gpu:0}).status,'waiting');
  ledger.change(a,high.id,'release');
  assert.equal(status(b),'active');
  advance(600);
  ledger.sample('guest',raw(ledger.clock(),{ports:[8990]}));
  assert.equal(request(a,{type:'port',port:8990}).status,'waiting');
});

test('benchmark separates a saturated test workload, another session, mild noise, and missing data',t=>{
  const {a,b,ledger,request,tick}=fixture(t);
  const run=(options,grade)=>{
    tick();
    const item=request(a,{type:'benchmark'});
    assert.equal(item.status,'active');
    for (let i=0;i<4;i++) tick(2000,options);
    const released=ledger.change(a,item.id,'release',{metrics:{fps:101}});
    assert.equal(released.report.grade,grade,JSON.stringify(released.report));
    assert.equal(released.report.metrics.fps,101);
    assert.equal(ledger.past(item.id).report.grade,grade);
    ledger.heartbeat();
    return released.report;
  };
  assert.equal(run({own:99},'stable').peaks.otherGpu,0);
  assert.equal(run({own:45,other:47},'contention').sources[0].chatId,'chat20');
  run({own:66,other:13},'caution');
  run({own:0,other:0},'unknown');
  run({engines:null},'unknown');
  ledger.detach(b);
  assert.equal(run({own:0,other:99},'unknown').peaks.otherGpu,99);
  assert.ok(ledger.history('machine').length>=25);
});

test('warm-up is excluded, observation gaps and short or forced runs never claim stability',t=>{
  const {a,ledger,request,tick}=fixture(t);
  const item=request(a,{type:'benchmark'});
  tick(2000,{own:12,other:74});
  ledger.change(a,item.id,'measure');
  assert.throws(()=>ledger.change(a,item.id,'measure'),/已经开始/);
  for(let i=0;i<3;i++)tick(2000,{own:98});
  const clean=ledger.change(a,item.id,'release').report;
  assert.equal(clean.grade,'stable');
  assert.equal(clean.peaks.otherGpu,0);
  tick(2000,{other:80});
  const next=request(a,{type:'benchmark'});
  ledger.control('machine',next.id,'start');
  for(let i=0;i<3;i++)tick(2000,{own:99});
  assert.equal(ledger.change(a,next.id,'release').report.grade,'unknown');
  tick();
  ledger.heartbeat();
  const third=request(a,{type:'benchmark'});
  tick(9500,{own:99});
  tick(2000,{own:99});
  tick(2000,{own:99});
  assert.equal(ledger.change(a,third.id,'release').report.grade,'unknown');
});

test('an already busy game does not block itself; a pinned game excludes a sibling render but cannot claim a foreign PID',t=>{
  const {a,ledger,request,tick}=fixture(t);
  tick(2000,{own:98});
  const test=request(a,{type:'benchmark'});
  assert.equal(test.status,'active');
  assert.throws(()=>ledger.change(a,test.id,'measure',{targetPid:20}),/进程树/);
  ledger.change(a,test.id,'measure',{targetPid:12});
  for (let i=0;i<4;i++) tick(2000,{engines:[[12,'card',0,'3D',47],[11,'card',1,'Compute',82]]});
  const result=ledger.change(a,test.id,'release').report;
  assert.equal(result.grade,'contention');
  assert.equal(result.scope,'process');
  assert.equal(result.peaks.ownGpu,47);
  assert.equal(result.peaks.otherGpu,82);
  assert.equal(ledger.read().samples.machine.groups[a].processes,3);
});

test('an unsupported or incomplete process GPU reading is not converted to a clean sample',()=>{
  const workers=[{id:'a',pid:10,birth:100000}];
  const incomplete=raw(110000,{devices:[{id:'card',usage:80}],engines:[[12,'card','sm','compute',10]]});
  incomplete.measured=['card'];
  const first=summarize(incomplete,workers,110000);
  assert.equal(first.gpu,80);
  assert.equal(first.groups.a.externalGpu,null);
  incomplete.measured=[];
  const second=summarize(incomplete,workers,110000);
  assert.equal(second.groups.a.gpu,null);
  assert.equal(second.gpus[0].graphics,undefined);
});

test('expiry is checked when reading as well as during writes',t=>{
  const {a,b,request,advance,ledger,status}=fixture(t);
  const first=request(a,{type:'desktop',durationSeconds:10});
  request(b,{type:'desktop'});
  advance(10001);
  assert.equal(status(b),'active');
  assert.equal(ledger.past(first.id).status,'expired');
});

test('the SSH runner record is nonce-bound and does not eat stderr or trust a forged later record',()=>{
  const calls=[], data=[];
  const monitor=receiver({process:(...args)=>calls.push(args)},b=>data.push(b));
  const prefix='relay-resource '+monitor.token+' 1001 12345\n';
  const bytes=Buffer.from('Warning\n'+prefix+'café\n'+prefix);
  for (const b of bytes) monitor.write(Buffer.from([b]));
  monitor.flush();
  assert.deepEqual(calls,[[1001,12345]]);
  assert.equal(Buffer.concat(data).toString(),'Warning\ncafé\n'+prefix);
});

test('two independent SQLite clients arbitrate a simultaneous request and survive a UI restart',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'relay-resources-'));
  const file=path.join(base,'resources.sqlite');
  const ui=new ResourceLedger(file);
  const go=new SharedArrayBuffer(4);
  const job=String.raw`const {parentPort,workerData}=require('node:worker_threads');
    const {ResourceLedger}=require(workerData.lib);
    const ledger=new ResourceLedger(workerData.file);
    const id=ledger.register({endpoint:'local'});
    parentPort.postMessage('ready');
    Atomics.wait(new Int32Array(workerData.go),0,0,5000);
    parentPort.postMessage(ledger.request(id,'local',{type:'desktop'}));
    parentPort.on('message',()=>{ledger.close();parentPort.close();});`;
  const agents=[1,2].map(()=>new Worker(job,{eval:true,workerData:{file,go,lib:require.resolve('../workbench/resource-ledger.cjs')}}));
  t.after(async()=>{
    await Promise.all(agents.map(w=>w.terminate()));
    ui.close();
    fs.rmSync(base,{recursive:true,force:true,maxRetries:4});
  });
  await Promise.all(agents.map(w=>once(w,'message')));
  const values=Promise.all(agents.map(w=>once(w,'message').then(([row])=>row)));
  Atomics.store(new Int32Array(go),0,1);
  Atomics.notify(new Int32Array(go),0);
  const requests=await values;
  assert.deepEqual(requests.map(r=>r.status).sort(),['active','waiting']);
  ui.close();
  const next=new ResourceLedger(file);
  try {
    assert.deepEqual(next.read().claims.map(r=>r.status),['active','waiting']);
    const winner=agents[requests.findIndex(c=>c.status==='active')];
    const exited=once(winner,'exit');
    winner.postMessage('exit');
    await exited;
    assert.deepEqual(next.read().claims.map(r=>r.status),['active']);
    assert.equal(next.read().claims[0].id,requests.find(c=>c.status==='waiting').id);
  } finally { next.close(); }
});
