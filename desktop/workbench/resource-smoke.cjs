const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout:wait} = require('node:timers/promises');
const {createResourceTools} = require('./resource-tools.cjs');
const waitingHint='资源充足时自动放行';
const queueHints=async page=>(await page('[...document.querySelectorAll(".rs-body .rs-hint")].map(e=>e.textContent)'))
  .filter(text=>text===waitingHint).length;

async function until(page,expression) {
  for (let i=0;i<200;i++) {
    if (await page(expression)) return;
    await wait(80);
  }
  throw new Error('Resource UI timeout: '+expression+'; '+await page('document.body.innerText.slice(-700)'));
}
const click=(page,selector)=>page('document.querySelector('+JSON.stringify(selector)+').click()');
const tab=(page,key)=>click(page,'.rs-tabs [data-key="'+key+'"]');
const layout=async page=>{
  const dimensions=await page('[".rs-center",".rs-body",".rs-header",".rs-stack",".rs-section"].flatMap(sel=>'+
    '[...document.querySelectorAll(sel)].map(e=>[sel,e.clientWidth,e.scrollWidth]))');
  for (const [name,width,scroll] of dimensions) assert.ok(width && scroll<=width+1,name+' '+width+' '+scroll);
  assert(await page('document.documentElement.scrollWidth<=innerWidth+1'));
};

async function phoneTest(bridge,mode,shot) {
  const {BrowserWindow}=require('electron');
  const connection=await bridge.start({port:Number(process.env.AI_TEAM_RESOURCE_SMOKE_PORT || 0),bindHost:'127.0.0.1',persist:false});
  const base='http://127.0.0.1:'+connection.port;
  const pair=await bridge.createPairing({mode:'lan',baseUrl:base});
  const win=new BrowserWindow({show:false,frame:false,width:390,height:844,useContentSize:true,
    webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false,partition:'resource-test'}});
  const page=expr=>win.webContents.executeJavaScript(expr);
  function viewport(width,height) {
    win.setContentSize(width,height);
    win.webContents.enableDeviceEmulation({screenPosition:'desktop',screenSize:{width,height},viewSize:{width,height},
      viewPosition:{x:0,y:0},deviceScaleFactor:1,scale:1});
  }
  try {
    await win.loadURL(base+'/workbench/?ui='+mode);
    viewport(390,844);
    await until(page,'!!document.querySelector("#mobile-pair-input")');
    await page('document.querySelector("#mobile-pair-input").value='+JSON.stringify(pair.pairing.token)+
      ';document.querySelector("#mobile-pair-form").requestSubmit()');
    await until(async expression=>{
      try { return await page(expression); } catch { return false; }
    },'!document.querySelector("#mobile-auth-screen:not([hidden])") && !!document.querySelector(".message") && !!document.querySelector(".rs-toggle .rs-now")');
    if (mode==='v2') {
      await click(page,'.app-menu-trigger');
      const btn='[...document.querySelectorAll(".app-menu-panel button")].find(b=>b.textContent.includes("资源中心"))';
      await until(page,'!!'+btn);
      await page(btn+'.click()');
    } else await click(page,'.rs-toggle');
    await until(page,'!!document.querySelector(".rs-metrics")');
    for (const [width,height] of [[390,844],[320,680],[568,320]]) {
      viewport(width,height);
      await until(page,'innerWidth==='+width);
      await tab(page,'overview');
      await wait(160);
      await layout(page);
      if (width===390) await shot('phone',win);
      for (const key of ['tasks','queue','reports','machines']) {
        await tab(page,key);
        await layout(page);
        if (key==='queue') assert.equal(await queueHints(page),1);
      }
      const close=await page('(()=>{const b=document.querySelector(".rs-close"),r=b.getBoundingClientRect();'+
        'return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})()');
      assert.equal(close,true);
    }
    await click(page,'.rs-close');
    await until(page,'!document.querySelector(".rs-center")');
  } catch (error) {await shot('phone-failure',win);throw error;}
  finally {win.destroy();await bridge.stop();}
}

async function verifyExecutor(store,project,role,center,holder) {
  const executor=require('./local-executor.cjs');
  const member=store.saveRole({...role,id:undefined,name:'Resource fixture',engine:'codebuddy',provider:'native',
    executable:path.join(__dirname,'../test/fixtures/acp-agent.cjs'),model:'fixture-model',permission:'read-only',
    allowLocationTools:false,codexLoginSource:'isolated'});
  const current=store.saveProject({...project,roleIds:[...project.roleIds,member.id]});
  const chat=store.createChat({name:'Background fixture',projectId:project.id,roleIds:[member.id]});
  const input=store.message(chat.id,{kind:'user',text:'DETACHED_RESOURCE RESOURCE_TOOLS_FIXTURE',status:'accepted'});
  const task={id:input.id,roleId:member.id,createdAt:Date.now()};
  chat.localTask=task;
  store.save();
  const claim=await holder.call('resource_request',{type:'desktop'});
  const controller=new AbortController();
  let progress;
  try {
    await executor.start(store.directory,task,{chatId:chat.id,project:current,role:member,state:store.state},require('electron').app);
    const done=executor.follow(store.directory,task,controller.signal,update=>{progress=update;});
    for (let i=0;i<150 && !progress?.finished;i++) {
      if ((await center.rpc()).waiting.some(c=>c.chatId===chat.id)) break;
      await wait(80);
    }
    const waited=(await center.rpc()).waiting.some(c=>c.chatId===chat.id);
    await holder.call('resource_release',{id:claim.id});
    const result=await done;
    assert.equal(result.result?.status,'complete',result.failure || result.messages.at(-1)?.note);
    assert.ok(waited,'The detached executor must see the foreground desktop reservation.');
    assert.equal(result.messages.at(-1).text,'active / true / 1 / released');
    assert.equal((await center.rpc()).active.length,0);
    assert.ok(!(await center.rpc()).tasks.some(task=>task.chatId===chat.id));
    console.log('Detached resource request waited for the foreground owner and returned automatically.');
  } finally {
    controller.abort();
    if (progress?.finished) executor.clear(store.directory,task.id);
    delete chat.localTask;
  }
}

async function verifyMeasuredWindow(center,task) {
  const {spawn}=require('node:child_process');
  const {once}=require('node:events');
  const child=spawn(process.execPath,['-e',
    'const timer=setInterval(()=>{const start=performance.now();while(performance.now()-start<22){}},200);'+
    'setTimeout(()=>process.exit(0),30000).unref();process.stdin.on("end",()=>clearInterval(timer)).resume()'],
    {env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,stdio:['pipe','ignore','ignore']});
  const done=once(child,'exit');
  try {
    task.session.process(child.pid);
    await wait(650);
    const lease=await task.call('resource_request',{type:'benchmark',focus:'cpu',reason:'CPU measurement fixture',waitSeconds:0});
    if (lease.status==='waiting') await center.rpc({action:'start',id:lease.id,confirm:true});
    await task.call('benchmark_start',{id:lease.id,targetPid:child.pid});
    for (let i=0;i<12;i++) {
      await wait(1000);
      const {report}=await task.call('benchmark_report',{id:lease.id});
      if (report.usable>=4) break;
    }
    const {report}=await task.call('resource_release',{id:lease.id});
    assert.ok(report.usable>=3 && report.peaks.ownCpu>0 && report.peaks.otherCpu!=null,JSON.stringify(report));
    assert.equal(report.scope,'process');
    console.log('Measured child and external CPU peaks:',report.peaks.ownCpu,report.peaks.otherCpu,'samples:',report.usable);
  } finally {
    child.stdin.end();
    await done;
  }
}

async function verifyMachineSharing(page,center,store) {
  const original=center.probe;
  const guest={id:'guest',host:'guest.invalid',port:22,type:'ssh',control:'ssh',os:'linux',name:'Guest'};
  store.state.locations.push(guest);
  center.probe=async(location,locations)=>location.id===guest.id ?
    {host:'guest-host',close(){},sample:async()=>({cpu:10,disk:4,now:Date.now(),rows:[],devices:[],totalMiB:8096,availableMiB:6010})} :
    original(location,locations);
  try {
    await tab(page,'machines');
    await until(page,'!!document.querySelector("[data-key=view-guest]")');
    await click(page,'[data-key=view-guest]');
    await until(page,'document.querySelector(".rs-header [data-key=refresh]").textContent==="连接并采样"');
    await click(page,'.rs-header [data-key=refresh]');
    await until(page,'!!document.querySelector(".rs-metrics")');
    await tab(page,'machines');
    await until(page,'!!document.querySelector("[data-key=link-local]")');
    await click(page,'[data-key=link-local]');
    await click(page,'.rs-confirm-action');
    await until(page,'!!document.querySelector("[data-key=unlink]")');
    assert.equal((await center.rpc({locationId:guest.id})).linked,true);
    await click(page,'[data-key=unlink]');
    await click(page,'.rs-confirm-action');
    await until(page,'!!document.querySelector("[data-key=link-local]")');
    assert.equal((await center.rpc({locationId:guest.id})).linked,false);
    await click(page,'[data-key=view-local]');
    await until(page,'document.querySelector(".rs-location").value==="local" && !!document.querySelector(".rs-metrics")');
  } finally {
    center.probe=original;
    store.state.locations=store.state.locations.filter(l=>l.id!==guest.id);
  }
}

async function run({window,mode,store,emit,agents,phoneBridge,evaluate:page}) {
  const output=path.resolve(__dirname,'../../.tmp/resource-center');
  fs.mkdirSync(output,{recursive:true});
  const shot=async (name,win=window)=>{
    await wait(240);
    await win.webContents.capturePage();
    await wait(130);
    fs.writeFileSync(path.join(output,mode+'-'+name+'.png'),(await win.webContents.capturePage()).toPNG());
  };
  const {chat,project,roles}=require('./fixtures.cjs').seed(store,output);
  const center=agents.resources;
  const peer=store.state.chats.find(c=>c!==chat && c.roleIds.includes(roles[0].id));
  peer.name='Scene render';
  store.state.settings.lastProjectId=project.id;
  store.state.settings.theme='light';
  store.save();
  emit();
  const make=(source,role)=>createResourceTools({store,center,chatId:source.id,projectId:project.id,role});
  const a=make(peer,roles[0]),b=make(chat,roles[1]),c=make(chat,roles[2]);
  const errors=[];
  window.webContents.on('console-message',event=>{if (event.level==='error') errors.push(event.message);});
  try {
    await until(page,'!!document.querySelector(".rs-toggle .rs-now")');
    await page('window.desk["theme-set"]("light")');
    const start=await a.call('resource_request',{type:'desktop',reason:'Draw scene preview'});
    const pending=await b.call('resource_request',{type:'custom',resources:['keyboard','screen'],reason:'Check game UI',waitSeconds:0});
    assert.equal(start.status,'active');
    assert.equal(pending.status,'waiting');
    const second=await c.call('resource_request',{type:'desktop',waitSeconds:0});
    assert.equal(second.status,'waiting');
    await until(page,'!document.querySelector("#resource-delay").hidden');
    assert.equal(await page('document.querySelector("#resource-delay").textContent'),waitingHint);
    assert.ok((await page('document.querySelector("#resource-delay").title')).includes(pending.reasons[0]));
    await shot('entry');
    await click(page,'#resource-delay');
    await until(page,'document.querySelectorAll(".rs-warning").length===2');
    assert.equal(await queueHints(page),1);
    await layout(page);
    await shot('queue');
    await phoneTest(phoneBridge,mode,shot);
    await c.call('resource_release',{id:second.id});
    await click(page,'[data-key$=priority]');
    await click(page,'.rs-confirm-action');
    await until(page,'document.querySelector(".rs-body").textContent.includes("恢复顺序")');
    await click(page,'[data-key$=start]');
    await click(page,'.rs-confirm-action');
    await until(page,'!document.querySelector(".rs-confirm") && document.querySelector(".rs-error").textContent.includes("独占")');
    await click(page,'[data-key$=cancel]');
    await click(page,'.rs-confirm-action');
    await until(page,'!document.querySelector(".rs-warning")');
    assert.equal(await queueHints(page),0);
    await a.call('resource_release',{id:start.id});
    const test=await b.call('resource_request',{type:'benchmark',reason:'Frame rate fixture',waitSeconds:0});
    if (test.status==='waiting') await center.rpc({action:'start',id:test.id,confirm:true});
    const complete=await b.call('resource_release',{id:test.id,metrics:{fps:59.8,low1Fps:47.2}});
    assert.equal(complete.report.grade,'unknown');
    await tab(page,'reports');
    await until(page,'document.querySelector(".rs-body").textContent.includes("59.8 FPS")');
    await layout(page);
    await shot('report');
    await tab(page,'tasks');
    await until(page,'document.querySelector(".rs-body").textContent.includes("Scene render")');
    await tab(page,'machines');
    await layout(page);
    await click(page,'.rs-close');
    await until(page,'!document.querySelector(".rs-center")');
    if (mode==='v2') {
      await click(page,'.tools-buttons button[title=任务输出]');
      await until(page,'!!document.querySelector(".tools-drawer")');
      assert.equal(await page('getComputedStyle(document.querySelector(".rs-toggle .rs-now")).display'),'none');
      await click(page,'.tools-buttons button[aria-expanded]');
      await until(page,'!document.querySelector(".tools-drawer")');
    }
    await click(page,'.rs-toggle');
    await until(page,'document.querySelector(".rs-tabs [data-key=overview]")?.getAttribute("aria-pressed")==="true"');
    await until(page,'!!document.querySelector(".rs-plot svg path")');
    await click(page,'[data-key="min-1"]');
    await click(page,'[data-key="series-cpu"]');
    assert.equal(await page('document.querySelector("[data-key=series-cpu]").getAttribute("aria-pressed")'),'false');
    await click(page,'[data-key="series-cpu"]');
    await layout(page);
    await shot('overview');
    await verifyMachineSharing(page,center,store);
    if (process.argv.includes('--measure-resources')) {
      await verifyMeasuredWindow(center,b);
      await tab(page,'reports');
      await until(page,'document.querySelector(".rs-body").textContent.includes("CPU measurement fixture") && !document.querySelector(".rs-body").textContent.includes("测量中")');
      await shot('measured');
      await tab(page,'overview');
      await shot('overview');
    }
    await page('window.desk["theme-set"]("dark")');
    await wait(400);
    await shot('dark');
    await click(page,'.rs-close');
    await verifyExecutor(store,project,roles[0],center,a);
    assert.deepEqual(errors,[]);
    console.log('Resource center smoke passed ('+mode+')');
  } catch (error) {
    console.error('Resource center renderer errors:',errors);
    await shot('failure');
    throw error;
  } finally {a.session.close();b.session.close();c.session.close();center.close();}
}
module.exports={run};
