const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUsage, queryAntigravity, usageVersion } = require('../workbench/antigravity-usage.cjs');

function payload(buckets) {
  return JSON.stringify({ status:'SUCCESS', response:'DO_NOT_EXPORT', command:{ data:{ groups:[{name:'Gemini Models', buckets}] } } });
}
const example = payload([{name:'Five Hour Limit Remaining',window:'5h',remaining_fraction:0.75,reset_time:'2026-12-29T08:00:00Z'}]);
test('AGY format keeps missing, null, empty and actual zero distinct; supports counts and resets', ()=>{
  const report = parseUsage('banner\n' + payload([
    {name:'Missing'}, {name:'Null',remaining_fraction:null},
    {name:'Empty',remaining_fraction:''}, {name:'String',remaining_fraction:'0'},
    {name:'Outside',remaining_fraction:-0.2}, {name:'Exhausted',remaining_fraction:0},
    {name:'Weekly Limit Remaining',window:'weekly',remaining_fraction:0.5,reset_time:'2026-12-29T08:00:00Z'},
    {name:'Requests',remaining_amount:17,reset_time:'none'},
  ]));
  assert.equal(report.state,'ready');
  assert.deepEqual(report.windows.map(x=>x.usedPercent),[null,null,null,null,null,100,50,null]);
  assert.equal(report.windows[6].label,'Gemini Models · 每周');
  assert.equal(report.windows[6].resetsAt,Date.parse('2026-12-29T08:00:00Z')/1000);
  assert.equal(report.windows[7].remainingCount,17);
  assert.equal(report.windows[7].resetsAt,null);
  assert(!JSON.stringify(report).includes('DO_NOT_EXPORT'));
  assert.equal(parseUsage(payload([])).state,'unsupported');
  assert.equal(parseUsage('broken').state,'error');
  assert.equal(parseUsage(JSON.stringify({status:'ERROR',response:'not logged in'})).state,'not_signed_in');
});
test('AGY version check rejects the versions that reported missing quota as zero', ()=>{
  for(const version of ['1.5.21','1.5.22','1.5.27','1.5.28-rc.2','']) assert.equal(usageVersion(version),false,version);
  for(const version of ['1.5.28','agy version v1.5.29','2.0.0']) assert.equal(usageVersion(version),true,version);
});
test('Local AGY uses the role proxy and checks version before sending only the usage command',async()=>{
  const argsSeen=[], children=new Set();
  let version='1.5.27';
  const query=()=>queryAntigravity({locationId:'local'}, {type:'local'}, {
    cwd:process.cwd(), children, find:()=>process.execPath,
    agents:{environment:()=>({PROFILE:'fixture'})},
    network:{environmentFor:async(_r,env)=>({...env,HTTPS_PROXY:'http://fixture'})},
    run:(_command,args,options,callback)=>{
      argsSeen.push(args);
      assert.equal(options.env.PROFILE,'fixture');
      assert.equal(options.env.HTTPS_PROXY,'http://fixture');
      assert.ok(options.timeout>0 && options.maxBuffer>0);
      setImmediate(()=>callback(null,args[0]==='--version'?version:example,''));
      return { stdin:{end(){}}, kill(){} };
    },
  });
  assert.equal((await query()).reason,'agy_cli_version');
  assert.deepEqual(argsSeen,[['--version']]);
  version='1.5.29';
  assert.equal((await query()).windows[0].usedPercent,25);
  assert.deepEqual(argsSeen,[['--version'],['--version'],['usage','--json']]);
  assert.equal(children.size,0);
});
test('SSH AGY uses the selected host and executable without login, install or interactive prompt',async()=>{
  const location={id:'vps',type:'ssh',control:'ssh',os:'linux'};
  const role={locationId:'vps',executable:'~/tools/agy'};
  const seen=[];
  const output=await queryAntigravity(role,location,{
    network:{policy:r=>{assert.equal(r,role);return {mode:'direct'};}},
    findRemote:async(_l,loc,name)=>{
      assert.equal(loc,location);assert.equal(name,'~/tools/agy');
      return {executable:'/home/fixture/agy cli'};
    },
    locations:{exec:async(id,command,timeout)=>{
      assert.equal(id,'vps');assert.ok(timeout>0);assert.match(command,/^unset HTTP_PROXY /);
      assert.match(command,/cd "\$HOME"/);assert.match(command,/-u GEMINI_API_KEY/);
      assert.match(command,/'\/home\/fixture\/agy cli'/);assert.match(command,/<\/dev\/null$/);
      seen.push(command);
      return command.includes('--version')?'1.5.29':example;
    }},
  });
  assert.equal(output.windows[0].usedPercent,25);
  assert.equal(seen.length,2);
  assert.match(seen[1],/usage --json/);
  assert.doesNotMatch(seen.join('\n'),/curl|acp|--login/);
});
