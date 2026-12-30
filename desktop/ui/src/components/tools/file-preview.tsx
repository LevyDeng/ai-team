import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import hljs from 'highlight.js/lib/common'
import { desk, type FileResult } from '@/api/desk'
import { Button } from '@/components/ui/button'

export default function FilePreview({ result, line, end, projectId }: { projectId:string; result: FileResult; line?: number; end?: number }) {
  const text = result.text || ''
  const ext = result.path.split('.').pop()?.toLowerCase() || ''
  const first = result.firstLine || 1
  const md = ['md', 'markdown', 'mdx'].includes(ext)
  const [render, setRender] = useState(md && !line)
  const [wrap, setWrap] = useState(!!desk?.isMobileWeb)
  const [copy, setCopy] = useState('复制')
  const target = useRef<HTMLDivElement>(null)
  const language = ({ cjs:'js', mjs:'js', tsx:'typescript', jsx:'javascript', vue:'html', jsonl:'json' } as Record<string,string>)[ext] || ext
  const rows = useMemo(() => {
    const color = hljs.getLanguage(language) && text.length < 150000
    return text.split(/\r?\n/).map(value => ({
      value, html: color && value.length < 4000 ? hljs.highlight(value, { language, ignoreIllegals:true }).value : undefined,
    }))
  }, [language, text])
  useEffect(() => {
    if (!render && line) target.current?.scrollIntoView({ block: 'center' })
  }, [render, line, rows])
  if (result.binary) return <p className="tool-empty">此文件为二进制格式。</p>
  return <>
    <div className="tool-controls review-actions">
      {md && <Button size="sm" variant="ghost" onClick={() => setRender(!render)}>{render ? '源码' : '预览'}</Button>}
      {!render && <Button size="sm" variant="ghost" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>{wrap ? '取消换行' : '自动换行'}</Button>}
      <Button size="sm" variant="ghost" onClick={async () => {
        try { await desk!.copy(text); setCopy('已复制') } catch { setCopy('复制失败') }
      }}>{copy}</Button>
      <small>{result.truncated ? '第 '+first+'–'+(first+rows.length-1)+' 行' : rows.length+' 行'}</small>
    </div>
    {line && line >= first + rows.length ? <small>指定行超出当前预览范围。</small> : null}
    {render ? <div className="review-scroll markdown review-markdown">
      <Markdown skipHtml remarkPlugins={[gfm]} components={{
        img: ({alt}) => <span>{alt}</span>,
        a: ({children, href}) => /^https?:\/\//i.test(href || '') ? <button className="markdown-link" onClick={() => void desk?.open(href!,projectId)}>{children}</button> : <span>{children}</span>,
      }}>{text}</Markdown>
    </div> : <div className="review-scroll source-view" data-wrap={wrap}>
      {rows.map(({value, html}, i) => <div key={i} ref={i+first === line ? target : undefined}
        data-mark={!!line && i+first >= line && i+first <= (end || line)}>
        <span>{i+first}</span>{html === undefined ? <code>{value}</code> : <code dangerouslySetInnerHTML={{__html:html}} />}
      </div>)}
    </div>}
  </>
}
