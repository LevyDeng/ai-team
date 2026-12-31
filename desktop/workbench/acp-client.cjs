const { StringDecoder } = require('node:string_decoder');
const { addAbortListener } = require('node:events');
const { terminal, toolOutput, normalizePlanSteps, recordInteraction } = require('./activity.cjs');
const { parseCursorModel, formatCursorModel } = require('./chat-settings.js');
function reasoningOption(options) {
  const selects = (Array.isArray(options) ? options : []).filter(option => Array.isArray(option?.options));
  return selects.find(option => option.category === 'thought_level')
    || selects.find(option => /^(?:effort|reasoning[-_]?effort|thinking|thought[-_]?level)$/i.test(option.id));
}
function requestTimeout(engine, method) {
  if (['antigravity', 'custom-acp', 'dsh'].includes(engine)) {
    if (method === 'initialize') return 60000;
    if (['session/new', 'session/load', 'session/resume'].includes(method)) return 120000;
  }
  return 20000;
}

const maxBackgroundContinuations = 3;
const backgroundWaitTimeoutMs = 30 * 60 * 1000;
const workflowCommandInstructions = [
  'Before finishing this workflow step, wait for all required finite commands, such as builds and tests, to exit.',
  'Inspect their actual exit codes and output. If a command runs in the background, use its status or wait tool before reporting completion.',
  'Use the original workflow response format. Use daemon mode only for services intended to stay running.',
].join(' ');
const backgroundContinuation = [
  'Continue the same workflow step. The background commands from your previous turn have now exited.',
  'Check their actual exit results and logs in this session. Reuse the completed work and do not relaunch a command just to wait for it.',
  'Wait for any further required validation to finish before reporting the result. Respond in the user language and use the same final response format as the original workflow step.',
].join(' ');

const tokenCount = value => Number.isSafeInteger(value) && value >= 0;

function applyAntigravityUsage(state, turns) {
  delete state.reportedTokens;
  delete state.cacheUsage;
  const reported = turns.filter(usage => tokenCount(usage?.inputTokens) && tokenCount(usage.outputTokens));
  if (!reported.length) return;
  // Antigravity ACP reports uncached input and cache reads separately.
  const cachedInputTokens = reported.reduce((sum, usage) => sum + (tokenCount(usage.cachedReadTokens) ? usage.cachedReadTokens : 0), 0);
  const inputTokens = reported.reduce((sum, usage) => sum + usage.inputTokens, cachedInputTokens);
  const outputTokens = reported.reduce((sum, usage) => sum + usage.outputTokens, 0);
  state.reportedTokens = {inputTokens, outputTokens, partial:reported.length !== turns.length};
  if (!inputTokens || reported.length !== turns.length || !reported.every(usage => tokenCount(usage.cachedReadTokens))) return;
  state.cacheUsage = {
    inputTokens, outputTokens, cachedInputTokens,
    cacheCreationTokens:reported.reduce((sum, usage) => sum + (tokenCount(usage.cachedWriteTokens) ? usage.cachedWriteTokens : 0), 0),
  };
}

function schemaOptions(prop, redact) {
  if (Array.isArray(prop?.oneOf) || Array.isArray(prop?.anyOf)) {
    const list = (prop.oneOf || prop.anyOf).slice(0, 20);
    return list.flatMap(entry => {
      if (entry && typeof entry === 'object' && 'const' in entry) {
        const value = entry.const;
        const label = redact(String(entry.title ?? value)).trim().slice(0, 240);
        if (!label) return [];
        const description = typeof entry.description === 'string' ? redact(entry.description.trim()).slice(0, 500) : '';
        return [{ label, value, description }];
      }
      return [];
    });
  }
  if (Array.isArray(prop?.enum)) {
    return prop.enum.slice(0, 20).flatMap((value, index) => {
      const rawLabel = Array.isArray(prop.enumNames) && prop.enumNames[index] != null ? prop.enumNames[index] : value;
      const label = redact(String(rawLabel)).trim().slice(0, 240);
      return label ? [{ label, value, description: '' }] : [];
    });
  }
  return [];
}

function parseAcpElicitation(params, redact = x => String(x || '')) {
  const message = typeof params?.message === 'string' ? redact(params.message.trim()).slice(0, 1000) : '';
  const schema = params?.requestedSchema;
  const props = schema && typeof schema === 'object' && schema.type === 'object' && schema.properties && typeof schema.properties === 'object'
    ? Object.entries(schema.properties).slice(0, 12)
    : [];
  if (!props.length) return { kind: 'confirm', message };
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const questions = [];
  const specs = new Map();
  for (const [key, prop] of props) {
    if (!prop || typeof prop !== 'object') continue;
    const isArray = prop.type === 'array';
    const optionSource = isArray ? prop.items : prop;
    let mapped = schemaOptions(optionSource, redact);
    if (!mapped.length && prop.type === 'boolean') {
      mapped = [{ label: '是', value: true, description: '' }, { label: '否', value: false, description: '' }];
    }
    const title = typeof prop.title === 'string' ? redact(prop.title.trim()).slice(0, 120) : '';
    const desc = typeof prop.description === 'string' ? redact(prop.description.trim()).slice(0, 1000) : '';
    const promptText = desc || (props.length === 1 && message ? message : title || key);
    const header = title && title !== promptText ? title : (props.length > 1 ? key : '');
    const options = mapped.length ? mapped.map(({ label, description }) => ({ label, description })) : null;
    const isOther = Boolean(prop.isOther || prop['x-allow-other']);
    const isSecret = Boolean(prop.isSecret || prop.writeOnly || prop.format === 'password');
    questions.push({
      id: key,
      header,
      question: promptText,
      isOther,
      isSecret,
      multiSelect: isArray && Boolean(options?.length),
      optional: !required.has(key),
      options,
    });
    specs.set(key, { type: prop.type, isArray, mapped });
  }
  if (!questions.length) return { kind: 'confirm', message };
  return {
    kind: 'questions',
    message,
    questions,
    toContent(answers) {
      const content = {};
      for (const q of questions) {
        const values = answers?.[q.id];
        if (!Array.isArray(values) || !values.length) continue;
        const spec = specs.get(q.id);
        const resolveOne = raw => {
          const hit = spec.mapped.find(item => item.label === raw);
          if (hit) return hit.value;
          if (spec.type === 'boolean') return /^(true|1|yes|是)$/i.test(raw);
          if (spec.type === 'integer') { const n = Number.parseInt(raw, 10); return Number.isFinite(n) ? n : raw; }
          if (spec.type === 'number') { const n = Number(raw); return Number.isFinite(n) ? n : raw; }
          return raw;
        };
        content[q.id] = spec.isArray ? values.map(resolveOne) : resolveOne(values[0]);
      }
      return content;
    },
  };
}

class AcpClient {
  constructor(child, state, update, role, options = {}) {
    Object.assign(this,{child,state,update,role,approvals:options.approvals,chatId:options.chatId,redact:options.redact || (x => String(x || ''))});
    this.pending=new Map();this.interactionCancels=new Map();this.nextId=1;this.buffer='';this.decoder=new StringDecoder('utf8');
    child.stdout.on('data',chunk=>this.consume(chunk));
    child.once('error',()=>this.close(new Error(role.engine==='custom-acp'?'无法启动 ACP Agent。请检查启动命令、参数和环境变量。':'Could not start the official agent runtime.')));
    child.once('exit',code=>this.close(new Error(role.engine==='custom-acp'
      ? 'ACP Agent 在任务完成前退出（退出码 '+code+'）。请查看任务输出。'
      : 'Agent protocol closed before completion (exit '+code+'). Check its official login and runtime.')));
    child.stdin.on('error',()=>{});
  }
  send(message) { this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n'); }
  call(method,params,timeout=requestTimeout(this.role.engine,method)) {
    if(this.closed)return Promise.reject(new Error('Agent connection is closed.'));
    const id=this.nextId++;
    return new Promise((resolve,reject)=>{const timer=timeout?setTimeout(()=>{
      this.pending.delete(id);
      const seconds = Math.ceil(timeout/1000);
      const error = new Error(this.role.engine==='custom-acp'
        ? '等待 ACP 响应超时（'+method+'，'+seconds+' 秒）。请检查 Agent 的启动配置和输出。'
        : 'Agent protocol request timed out: '+method+' after '+seconds+' seconds. The chat task has not been automatically retried.');
      error.code='VENDOR_PROTOCOL_TIMEOUT';error.method=method;error.timeoutMs=timeout;reject(error);
    },timeout):null;this.pending.set(id,{method,resolve,reject,timer});try{this.send({id,method,params});}catch(error){this.pending.delete(id);clearTimeout(timer);reject(error);}});
  }
  consume(chunk) {
    this.buffer+=this.decoder.write(chunk);
    if(this.buffer.length>8*1024*1024){this.close(new Error('Agent protocol event exceeded its size limit.'));return;}
    let index;
    while((index=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,index);this.buffer=this.buffer.slice(index+1);if(!line.trim())continue;let message;try{message=JSON.parse(line);}catch{continue;}
      if(message.method){try{this.notification(message);}catch{this.close(new Error('The agent returned an invalid protocol update.'));}continue;}
      const request=this.pending.get(message.id);if(!request)continue;this.pending.delete(message.id);clearTimeout(request.timer);
      if(message.error){
        const detail = message.error.message || '';
        const rpcDetail = typeof message.error.data?.message === 'string' ? message.error.data.message : '';
        const cursorInvalidParams = this.role.engine === 'cursor' && message.error.code === -32602;
        const error = new Error(this.role.engine==='custom-acp'
          ? 'ACP Agent 拒绝请求。请检查 Agent 自身的登录、模型设置和任务输出。'+(detail?'\n'+detail:'')
          : cursorInvalidParams
            ? 'Cursor 拒绝了请求参数（'+request.method+'）。'+(rpcDetail || detail ? '\n'+(rpcDetail || detail).slice(0,1000) : '')
            : 'Official agent rejected '+(detail || 'the request')+'. Complete its account login or check the model ID.');
        error.rpcCode=message.error.code;
        error.rpcDetail=rpcDetail;
        if(message.error.code===-32000 && /auth|login/i.test(detail) || /authentication required|not authenticated|not logged in/i.test(detail))error.code='VENDOR_LOGIN_REQUIRED';
        request.reject(error);
      }
      else {
        // Capture this before processing any subsequent tool events in the same chunk.
        if(request.method==='session/prompt')this.backgroundAtTurnEnd=Boolean(this.backgroundCommands?.size);
        request.resolve(message.result);
      }
    }
  }
  stopFingerprint() {
    const error = new Error('检测探针请求调用工具，已中止本次取样。');
    error.code = 'FINGERPRINT_TOOL';
    this.state.error = error.message;
    try { if (this.sessionId) this.send({ method:'session/cancel', params:{sessionId:this.sessionId} }); } catch {}
    this.close(error);
  }
  notification(message) {
    if (this.role.modelFingerprint && this.closed) return;
    if(['cursor/ask_question','cursor/create_plan'].includes(message.method)&&message.id!==undefined){this.send({id:message.id,result:{outcome:{outcome:'cancelled'}}});this.state.note='The agent requested an interactive question or plan approval. Reply in chat with your decision; this request was not auto-approved.';this.update();return;}
    if (message.method === 'elicitation/create' && message.id !== undefined) {
      const reqId = message.id;
      const params = message.params || {};
      if (!this.approvals || !this.chatId || this.role.modelFingerprint) {
        this.send({ id: reqId, result: { action: 'cancel' } });
        return;
      }
      if (params.mode !== 'form') {
        this.send({ id: reqId, result: { action: 'decline' } });
        return;
      }
      const parsed = parseAcpElicitation(params, this.redact);
      const roleName = this.role.name || 'Agent';
      let answered = false;
      const respond = result => {
        if (answered) return;
        answered = true;
        this.interactionCancels.delete(reqId);
        if (!this.closed) this.send({ id: reqId, result });
      };
      const cancel = parsed.kind === 'questions'
        ? this.approvals.ask(this.chatId, {
          kind: 'question',
          blocking: true,
          role: roleName,
          title: '需要你的选择',
          detail: parsed.message,
          questions: parsed.questions,
        }, decision => {
          if (this.closed) return respond({ action: 'cancel' });
          if (decision && typeof decision === 'object' && decision.answers) {
            recordInteraction(this.state, {
              title: '交互提问',
              status: 'answered',
              items: parsed.questions.map(q => ({
                header: q.header,
                question: q.question,
                secret: q.isSecret,
                answers: decision.answers[q.id] || [],
              })),
            });
            this.update();
            return respond({ action: 'accept', content: parsed.toContent(decision.answers) });
          }
          recordInteraction(this.state, {
            title: '交互提问',
            status: 'skipped',
            items: parsed.questions.map(q => ({
              header: q.header,
              question: q.question,
              secret: q.isSecret,
              answers: [],
            })),
          });
          this.update();
          return respond({ action: 'decline' });
        })
        : this.approvals.ask(this.chatId, {
          kind: 'approval',
          blocking: true,
          role: roleName,
          title: '确认操作',
          detail: parsed.message || 'Agent 请求你的确认。',
        }, allow => {
          if (this.closed) return respond({ action: 'cancel' });
          recordInteraction(this.state, {
            title: '确认操作',
            status: allow ? 'answered' : 'skipped',
            items: [{ question: parsed.message || 'Agent 请求你的确认。', answers: allow ? ['已允许'] : [] }],
          });
          this.update();
          return respond(allow ? { action: 'accept', content: {} } : { action: 'decline' });
        });
      this.interactionCancels.set(reqId, cancel);
      return;
    }
    if(message.method==='session/request_permission' && message.id!==undefined){
      const options = Array.isArray(message.params?.options) ? message.params.options : [];
      const selected=!this.role.modelFingerprint&&this.role.permission==='danger-full-access'?options.find(option=>option.kind==='allow_once'):null;
      if (!selected && this.approvals && this.chatId && !this.role.modelFingerprint && options.length) {
        const reqId = message.id;
        const promptTitle = this.redact(String(message.params?.toolCall?.title || '请求操作授权')).slice(0, 240);
        const mappedOptions = options.slice(0, 12).map((opt, idx) => ({
          optionId: opt.optionId,
          label: this.redact(String(opt.name || opt.label || opt.optionId || `选项 ${idx + 1}`)).trim().slice(0, 200),
          description: typeof opt.description === 'string' ? this.redact(opt.description.trim()).slice(0, 400) : '',
        })).filter(opt => opt.optionId && opt.label);
        if (mappedOptions.length) {
          let answered = false;
          const respond = outcome => {
            if (answered) return;
            answered = true;
            this.interactionCancels.delete(reqId);
            if (!this.closed) this.send({ id: reqId, result: { outcome } });
          };
          const cancel = this.approvals.ask(this.chatId, {
            kind: 'question',
            blocking: true,
            role: this.role.name || 'Agent',
            title: '请求操作确认',
            detail: '',
            questions: [{
              id: 'permission',
              header: '权限选择',
              question: promptTitle,
              isOther: false,
              isSecret: false,
              multiSelect: false,
              options: mappedOptions.map(({ label, description }) => ({ label, description })),
            }],
          }, decision => {
            if (this.closed || !decision || typeof decision !== 'object') {
              if (!this.closed) {
                recordInteraction(this.state, {
                  title: '操作确认',
                  status: 'skipped',
                  items: [{ header: '权限选择', question: promptTitle, answers: [] }],
                });
                this.update();
              }
              return respond({ outcome: 'cancelled' });
            }
            const chosenLabel = decision.answers?.permission?.[0];
            const hit = mappedOptions.find(opt => opt.label === chosenLabel);
            recordInteraction(this.state, {
              title: '操作确认',
              status: hit ? 'answered' : 'skipped',
              items: [{ header: '权限选择', question: promptTitle, answers: hit ? [hit.label] : [] }],
            });
            this.update();
            return respond(hit ? { outcome: 'selected', optionId: hit.optionId } : { outcome: 'cancelled' });
          });
          this.interactionCancels.set(reqId, cancel);
          return;
        }
      }
      this.send({id:message.id,result:{outcome:selected?{outcome:'selected',optionId:selected.optionId}:{outcome:'cancelled'}}});
      if (this.role.modelFingerprint) { this.stopFingerprint(); return; }
      if (!selected) {
        const note = this.role.engine === 'custom-acp'
          ? 'Agent 请求了额外的工具权限，AI 小队未批准。请检查角色权限或 Agent 自身的设置。'
          : 'A tool requested additional permission and was not approved. Use the role permission setting or the official agent interface to approve it.';
        if (this.role.engine !== 'custom-acp' || !this.state.note) this.state.note = note;
        else if (!this.state.note.includes(note)) this.state.note += '\n' + note;
        this.update();
      }
      return;
    }
    if(message.method==='session/update') {
      if(this.replaying)return;
      const item=message.params?.update || {},kind=item.sessionUpdate;
      if(kind==='usage_update'){
        if(this.contextPromptActive && this.sessionId && message.params.sessionId===this.sessionId &&
          (this.capabilities?.sessionCapabilities?.resume || this.capabilities?.loadSession) &&
          tokenCount(item.used)&&tokenCount(item.size)&&item.size>0&&item.size>=item.used)
          this.state.contextUsage={lastContextTokens:item.used,contextKind:'acp_window',contextWindowTokens:item.size};
        return;
      }
      if(kind==='agent_message_chunk' && item.content?.type==='text'){this.state.text+=item.content.text || '';terminal(this.state,item.content.text || '');}
      else if(kind==='agent_thought_chunk' && item.content?.type==='text'){this.state.thinking=((this.state.thinking || '')+(item.content.text || '')).slice(-65536);}
      else if(kind==='plan' && Array.isArray(item.entries)){
        const steps = normalizePlanSteps(item.entries, this.redact);
        if (steps.length) {
          this.state.plan = steps;
          terminal(this.state, '\r\n[Plan]\r\n' + steps.map(step => `- [${step.status}] ${step.title}`).join('\n') + '\r\n');
        }
      }
      else if(kind==='tool_call' || kind==='tool_call_update'){
        if (this.role.modelFingerprint) { this.stopFingerprint(); return; }
        const rawSteps = item.rawInput?.steps || item.rawInput?.plan || item.rawInput?.todos;
        if (Array.isArray(rawSteps) && /update_steps|update_plan|todowrite/i.test(String(item.title || item.name || ''))) {
          const steps = normalizePlanSteps(rawSteps, this.redact);
          if (steps.length) this.state.plan = steps;
        }
        if(!message.params.sessionId || message.params.sessionId===this.sessionId)this.trackBackgroundCommand(item);
        this.state.activities ||= [];let tool=this.state.activities.find(tool=>tool.id===item.toolCallId);
        if(!tool){tool={id:item.toolCallId,title:item.title || item.kind || 'Tool',status:'running'};this.state.activities.push(tool);}
        if(item.title)tool.title=item.title;if(item.status)tool.status=({pending:'running',in_progress:'running',completed:'complete',failed:'failed'})[item.status] || item.status;
        this.state.activities=this.state.activities.slice(-80);
        // ACP content arrays replace the previous snapshot. Status-only updates retain it.
        const content = Array.isArray(item.content) ? item.content.flatMap(block => {
          if (block.type === 'content' && block.content?.type === 'text') return [block.content.text];
          if (block.type === 'diff') return [block.path];
          return [];
        }).join('\n') : undefined;
        const raw = item.rawOutput;
        const fallback = typeof raw === 'string' ? raw : [raw?.stdout, raw?.stderr, raw?.output, raw?.text]
          .filter(value => typeof value === 'string').join('\n');
        const delta = toolOutput(tool, content || fallback || content);
        if (Number.isInteger(raw?.exitCode)) tool.exitCode = raw.exitCode;
        terminal(this.state,'\r\n['+tool.title+' · '+tool.status+']\r\n'+delta+'\r\n');
      }
      require('./message-timeline.cjs').record(this.state);
      this.update();return;
    }
    if(message.id!==undefined)this.send({id:message.id,error:{code:-32601,message:'ai-team does not provide this client operation.'}});
  }
  async initialize() {
    const clientCapabilities = { fs: { readTextFile: false, writeTextFile: false }, terminal: false };
    if (this.approvals && this.chatId && !this.role.modelFingerprint) {
      clientCapabilities.elicitation = { form: {} };
    }
    if (this.role.engine === 'cursor') clientCapabilities._meta = { parameterizedModelPicker: true };
    const result=await this.call('initialize',{protocolVersion:1,clientInfo:{name:'ai-team',title:'ai-team',version:'0.1.0'},clientCapabilities});
    if(result?.protocolVersion!==1)throw new Error(this.role.engine==='custom-acp'?'此 Agent 的 ACP 版本不兼容，请使用支持 ACP v1 的版本。':'The agent uses an unsupported ACP protocol version.');
    this.capabilities=result.agentCapabilities || {};
    this.agentName=result.agentInfo?.name;
    return result;
  }
  async session(cwd,mcp,previous) {
    const servers=[];
    const skipped = [];
    for(const [name,value] of Object.entries(mcp || {})){
      if(value.command)servers.push({name,command:value.command,args:value.args || [],env:Object.entries(value.env || {}).map(([name,value])=>({name,value}))});
      else if(this.capabilities.mcpCapabilities?.http)servers.push({type:'http',name,url:value.url,headers:Object.entries(value.headers || {}).map(([name,value])=>({name,value}))});
      else if(this.role.engine==='custom-acp')skipped.push(name);
      else throw new Error('This agent cannot load project HTTP MCP endpoints through ACP. Disable project location tools or use a supported agent.');
    }
    if (skipped.length) {
      this.state.note = '此 ACP Agent 未声明 HTTP MCP 支持，已略过这些端点：' + skipped.join(', ');
      terminal(this.state, '\r\n' + this.state.note + '\r\n');
      this.update();
    }
    let method='session/new',restored=false,fallback='';
    if(previous?.id){if(this.capabilities.sessionCapabilities?.resume)method='session/resume';else if(this.capabilities.loadSession)method='session/load';else fallback='resume_unsupported';}
    let result;try{this.replaying=method==='session/load'||(this.role.engine==='custom-acp'&&method==='session/resume');result=await this.call(method,{cwd,mcpServers:servers,...(method!=='session/new'?{sessionId:previous.id}:{})});restored=method!=='session/new';}
    catch (error) {
      // Cursor reports a missing ACP session as Invalid params with a matching session ID in error.data.
      const cursorSessionMissing = this.role.engine === 'cursor' && method === 'session/load' &&
        error.rpcCode === -32602 && error.rpcDetail === `Session "${previous.id}" not found`;
      if (method === 'session/new' || (error.rpcCode !== -32002 && !cursorSessionMissing)) throw error;
      fallback = 'session_missing';
      result = await this.call('session/new', {cwd,mcpServers:servers});
    }
    finally{this.replaying=false;}
    const sessionId=result?.sessionId||(restored?previous.id:'');if(!sessionId)throw new Error(this.role.engine==='custom-acp'?'ACP Agent 未创建会话。请检查 Agent 配置和任务输出。':'The agent did not create a session.');if(restored&&sessionId!==previous.id){const error=new Error(this.role.engine==='custom-acp'?'ACP Agent 恢复了不同的会话。请检查任务输出，必要时重置原生会话。':'The agent returned a different session while resuming.');error.code='NATIVE_SESSION_MISMATCH';throw error;}this.sessionId=sessionId;return {...(restored?previous.metadata||{}:{}),...result,sessionId,restored,fallback};
  }
  async catalogModelOptions(session, requested = '') {
    let options = session.configOptions;
    const select = options?.find(option => option.category === 'model' || option.id === 'model');
    let modelId = select?.currentValue || session.models?.currentModelId;
    if (requested && requested !== modelId) {
      const choices = (select?.options || []).flatMap(item => item.options || [item]);
      let result;
      try {
        if (choices.some(choice => choice.value === requested)) {
          result = await this.call('session/set_config_option', { sessionId: session.sessionId, configId: select.id, value: requested });
        } else if (session.models?.availableModels?.some(model => model.modelId === requested)) {
          result = await this.call('session/set_model', { sessionId: session.sessionId, modelId: requested });
        }
      } catch (error) {
        if (![-32601, -32602].includes(error.rpcCode)) throw error;
      }
      if (Array.isArray(result?.configOptions)) {
        options = result.configOptions;
        modelId = requested;
      }
    }
    const effort = reasoningOption(options);
    const efforts = effort ? {
      efforts: effort.options.flatMap(item => item.options || [item]).map(item => item.value),
      defaultEffort: effort.currentValue,
    } : Array.isArray(options) && ['antigravity', 'custom-acp', 'kimi', 'dsh'].includes(this.role.engine)
      ? { efforts: [] } : {};
    return { modelId, options, efforts };
  }

  async configure(session) {
    if (this.role.engine === 'dsh') return this.configureDsh(session);
    if (this.role.engine === 'cursor') return this.configureCursor(session);
    const strict=this.role.engine==='antigravity', custom=this.role.engine==='custom-acp';
    const kimiEffort=this.role.engine==='kimi' && this.role.effort;
    if(!strict&&!custom&&!session.restored&&!kimiEffort)return;
    let options=session.configOptions || [];
    const select=async(option,value)=>{
      const choices=(option.options || []).flatMap(item=>item.options || [item]);
      if(!choices.some(choice=>choice.value===value))throw new Error('The account does not offer the selected '+option.id+' value. Refresh the model/settings list.');
      const result=await this.call('session/set_config_option',{sessionId:this.sessionId,configId:option.id,value});if(result?.configOptions)options=result.configOptions;
    };
    if (custom && this.agentName === 'minimax-code' && this.role.permission !== 'read-only') {
      const permission = options.find(option => option.id === 'permissionMode');
      const mode = this.role.permission === 'danger-full-access' ? 'bypassPermissions' : 'auto';
      if (permission?.currentValue !== mode) {
        if (permission?._meta?.['minimax-code/scope'] !== 'process'
            || !permission.options?.some(choice => choice.value === mode)) {
          throw new Error('当前 MiniMax Code CLI 无法为本次运行应用角色权限。请更新官方 CLI 后重试。');
        }
        await select(permission, mode);
      }
    }
    if (this.role.model || (custom && session.restored && session.previousSettings?.model)) {
      const model = options.find(option => option.category === 'model' || option.id === 'model');
      const choices = (model?.options || []).flatMap(item => item.options || [item]);
      const available = session.models?.availableModels || [];
      const requested = this.role.model;
      if (custom && !requested) throw new Error('请重置此角色的原生会话，以恢复 Agent 的默认模型。');
      if ((custom || kimiEffort) && (model?.currentValue || session.models?.currentModelId) === requested) {
        this.state.actualModel = requested;
      } else if (model && choices.some(choice => choice.value === requested)) {
        await select(model, requested);
      } else if (available.some(model => model.modelId === requested) || (custom && !choices.length && !available.length)) {
        try {
          const result = await this.call('session/set_model', { sessionId: this.sessionId, modelId: requested });
          if (result?.configOptions) options = result.configOptions;
        } catch (error) {
          if (!custom) throw error;
          throw new Error('ACP Agent 无法应用模型 ' + requested + '。请核对模型 ID，或在 Agent 自身的配置中选好模型并留空此项。\n' + error.message, {cause:error});
        }
      } else if (custom) {
        throw new Error('此 ACP Agent 未提供模型 ' + requested + '。请刷新列表或留空使用默认模型。');
      } else if (strict || session.previousSettings?.model !== requested) {
        throw new Error(strict ? 'Antigravity did not offer the selected model to this client. Refresh the model list.' : 'This agent cannot apply the changed model to its restored session. Reset this role native session to use the new setting.');
      }
    }
    if(this.role.effort){const effort=reasoningOption(options);if(!effort){if(strict||session.previousSettings?.effort!==this.role.effort)throw new Error('此智能体未提供当前模型的推理强度选项。请刷新模型列表或改用默认设置。');}else await select(effort,this.role.effort);}
    if (this.role.permission === 'read-only' && (strict || custom)) {
      const readOnly = ['plan', 'ask', 'read-only'];
      const mode = session.modes?.availableModes?.find(mode => readOnly.includes(mode.id));
      const option = options.find(option => option.category === 'mode' || option.id === 'mode');
      const choice = (option?.options || []).flatMap(item => item.options || [item]).find(item => readOnly.includes(item.value));
      if (strict && mode) {
        await this.call('session/set_mode', { sessionId: this.sessionId, modeId: mode.id });
      } else if (choice) {
        if (option.currentValue !== choice.value) await select(option, choice.value);
      } else if (mode) {
        if (session.modes.currentModeId !== mode.id) await this.call('session/set_mode', { sessionId: this.sessionId, modeId: mode.id });
      } else if (!(strict && this.role.modelFingerprint)) {
        throw new Error(custom ? '此 ACP Agent 未提供只读模式。请选择标准权限，或使用支持只读模式的 Agent。' : 'Antigravity cannot enforce a read-only ACP mode here. Select standard agent permissions or use its supported native mode.');
      }
    }
  }
  async configureDsh(session) {
    let options = session.configOptions || [];
    const select = async (option, value, label) => {
      if (!option?.options?.flatMap(item => item.options || [item]).some(item => item.value === value)) {
        throw new Error('DeepSeek Harness 未提供所选' + label + '。请刷新模型列表或检查 DSH 服务配置。');
      }
      if (option.currentValue === value) return;
      const result = await this.call('session/set_config_option', { sessionId: this.sessionId, configId: option.id, value });
      if (!Array.isArray(result?.configOptions) || result.configOptions.find(entry => entry.id === option.id)?.currentValue !== value) {
        throw new Error('DeepSeek Harness 未确认所选' + label + '。');
      }
      options = result.configOptions;
    };
    const model = options.find(option => option.category === 'model' || option.id === 'model');
    if (this.role.model) {
      await select(model, this.role.model, '模型');
      this.state.actualModel = this.role.model;
    } else if (session.restored && session.previousSettings?.model) {
      throw new Error('请重置此角色的原生会话，以恢复 DeepSeek Harness 的默认模型。');
    }
    if (this.role.effort) await select(reasoningOption(options), this.role.effort, '推理强度');
    else if (session.restored && session.previousSettings?.effort) {
      const effort = reasoningOption(options);
      if (effort?.options?.some(option => option.value === '')) await select(effort, '', '默认推理强度');
      else throw new Error('请重置此角色的原生会话，以恢复 DeepSeek Harness 的默认推理强度。');
    }
  }
  async configureCursor(session) {
    const requested = parseCursorModel(this.role.model);
    let options = session.configOptions || [];
    const modelOption = options.find(option => option.category === 'model' || option.id === 'model');
    let selected = modelOption?.currentValue || session.models?.currentModelId;
    const matchModel = values => {
      if (values.includes(this.role.model)) return { id: this.role.model };
      if (!requested.parameters.size) {
        const variants = values.filter(value => parseCursorModel(value).id === requested.id);
        return variants.length === 1 ? { id: variants[0] } : undefined;
      }
      // Only use a flat variant the current session explicitly advertises. Do not
      // silently downgrade reasoning, speed, or model family.
      const effort = requested.parameters.get('reasoning_effort');
      const fast = requested.parameters.get('fast');
      if ([...requested.parameters.keys()].some(key => !['reasoning_effort', 'fast', 'context'].includes(key)) ||
          (effort !== undefined && !/^(none|minimal|low|medium|high|xhigh|extra-high|max)$/.test(effort)) ||
          (fast !== undefined && !['true', 'false'].includes(fast))) return;
      const id = requested.id + (effort ? '-' + effort : '') + (fast === 'true' ? '-fast' : '');
      if (values.includes(id)) return { id, unappliedContext: requested.parameters.get('context') };
    };
    let unappliedContext;
    if (requested.id && modelOption) {
      const choices = modelOption.options.flatMap(item => item.options || [item]);
      const parameterized = choices.some(choice => choice.value === requested.id);
      const match = parameterized ? { id: requested.id } : matchModel(choices.map(choice => choice.value));
      const target = match?.id;
      unappliedContext = match?.unappliedContext;
      if (!target) {
        throw new Error('Cursor 未提供此模型或变体。请刷新列表并重新选择。');
      }
      const set = async (option, value) => {
        if (!option?.options?.flatMap(choice => choice.options || [choice]).some(choice => choice.value === value)) {
          throw new Error('Cursor 未提供请求的模型参数值（' + value + '）。请刷新模型列表。');
        }
        if (option.currentValue === value) return;
        const result = await this.call('session/set_config_option', { sessionId: this.sessionId, configId: option.id, value });
        options = result?.configOptions || [];
        if (options.find(item => item.id === option.id)?.currentValue !== value) {
          throw new Error('Cursor 未确认应用模型设置（' + option.id + '=' + value + '）。请查看任务输出。');
        }
      };
      await set(modelOption, target);
      if (parameterized) {
        for (const [id, value] of requested.parameters) {
          await set(options.find(option => option.id === id && ['thought_level', 'model_config'].includes(option.category)), value);
        }
        for (const [id, value] of requested.parameters) {
          if (options.find(option => option.id === id)?.currentValue !== value) {
            throw new Error('Cursor 返回的最终模型设置与请求不一致（' + id + '=' + value + '）。');
          }
        }
      }
      selected = target;
    } else if (requested.id && selected !== this.role.model) {
      const match = matchModel((session.models?.availableModels || []).map(model => model.modelId));
      const target = match?.id;
      unappliedContext = match?.unappliedContext;
      if (!target) {
        throw new Error('Cursor 无法确认此模型。请刷新列表并重新选择。');
      }
      if (selected !== target) await this.call('session/set_model', { sessionId: this.sessionId, modelId: target });
      selected = target;
    }
    if (!selected) return;
    const confirmed = parseCursorModel(selected);
    for (const option of options) {
      if (['thought_level', 'model_config'].includes(option.category) && option.currentValue) {
        confirmed.parameters.set(option.id, option.currentValue);
      }
    }
    this.state.actualModel = confirmed.id;
    if (unappliedContext) {
      const note = 'Cursor 当前只提供模型档位 ' + confirmed.id + '，无法单独指定 ' + unappliedContext + ' 上下文；本轮使用该档位的默认上下文。';
      this.state.note = [this.state.note, note].filter(Boolean).join('\n');
      terminal(this.state, '\r\n' + note + '\r\n');
    }
    terminal(this.state, '\r\n[Cursor confirmed session model] ' + formatCursorModel(confirmed.id, confirmed.parameters) + '\r\n');
    this.update();
  }
  trackBackgroundCommand(item) {
    const commands = this.backgroundCommands;
    const { toolCallId } = item;
    if (!commands || !toolCallId) return;
    const calls = this.backgroundToolCalls;
    if (['completed', 'failed', 'cancelled'].includes(item.status)) {
      calls.delete(toolCallId);
    } else {
      const previous = calls.get(toolCallId);
      const input = { ...item.args, ...item.rawInput };
      const call = {
        name: item.name ?? previous?.name,
        status: item.status ?? previous?.status,
        persistent: input.IsDaemon ?? input.RunPersistent ?? previous?.persistent,
      };
      calls.set(toolCallId, call);
      if (call.name === 'run_command' && call.status === 'in_progress' && call.persistent !== true) {
        commands.add(toolCallId);
        return;
      }
    }
    if (commands.delete(toolCallId) && !commands.size) this.backgroundWaiter?.resolve();
  }
  async waitForBackgroundCommands(signal) {
    signal.throwIfAborted();
    if(this.closed)throw this.closeError;
    if(!this.backgroundCommands.size)return;
    const waiter=Promise.withResolvers();
    const abort=addAbortListener(signal,()=>waiter.reject(signal.reason));
    const timeout = setTimeout(() => {
      const error = new Error('等待 Antigravity 后台命令已超过 30 分钟，仍未收到退出结果。请查看任务输出，确认后再重试。');
      error.code = 'AGY_BACKGROUND_TIMEOUT';
      waiter.reject(error);
    }, backgroundWaitTimeoutMs);
    this.backgroundWaiter=waiter;
    try{await waiter.promise;}
    finally{clearTimeout(timeout);abort[Symbol.dispose]();this.backgroundWaiter=null;}
  }
  async prompt(text, { workflowSignal } = {}) {
    if (this.role.engine === 'antigravity' && workflowSignal) {
      this.backgroundCommands = new Set();
      this.backgroundToolCalls = new Map();
      text += '\n\n' + workflowCommandInstructions;
    }
    let start=this.state.text.length;
    try{
      let result=await this.promptTurn(text);
      const turns = [result.usage];
      let continuations=0;
      while(result.stopReason==='end_turn' && (this.backgroundAtTurnEnd || this.backgroundCommands?.size)){
        this.state.activity='Waiting for background commands';
        terminal(this.state,'\r\n[Antigravity] Waiting for background command exit results.\r\n');
        this.update();
        try{await this.waitForBackgroundCommands(workflowSignal);}
        catch(error){
          if(workflowSignal.aborted || error.code === 'AGY_BACKGROUND_TIMEOUT')throw error;
          throw new Error('Antigravity 在后台命令结束前断开，无法确认命令结果。',{cause:error});
        }
        // A new background command can arrive right after a previous one exits.
        if(this.backgroundCommands.size)continue;
        workflowSignal.throwIfAborted();
        if(continuations===maxBackgroundContinuations)throw new Error('后台命令已结束，但 Antigravity 多次续接后仍未确认步骤结果。请查看任务输出后继续。');
        continuations++;
        this.state.activity='Verifying background results';
        terminal(this.state,'\r\n[Antigravity] Verifying background results in the same session.\r\n');
        if(this.state.text)this.state.text+='\n\n';
        start=this.state.text.length;
        this.update();
        result=await this.promptTurn(backgroundContinuation);
        turns.push(result.usage);
      }
      if(continuations && (result.stopReason!=='end_turn' || !this.state.text.slice(start).trim())){
        throw new Error('后台命令已结束，但 Antigravity 未返回验收结果。请查看任务输出后继续。');
      }
      if (this.role.engine === 'antigravity') applyAntigravityUsage(this.state, turns);
      this.state.completed=true;
      this.update();
      return result;
    } finally {
      this.backgroundCommands=null;
      this.backgroundToolCalls=null;
    }
  }
  async promptTurn(text) {
    this.contextPromptActive=true;
    let result;
    try{ result=await this.call('session/prompt',{sessionId:this.sessionId,prompt:[{type:'text',text}]},0); }
    finally{this.contextPromptActive=false;}
    const meta=result?._meta || {};
    if(meta['codebuddy.ai/errorMessage']||/^FAILED_/.test(meta['codebuddy.ai/outcome'] || '')){
      const raw=meta['codebuddy.ai/errorMessage'];let detail;try{detail=typeof raw==='string'?JSON.parse(raw):raw;}catch{}
      const auth=detail?.data?.category==='auth'||/authentication required|not authenticated|not logged in/i.test(detail?.message || String(raw || ''));
      const error=new Error(auth?'Official agent account authentication is unavailable. The desktop login may require its own credential broker.':'The official agent reported a failed model request. The submitted message and partial output are preserved.');
      if(auth)error.code=this.role.engine==='workbuddy'?'WORKBUDDY_DESKTOP_AUTH_UNAVAILABLE':'VENDOR_LOGIN_REQUIRED';throw error;
    }
    if(!['end_turn','refusal'].includes(result?.stopReason))throw new Error((this.role.engine==='custom-acp'
      ? 'ACP Agent 提前结束了回合。请查看任务输出。停止原因：'
      : 'Agent stopped before completing its turn: ')+(result?.stopReason || 'unknown'));
    return result;
  }
  close(error=new Error('Agent protocol closed.')){if(this.closed)return;this.closed=true;this.closeError=error;for(const cancel of this.interactionCancels?.values()||[]){try{cancel();}catch{}}this.interactionCancels?.clear();this.backgroundWaiter?.reject(error);for(const request of this.pending.values()){clearTimeout(request.timer);request.reject(error);}this.pending.clear();}
}
// Fingerprint probes use their own empty workspace plus Antigravity's terminal sandbox.
const fingerprintAcpFlags = role => role.modelFingerprint && role.engine === 'antigravity'
  ? ['--sandbox', '--include-default-customizations=false', '--disable-telemetry'] : [];
module.exports={AcpClient,requestTimeout,fingerprintAcpFlags};
