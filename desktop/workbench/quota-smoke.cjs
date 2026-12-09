const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run({window,store,app,directory,services,js,errors}){
  if(process.argv.includes('--quota-live-only'))return live({window,store,app,directory,services,js,errors});
  store.saveRole({...store.state.roles[0],id:undefined,name:'Native Quota Route',engine:'antigravity',provider:'native',locationId:'local',executable:process.execPath,codexLoginSource:'isolated'});const processes=[],copied=[];
  const managed = {id:'quota-fixture',name:'Fixture VPS',type:'ssh',managed:true,os:'linux',control:'ssh'};
  store.state.locations.push(managed);
  const claude = store.saveRole({...store.state.roles[0],id:undefined,name:'Managed Claude Fixture',engine:'claude',provider:'native',locationId:managed.id,codexLoginSource:'isolated'});
  const shared = store.saveRole({...claude,id:undefined,name:'Shared Claude Fixture',proxyMode:'direct'});
  const disabled = store.saveRole({...claude,id:undefined,name:'Disabled Claude Fixture'});
  store.setRoleEnabled(disabled.id,false);
  services.backend.usage.claude = {state:'ready',windows:[
    {id:'model:fable',label:'Fable',usedPercent:3,resetsAt:Math.floor(Date.now()/1000)+3600},
  ],updatedAt:Date.now(),source:'claude-cli-control'};
  const chat=store.createChat({projectId:store.state.projects[0].id,roleIds:[claude.id,shared.id],name:'Role Usage Fixture'});
  const today=new Date(), yesterday=new Date(today);
  today.setHours(0,0,0,0);
  yesterday.setDate(yesterday.getDate()-1);yesterday.setHours(0,0,0,0);
  store.message(chat.id,{kind:'assistant',roleId:claude.id,roleName:claude.name,status:'complete',at:today.getTime(),
    text:'Measured role reply',cacheUsage:{inputTokens:1200,cachedInputTokens:500,outputTokens:300}});
  store.message(chat.id,{kind:'assistant',roleId:claude.id,roleName:claude.name,status:'complete',at:yesterday.getTime(),
    text:'Previous measured role reply',cacheUsage:{inputTokens:100,cachedInputTokens:100,outputTokens:20}});
  store.message(chat.id,{kind:'assistant',roleId:shared.id,roleName:shared.name,status:'complete',at:today.getTime(),
    text:'Measured cache miss',cacheUsage:{inputTokens:100,cachedInputTokens:0,outputTokens:10}});
  const previousRequest=new Date(yesterday);
  previousRequest.setHours(6);
  store.message(chat.id,{kind:'assistant',roleId:shared.id,roleName:shared.name,status:'complete',at:previousRequest.getTime(),
    text:'Second measured role reply',tokenUsage:{inputTokens:250,outputTokens:50}});
  store.message(chat.id,{kind:'assistant',roleId:shared.id,roleName:shared.name,status:'complete',at:yesterday.getTime(),text:'Reply with no metrics'});
  const until=async predicate=>{for(let i=0;i<60;i++){if(await predicate())return;await wait(100);}throw new Error('Timed out waiting for embedded usage fixture.');};
  const selectedTab=()=>js("document.querySelector('.usage-tabs [aria-selected=true]')?.id");
  const closeUsage=()=>js("new Promise(resolve=>{$('dialog').addEventListener('close',()=>resolve(true),{once:true});$('dialog-close').click()})");
  const openUsage=()=>js("$('usage-center-open').click()");
  await js("(async()=>{state=await api.snapshot();localStorage.removeItem('ai-team.usage-tab');$('usage-center-open').click();})()");
  assert.deepEqual(await js("Array.from(document.querySelectorAll('.usage-tabs [role=tab]'), tab=>tab.id)"),['usage-tab-quota','usage-tab-stats']);
  assert.equal(await selectedTab(),'usage-tab-quota');
  await js("$('usage-tab-quota').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))");
  assert.equal(await selectedTab(),'usage-tab-stats');
  assert.equal(await js('document.activeElement.id'),'usage-tab-stats');
  await closeUsage();await openUsage();
  assert.equal(await selectedTab(),'usage-tab-stats');
  await closeUsage();
  await new Promise(resolve=>{window.webContents.once('did-finish-load',resolve);window.webContents.reload();});
  await until(()=>js('Boolean(state?.settings)'));
  await openUsage();
  assert.equal(await selectedTab(),'usage-tab-stats');
  const hasTotal=value=>js(`document.querySelector('.role-usage-total')?.textContent.includes(${JSON.stringify(value)})`);
  await until(()=>hasTotal('2,030'));
  assert.equal(await hasTotal('42.9%（部分）'),true);
  const roleRows = "$('usage-panel-stats').querySelector('table')?.tBodies[0]";
  assert.deepEqual(await js(`Array.from(${roleRows}.rows,row=>Array.from(row.cells,cell=>cell.textContent)).slice(0,2)`),[
    [claude.name,'1,300','320','1,620','46.2%','2 / 2'],
    [shared.name,'350','60','410','0%（部分）','2 / 3'],
  ]);
  assert.equal(await js("$('usage-panel-stats').querySelectorAll('table').length"),1);
  const dateKey=date=>[date.getFullYear(),date.getMonth()+1,date.getDate()].map(value=>String(value).padStart(2,'0')).join('-');
  const toggle=key=>js(`[...document.querySelectorAll('.role-usage-row-toggle')].find(button=>button.dataset.usageKey===${JSON.stringify(key)}).click()`);
  const details=()=>js("Array.from(document.querySelectorAll('.role-usage-detail'),row=>Array.from(row.cells,cell=>cell.textContent))");
  await toggle(claude.id);
  assert.deepEqual(await details(),[
    [dateKey(today),'1,200','300','1,500','41.7%','1 / 1'],
    [dateKey(yesterday),'100','20','120','100%','1 / 1'],
  ]);
  await toggle(claude.id);
  assert.deepEqual(await details(),[]);
  const changeRange=value=>js(`(()=>{const range=document.querySelector('.role-usage-range');range.value=${JSON.stringify(value)};range.dispatchEvent(new Event('change'));})()`);
  await changeRange('today');
  await until(()=>hasTotal('1,610'));
  await changeRange('week');
  await until(()=>hasTotal('2,030'));
  await js("document.querySelector('[data-usage-view=date]').click()");
  await toggle(dateKey(today));
  assert.deepEqual((await details()).slice(0,2).map(row=>row[0]),['1. '+claude.name,'2. '+shared.name]);
  await js(`(()=>{const profile=document.querySelector('.role-usage-role');profile.value=${JSON.stringify(shared.id)};profile.dispatchEvent(new Event('change'));})()`);
  await until(()=>hasTotal('410'));
  assert.deepEqual((await details()).map(row=>row[0]),['1. '+shared.name]);
  await changeRange('custom');
  await js(`(()=>{const from=document.querySelector('.role-usage-from'),to=document.querySelector('.role-usage-to');
    from.value=to.value=${JSON.stringify(dateKey(yesterday)+'T06:00')};
    to.dispatchEvent(new Event('change'));
  })()`);
  await until(()=>hasTotal('300'));
  await toggle(dateKey(yesterday));
  assert.deepEqual(await details(),[['1. '+shared.name,'250','50','300','—','1 / 1']]);
  await js("$('usage-tab-quota').click()");
  assert.equal(await js("Boolean($('account-usage'))"), false);
  assert.equal(await js("document.querySelector('.usage-filter').value"), 'all');
  assert.equal(await js("document.querySelector('.usage-search').value"), '');
  const claudeCard = "[...document.querySelectorAll('.usage-card')].find(card => card.textContent.includes('Managed Claude Fixture'))";
  assert.equal(await js(`(${claudeCard}).querySelector('progress').value`), 3);
  assert.equal(await js(`(${claudeCard}).querySelector('.usage-role-names').textContent`), 'Managed Claude Fixture、Shared Claude Fixture');
  assert.equal(await js("$('usage-panel-quota').textContent.includes('Disabled Claude Fixture')"), false);
  await closeUsage();await openUsage();
  assert.equal(await selectedTab(),'usage-tab-quota');
  await js("$('usage-tab-stats').click()");await closeUsage();
  const windows=require('electron').BrowserWindow.getAllWindows().length;
  services.network.environmentFor=async()=>({});
  const sample={status:'SUCCESS',response:'',command:{data:{description:'Shared limits.',groups:[
    {name:'Gemini Models',description:'',buckets:[{id:'g-w',name:'Weekly Limit Remaining',window:'weekly',remaining_fraction:0.0093,reset_time:'2099-12-13T05:19:27Z'},{id:'g-5',name:'Five Hour Limit Remaining',window:'5h',remaining_fraction:0.94,reset_time:'2099-12-09T16:57:45Z'}]},
    {name:'Claude and GPT models',description:'',buckets:[{id:'c-w',name:'Weekly Limit Remaining',window:'weekly',remaining_fraction:0.99,reset_time:'2099-12-16T09:03:26Z'},{id:'c-5',name:'Five Hour Limit Remaining',window:'5h',remaining_fraction:1}]}]}}};
  services.quotaConsole.exec=(command,args,options,done)=>{processes.push({command,args,options});setImmediate(()=>done(null,JSON.stringify(sample),''));return {kill(){}};};
  await js('(async()=>{state=await api.snapshot();openUsage("Native Quota Route");})()');
  assert.equal(await selectedTab(),'usage-tab-quota');
  assert((await js('document.querySelector("#usage-center").textContent')).includes('应用内查看额度'));
  await js('document.querySelector(".usage-card-actions button").click()');
  await until(()=>js('document.querySelectorAll(".quota-bucket").length===4'));
  assert.equal(require('electron').BrowserWindow.getAllWindows().length,windows);assert.equal(processes.length,1);assert.deepEqual(processes[0].args.slice(-2),['usage','--json']);
  const text=await js('document.querySelector(".native-quota-host").textContent');
  for(const expected of ['Gemini 模型','Claude 与 GPT 模型','每周额度','5 小时额度','剩余 0.9%','剩余 100%','暂无重置时间'])assert(text.includes(expected),expected);
  assert.equal(await js('document.querySelector(".quota-bucket").dataset.level'),'low');
  assert.equal(await js('document.querySelectorAll(".quota-bar[role=progressbar]").length'),4);
  assert.equal(await js('document.querySelector(".native-quota-terminal")'),null);
  fs.writeFileSync(path.join(directory,'native-quota-report.png'),(await window.webContents.capturePage()).toPNG());
  await js('document.querySelector(".quota-refresh").click()');await until(()=>processes.length===2);
  await js('document.querySelector(".quota-back").click()');assert.equal(await js('document.querySelector(".usage-overview").hidden'),false);
  await js('document.querySelector("#dialog-close").click()');
  assert.equal(require('electron').BrowserWindow.getAllWindows().length,windows);assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(directory,'native-quota-route-checks.json'),JSON.stringify({passed:true,checks:['usage --json query','structured quota cards','refresh reruns query','back returns to quota list','no terminal session','no model call'],consoleErrors:errors},null,2));app.exit(0);
}
async function live({window,store,app,directory,services,js,errors}){
  const workspace=path.resolve(__dirname,'../../.runtime/workbench');
  const database=path.join(workspace,'workspace.sqlite');
  let saved;
  if(fs.existsSync(database)){
    const db=new (require('node:sqlite').DatabaseSync)(database,{readOnly:true});
    try{
      const records=db.prepare('SELECT data FROM entities WHERE kind = ? ORDER BY position');
      saved=Object.fromEntries(['roles','locations'].map(kind=>[kind,records.all(kind).map(row=>JSON.parse(row.data))]));
    }finally{db.close();}
  }else saved=JSON.parse(fs.readFileSync(path.join(workspace,'workspace.json'),'utf8'));
  const original=saved.roles.find(r=>r.engine==='antigravity'&&r.provider==='native'&&r.locationId==='local');assert(original);
  const local=store.state.locations.find(l=>l.id==='local');local.proxy=saved.locations.find(l=>l.id==='local').proxy;
  const role=store.saveRole({...original,id:undefined,name:'Native Quota Live Check'});
  await js('(async()=>{state=await api.snapshot();openUsage("Native Quota Live Check");document.querySelector(".usage-card-actions button").click();})()');
  let result;
  for(let i=0;i<60;i++){
    await wait(500);result=await js('(()=>({buckets:document.querySelectorAll(".quota-bucket").length,status:document.querySelector(".quota-status")?.textContent,dialogOpen:document.querySelector("#dialog").open}))()');
    if(result.buckets||/失败|不支持|超时/.test(result.status||''))break;
  }
  fs.writeFileSync(path.join(directory,'native-quota-live.png'),(await window.webContents.capturePage()).toPNG());
  await js('document.querySelector("#dialog-close").click()');await wait(100);
  fs.writeFileSync(path.join(directory,'native-quota-live-checks.json'),JSON.stringify({result,cleaned:services.quotaConsole.sessions.size===0,errors},null,2));
  assert(result.buckets>0,JSON.stringify({result,errors}));assert.deepEqual(errors,[]);app.exit(0);
}
module.exports={run};
