import { useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { desk, type Chat, type Project, type WorkspaceSnapshot } from '@/api/desk'
import { useGitStatus, workingPath, type GitChoice, type GitOpen } from '@/api/git'
import { GitPanel } from '@/components/tools/git-panel'
import { WorktreeChooser } from '@/components/tools/git-choice'
import { BusyWorkspace, GitBadge } from '@/components/tools/git-chat'
import css from './styles/git.css?inline'

// The original renderer has its own theme and shell. Only mount the shared Git controls.
const style = document.createElement('style')
style.textContent = css
document.head.append(style)

type Props = ComponentProps<typeof GitPanel>
type Picker = { project: Project; source?: Chat; update: (choices: GitChoice[]) => void }
function Picker({ project, source, update }: Picker) {
  const [choices, setChoices] = useState<GitChoice[]>([])
  return <WorktreeChooser project={project} source={source} choices={choices} onChange={values => {
    setChoices(values)
    update(values)
  }} />
}

type ChatProps = {
  project: Project; chat?: Chat; snapshot: WorkspaceSnapshot; banner: HTMLElement; open: (request: GitOpen) => void
}
function ChatTools({project,chat,snapshot,banner,open}: ChatProps) {
  const bound = chat?.gitWorktrees?.[0]
  const role = snapshot.roles.find(item => item.id === chat?.roleIds[0])
  const directory = Math.max(0,project.directories.findIndex(d => bound ? d.locationId === bound.locationId && d.path === bound.projectPath :
    d.locationId === (role?.locationId || 'local')))
  const location = project.directories[directory]?.locationId
  const {data} = useGitStatus({projectId:project.id,chatId:chat?.id,directory},workingPath(project,chat,directory),
    !desk?.isMobileWeb && (location === 'local' || snapshot.connectionStatus?.[location] === 'ready'),String(!!chat && !!snapshot.running[chat.id]))
  return <>
    {!desk?.isMobileWeb && <GitBadge project={project} chat={chat} open={open} directory={directory} status={data} />}
    {chat && createPortal(<BusyWorkspace key={chat.id} project={project} chat={chat} snapshot={snapshot} open={open} />,banner)}
  </>
}

let chatRoot: ReturnType<typeof createRoot> | undefined
const bridge = {
  chat(host: HTMLElement, props?: ChatProps) {
    chatRoot ??= createRoot(host)
    chatRoot.render(props ? <ChatTools {...props} /> : null)
  },
  panel(host: HTMLElement, props: Props) {
    const root = createRoot(host)
    root.render(<GitPanel {...props} />)
    return () => root.unmount()
  },
  picker(host: HTMLElement, props: Picker) {
    const root = createRoot(host)
    root.render(<Picker {...props} />)
    return () => root.unmount()
  },
}
Object.assign(window, {aiTeamGit:bridge})
