const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../workbench/store.cjs');
const { effectiveRole, historyFor } = require('../workbench/conversations.cjs');
const { buildPrompt, parseEvent } = require('../workbench/agents.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-conversations-'));
  t.after(() => fs.rmSync(directory, { recursive:true, force:true }));
  const store = new Store(directory, directory), project = store.state.projects[0];
  return { store, project, directory, roles:store.state.roles };
}
test('Model and effort are frozen per chat, persist, and do not mutate role defaults or another chat', t => {
  const { store, project, directory, roles } = fixture(t);
  const role = store.saveRole({ ...roles[0], model:'default-model', effort:'medium' });
  const a = store.createChat({ projectId:project.id, roleIds:[role.id] });
  const b = store.createChat({ projectId:project.id, roleIds:[role.id] });
  store.saveChatRole(a.id, role.id, { model:'chat-a-model', effort:'high' });
  const updated = store.saveRole({ ...role, model:'new-default', effort:'low' });
  assert.equal(effectiveRole(a, updated).model, 'chat-a-model');
  assert.equal(effectiveRole(b, updated).model, 'default-model');
  assert.equal(updated.model, 'new-default');
  const c = store.createChat({ projectId:project.id, roleIds:[role.id] });
  assert.equal(effectiveRole(c, updated).model, 'new-default');
  const reopened = new Store(directory,directory);
  assert.deepEqual(reopened.get('chats',a.id).roleSettings[role.id], { model:'chat-a-model', effort:'high' });
  assert.throws(() => store.saveChatRole(a.id, roles[1].id, { model:'other', effort:'' }), /participant/);
});

test('Explicit model sync updates overrides across projects once without replacing other settings or history', t => {
  const {store, project, directory, roles} = fixture(t);
  const role = store.saveRole({...roles[0], model:'old-model', effort:'medium'});
  const peer = store.saveRole({...roles[2], name:role.name, model:'old-model'});
  const other = store.saveProject({name:'Other project', directories:project.directories, roleIds:[role.id]});
  const direct = store.createChat({projectId:project.id, roleIds:[role.id]});
  const group = store.createChat({projectId:other.id, roleIds:[role.id, peer.id], moderatorRoleId:role.id});
  const flow = store.createChat({projectId:other.id, roleIds:[role.id]}, {workflow:{status:'paused'}});
  const inherited = store.createChat({projectId:project.id, roleIds:[role.id]});
  const archived = store.createChat({projectId:project.id, roleIds:[role.id, peer.id]}, {disbandedAt:1});
  store.saveChatRole(inherited.id, role.id, {model:'', effort:''});
  store.saveChatRole(group.id, role.id, {model:'custom', effort:'high', codexSpeed:'fast',
    nativeCompactTokens:150000, persona:'Chat persona', roleDuty:'Reviewer'});
  group.nativeSessions = {[role.id]:{id:'session', settings:{model:'custom'}}};
  store.message(group.id, {kind:'assistant', roleId:role.id, status:'complete', text:'Earlier answer', model:'custom'});
  const before = structuredClone(group);
  const saved = store.saveRole({...role, model:'new-model'});
  assert.equal(direct.roleSettings[role.id].model, 'old-model');
  store.saveRole(saved, {syncModel:true});
  before.roleSettings[role.id].model = 'new-model';
  assert.deepEqual(group, before);
  assert.equal(effectiveRole(flow, saved).model, 'new-model');
  assert.equal(archived.roleSettings[role.id].model, 'old-model');
  assert.equal(inherited.roleSettings[role.id].model, '');
  assert.equal(effectiveRole(inherited, saved).model, 'new-model');
  store.close();
  const reopened = new Store(directory, directory);
  const later = reopened.saveRole({...reopened.get('roles', role.id), model:'later-model'});
  assert.equal(effectiveRole(reopened.get('chats', direct.id), later).model, 'new-model');
  assert.equal(effectiveRole(reopened.get('chats', group.id), later).model, 'new-model');
  assert.equal(effectiveRole(reopened.get('chats', inherited.id), later).model, 'later-model');
  reopened.close();
});

test('Model sync updates pending messages and scheduled guest mentions but skips dispatch in progress', t => {
  const {store, project, roles} = fixture(t);
  const [role, peer] = roles;
  const chat = store.createChat({projectId:project.id, roleIds:[peer.id]});
  const value = () => ({roleIds:[role.id,peer.id], files:[], text:'Pending input', roleSettings:{
    [role.id]:{model:'', effort:'high', persona:'Guest'}, [peer.id]:{model:'peer-model'},
  }});
  chat.inputQueue = [{id:'waiting', state:'pending', value:value()}, {id:'busy', state:'dispatching', value:value()}];
  chat.scheduledTasks = [{id:'later', kind:'message', at:Date.now()+60000, value:value()}];
  store.saveRole({...role, model:'next-model'});
  assert.deepEqual(chat.inputQueue[0].value, value());
  assert.deepEqual(chat.scheduledTasks[0].value, value());
  store.saveRole({...role, model:'next-model'}, {syncModel:true});
  const expected = value();
  expected.roleSettings[role.id].model = 'next-model';
  const persisted = store.persisted().chats.find(row => row.id === chat.id);
  assert.deepEqual(persisted.inputQueue[0].value, expected);
  assert.deepEqual(persisted.inputQueue[1].value, value());
  assert.deepEqual(persisted.scheduledTasks[0].value, expected);
  assert.equal(persisted.roleSettings[role.id], undefined);
});

test('Model sync validates the target and restores the whole workspace if persistence fails', t => {
  const {store, project, roles} = fixture(t);
  const role = store.saveRole({...roles[0], model:'old-model'});
  const chat = store.createChat({projectId:project.id, roleIds:[role.id]});
  chat.inputQueue = [{id:'waiting', state:'pending', value:{roleSettings:{[role.id]:{model:'queue-model'}}}}];
  store.save();
  const before = store.snapshot();
  for (const changes of [{engine:'zcode'}, {id:undefined}, {model:'x'.repeat(201)}, {provider:'openai',model:''}]) {
    assert.throws(() => store.saveRole({...role,...changes}, {syncModel:true}));
  }
  t.mock.method(store, 'save', () => { throw new Error('Disk full'); }, {times:1});
  assert.throws(() => store.saveRole({...role,model:'replacement'}, {syncModel:true}), /Disk full/);
  assert.deepEqual(store.snapshot(), before);
  store.saveRole({...role,model:''}, {syncModel:true});
  assert.equal(chat.roleSettings[role.id].model, '');
  assert.equal(chat.inputQueue[0].value.roleSettings[role.id].model, '');
});

test('Blank chat selections inherit role defaults while explicit selections remain independent', t=>{
  const {store,project,roles,directory}=fixture(t);
  const chat=store.createChat({projectId:project.id,roleIds:[roles[0].id]});
  store.saveChatRole(chat.id,roles[0].id,{model:'',effort:''});
  const role=store.saveRole({...roles[0],model:'role-default-model',effort:'high'});
  assert.equal(effectiveRole(chat,role).model,'role-default-model');assert.equal(effectiveRole(chat,role).effort,'high');
  const reopened=new Store(directory,directory);assert.equal(effectiveRole(reopened.get('chats',chat.id),role).model,'role-default-model');
  store.saveChatRole(chat.id,role.id,{model:'explicit-model',effort:''});
  assert.equal(effectiveRole(chat,role).model,'explicit-model');assert.equal(effectiveRole(chat,role).effort,'high');
  const updated=store.saveRole({...role,model:'updated-role-default',effort:'low'});
  assert.equal(effectiveRole(chat,updated).model,'explicit-model');assert.equal(effectiveRole(chat,updated).effort,'low');
});

test('Codex speed defaults to the role and can be overridden or cleared independently in each chat', t=>{
  const {store,project,roles,directory}=fixture(t);
  const role=store.saveRole({...roles[0],engine:'codex',provider:'native',codexSpeed:'fast'});
  const a=store.createChat({projectId:project.id,roleIds:[role.id]});
  const b=store.createChat({projectId:project.id,roleIds:[role.id]});
  const settings={model:'',effort:''};
  store.saveChatRole(a.id,role.id,{...settings,codexSpeed:'default'});
  store.saveChatRole(a.id,role.id,{...settings,effort:'high'});
  const reopened=new Store(directory,directory);
  const savedRole=reopened.get('roles',role.id);
  assert.equal(savedRole.codexSpeed,'fast');
  assert.equal(effectiveRole(reopened.get('chats',a.id),savedRole).codexSpeed,'default');
  assert.equal(effectiveRole(reopened.get('chats',b.id),savedRole).codexSpeed,'fast');
  const restored=reopened.saveChatRole(a.id,role.id,{...settings,codexSpeed:''});
  assert.equal(effectiveRole(restored,savedRole).codexSpeed,'fast');
  const cleared=reopened.saveRole({...savedRole,codexSpeed:''});
  assert.equal(effectiveRole(restored,cleared).codexSpeed,'');
  assert.throws(()=>reopened.saveRole({...cleared,provider:'deepseek',codexSpeed:'fast'}));
  reopened.close();
});

test('Whitespace defaults resolve consistently and chat settings cannot override account or permissions',()=>{
  const role={id:'fixture',model:'role-model',effort:'high',codexLoginSource:'desktop',permission:'read-only'};
  const selected=effectiveRole({roleSettings:{fixture:{model:'  ',effort:' ',codexLoginSource:'isolated',permission:'danger-full-access'}}},role);
  assert.equal(selected.model,'role-model');assert.equal(selected.effort,'high');assert.equal(selected.permission,'read-only');assert.equal(selected.codexLoginSource,'desktop');
});
test('Personas are copied at join, persist, and can be cleared independently', t => {
  const { store, project, directory, roles } = fixture(t);
  const role = store.saveRole({ ...roles[0], persona: 'Original persona', examples: 'Original example' });
  const chat = store.createChat({ projectId: project.id, roleIds: [role.id, roles[1].id] });
  const changed = store.saveRole({ ...role, persona: 'Updated template', examples: 'Updated example' });
  const other = store.createChat({ projectId: project.id, roleIds: [role.id] });
  assert.equal(effectiveRole(chat, changed).persona, 'Original persona');
  assert.equal(effectiveRole(other, changed).persona, 'Updated template');
  store.saveChatRole(chat.id, role.id, { model: '', effort: '', persona: '', examples: 'Chat-only example' });
  store.saveChatRole(chat.id, role.id, { model: 'model-change-only', effort: '' });
  const reopened = new Store(directory, directory);
  const saved = reopened.get('chats', chat.id);
  const prompt = buildPrompt(effectiveRole(saved, changed), project, saved);
  assert.match(prompt, /Chat-only example/);
  assert.doesNotMatch(prompt, /Original persona|Updated template|Updated example/);
  assert.equal(reopened.get('roles', role.id).examples, 'Updated example');
  reopened.saveChat({ id: chat.id, roleIds: [roles[1].id] });
  reopened.saveChat({ id: chat.id, roleIds: [roles[1].id, role.id] });
  assert.equal(effectiveRole(saved, changed).persona, 'Updated template');
});
test('Legacy chats and newly invited participants gain independent defaults without resetting saved selections', t => {
  const { store, project, directory, roles } = fixture(t);
  roles[0].persona = 'Template at migration';
  const chat = store.createChat({ projectId:project.id, roleIds:[roles[0].id] });
  delete chat.roleSettings; delete chat.rolePersonas; delete chat.relayReplies; store.save();
  const loaded = new Store(directory,directory), old = loaded.get('chats',chat.id);
  assert.equal(old.relayReplies,true); assert.equal(old.roleSettings[roles[0].id].effort,roles[0].effort);
  const updated = loaded.saveRole({ ...roles[0], persona: 'Later template' });
  assert.equal(effectiveRole(old, updated).persona, 'Template at migration');
  loaded.saveChatRole(chat.id,roles[0].id,{model:'retained',effort:'high'});
  loaded.saveChat({id:chat.id,roleIds:roles.slice(0,2).map(r=>r.id)});
  assert.equal(old.roleSettings[roles[0].id].model,'retained');
  assert.equal(old.roleSettings[roles[1].id].model,roles[1].model);
});
test('Independent mode omits peer replies, relay mode includes them, and explicit summary includes every speaker', t => {
  const { store, project, roles } = fixture(t);
  const chat = store.createChat({projectId:project.id,roleIds:roles.slice(0,2).map(r=>r.id)});
  for (const message of [
    {kind:'user',text:'User task',status:'accepted'},
    {kind:'assistant',roleId:roles[0].id,text:'Own history',status:'complete'},
    {kind:'assistant',roleId:roles[1].id,text:'Peer history',status:'complete'},
    {kind:'assistant',roleId:roles[0].id,text:'Incomplete live output',status:'running'},
  ]) store.message(chat.id,message);
  store.saveChatFlow(chat.id,false);
  assert.deepEqual(historyFor(chat,roles[0]).map(m=>m.text),['User task','Own history']);
  assert(!buildPrompt(roles[0],project,chat).includes('Peer history'));
  assert(buildPrompt(roles[0],project,chat,true).includes('Peer history'));
  store.saveChatFlow(chat.id,true);
  assert(historyFor(chat,roles[0]).some(m=>m.text==='Peer history'));
  assert(!historyFor(chat,roles[0]).some(m=>m.status==='running'));
});
test('Roster order can change without losing models or history; invalid reorders are atomic', t => {
  const { store, project, roles } = fixture(t);
  const ids = roles.map(r=>r.id), chat = store.createChat({projectId:project.id,roleIds:ids});
  store.message(chat.id,{kind:'user',text:'Retained task',status:'accepted'});
  const settings = structuredClone(chat.roleSettings);
  store.saveChatOrder(chat.id,[...ids].reverse());
  assert.deepEqual(chat.roleIds,[...ids].reverse()); assert.deepEqual(chat.roleSettings,settings);
  assert.throws(()=>store.saveChatOrder(chat.id,[ids[0],ids[0],ids[2]]),/Reorder/);
  assert.deepEqual(chat.roleIds,[...ids].reverse()); assert.equal(chat.messages[0].text,'Retained task');
});
test('Recoverable errors do not override a completed Codex turn; terminal failures remain failures', () => {
  const state = {text:''}; const emit = ()=>{};
  for (let i=0;i<5;i++) parseEvent('codex',{type:'error',message:'WebSocket retry '+i},state,emit);
  assert(!state.error); assert(!state.completed);
  parseEvent('codex',{type:'item.completed',item:{type:'agent_message',text:'Recovered answer'}},state,emit);
  parseEvent('codex',{type:'turn.completed'},state,emit);
  assert(state.completed); assert.equal(state.error,''); assert.equal(state.text,'Recovered answer');
  assert(state.terminal.includes('WebSocket retry 4'));
  parseEvent('codex',{type:'turn.failed',error:{message:'HTTP transport failed'}},state,emit);
  assert.equal(state.completed,false); assert.equal(state.error,'HTTP transport failed');
});
