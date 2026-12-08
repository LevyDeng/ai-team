const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run({window,store,app,directory,services,js,errors}){
  const executable=path.join(__dirname,'../test/fixtures/acp-session-agent.cjs'),base=store.state.roles[0],roleA=store.saveRole({...base,id:undefined,name:'Session Fixture A',engine:'codebuddy',provider:'native',model:'fixture-model',permission:'read-only',allowLocationTools:false,executable}),roleB=store.saveRole({...base,id:undefined,name:'Session Fixture B',engine:'codebuddy',provider:'native',model:'fixture-model',permission:'read-only',allowLocationTools:false,executable}),project=store.state.projects[0],chat=store.createChat({projectId:project.id,name:'Native Session Fixture',roleIds:[roleA.id,roleB.id]}),backend=path.join(directory,'native-session-backend');
  services.network.environmentFor=async(_role,env)=>env;const prepare=services.agents.prepareLocal.bind(services.agents);services.agents.prepareLocal=async(...args)=>{const value=await prepare(...args);value.env.RELAY_NATIVE_SESSION_FIXTURE_DIR=backend;return value;};
  const until=async predicate=>{for(let i=0;i<150;i++){if(await predicate())return;await wait(100);}throw new Error('Native session GUI fixture timed out.');};
  await js(`(async()=>{state=await api.snapshot();projectId=${JSON.stringify(project.id)};chatId=${JSON.stringify(chat.id)};activateChat();})()`);
  const send=async(role,text)=>{await js(`api.send({chatId:${JSON.stringify(chat.id)},roleId:${JSON.stringify(role.id)},text:${JSON.stringify(text)},rounds:1,autoStop:false})`);await until(()=>!services.running.has(chat.id));const result=chat.messages.findLast(m=>m.kind==='assistant'&&m.roleId===role.id);assert.equal(result.status,'complete',result.note);return result;};
  const first=await send(roleA,'SESSION_GUI_FIRST_MARKER'),idA=first.agentSessionId;assert(idA);
  store.message(chat.id,{kind:'assistant',roleId:roleB.id,roleName:roleB.name,text:'SESSION_GUI_NEW_PEER_MARKER',status:'complete'});
  const second=await send(roleA,'SESSION_GUI_SECOND_MARKER');assert.equal(second.agentSessionId,idA);assert.equal(second.nativeSession.mode,'resumed');const native=JSON.parse(fs.readFileSync(path.join(backend,idA+'.json'),'utf8'));assert.equal(native.inputs.length,2);assert(native.inputs[1].includes('SESSION_GUI_NEW_PEER_MARKER'));assert(!native.inputs[1].includes('SESSION_GUI_FIRST_MARKER'));
  const peer=await send(roleB,'SESSION_GUI_B_FIRST_MARKER');assert.notEqual(peer.agentSessionId,idA);const idB=peer.agentSessionId;
  await until(()=>js('document.querySelector("#messages").textContent.includes("沿用原生会话")'));
  fs.writeFileSync(path.join(directory,'native-session-chat.png'),(await window.webContents.capturePage()).toPNG());
  await js(`openChatRole(${JSON.stringify(roleA.id)});document.querySelector('#chat-session-reset').scrollIntoView({block:'center'});`);await wait(150);assert((await js('document.querySelector("#chat-native-session").textContent')).includes(idA));fs.writeFileSync(path.join(directory,'native-session-settings.png'),(await window.webContents.capturePage()).toPNG());
  services.running.set(chat.id,{controller:new AbortController(),roleIds:[roleA.id],roleId:roleA.id,round:1,rounds:1});assert.equal(await js(`api['chat-session-reset'](${JSON.stringify(chat.id)},${JSON.stringify(roleA.id)}).then(()=>false,e=>e.message.includes('请先暂停讨论'))`),true);services.running.delete(chat.id);
  Object.assign(chat.nativeSessions[roleA.id],{lastContextTokens:165000,lastTurnRequests:42,contextCompacted:true});
  store.saveChat({...chat,moderatorRoleId:roleB.id});
  await js('(async()=>{state=await api.snapshot();activateChat();})()');
  assert.equal(await js(`document.querySelector('#participants [data-chat-role="${roleA.id}"] .avatar-context.is-high').textContent`),'165k');
  await js(`openChatRole(${JSON.stringify(roleA.id)})`);
  assert.match(await js('document.querySelector("#chat-context-meter").textContent'),/165k.*42.*内置压缩/u);
  assert.equal(await js('document.querySelector("#chat-session-slim").disabled'),false);
  const count=chat.messages.length;await js('document.querySelector("#chat-session-reset").click()');await until(()=>!chat.nativeSessions[roleA.id]);assert.equal(chat.messages.length,count);assert.equal(chat.nativeSessions[roleB.id].id,idB);await js('document.querySelector("#dialog-close").click()');
  const rebuilt=await send(roleA,'SESSION_GUI_REBUILD_MARKER');assert.notEqual(rebuilt.agentSessionId,idA);assert(fs.existsSync(path.join(backend,idA+'.json')));assert.equal(chat.nativeSessions[roleB.id].id,idB);assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(directory,'native-session-checks.json'),JSON.stringify({passed:true,checks:['same native ID reused','peer delta delivered without old task duplication','separate roles isolated','visible session reuse badge','manual reset retains history and other role session','reset blocked during active job','rebuild preserves original native files','no real model request'],consoleErrors:errors},null,2));app.exit(0);
}
module.exports={run};
