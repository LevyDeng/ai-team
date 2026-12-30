const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {AcpClient} = require('./acp-client.cjs');
const vendors = require('./vendor-agents.cjs');
const {validId} = require('./native-sessions.cjs');

async function withClient(run) {
  const role={engine:'antigravity',permission:'read-only'};
  const executable=vendors.find(role);
  if (!executable) throw new Error('请先安装 Antigravity CLI。');
  const child=spawn(executable,['acp'],{cwd:os.homedir(),windowsHide:true,
    env:vendors.environment(role,process.env),stdio:['pipe','pipe','ignore']});
  const client=new AcpClient(child,{},()=>{},role);
  try {
    await client.initialize();
    return await run(client);
  } catch (error) {
    throw new Error('无法读取 Antigravity 会话，请检查本机登录和 ACP 支持。'+error.message);
  } finally {
    client.close();
    child.stdin.end();
    await vendors.stop(child);
  }
}

async function list(client) {
  const sessions=new Map();
  let cursor;
  for (let page=0;page<50 && sessions.size<500;page++) {
    const result=await client.call('session/list',{cursor},20000);
    for (const s of result.sessions || []) {
      if (!validId(s.sessionId) || !path.isAbsolute(s.cwd || '') || s._meta?.parentConversationId || s._meta?.nestingDepth>0) continue;
      sessions.set(s.sessionId,{engine:'antigravity',sessionId:s.sessionId,cwd:s.cwd,
        title:s.title || 'Antigravity 会话',updatedAt:Date.parse(s.updatedAt)||0,filePath:''});
    }
    if (!result.nextCursor || result.nextCursor===cursor) break;
    cursor=result.nextCursor;
  }
  return sessions;
}

function history(session, root=path.join(os.homedir(),'.gemini','antigravity-cli','brain')) {
  if (!validId(session.sessionId)) throw new Error('无效的 Antigravity 会话标识。');
  const messages=[];
  for (const name of ['transcript_full.jsonl','transcript.jsonl']) {
    const file=path.join(root,session.sessionId,'.system_generated','logs',name);
    if (!fs.existsSync(file) || !fs.realpathSync(file).startsWith(fs.realpathSync(root)+path.sep)) continue;
    if (fs.statSync(file).size>50*1024*1024) continue;
    for (const line of fs.readFileSync(file,'utf8').split('\n')) {
      let row;
      try {row=JSON.parse(line);} catch {continue;}
      if (!['USER_INPUT','PLANNER_RESPONSE'].includes(row?.type) || typeof row.content!=='string') continue;
      const user=row.type==='USER_INPUT';
      if (row.source && row.source!==(user?'USER_EXPLICIT':'MODEL')) continue;
      const text=(user ? row.content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? row.content : row.content).trim();
      if (text) messages.push({role:user?'user':'assistant',text:text.slice(0,50000),at:Date.parse(row.created_at)||0});
    }
    if (messages.length) break;
  }
  return {...session,messages:messages.slice(-200),truncated:messages.length>200};
}

// Replay only public user/assistant chunks. Never send a prompt or grant a tool request.
async function replay(client, entry) {
  const messages=[];
  const original=client.notification;
  client.notification=function(message) {
    if (message.method!=='session/update') return original.call(this,message);
    if (message.params?.sessionId!==entry.sessionId) return;
    const update=message.params.update;
    const role=update?.sessionUpdate==='user_message_chunk'?'user':update?.sessionUpdate==='agent_message_chunk'?'assistant':'';
    if (!role || update.content?.type!=='text' || typeof update.content.text!=='string') return;
    if (messages.at(-1)?.role!==role) messages.push({role,text:''});
    const last=messages.at(-1);
    last.text=(last.text+update.content.text).slice(0,50000);
    if (messages.length>201) messages.shift();
  };
  try {
    await client.call('session/load',{sessionId:entry.sessionId,cwd:entry.cwd,mcpServers:[]},30000);
    for (const m of messages) if (m.role==='user') m.text=m.text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? m.text;
    return {messages:messages.slice(-200),truncated:messages.length>200};
  } finally {
    client.notification=original;
  }
}

async function read(items,mode,connect=withClient) {
  return connect(async client=>{
    const catalog=await list(client);
    const out={};
    for (const item of items) {
      const entry=catalog.get(item.sessionId);
      if (!entry || path.resolve(entry.cwd)!==path.resolve(item.cwd)) throw new Error('Antigravity 会话或目录已变化，请重新扫描。');
    }
    for (const item of items) {
      const entry=catalog.get(item.sessionId);
      const transcript=history(entry);
      if (!transcript.messages.length && client.capabilities.loadSession) {
        Object.assign(transcript,await replay(client,entry));
      }
      if (mode==='history' && !transcript.messages.length) throw new Error('没有可读取的 Antigravity 历史，请选择关联原会话。');
      if (mode==='fork') {
        if (!client.capabilities.sessionCapabilities?.fork) throw new Error('此版本不支持创建会话副本。');
        const result=await client.call('session/fork',{cwd:entry.cwd,sessionId:item.sessionId,mcpServers:[]},30000);
        if (!validId(result.sessionId) || result.sessionId===item.sessionId) throw new Error('创建 Antigravity 副本失败。');
        transcript.sessionId=result.sessionId;
      }
      out[item.key]=transcript;
    }
    return out;
  });
}
module.exports={history,list,read,scan:()=>withClient(async c=>[...(await list(c)).values()])};
