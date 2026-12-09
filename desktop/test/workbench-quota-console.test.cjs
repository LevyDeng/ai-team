const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {QuotaConsole,quotaArgs,parseUsage}=require('../workbench/quota-console.cjs');
const sample={conversation_id:'',status:'SUCCESS',response:'Gemini Models\tWeekly Limit Remaining\t1%\t2026-12-13T05:19:27Z\n',command:{name:'usage',data:{description:'Shared limits.',groups:[
  {name:'Gemini Models',description:'Models within this group: Gemini 4 Neon',buckets:[
    {id:'gemini-weekly',name:'Weekly Limit Remaining',window:'weekly',remaining_fraction:0.009279516525566578,reset_time:'2026-12-13T05:19:27Z'},
    {id:'gemini-5h',name:'Five Hour Limit Remaining',window:'5h',remaining_fraction:0.9436253309249878,reset_time:'2026-12-09T16:57:45Z'}]},
  {name:'Claude and GPT models',description:'',buckets:[
    {id:'3p-weekly',name:'Weekly Limit Remaining',window:'weekly',remaining_fraction:0.9921509623527527,reset_time:'2026-12-16T09:03:26Z'},
    {id:'3p-5h',name:'Five Hour Limit Remaining',window:'5h',remaining_fraction:1}]}]}}};
function fixture(t,run){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'relay-quota-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const executable=path.join(directory,'agy.exe');fs.writeFileSync(executable,'fixture');
  const role={id:'fixture',name:'Fixture AGY',engine:'antigravity',provider:'native',locationId:'local',executable},calls=[];
  const viewer=new QuotaConsole({store:{directory,get:kind=>kind==='roles'?role:{type:'local'}},agents:{environment:()=>({FIXTURE:'native-account'})},network:{environmentFor:async(_r,env)=>env},
    run:(command,args,options,done)=>{calls.push({command,args,options});const child={killed:0,kill(){this.killed++;}};setImmediate(()=>run(done,child));return child;}});
  return {viewer,calls};
}
test('quota query runs agy usage --json and parses structured groups',async t=>{
  const {viewer,calls}=fixture(t,done=>done(null,JSON.stringify(sample),''));
  const report=await viewer.query('fixture');
  assert.deepEqual(quotaArgs(),['usage','--json']);assert.deepEqual(calls[0].args.slice(-2),['usage','--json']);assert.equal(calls[0].options.env.FIXTURE,'native-account');assert(calls[0].options.timeout>0);
  assert.equal(report.groups.length,2);assert.equal(report.groups[0].name,'Gemini Models');assert.equal(report.groups[0].buckets[0].window,'weekly');
  assert.equal(report.groups[0].buckets[0].resetTime,'2026-12-13T05:19:27.000Z');assert.equal(report.groups[1].buckets[1].remaining,1);assert.equal(report.groups[1].buckets[1].resetTime,'');
  assert.equal(report.description,'Shared limits.');assert.equal(viewer.sessions.size,0);
  const opened=await viewer.open('fixture');assert.equal(opened.kind,'quota');assert.equal(opened.report,undefined);assert.equal(opened.title,'Fixture AGY');assert.equal(calls.length,1);
});
test('quota parser falls back to the tab separated response and rejects unusable output',()=>{
  const fallback=parseUsage(JSON.stringify({status:'SUCCESS',response:'Gemini Models\tWeekly Limit Remaining\t1%\t2026-12-13T05:19:27Z\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n'}));
  assert.equal(fallback.groups.length,2);assert.equal(fallback.groups[0].buckets[0].remaining,0.01);assert.equal(fallback.groups[1].buckets[0].window,'5h');
  assert.equal(parseUsage('warning\n'+JSON.stringify(sample)).groups.length,2);
  assert.throws(()=>parseUsage('not json'),/JSON/);
  assert.throws(()=>parseUsage(JSON.stringify({status:'ERROR',response:'not logged in'})),/额度查询失败/);
  assert.throws(()=>parseUsage(JSON.stringify({status:'SUCCESS',response:'',command:{data:{groups:[]}}})),/为空/);
  assert.equal(parseUsage(JSON.stringify({status:'SUCCESS',command:{data:{groups:[{name:'G',buckets:[{id:'a',name:'W',remaining_fraction:5},{id:'b',name:'X',remaining_fraction:'bad'}]}]}}})).groups[0].buckets.length,1);
});
test('quota query reports timeouts, missing flag support and missing executables in Chinese',async t=>{
  for(const [error,stderr,pattern] of [[Object.assign(new Error('x'),{killed:true,signal:'SIGTERM'}),'',/超时/],[new Error('failed'),'unknown flag: --json',/不支持 usage --json/],[new Error('boom'),'',/额度查询失败/]]){
    const {viewer}=fixture(t,done=>done(error,'',stderr));await assert.rejects(viewer.query('fixture'),pattern);assert.equal(viewer.sessions.size,0);
  }
});
test('quota console refuses API roles, other agents and remote locations',async()=>{
  for(const [engine,provider,type] of [['codex','native','local'],['antigravity','gemini','local'],['antigravity','native','ssh']]){const viewer=new QuotaConsole({store:{get:kind=>kind==='roles'?{engine,provider,locationId:'fixture'}:{type}},agents:{},network:{}});await assert.rejects(viewer.query('fixture'),/本地 Antigravity/);}
});
test('closing the console kills running queries',async t=>{
  let child;const {viewer}=fixture(t,(_done,spawned)=>{child=spawned;});
  const pending=viewer.query('fixture');await new Promise(resolve=>setTimeout(resolve,20));viewer.close();assert.equal(child.killed,1);assert.equal(viewer.sessions.size,0);void pending;
});
