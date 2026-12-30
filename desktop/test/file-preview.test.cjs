const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {projectFiles} = require('../project-tools.cjs');

test('line references read bounded windows with original numbers locally and through the Linux adapter', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'preview-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const text = Array.from({length:20000}, (_,i) => 'line ' + (i+1)).join('\n');
  fs.writeFileSync(path.join(root,'large.txt'),text);
  const backend = {client:true,status:{ssh:'ready'},remoteDir:root,
    exec:command=>execFileSync('/bin/sh',['-c',command],{encoding:'utf8'})};
  for (const kind of process.platform==='win32'?['local']:['local','remote']) {
    const loc = {kind,path:root};
    const read = line=>projectFiles(backend,{locations:[loc]},loc,['large.txt'],'read',line);
    const initial = await read();
    assert.equal(initial.truncated,true);
    assert.equal(initial.firstLine,1);
    const result = await read(17000);
    assert.ok(result.firstLine>1);
    assert.equal(result.text.split('\n')[17000-result.firstLine],'line 17000');
    assert.ok(result.text.length<=96*1024);
  }
});
