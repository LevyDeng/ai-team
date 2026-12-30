'use strict';
const {promisify} = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const {shellQuote} = require('../config.cjs');
const {localRoot} = require('../project-paths.cjs');
const {createHash} = require('node:crypto');
const writes = new Set();
const hash = value => createHash('sha256').update(value).digest('hex');
const split = value => value.split('\0').filter(Boolean);
const stale = '分支或文件已变化，请刷新并重新确认。';

async function projectGit({loc,facade}, request={}, sample) {
  const cwd=loc.kind==='local'?await localRoot(loc.path):loc.path;
  if (!cwd) throw new Error('请选择项目目录。');
  async function git(...args) {
    if (sample && Date.now()>=sample.deadline) throw new Error('Snapshot timeout');
    const noIndex=args[0]==='diff' && args[1]==='--no-index';
    const argv=['--no-pager','--literal-pathspecs','-c','color.ui=false','-c','core.fsmonitor=false',...args];
    try {
      if (loc.kind==='remote') {
        const command='GIT_TERMINAL_PROMPT=0 LC_ALL=C git '+argv.map(shellQuote).join(' ');
        return await facade.exec('cd '+shellQuote(cwd)+' && ('+command+(noIndex?' || [ "$?" -eq 1 ]':'')+')');
      }
      return (await execFile('git',argv,{cwd,windowsHide:true,timeout:sample?Math.max(1,sample.deadline-Date.now()):30000,maxBuffer:2*1024*1024,
        env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C'}})).stdout;
    } catch(e) {
      // --no-index returns 1 for a successful comparison with differences.
      if (noIndex && e.code===1 && !e.signal) return e.stdout;
      if (e.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || /output limit exceeded/.test(e.message)) throw new Error('变更内容过大，请在终端查看。');
      const detail=String(e.stderr||e.message).replace(/https?:\/\/[^\s/]+@/g,'https://***@').slice(-600);
      if (/not a git repository/.test(detail)) throw new Error('当前目录不是 Git 仓库。');
      if (e.code==='ENOENT') throw new Error('未找到 Git，请检查安装和路径。');
      throw new Error('Git 操作失败，请检查仓库状态与登录权限。'+detail);
    }
  }
  if ((await git('rev-parse','--show-prefix')).trim()) throw new Error('请将仓库根目录添加为项目目录后查看变更。');
  const raw=await git('status','--porcelain=v2','-z','--branch','--no-renames','--untracked-files=all');
  const meta={},files=[];
  for (const line of split(raw)) {
    if (line.startsWith('# ')) {
      const [,key,...rest]=line.split(' ');
      meta[key]=rest.join(' ');
    } else {
      const untracked=line.startsWith('? ');
      const path=untracked?line.slice(2):line.split(' ').slice(line.startsWith('u ')?10:8).join(' ');
      if(path) files.push({path,status:untracked?'??':line.slice(2,4),conflict:line.startsWith('u ')});
    }
  }
  const branch=meta['branch.head'], head=meta['branch.oid'], unborn=head==='(initial)';
  const [ahead,behind]=(meta['branch.ab']||'0 0').split(' ').map(n=>Math.abs(Number(n)));
  const detached=branch==='(detached)';
  let range;
  if (sample || ['status','commit'].includes(request.action)) {
    const before = sample?.before;
    range = await require('./git-review.cjs').review(git,loc.kind==='local'?cwd:null,files,head,
      before?.branch===branch ? before : undefined);
    if (sample) return {branch,head,files,range};
  }
  const target=detached?[]:split(await git('for-each-ref','--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream:track)','refs/heads/'+branch));
  const remote=target[0], ref=target[1];
  const destination=remote && ref?.startsWith('refs/heads/') && !remote.startsWith('-') && remote!=='.' && !remote.includes('/') && !remote.includes(':') ? remote+'/'+ref.slice(11):'';
  const version=hash(JSON.stringify([raw,destination]));
  const {action,commit,path,selected,message}=request;
  const commitVersion=hash(JSON.stringify([version,files]));
  for (const file of files) delete file.fingerprint;
  if (action==='status') {
    const log=unborn?'':await git('log','-20','--format=%H%x00%an%x00%s','--');
    const history=log.trimEnd().split('\n').filter(Boolean).map(line=>{
      const [id,author,subject]=line.split('\0');return {id,author,subject};
    });
    return {branch:detached?'分离头指针':branch,head,detached,upstream:meta['branch.upstream'],destination,ahead,behind,files,history,version,commitVersion};
  }
  if (version!==request.version) throw new Error(stale);
  const diffFlags=['--no-ext-diff','--no-textconv','--no-color','--no-renames'];
  if (action==='range') {
    const valid=id=>typeof id==='string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id);
    if (!valid(commit) || typeof path!=='string' || !path || (request.base && !valid(request.base))) throw new Error(stale);
    await git('merge-base','--is-ancestor',commit,'HEAD');
    if (!request.base) {
      const empty = createHash(commit.length===64?'sha256':'sha1').update('tree 0\0').digest('hex');
      return git('diff',...diffFlags,empty,commit,'--',path);
    }
    await git('merge-base','--is-ancestor',request.base,commit);
    return git('diff',...diffFlags,request.base,commit,'--',path);
  }
  if (action==='history') {
    if (!/^[0-9a-f]{40,64}$/.test(commit) || !(await git('log','-20','--format=%H')).split('\n').includes(commit)) throw new Error(stale);
    return await git('show','--format=','--first-parent',...diffFlags,commit,'--');
  }
  if (action==='diff') {
    const entry=files.find(f=>f.path===path);
    if (!entry) throw new Error(stale);
    if (entry.status==='??') {
      if (path.endsWith('/')) return '嵌套仓库，请单独打开该目录。';
      return await git('diff','--no-index',...diffFlags,'--','/dev/null',path);
    }
    const staged=entry.status[0]!=='.' && !entry.conflict ? await git('diff','--cached',...diffFlags,'--',path):'';
    const working=entry.status[1]!=='.' ? await git('diff',...diffFlags,'--',path):'';
    return [staged && '已暂存\n'+staged,working && '工作区\n'+working].filter(Boolean).join('\n');
  }
  if (detached || files.some(f=>f.conflict)) throw new Error('请先切换到本地分支并解决冲突。');
  if (writes.has(cwd)) throw new Error('仓库正在执行写操作，请稍后刷新。');
  writes.add(cwd);
  try {
    if (action==='push') {
      if (!destination || !ahead || behind || destination!==request.destination || head!==request.head) throw new Error(stale);
      await git('-c','push.followTags=false','push','--no-force','--',remote,head+':'+ref);
      return;
    }
    if (action!=='commit' || typeof message!=='string' || !message.trim() || message.length>2000 ||
        !Array.isArray(selected) || !selected.length || selected.length>200 ||
        selected.some(name=>!files.some(f=>f.path===name && !name.endsWith('/')))) throw new Error('请填写提交说明，并选择 1 至 200 个变更文件。');
    if (request.commitVersion && request.commitVersion!==commitVersion) throw new Error(stale);
    const fresh=selected.filter(name=>files.some(f=>f.path===name && f.status==='??'));
    if (fresh.length) await git('add','--intent-to-add','--',...fresh);
    await git('commit','--only','-m',message.trim(),'--',...selected);
  } finally { writes.delete(cwd); }
}
module.exports={projectGit};
