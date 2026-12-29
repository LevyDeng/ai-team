const {randomUUID} = require('node:crypto');

// The remote runner writes this before agent stderr. Strip only the bound,
// nonce-bearing record and preserve all other bytes, including split UTF-8.
function receiver(session,consume) {
  if (!session) return {write:consume,flush(){}};
  const token=randomUUID();
  const prefix=Buffer.from('relay-resource '+token+' ');
  let buffer=Buffer.alloc(0),scanned=0;
  function flush() {
    if (buffer?.length) consume(buffer);
    buffer=null;
  }
  function write(chunk) {
    if (buffer===null) return consume(chunk);
    buffer=Buffer.concat([buffer,Buffer.from(chunk)]);
    // Login banners or shell warnings can precede the runner frame.
    const offset=buffer.indexOf(prefix);
    if (offset===-1) {
      scanned+=chunk.length;
      if (scanned>16384) return flush();
      let keep=Math.min(buffer.length,prefix.length-1);
      while (keep && !buffer.subarray(buffer.length-keep).equals(prefix.subarray(0,keep))) keep--;
      if (buffer.length>keep) consume(buffer.subarray(0,buffer.length-keep));
      buffer=buffer.subarray(buffer.length-keep);
      return;
    }
    if (offset) {
      consume(buffer.subarray(0,offset));
      buffer=buffer.subarray(offset);
    }
    const end=buffer.indexOf(10);
    if (end<0 && buffer.length<128) return;
    if (end<0 || end>128) return flush();
    const match=/^(\d{1,10}) (\d{1,16})\r?$/.exec(buffer.subarray(prefix.length,end).toString());
    if (match) {
      session.process(Number(match[1]),Number(match[2]));
      buffer=buffer.subarray(end+1);
    }
    flush();
  }
  return {token,write,flush};
}

function terminalPrefix(token) {
  if (!token) return '';
  // The login shell becomes bash via exec, preserving the shell PID and birth time.
  const script = [
    'import os',
    'p=os.getppid()',
    'b=int(next(s for s in open("/proc/stat") if s.startswith("btime ")).split()[1])',
    't=int(open("/proc/%d/stat"%p).read().rsplit(")",1)[1].split()[19])',
    'print("relay-resource", "'+token+'",p,int((b+t/os.sysconf("SC_CLK_TCK"))*1000))',
  ].join(';');
  return 'python3 -I -c '+require('../config.cjs').shellQuote(script)+' 2>/dev/null || true; ';
}

module.exports = {receiver,terminalPrefix};
