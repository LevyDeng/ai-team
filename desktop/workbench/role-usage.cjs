const dateKey = date => [
  String(date.getFullYear()).padStart(4, '0'),
  String(date.getMonth() + 1).padStart(2, '0'),
  String(date.getDate()).padStart(2, '0'),
].join('-');

function localBoundary(value, isEnd = false) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(value)) return;
  const [day, time] = value.split('T');
  const date = new Date(day + 'T' + (time || '00:00'));
  if (!Number.isFinite(date.getTime()) || dateKey(date) !== day) return;
  if (time) {
    const clock = [date.getHours(),date.getMinutes()].map(part=>String(part).padStart(2,'0')).join(':');
    if (clock !== time) return;
  }
  if (isEnd && time) return new Date(date.getTime()+60_000);
  if (isEnd) date.setDate(date.getDate()+1);
  return date;
}

function dateRange({range, from, to}, now) {
  const days = {today:1,week:7,month:30};
  if (range === 'custom') {
    const start = localBoundary(from), until = localBoundary(to,true);
    if (!start || !until || start >= until) throw new Error('请选择有效的起止时间。');
    return {start,until,from,to};
  }
  if (!Object.hasOwn(days,range)) throw new Error('请选择用量统计的日期范围。');
  const end = new Date(now);
  end.setHours(0,0,0,0);
  const start = new Date(end);
  start.setDate(start.getDate() - days[range] + 1);
  const until = new Date(end);
  until.setDate(until.getDate()+1);
  return {start,until,from:dateKey(start),to:dateKey(end)};
}

const count = value => Number.isSafeInteger(value) && value >= 0;
function totals(value) {
  if (!count(value?.inputTokens) || !count(value?.outputTokens) || !(value.inputTokens || value.outputTokens)) return;
  return {inputTokens:value.inputTokens,outputTokens:value.outputTokens,partial:value.partial === true};
}

function replyTotals(message, requests) {
  const aggregate = totals(message.tokenUsage) || totals(message.cacheUsage);
  if (aggregate) return aggregate;
  const entries = requests.map(totals).filter(Boolean);
  if (!entries.length) return;
  return {
    inputTokens:entries.reduce((sum,entry)=>sum+entry.inputTokens,0),
    outputTokens:entries.reduce((sum,entry)=>sum+entry.outputTokens,0),
    partial:entries.length !== requests.length || entries.some(entry=>entry.partial),
  };
}

function cacheTotals(value) {
  if (count(value?.inputTokens) && value.inputTokens>0 &&
      count(value.cachedInputTokens) && value.cachedInputTokens<=value.inputTokens) {
    return {cacheInputTokens:value.inputTokens,cachedInputTokens:value.cachedInputTokens};
  }
}

function replyUsage(message) {
  const requests = Array.isArray(message.cacheRequests) ? message.cacheRequests : [];
  const usage = replyTotals(message,requests);
  if (!usage) return;
  // An aggregate and its individual requests describe the same tokens.
  const cache = cacheTotals(message.cacheUsage) || requests.reduce((sum,request)=>{
    const item=cacheTotals(request);
    if (item) {
      sum.cacheInputTokens+=item.cacheInputTokens;
      sum.cachedInputTokens+=item.cachedInputTokens;
    }
    return sum;
  },{cacheInputTokens:0,cachedInputTokens:0});
  return cache.cacheInputTokens<=usage.inputTokens ? {...usage,...cache} : usage;
}

const empty = () => ({inputTokens:0,outputTokens:0,cacheInputTokens:0,cachedInputTokens:0,replies:0,recorded:0,partial:0});
const totalTokens = usage => usage.inputTokens+usage.outputTokens;
function add(target, usage) {
  target.replies++;
  if (!usage) return;
  target.recorded++;
  target.partial += Number(usage.partial);
  target.inputTokens += usage.inputTokens;
  target.outputTokens += usage.outputTokens;
  target.cacheInputTokens += usage.cacheInputTokens || 0;
  target.cachedInputTokens += usage.cachedInputTokens || 0;
}

function bucket(map, key, create = empty) {
  if (!map.has(key)) map.set(key,create());
  return map.get(key);
}

function roleUsageStats({chats,roles}, query = {}, now = Date.now()) {
  const {range='week',roleId=''} = query || {};
  if (typeof roleId !== 'string' || roleId.length > 200) throw new Error('请选择有效的统计角色。');
  const {start,until,from,to} = dateRange({...query,range},now);
  const names = new Map(roles.map(role=>[role.id,{id:role.id,name:role.name,disabled:role.enabled===false}]));
  const period = new Map(), byRole = new Map(), total = empty();
  const earliest = start.getTime(), latest = until.getTime();
  for (const chat of chats) for (const message of chat.messages) {
    if (message.kind !== 'assistant' || typeof message.roleId !== 'string' || !message.roleId ||
        message.branchContext || message.workflowResult ||
        !['complete','failed','cancelled','interrupted'].includes(message.status)) continue;
    if (!count(message.at) || message.at < earliest || message.at >= latest) continue;
    const id = message.roleId;
    if (!names.has(id)) names.set(id,{id,name:message.roleName || '',removed:true});
    if (roleId && id !== roleId) continue;
    const usage = replyUsage(message);
    const key = dateKey(new Date(message.at));
    const day = bucket(period,key,()=>({...empty(),roles:new Map()}));
    add(bucket(byRole,id),usage);
    add(day,usage);
    add(bucket(day.roles,id),usage);
    add(total,usage);
  }
  const ranked = entries => [...entries.entries()].map(([id,usage])=>({id,...usage})).sort((a,b)=>
    totalTokens(b)-totalTokens(a)||names.get(a.id).name.localeCompare(names.get(b.id).name,'zh-CN')||a.id.localeCompare(b.id));
  return {
    from,to,total,
    roles:[...names.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id)),
    byRole:ranked(byRole).map(usage=>({...names.get(usage.id),...usage})),
    periods:[...period.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([date,{roles,...usage}])=>({date,...usage,roles:ranked(roles)})),
  };
}

module.exports = {roleUsageStats, replyUsage, emptyUsage:empty, addUsage:add};
