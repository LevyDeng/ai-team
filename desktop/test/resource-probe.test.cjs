const assert = require('node:assert/strict');
const {test} = require('node:test');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const {setTimeout:delay} = require('node:timers/promises');
const {Client,Server,utils} = require('ssh2');
const {openProbe} = require('../workbench/resource-probe.cjs');
const {summarize} = require('../workbench/resource-metrics.cjs');
const {receiver} = require('../workbench/resource-remote.cjs');

async function loopback(t,run) {
  const password=randomUUID(), expected=new Set();
  const server=new Server({hostKeys:[utils.generateKeyPairSync('ed25519').private]},connection=>{
    connection.on('authentication', ctx=>ctx.method==='password' && ctx.password===password ? ctx.accept() : ctx.reject())
      .on('session',accept=>accept().on('exec',(accept,reject,info)=>{
        if (!expected.delete(info.command)) return reject();
        const channel=accept();
        const child=run(info.command);
        child.stdin.on('error',()=>{});
        channel.pipe(child.stdin);
        child.stdout.pipe(channel,{end:false});
        child.stderr.pipe(channel.stderr,{end:false});
        channel.on('close',()=>child.stdin.end());
        child.on('close',code=>{if (!channel.destroyed) {channel.exit(code || 0);channel.end();}});
      }));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const client=new Client();
  t.after(()=>{client.end();server.close();});
  const ready=once(client,'ready');
  client.connect({host:'127.0.0.1',port:server.address().port,username:'fixture',password,readyTimeout:6000});
  await ready;
  return {connect:async()=>({exec(command,callback) {
    expected.add(command);
    client.exec(command,callback);
  }})};
}

test('native sampler detects a real loopback listener and a parent with a child process without exporting names',
  {timeout:40000,skip:!['win32','linux'].includes(process.platform)},async t=>{
    const listener=net.createServer();
    listener.listen(0,'127.0.0.1');
    await once(listener,'listening');
    t.after(()=>listener.close());
    const port=listener.address().port;
    const started=Date.now();
    const child=spawn(process.execPath,['-e','const {spawn}=require("node:child_process");'+
      'const p=spawn(process.execPath,["-e","process.stdin.resume()"]);'+
      'process.stdin.on("end",()=>p.stdin.end()).resume();p.on("spawn",()=>console.log("ready"));','UNSHARED_COMMAND'],
      {windowsHide:true,stdio:['pipe','pipe','ignore']});
    t.after(()=>child.stdin.end());
    await once(child.stdout,'data');
    const probe=await openProbe({type:'local'});
    t.after(()=>probe.close());
    if (probe.limited) {
      assert.equal((await probe.sample()).ports,undefined);
      return t.skip('Native performance counters are unavailable.');
    }
    await delay(600);
    const first=await probe.sample();
    assert.ok(first.ports.includes(port));
    assert.ok(first.totalMiB>0 && first.rows.length>0);
    assert.doesNotMatch(JSON.stringify(first),/UNSHARED_COMMAND/);
    const worker={id:'current',pid:child.pid,spawned:started};
    const sample=summarize(first,[worker],Date.now());
    assert.ok(sample.groups.current?.processes>=2);
    assert.ok(sample.groups.current.memoryMiB>0);
    assert.ok(sample.cpu>=0 && sample.cpu<=100);
    listener.close();
    await delay(300);
    const next=await probe.sample();
    assert.ok(!next.ports.includes(port));
    assert.ok(summarize(next,[worker],Date.now()).groups.current?.processes>=2);
  });

test('Windows SSH and the local probe on the same Windows machine resolve to one host',
  {timeout:45000,skip:process.platform!=='win32'},async t=>{
    const local=await openProbe({type:'local'});
    t.after(()=>local.close());
    if (local.limited) return t.skip('PowerShell or local performance counters are unavailable.');
    const locations=await loopback(t,cmd=>{
      const [exe,...args]=cmd.split(' ');
      assert.equal(exe,'powershell.exe');
      return spawn(exe,args,{windowsHide:true,stdio:'pipe'});
    });
    const ssh=await openProbe({id:'host',type:'ssh',os:'windows',control:'ssh'},locations);
    t.after(()=>ssh.close());
    assert.equal(ssh.host,local.host);
    await delay(500);
    const frame=await ssh.sample();
    assert.ok(frame.rows.length>0 && frame.totalMiB>0 && Array.isArray(frame.ports));
  });

test('Linux SSH samples the runner and child via a single streaming channel and matches the live birth time',
  {timeout:35000,skip:process.platform!=='linux' && !(process.platform==='win32' && process.env.AI_TEAM_RESOURCE_WSL)},async t=>{
    const root=path.resolve(__dirname,'../../.tmp');
    fs.mkdirSync(root,{recursive:true});
    const cwd=fs.mkdtempSync(path.join(root,'resource-ssh-'));
    fs.copyFileSync(path.join(__dirname,'../workbench/run-agent.py'),path.join(cwd,'runner.py'));
    const linux=cmd=>process.platform==='win32'?
      spawn('wsl.exe',['-d',process.env.AI_TEAM_RESOURCE_WSL,'--exec','/bin/sh','-c',cmd],{cwd,windowsHide:true,stdio:'pipe'}):
      spawn('/bin/sh',['-c',cmd],{cwd,stdio:'pipe'});
    const locations=await loopback(t,linux);
    const remote=await openProbe({id:'server',type:'ssh',control:'ssh',os:'linux'},locations);
    const runner=linux('HOME="$PWD" exec python3 -I -u runner.py');
    const exit=once(runner,'close');
    t.after(async()=>{
      remote.close();
      runner.stdin.end();
      await exit;
      fs.rmSync(cwd,{recursive:true,force:true,maxRetries:4});
    });
    const worker={id:'job'};
    let diagnostics='';
    const marker=receiver({process(pid,birth){Object.assign(worker,{pid,birth});}},b=>diagnostics+=b);
    runner.stderr.on('data',marker.write);
    runner.stdin.write(JSON.stringify({jobId:randomUUID(),roleId:randomUUID(),cwd:'.',engine:'fixture',input:'',
      resourceToken:marker.token,command:['python3','-u','-c','import time; print("ok"); time.sleep(12)']})+'\n');
    await once(runner.stdout,'data');
    await delay(500);
    const frame=await remote.sample();
    const state=summarize(frame,[worker],Date.now());
    assert.ok(state.totalMiB>0 && state.cpu!=null);
    assert.ok(state.groups.job?.processes>=2,diagnostics);
    assert.doesNotMatch(JSON.stringify(state),/resourceToken|runner\.py/);
    await delay(300);
    assert.ok(summarize(await remote.sample(),[worker],Date.now()).groups.job?.cpu!=null);
  });
