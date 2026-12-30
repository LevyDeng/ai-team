import type { Project } from '@/api/desk'
export type FileTarget = { directory: number; parts: string[]; line?: number; end?: number }
export const previewEvent = 'ai-team:file-preview'
export function previewLink(projectId: string, href: string, locationId?: string) {
  return !window.dispatchEvent(new CustomEvent(previewEvent, {cancelable:true, detail:{projectId, href, locationId}}))
}
export function targetFor(project: Project, href: string, locationId?: string): FileTarget | undefined {
  const mark = href.match(/(?:#L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?|:(\d+)(?::\d+)?)$/i)
  const line = mark ? Number(mark[1] || mark[3]) : undefined
  let file = mark ? href.slice(0,mark.index) : href
  try {
    if (/^file:/i.test(file)) {
      const url = new URL(file)
      if (url.hostname && url.hostname !== 'localhost') return
      file = url.pathname
    }
    file = decodeURIComponent(file).replace(/\\/g,'/').replace(/^\/(?=[a-z]:\/)/i,'')
  } catch { return }
  if (/\.(mp4|webm|png|jpe?g|gif|webp|pdf|mov|mp3|wav)$/i.test(file)) return
  if (!file || file.endsWith('/') || /[\0\r\n]/.test(file)) return
  const absolute = /^(?:[a-z]:|~)?\//i.test(file)
  const candidates = (project.directories || []).map((d,directory) => ({directory,location:d.locationId,root:d.path.replace(/\\/g,'/').replace(/\/$/,'')+'/'}))
    .filter(d => !absolute || (/^[a-z]:/i.test(file) ? file.toLowerCase().startsWith(d.root.toLowerCase()) : file.startsWith(d.root)))
    .sort((a,b)=>Number(b.location===locationId)-Number(a.location===locationId) || (absolute ? b.root.length-a.root.length : 0))
  const best = candidates[0]
  if (!best) return
  const parts = file.slice(absolute ? best.root.length : 0).split('/').filter(s=>s && s!=='.')
  if (!parts.length || parts.includes('..')) return
  return { directory: best.directory, parts, line, end: Number(mark?.[2]) || line }
}

export type ReviewTarget = { projectId:string; root:string; locationId?:string; path?:string; head?:string; base?:string; preview?:boolean }
export const reviewEvent = 'ai-team:review'
export function openReview(detail:ReviewTarget) {
  return !window.dispatchEvent(new CustomEvent(reviewEvent,{cancelable:true,detail}))
}
