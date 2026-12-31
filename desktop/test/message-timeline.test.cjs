const test=require('node:test');
const assert=require('node:assert/strict');
const {record,blocks}=require('../workbench/message-timeline.cjs');
const {parseEvent}=require('../workbench/agents.cjs');
const {AcpClient}=require('../workbench/acp-client.cjs');

test('Codex tool updates stay at the original position and partial text is not duplicated',()=>{
  const state={text:'',activities:[]};
  const accept=(type,item)=>{parseEvent('codex',{type,item},state,()=>{});record(state);};
  accept('item.completed',{id:'a',type:'reasoning',text:'plan'});
  const tool={id:'b',type:'command_execution',command:'echo test'};
  accept('item.started',tool);
  record(state,'mid');
  accept('item.completed',{id:'c',type:'agent_message',text:'mid'});
  accept('item.completed',{...tool,exit_code:1});
  accept('item.completed',{id:'d',type:'reasoning',text:'retry'});
  accept('item.completed',{id:'e',type:'agent_message',text:'end'});
  const rows=blocks(state,state);
  assert.deepEqual(rows.map(x=>x.kind),['thinking','tool','text','thinking','text']);
  assert.equal(rows[1].status,'failed');
  assert.equal(state.text.slice(rows[4].start).trim(),'end');
  assert.equal(blocks(state,{...state,text:'filtered'}),undefined);
});

test('ACP deltas merge and preserve ordering around a tool',()=>{
  const client=Object.assign(Object.create(AcpClient.prototype),{state:{text:''},role:{engine:'antigravity'},update(){}});
  function send(sessionUpdate,text) {
    client.notification({method:'session/update',params:{update:{sessionUpdate,content:{type:'text',text},toolCallId:'t',title:'tool'}}});
  }
  send('agent_thought_chunk','a');send('agent_thought_chunk','b');send('tool_call');
  send('agent_message_chunk','c');send('agent_message_chunk','d');
  assert.deepEqual(blocks(client.state,client.state).map(x=>x.kind),['thinking','tool','text']);
});

test('ACP replaces content snapshots, retaining output on status-only events',()=>{
  const client=Object.assign(Object.create(AcpClient.prototype),{state:{text:''},role:{engine:'antigravity'},update(){}});
  const send=(toolCallId,data)=>client.notification({method:'session/update',params:{update:{sessionUpdate:'tool_call_update',toolCallId,...data}}});
  const content=text=>[{type:'content',content:{type:'text',text}}];
  send('a',{content:content('alpha')});
  send('b',{rawOutput:{stdout:'beta',exitCode:2}});
  send('a',{content:content('alpha\nmore')});
  send('a',{status:'completed'});
  assert.deepEqual(client.state.activities.map(t=>t.output),['alpha\nmore','beta']);
  assert.equal(client.state.terminal.match(/alpha/g).length,1);
  const rows=blocks(client.state,client.state);
  assert.equal(rows[0].outputLines,2);
  assert.equal(rows[1].exitCode,2);
  assert.doesNotMatch(JSON.stringify(rows),/alpha|beta/);
  send('a',{content:[]});
  assert.equal(client.state.activities[0].output,'');
});

test('a large command keeps a UTF-8 safe tail and a lightweight timeline',()=>{
  const state={text:''};
  const output='start'+'語'.repeat(24000)+'end';
  for(const type of ['item.updated','item.completed']){
    parseEvent('codex',{type,item:{type:'command_execution',id:'long',aggregated_output:output}},state,()=>{});
    record(state);
  }
  const [tool]=state.activities;
  assert(tool.outputTruncated && Buffer.byteLength(tool.output)<=32768);
  assert(tool.output.endsWith('end')&&!tool.output.includes('�'));
  assert.equal(state.terminal.match(/end/g).length,1);
  assert.equal(blocks(state,state)[0].id,'long');
  assert(!JSON.stringify(blocks(state,state)).includes('語'));
});
