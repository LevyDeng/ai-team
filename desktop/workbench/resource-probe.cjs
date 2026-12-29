const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const {shellQuote} = require('../config.cjs');

const hash = text => createHash('sha256').update(text).digest('hex');
const maxBytes = 2 * 1024 * 1024;
const limit = 12000;

function endpoint(location) {
  return location.type === 'local' ? 'local' : hash(JSON.stringify([location.id,location.os,location.host,location.port,
    location.username,location.managed,location.control]));
}

function program(platform) {
  if (platform === 'linux') {
    const file = path.join(__dirname,'resource-linux.py');
    return {exe:'python3',args:['-I','-u',file],command:'python3 -I -u -c '+shellQuote(fs.readFileSync(file,'utf8'))};
  }
  if (platform === 'win32' || platform === 'windows') {
    const file = path.join(__dirname,'resource-windows.ps1');
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const args = ['-NoLogo','-NoProfile','-NonInteractive'];
    // Feed only the bundled source before the fixed "sample" frames. A long
    // command line can be truncated by the remote Windows login shell.
    return {exe,args:[...args,'-File',file],command:'powershell.exe '+args.join(' ')+' -Command -',
      source:fs.readFileSync(file,'utf8')+'\r\n\r\n'};
  }
  return null;
}

function pipes(input,output,errors,close) {
  // Exactly one frame is read per request. Do not log arbitrary SSH diagnostics or identifiers.
  let pending, closed = false, buffer = '';
  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(pending?.timer);
    pending?.reject(new Error('采样连接已结束，请检查位置连接或系统计数器。'));
    pending = undefined;
    close();
  }
  output.setEncoding('utf8');
  output.on('data',chunk=>{
    if (!pending || closed || (buffer+=chunk).length>maxBytes) return stop();
    const end = buffer.indexOf('\n');
    if (end<0) return;
    if (end !== buffer.length-1) return stop();
    const frame = buffer.trim();
    buffer = '';
    clearTimeout(pending.timer);
    pending.resolve(frame);
    pending = undefined;
  });
  output.on('close',stop);
  output.on('end',stop);
  input.on('error',stop);
  output.on('error',stop);
  errors?.on('error',stop);
  errors?.resume();
  function read(request) {
    if (closed || pending) return Promise.reject(new Error('机器采样连接暂不可用。'));
    return new Promise((resolve,reject)=>{
      pending = {resolve,reject,timer:setTimeout(stop,limit)};
      if (request) input.write('sample\n');
    });
  }
  return {read,close:stop};
}

async function channel(location,locations,script) {
  if (location.type === 'local') {
    const child = spawn(script.exe,script.args,{windowsHide:true,stdio:['pipe','pipe','pipe'],cwd:__dirname});
    const conn = pipes(child.stdin,child.stdout,child.stderr,()=>{
      child.stdin.end();
      if (child.exitCode==null) child.kill();
    });
    child.on('error',conn.close);
    return conn;
  }
  if (location.control !== 'ssh') throw new Error('此位置未配置 SSH，无法采集机器状态。');
  const client = await locations.connect(location.id);
  return new Promise((resolve,reject)=>{
    let expired = false;
    const timer = setTimeout(()=>{
      expired = true;
      reject(new Error('启动 SSH 采样超时，请检查位置连接。'));
    },limit);
    client.exec(script.command,(error,stream)=>{
      clearTimeout(timer);
      if (expired) return stream?.close();
      if (error) return reject(error);
      const conn=pipes(stream,stream,stream.stderr,()=>stream.close());
      if (script.source) stream.write(script.source);
      resolve(conn);
    });
  });
}

function basic() {
  function times() {
    return os.cpus().reduce((sum,cpu)=>{
      sum.total += Object.values(cpu.times).reduce((n,t)=>n+t,0);
      sum.idle += cpu.times.idle;
      return sum;
    },{total:0,idle:0});
  }
  let start = times();
  return {host:hash('basic:'+os.hostname()),limited:true,close(){}, async sample(){
    const end = times();
    const cpu = end.total>start.total ? 100*(1-(end.idle-start.idle)/(end.total-start.total)) : null;
    start = end;
    return {cpu,now:Date.now(),totalMiB:os.totalmem()/1048576,availableMiB:os.freemem()/1048576,rows:[],devices:[]};
  }};
}

async function openProbe(location,locations) {
  const local = location.type === 'local';
  const platform = local ? process.platform : location.os;
  const script = program(platform);
  if (!script && local) return basic();
  if (!script) throw new Error('该系统暂不支持 SSH 资源监测。');
  let conn;
  try {
    conn = await channel(location,locations,script);
    const identity = (await conn.read(false)).toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(identity)) {
      throw new Error('无法确认采样机器的身份。');
    }
    const host = hash((platform==='linux'?'linux':'windows')+':'+identity);
    return {host,close:conn.close,async sample(){return JSON.parse(await conn.read(true));}};
  } catch (error) {
    conn?.close();
    if (local) return basic();
    throw error;
  }
}

module.exports = {openProbe,endpoint};
