const test = require('node:test');
const assert = require('node:assert/strict');
const {roleUsageStats} = require('../workbench/role-usage.cjs');

const at = (day, hour=0) => new Date(2026,11,day,hour).getTime();
const tokens = (inputTokens,outputTokens) => ({inputTokens,outputTokens});
const reply = (roleId,time,fields={}) => ({kind:'assistant',status:'complete',roleId,at:time,...fields});
const state = (roles,messages) => ({roles,chats:[{messages}]});
const roles = [
  {id:'a',name:'Current Name',codexLoginSource:'desktop'},
  {id:'b',name:'Other Role',codexLoginSource:'desktop',enabled:false},
];

test('Usage follows stable role IDs instead of accounts or old names, including disabled and removed roles', () => {
  const result = roleUsageStats(state(roles,[
    reply('a',at(6,1),{roleName:'Old Name',cacheUsage:tokens(500,80),cacheRequests:[tokens(500,80)]}),
    reply('b',at(5,13),{tokenUsage:tokens(300,40)}),
    reply('removed',at(5,13),{roleName:'Archive Role',taskOutputOnly:true,cacheUsage:tokens(100,20)}),
    reply('a',at(6,2),{status:'failed',cacheRequests:[tokens(100,10),{}]}),
    reply('a',at(6,3)),
    reply('a',at(6,4),{branchContext:true,cacheUsage:tokens(800,800)}),
    reply('a',at(6,5),{status:'running',cacheUsage:tokens(800,800)}),
    reply('',at(6,5),{workflowResult:true,cacheUsage:tokens(800,800)}),
    reply('a',at(6,5),{kind:'user',cacheUsage:tokens(800,800)}),
  ]),{range:'week'},at(6,12));
  assert.deepEqual(result.total,{inputTokens:1000,outputTokens:150,cacheInputTokens:0,cachedInputTokens:0,replies:5,recorded:4,partial:1});
  assert.deepEqual(result.byRole.map(row=>[row.id,row.name,row.inputTokens,row.recorded]),[
    ['a','Current Name',600,2],['b','Other Role',300,1],['removed','Archive Role',100,1],
  ]);
  assert.equal(result.roles.find(role=>role.id==='b').disabled,true);
  assert.equal(result.roles.find(role=>role.id==='removed').removed,true);
  assert.deepEqual(result.periods.map(day=>[day.date,day.inputTokens]),[['2026-12-05',400],['2026-12-06',600]]);
});

test('Date filters use inclusive local dates and keep daily buckets over longer ranges', () => {
  const fixture = state(roles,[
    reply('a',at(1,23),{cacheUsage:tokens(100,10)}),
    reply('a',at(2),{cacheUsage:tokens(200,20)}),
    reply('a',at(3,23),{cacheUsage:tokens(300,30)}),
    reply('a',at(4),{cacheUsage:tokens(400,40)}),
    reply('b',at(2),{cacheUsage:tokens(500,50)}),
  ]);
  const result = roleUsageStats(fixture,{range:'custom',from:'2026-12-02',to:'2026-12-03',roleId:'a'},at(6,12));
  assert.deepEqual(result.periods.map(day=>day.inputTokens),[200,300]);
  assert.deepEqual(result.byRole.map(role=>role.id),['a']);
  assert.deepEqual([result.total.inputTokens,result.total.outputTokens],[500,50]);
  const long = roleUsageStats(fixture,{range:'custom',from:'2026-01-01',to:'2026-12-31'},at(6,12));
  assert.deepEqual(long.periods.map(period=>period.date),['2026-12-01','2026-12-02','2026-12-03','2026-12-04']);
  assert.equal(roleUsageStats(fixture,{range:'today'},at(4,12)).total.inputTokens,400);
  assert.throws(()=>roleUsageStats(fixture,{range:'custom',from:'2026-11-31',to:'2026-12-06'}),/起止时间/);
  assert.throws(()=>roleUsageStats(fixture,{range:'custom',from:'2026-12-07',to:'2026-12-06'}),/起止时间/);
});

test('Both drill-downs use the same role-day totals and weight only input with measured cache data', () => {
  const result=roleUsageStats(state(roles,[
    reply('a',at(5),{cacheUsage:{...tokens(100,20),cachedInputTokens:100},cacheRequests:[{...tokens(100,20),cachedInputTokens:100}]}),
    reply('a',at(6),{cacheUsage:{...tokens(900,30),cachedInputTokens:0}}),
    reply('a',at(6),{tokenUsage:tokens(200,10),cacheRequests:[{...tokens(100,5),cachedInputTokens:80},{}]}),
    reply('b',at(5),{tokenUsage:tokens(400,30)}),
    reply('b',at(6),{tokenUsage:tokens(100,10),cacheUsage:{...tokens(200,20),cachedInputTokens:100}}),
  ]),{range:'week'},at(6,12));
  assert.deepEqual([result.total.cachedInputTokens,result.total.cacheInputTokens,result.total.inputTokens],[180,1100,1700]);
  const role=result.byRole[0];
  assert.deepEqual([role.id,role.cacheInputTokens,role.cachedInputTokens],[ 'a',1100,180 ]);
  const [first,second]=result.periods;
  assert.deepEqual(first.roles.map(item=>item.id),['b','a']);
  assert.deepEqual(second.roles.map(item=>item.id),['a','b']);
  assert.equal(first.roles[1].cachedInputTokens+second.roles[0].cachedInputTokens,role.cachedInputTokens);
  assert.equal(first.roles[1].cacheInputTokens+second.roles[0].cacheInputTokens,role.cacheInputTokens);
  assert.equal(first.roles[0].cacheInputTokens,0);
  assert.equal(second.roles[1].cacheInputTokens,0);
  const selected=roleUsageStats(state(roles,[
    reply('a',at(6),{cacheUsage:{...tokens(10,5),cachedInputTokens:0}}),
    reply('b',at(6),{tokenUsage:tokens(200,50)}),
  ]),{range:'today',roleId:'a'},at(6,12));
  assert.deepEqual(selected.periods[0].roles.map(item=>item.id),['a']);
  assert.equal(selected.total.cachedInputTokens,0);
  assert.equal(selected.total.cacheInputTokens,10);
});

test('Custom time ranges use the computer’s local clock and include the entire ending minute', () => {
  const start=new Date(2026,11,6,14,20).getTime();
  const end=new Date(2026,11,6,15,30).getTime();
  const fixture=state(roles,[
    reply('a',start-1,{tokenUsage:tokens(1000,10)}),
    reply('a',start,{tokenUsage:tokens(200,10)}),
    reply('a',end+59_999,{tokenUsage:tokens(300,20)}),
    reply('a',end+60_000,{tokenUsage:tokens(1000,10)}),
  ]);
  const result=roleUsageStats(fixture,{range:'custom',from:'2026-12-06T14:20',to:'2026-12-06T15:30'});
  assert.equal(result.total.inputTokens,500);
  assert.equal(result.total.replies,2);
  assert.equal(result.periods[0].date,'2026-12-06');
  assert.throws(()=>roleUsageStats(fixture,{range:'custom',from:'2026-12-06T25:00',to:'2026-12-07'}),/起止时间/);
});
