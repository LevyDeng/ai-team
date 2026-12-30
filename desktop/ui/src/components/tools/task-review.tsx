import { useState } from 'react'
import { GitBranch } from 'lucide-react'
import type { Message } from '@/api/desk'
import { openReview } from './file-target'

export function Counts({file}:{file:{added?:number;deleted?:number;binary?:boolean}}) {
  return <span className="review-counts">{file.added===undefined ? (file.binary?'二进制':'—') :
    <><b>+{file.added}</b> <i>−{file.deleted}</i></>}</span>
}

export function TaskReview({group,projectId,locationId}:{group:NonNullable<Message['gitChanges']>[number];projectId:string;locationId?:string}) {
  const [expanded,toggle]=useState(false)
  const [missing,setMissing]=useState(false)
  const {files,total,root,head,base,branch,count}=group
  const open=(path?:string)=>setMissing(!openReview({projectId,locationId,root,path,head,base}))
  const sum=files.reduce((s,f)=>({added:s.added+(f.added||0),deleted:s.deleted+(f.deleted||0)}),{added:0,deleted:0})
  return <section className="task-review">
    <header><GitBranch size={14}/><strong>{head?'任务期间提交 · '+count+' 次 · '+head.slice(0,8):'工作区变更'} · {total} 个文件</strong>
      {total===files.length && files.length>0 && files.every(f=>f.added!==undefined) && <Counts file={sum}/>}</header>
    <small>{branch} · {root} · 任务期间观察，可能含他人修改{group.prior?' · 含已有改动':''}</small>
    {files.slice(0,expanded?files.length:5).map(f=><button key={f.path} title={(head?'查看提交差异':'查看当前工作区差异')+' · '+f.path} onClick={()=>open(f.path)}>
      <code>{f.status || '提交'}</code><span dir="rtl"><bdi>{f.path}</bdi></span><Counts file={f}/>
    </button>)}
    <div className="task-review-actions">{files.length>5 && <button onClick={()=>toggle(!expanded)}>{expanded?'收起':'展开其余 '+(files.length-5)+' 个文件'}</button>}
      {total>files.length && <small>仅列出前 {files.length} 项</small>}
      <button onClick={()=>open()}>查看当前工作区</button></div>
    {missing && <small role="alert">原项目目录已变更，请检查项目设置。</small>}
  </section>
}
