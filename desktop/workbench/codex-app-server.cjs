'use strict';
const {randomUUID} = require('node:crypto');

function appArgs(args) {
  const result = [];
  for (let i=0; i<args.length; i++) {
    if (args[i] === '-c') result.push('-c', args[++i]);
    else if (['-m','--sandbox','-a','resume'].includes(args[i])) i++;
  }
  return [...result, 'app-server', '--listen', 'stdio://'];
}

// Keep live decisions out of chat history, disk snapshots and model input.
class Approvals {
  pending = new Map();
  list(chatId) {
    return [...this.pending.values()].filter(x => x.chatId === chatId).map(x => x.card);
  }
  decide(chatId, id, allow) {
    const entry = this.pending.get(id);
    if (!entry || entry.chatId !== chatId || typeof allow !== 'boolean') return false;
    entry.finish(allow);
    return true;
  }
  ask(chatId, card, reply) {
    const id = randomUUID();
    const finish = allow => {
      if (!this.pending.delete(id)) return;
      clearTimeout(timer);
      reply(allow);
    };
    const timer = setTimeout(() => finish(false), 300000);
    this.pending.set(id, {chatId,card:{...card,id},finish});
    return () => finish(false);
  }
}

function approval(method, p, item) {
  const decision = yes => ({decision:yes?'accept':'decline'});
  switch(method) {
    case 'item/commandExecution/requestApproval':
      return ['执行命令', [p.command || item?.command,p.cwd,p.reason,
        p.networkApprovalContext && JSON.stringify(p.networkApprovalContext)], decision];
    case 'item/fileChange/requestApproval':
      return ['修改文件', [p.grantRoot,p.reason,...(item?.changes || []).map(c=>c.path+'\n'+c.diff)], decision];
    case 'item/permissions/requestApproval':
      return ['授予本轮权限', [p.cwd,p.reason,JSON.stringify(p.permissions,null,2)],
        yes => ({permissions:yes?Object.fromEntries(Object.entries(p.permissions).filter(([,v])=>v!=null)):{},scope:'turn'})];
    case 'mcpServer/elicitation/request': {
      const schema = p.requestedSchema;
      const simple = ['form','openai/form','openaiForm'].includes(p.mode) && schema?.type==='object'
        && !Object.keys(schema.properties || {}).length && !schema.required?.length;
      return ['确认插件操作', [p.serverName,p.message],
        yes => ({action:yes?'accept':'decline',content:yes?{}:null,_meta:null}), !simple];
    }
  }
}

const types = {agentMessage:'agent_message',commandExecution:'command_execution',fileChange:'file_change',
  mcpToolCall:'mcp_tool_call',webSearch:'web_search',reasoning:'reasoning',contextCompaction:'context_compaction'};

function connect(child, {role, session, cwd, prompt, event, approvals, chatId, redact, signal, submitted}) {
  let buffer='', threadId, turnId, usage, done=false, stage=1;
  const items = new Map(), requests = new Map();
  const timer = setTimeout(()=>fail('连接超时，请检查 Codex 版本或关闭角色的 App Server。'),60000);
  function send(data) {
    if (!done && !signal.aborted && child.stdin.writable) child.stdin.write(JSON.stringify(data)+'\n');
  }
  function close() {
    if (done) return;
    done=true;
    clearTimeout(timer);
    for (const cancel of requests.values()) cancel();
    requests.clear();
    signal.removeEventListener('abort',close);
    child.stdin.end();
  }
  function fail(message) {
    if (done) return;
    close();
    event({type:'turn.failed',error:{message:'Codex App Server 任务失败。'+redact(message)}});
    child.kill();
  }
  function receive({method,id,result,error,params:p={}}) {
    if (done) return;
    if (!method) {
      if (id!==stage) return;
      if (error) return fail(error.message);
      if (stage===1) {
        send({method:'initialized',params:{}});
        send({id:++stage,method:session?.resumed?'thread/resume':'thread/start',params:{
          ...(session?.resumed?{threadId:session.id}:{ephemeral:!session}),
          cwd,model:role.model || undefined,sandbox:role.permission || 'workspace-write',
          approvalPolicy:'on-request',approvalsReviewer:'user'}});
      } else if (stage===2) {
        threadId=result.thread.id;
        if (!threadId || (session?.resumed && session.id!==threadId)) return fail('会话标识不匹配，已停止。');
        event({type:'thread.started',thread_id:threadId});
        submitted();
        send({id:++stage,method:'turn/start',params:{threadId,input:[{type:'text',text:prompt,text_elements:[]}]}});
      } else if (stage===3) {
        turnId=result.turn.id;
        stage++;
        clearTimeout(timer);
        event({type:'turn.started'});
      }
      return;
    }
    if (id!=null) {
      const spec=approval(method,p,items.get(p.itemId));
      if (!spec) return send({id,error:{code:-32601,message:'当前工作台不支持此交互请求。'}});
      const [title,lines,response,unsupported]=spec;
      const detail=redact(lines.filter(Boolean).join('\n'));
      if (!turnId || p.threadId!==threadId || (p.turnId!=null && p.turnId!==turnId) || unsupported || !detail || requests.has(id)) {
        send({id,result:response(false)});
        if (unsupported) event({type:'error',message:'该插件需要填写表单或浏览器授权，请在原生客户端处理。'});
        return;
      }
      requests.set(id,approvals.ask(chatId,{role:role.name,title,detail},yes=>{
        requests.delete(id);
        send({id,result:response(yes)});
      }));
      return;
    }
    if (!turnId || p.threadId!==threadId || (p.turnId && p.turnId!==turnId)) return;
    if (method==='serverRequest/resolved') requests.get(p.requestId)?.();
    if (method==='item/agentMessage/delta') {
      event({type:'assistant.delta',id:p.itemId,delta:p.delta});
    }
    if (method==='thread/tokenUsage/updated') {
      const t=p.tokenUsage.last;
      usage={input_tokens:t.inputTokens,cached_input_tokens:t.cachedInputTokens,output_tokens:t.outputTokens};
    }
    if (method==='item/started' || method==='item/completed') {
      const i=p.item, type=types[i.type];
      if (!type) return;
      if (method==='item/started') items.set(i.id,i);
      else items.delete(i.id);
      event({type:method.replace('/','.'),item:{...i,type,aggregated_output:i.aggregatedOutput,
        exit_code:i.exitCode,text:type==='reasoning'?i.summary.join('\n'):i.text}});
    }
    if (method==='turn/completed' && p.turn.id===turnId) {
      close();
      event(p.turn.status==='completed'?{type:'turn.completed',usage}:
        {type:'turn.failed',error:{message:p.turn.error?.message || '任务被中断。'}});
    }
  }
  child.once('close',close);
  child.once('error',close);
  child.stdin.on('error',e=>fail(e.message));
  signal.addEventListener('abort',close,{once:true});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    buffer+=chunk;
    try {
      let pos;
      while (!done && (pos=buffer.indexOf('\n'))>=0) {
        const line=buffer.slice(0,pos);
        buffer=buffer.slice(pos+1);
        if (line.trim()) receive(JSON.parse(line));
      }
      if (buffer.length>8*1024*1024) fail('响应过大。');
    } catch { fail('无法解析协议响应，请检查 Codex 版本。'); }
  });
  send({id:1,method:'initialize',params:{clientInfo:{name:'ai_team',version:'1.0.0'},capabilities:{experimentalApi:true}}});
}
module.exports={appArgs,connect,Approvals};
