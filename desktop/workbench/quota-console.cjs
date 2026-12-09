const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const vendors=require('./vendor-agents.cjs');
const QUERY_TIMEOUT_MS=20000;
function quotaArgs(){return ['usage','--json'];}
function fraction(value){const number=Number(value);return Number.isFinite(number)?Math.min(1,Math.max(0,number)):undefined;}
function text(value){return typeof value==='string'?value.trim():'';}
function resetTime(value){const stamp=Date.parse(text(value));return Number.isFinite(stamp)?new Date(stamp).toISOString():'';}
function windowOf(bucket){const value=text(bucket.window).toLowerCase();if(value)return value;const name=text(bucket.name).toLowerCase();return name.includes('weekly')?'weekly':name.includes('five hour')||name.includes('5-hour')?'5h':'';}
// Fallback for CLI builds that only fill the tab-separated response text.
function groupsFromResponse(response){
  const groups=new Map();
  for(const line of String(response||'').split(/\r?\n/)){
    const [group,name,percent,reset]=line.split('\t');
    if(!group||!name||!/^\s*-?\d+(?:\.\d+)?%\s*$/.test(percent||''))continue;
    if(!groups.has(group))groups.set(group,{name:group,description:'',models:'',buckets:[]});
    groups.get(group).buckets.push({id:group+':'+name,name,description:'',window:windowOf({name}),remaining:fraction(parseFloat(percent)/100),resetTime:resetTime(reset)});
  }
  return [...groups.values()];
}
function parseUsage(stdout){
  let payload;
  const raw=String(stdout||'').trim();
  try{payload=JSON.parse(raw);}catch{
    const start=raw.indexOf('{'),end=raw.lastIndexOf('}');
    try{payload=start>=0&&end>start?JSON.parse(raw.slice(start,end+1)):undefined;}catch{}
  }
  if(!payload||typeof payload!=='object')throw new Error('agy usage --json 没有返回有效的 JSON，请更新 Antigravity CLI 后重试。');
  if(text(payload.status).toUpperCase()!=='SUCCESS')throw new Error('额度查询失败：'+(text(payload.error)||text(payload.response)||text(payload.status)||'未知状态')+'。请确认已在角色设置中完成 Antigravity 登录。');
  const data=payload.command?.data||{};
  let groups=(Array.isArray(data.groups)?data.groups:[]).map(group=>({
    name:text(group?.name),description:text(group?.description),
    buckets:(Array.isArray(group?.buckets)?group.buckets:[]).map(bucket=>({
      id:text(bucket?.id),name:text(bucket?.name),description:text(bucket?.description),window:windowOf(bucket||{}),
      remaining:fraction(bucket?.remaining_fraction),resetTime:resetTime(bucket?.reset_time),
    })).filter(bucket=>bucket.name&&bucket.remaining!==undefined),
  })).filter(group=>group.name&&group.buckets.length);
  if(!groups.length)groups=groupsFromResponse(payload.response);
  if(!groups.length)throw new Error('额度数据为空：agy usage --json 没有返回任何额度分组。');
  return {description:text(data.description),groups,fetchedAt:Date.now()};
}
function failure(error,stderr){
  if(error?.code==='ENOENT')return new Error('找不到 Antigravity CLI，请先安装后再查看额度。');
  if(error?.killed||error?.signal==='SIGTERM')return new Error('额度查询超时，请稍后重试。');
  const detail=text(stderr)||text(error?.message);
  if(/unknown (?:flag|option)|unrecognized|invalid (?:flag|option)|unknown command/i.test(detail))return new Error('当前 Antigravity CLI 不支持 usage --json，请更新官方 CLI。');
  return new Error('额度查询失败：'+detail.slice(0,400));
}
class QuotaConsole{
  constructor({store,agents,network,run}){Object.assign(this,{store,agents,network});this.exec=run||execFile;this.sessions=new Map();}
  validate(roleId){
    const role=this.store.get('roles',roleId),location=this.store.get('locations',role.locationId);
    if(role.engine!=='antigravity'||role.provider!=='native'||location.type!=='local')throw new Error('原生额度查询仅支持本地 Antigravity 帐号。');
    if(role.enabled===false)throw new Error('请先启用此角色，再查询额度。');
    return role;
  }
  async query(roleId){
    const role=this.validate(roleId);
    const executable=vendors.find(role);if(!executable)throw new Error('请先安装 Antigravity CLI，再查看额度。');
    const env=await this.network.environmentFor(role,this.agents.environment(role));
    const cwd=path.join(this.store.directory,'quota-console-cwd');fs.mkdirSync(cwd,{recursive:true});
    const launch=vendors.launch(executable,quotaArgs(),env),id=randomUUID(),item={id,roleId:role.id};this.sessions.set(id,item);
    try{
      const stdout=await new Promise((resolve,reject)=>{
        item.child=this.exec(launch.command,launch.args,{cwd,env:launch.env,timeout:QUERY_TIMEOUT_MS,windowsHide:true,maxBuffer:4*1024*1024,encoding:'utf8'},(error,out,err)=>error?reject(failure(error,err)):resolve(out));
      });
      return {...parseUsage(stdout),roleId:role.id,title:role.name||'Antigravity'};
    }finally{this.sessions.delete(id);}
  }
  // Opens instantly; the view then calls query so the panel can show a loading state.
  async open(roleId){const role=this.validate(roleId);return {kind:'quota',roleId:role.id,title:role.name||'Antigravity'};}
  close(){for(const item of this.sessions.values())try{item.child?.kill();}catch{}this.sessions.clear();}
}
module.exports={QuotaConsole,quotaArgs,parseUsage};
