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
  ],updatedAt:Date.now()-600_000,source:'claude-cli-control'};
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
  assert.equal(await js(`(${claudeCard}).querySelector('progress').value`), 97);
  assert.equal(await js(`(${claudeCard}).querySelector('.usage-status').textContent`), '\u4e0a\u6b21\u540c\u6b65\u7684\u6570\u636e');
  assert.match(await js(`(${claudeCard}).lastElementChild.textContent`), /^\u4e0a\u6b21\u540c\u6b65 · .+ · \u672c\u673a\u65f6\u95f4$/);
  assert.match(await js(`(${claudeCard}).querySelector('.account-usage-window small').textContent`), /\u91cd\u7f6e$/);
  assert.equal(await js(`(${claudeCard}).querySelector('.usage-role-names').textContent`), 'Managed Claude Fixture、Shared Claude Fixture');
  assert.equal(await js("$('usage-panel-quota').textContent.includes('Disabled Claude Fixture')"), false);
  await closeUsage();await openUsage();
  assert.equal(await selectedTab(),'usage-tab-quota');
  await js("$('usage-tab-stats').click()");await closeUsage();
  const windows=require('electron').BrowserWindow.getAllWindows().length;
  services.network.environmentFor=async()=>({});services.clipboard.writeText=text=>copied.push(text);
  await js('window.Terminal=class extends window.Terminal {constructor(...args){super(...args);window.__quotaFixtureTerminal=this;}};true;');
  services.quotaConsole.spawn=(command,args,options)=>{
    const process={command,args,options,writes:[],kills:0,onData(fn){this.data=fn;setTimeout(()=>{if(!this.kills)fn('\x1b[2J\x1b[HAntigravity CLI\r\n> Plan mode\r\n? for shortcuts');},50);},onExit(fn){this.exit=fn;},write(value){this.writes.push(value);if(value==='/usage')this.data('\x1b[2J\x1b[Husage    View model quota usage\r\nenter Select');else if(value==='\r')this.data('\x1b[2J\x1b[HModels & Quota\r\nGemini Pro       Remaining 75%\r\nGemini Flash     Remaining 90%\r\nFixture quota account');},resize(cols,rows){this.size=[cols,rows];},kill(){this.kills++;this.exit?.();}};processes.push(process);return process;
  };
  await js('(async()=>{state=await api.snapshot();openUsage("Native Quota Route");})()');
  assert.equal(await selectedTab(),'usage-tab-quota');
  services.accountUsage.agyUsage=async()=>require('./antigravity-usage.cjs').parseUsage(JSON.stringify({
    status:'SUCCESS',command:{data:{groups:[{name:'Quota Fixture',buckets:[
      {name:'Weekly Limit Remaining',window:'weekly'},
      {name:'Five Hour Limit Remaining',window:'5h',remaining_fraction:0,reset_time:new Date(Date.now()+3600000).toISOString()}
    ]}]}}
  }));
  await js('document.querySelector(".usage-card-actions button:not([data-native-quota])").click()');
  await until(()=>js('document.querySelector("#usage-center").textContent.includes("剩余 0%")'));
  assert(await js('document.querySelector("#usage-center").textContent.includes("未知")'));
  assert.equal(await js('document.querySelectorAll(".account-usage-window progress").length'),1);
  assert.equal(await js('document.querySelector(".account-usage-window progress").value'),0);
  assert.equal(processes.length,0);
  await js('document.querySelector("[data-native-quota]").click()');
  await until(()=>js('Boolean(document.querySelector(".native-quota-terminal .xterm-rows")?.textContent.includes("Remaining 75%"))'));
  assert.equal(require('electron').BrowserWindow.getAllWindows().length,windows);assert.equal(processes.length,1);assert.deepEqual(processes[0].writes,['/usage','\r']);assert.equal(services.quotaConsole.sessions.size,1);
  const rect=await js('(()=>{const r=document.querySelector(".native-quota-terminal").getBoundingClientRect();return {width:r.width,height:r.height};})()');assert(rect.width>650&&rect.height>220);
  await js('document.querySelector(".quota-copy").click()');assert((await js('document.querySelector(".quota-status").textContent')).includes('请先'));
  await js('window.__quotaFixtureTerminal.select(0,0,14);document.querySelector(".quota-copy").click()');await until(()=>copied.length>0);assert.equal(copied.at(-1),'Models & Quota');
  fs.writeFileSync(path.join(directory,'native-quota-embedded.png'),(await window.webContents.capturePage()).toPNG());
  const previousCols=processes[0].size?.[0];window.setContentSize(1050,760);await until(()=>processes[0].size?.[0]<previousCols);
  services.quotaConsole.sessions.values().next().value.lastStart=0;await js('document.querySelector(".quota-refresh").click()');await until(()=>processes.length===2);await until(()=>js('document.querySelector(".native-quota-terminal .xterm-rows").textContent.includes("Remaining 75%")'));assert.equal(processes[0].kills,1);
  await js('document.querySelector(".quota-back").click()');await until(()=>services.quotaConsole.sessions.size===0);assert.equal(processes[1].kills,1);assert.equal(await js('document.querySelector(".usage-overview").hidden'),false);
  await js('document.querySelector("[data-native-quota]").click()');await until(()=>processes.length===3);await js('document.querySelector("#dialog-close").click()');await until(()=>services.quotaConsole.sessions.size===0);assert.equal(processes[2].kills,1);
  await openUsage();
  assert.equal(await selectedTab(),'usage-tab-stats');
  await closeUsage();
  await js('openUsage("Native Quota Route")');await js('document.querySelector("[data-native-quota]").click()');await until(()=>processes.length===4);await js('openChat(chat())');await until(()=>services.quotaConsole.sessions.size===0);assert.equal(processes[3].kills,1);
  await js('window.Terminal=class {constructor(){throw new Error("Fixture terminal initialization failure");}};openUsage("Native Quota Route");document.querySelector("[data-native-quota]").click()');
  await until(()=>js('Boolean(document.querySelector(".native-quota-terminal")?.textContent.includes("加载失败"))'));
  await until(()=>services.quotaConsole.sessions.size===0);assert.equal(processes.length,4);
  assert.equal(await js('document.querySelector(".quota-back").hidden'),false);
  await js('document.querySelector("#dialog-close").click()');
  assert.equal(require('electron').BrowserWindow.getAllWindows().length,windows);assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(directory,'native-quota-route-checks.json'),JSON.stringify({passed:true,checks:['embedded native quota terminal','unchanged native window count','official usage menu only','refresh replaces owned query','back returns to quota list','close and dialog replacement clean up query','usable terminal dimensions','selected text copying','no model call'],consoleErrors:errors},null,2));app.exit(0);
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
  const originalOpen=services.quotaConsole.open.bind(services.quotaConsole);
  services.quotaConsole.open=async(...args)=>{const value=await originalOpen(...args);services.quotaConsole.sessions.get(value.id).cwd=path.resolve(__dirname,'../../.runtime/workbench/quota-console-cwd');return value;};
  await js('(async()=>{state=await api.snapshot();openUsage("Native Quota Live Check");document.querySelector("[data-native-quota]").click();})()');
  let result;
  for(let i=0;i<180;i++){
    await wait(500);result=await js('(()=>{const h=document.querySelector(".native-quota-terminal"),s=h?.innerText||"";return {hasQuota:/Models & Quota/.test(s)&&!/Loading quota summary/i.test(s)&&/remaining|reset|quota.*%|available|credits/i.test(s),hasOnboarding:/Terms of Service|Choose your color scheme|Do you trust/.test(s),hasLogin:/sign in|log in|Login required|not authenticated/i.test(s),terminalTextLength:s.length,status:document.querySelector(".quota-status")?.textContent,dialogOpen:document.querySelector("#dialog").open};})()');
    if(result.hasQuota||result.hasOnboarding||result.hasLogin)break;
  }
  fs.writeFileSync(path.join(directory,'native-quota-live.png'),(await window.webContents.capturePage()).toPNG());
  const states=[...services.quotaConsole.sessions.values()].map(item=>({stage:item.stage,active:Boolean(item.pty)}));
  await js('document.querySelector("#dialog-close").click()');await wait(100);
  fs.writeFileSync(path.join(directory,'native-quota-live-checks.json'),JSON.stringify({result,states,cleaned:services.quotaConsole.sessions.size===0,errors},null,2));
  assert(result.hasQuota,JSON.stringify({result,states,errors}));assert.deepEqual(errors,[]);app.exit(0);
}
module.exports={run};
