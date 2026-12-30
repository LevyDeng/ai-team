const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const digest = data => createHash('sha256').update(data).digest('hex');
const flags = ['--no-ext-diff','--no-textconv','--no-renames','--numstat','-z'];

function stats(output) {
  const rows = [];
  for (const line of output.split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(line);
    if (match) rows.push({path:match[3], ...(match[1]==='-' ? {binary:true} : {added:+match[1],deleted:+match[2]})});
  }
  return rows;
}

async function inspectFiles(cwd, files) {
  // Bound disk reads even when an entire dependency tree is untracked.
  let budget = 4 * 1024 * 1024;
  for (const file of files.slice(0,200)) {
    try {
      const name = path.join(cwd,file.path);
      const stat = await fs.lstat(name);
      file.fingerprint = [stat.size,stat.mtimeMs,stat.mode].join('/');
      if (!stat.isFile() || stat.size > Math.min(512*1024,budget)) continue;
      budget -= stat.size;
      const data = await fs.readFile(name);
      file.fingerprint = digest(data);
      if (file.status !== '??') continue;
      if (data.includes(0)) file.binary = true;
      else {
        file.added = data.toString().split('\n').length - Number(!data.length || data.at(-1) === 10);
        file.deleted = 0;
      }
    } catch { /* Deleted or unreadable path. */ }
  }
}

async function review(git, cwd, files, head, before) {
  const base = head === '(initial)' ? [] : [head];
  const counts = new Map();
  if (files.some(f=>f.status!=='??')) {
    const outputs = await Promise.all((base.length ? [base] : [['--cached'],[]]).map(args=>git('diff',...flags,...args,'--')));
    for (const row of outputs.flatMap(stats)) counts.set(row.path,row);
  }
  for (const f of files) Object.assign(f,counts.get(f.path));
  if (cwd) await inspectFiles(cwd,files);
  if (!before || head===before.head || !base.length) return;
  const start = before.head==='(initial)' ? [] : [before.head];
  if (start.length) await git('merge-base','--is-ancestor',...start,head);
  const count = Number(await git('rev-list','--count',start.length ? before.head+'..'+head : head,'--'));
  const tree = createHash(head.length===64?'sha256':'sha1').update('tree 0\0').digest('hex');
  const changes = await git('diff',...flags,start[0]||tree,head,'--');
  return {head,base:start[0],count,files:stats(changes)};
}

async function beginReview(directory) {
  const {projectGit} = require('./project-git.cjs');
  async function snapshot(before) {
    let timeout;
    const job = projectGit({loc:{kind:'local',path:directory.path}}, {action:'status'}, {before,deadline:Date.now()+1200});
    try {
      return await Promise.race([job, new Promise((_,reject)=>{
        timeout = setTimeout(()=>reject(new Error('Snapshot timeout')),1200);
      })]);
    } finally { clearTimeout(timeout); }
  }
  try {
    const before = await snapshot();
    const old = new Map(before.files.map(f=>[f.path,JSON.stringify(f)]));
    return async () => {
      try {
        const after = await snapshot(before);
        if (before.branch !== after.branch) return [];
        const changed = after.files.filter(f=>old.get(f.path)!==JSON.stringify(f));
        const result = [];
        for (const group of [after.range, {files:changed}]) {
          if (!group || (!group.files.length && !group.count)) continue;
          result.push({root:directory.path,branch:after.branch,head:group.head,base:group.base,count:group.count,
            prior:group.files.some(f=>old.has(f.path)),total:group.files.length,
            files:group.files.slice(0,80).map(({fingerprint,conflict,...file})=>file)});
        }
        return result;
      } catch { return []; }
    };
  } catch { return async () => []; }
}
module.exports = {review,beginReview};
