import { ExternalLink, Heart, Info, MessageCircle } from 'lucide-react'
import { desk } from '@/api/desk'
import { Feedback, useManagementAction } from '@/components/manage/shared'
import { Button } from '@/components/ui/button'
import githubIcon from '../../../../workbench/icons/brand-github.svg'
import wechatCode from '../../../../assets/support/wechat-appreciation.png'
import alipayCode from '../../../../assets/support/alipay-collection.webp'
import './about.css'

const aboutApi = desk as typeof desk & { 'app-update-release-page'(): Promise<void> }

function GitHubIcon() {
  return <span className="about-v2-github-icon" style={{ maskImage: 'url("' + githubIcon + '")' }} aria-hidden="true" />
}

export function About({ version }: { version?: string }) {
  const action = useManagementAction()
  const open = (kind: 'workbench-support' | 'app-update-release-page') => {
    if (aboutApi) void action.run(() => aboutApi[kind](), '无法打开 GitHub 页面。')
  }
  return <section className="about-v2" aria-labelledby="about-title">
    <header>
      <h2 id="about-title">关于</h2>
      <Button type="button" variant="outline" size="icon-sm" aria-label="在浏览器中打开 GitHub 仓库"
        title="在浏览器中打开 GitHub 仓库" disabled={!aboutApi || action.busy} onClick={() => open('workbench-support')}><GitHubIcon /></Button>
    </header>
    <section className="about-v2-card about-v2-intro">
      <div className="about-v2-brand">
        <span className="about-v2-brand-icon" aria-hidden="true"><MessageCircle /></span>
        <div>
          <div className="about-v2-title"><h3>AI 小队</h3>{version && <span>v{version}</span>}</div>
          <p className="about-v2-hint">中文优先的多 AI 协作桌面工作台</p>
        </div>
      </div>
      <p>在同一个项目内组织多个 AI 角色单聊、接力讨论或按工作流分工，支持接入本机或 Linux VPS 上的 Claude Code、Codex CLI 等工具，并在工作台内直接查看项目文件与共享终端。</p>
      <p>对话记录、API 密钥和登录态均保存在本地。</p>
      <div className="about-v2-links">
        <Button type="button" size="sm" variant="ghost" disabled={!aboutApi || action.busy} onClick={() => open('app-update-release-page')}>GitHub 发布页</Button>
        <Button type="button" size="sm" variant="ghost" disabled={!aboutApi || action.busy} onClick={() => open('workbench-support')}>
          <GitHubIcon /> GitHub 仓库 · LevyDeng/ai-team <ExternalLink aria-hidden="true" />
        </Button>
      </div>
      <Feedback {...action} />
    </section>
    <section className="about-v2-card" aria-labelledby="about-notice-title">
      <h3 id="about-notice-title"><Info size={20} aria-hidden="true" />合规提示与免责声明</h3>
      <ul className="about-v2-notices">
        <li><strong>仅作本地工作台</strong>：仅调用你自行安装的官方 CLI、官方协议入口（如 ACP）或官方 API；不内置、不代管、不转售账号，也不导出、复制或解密其他客户端登录凭据。</li>
        <li><strong>各厂商订阅条款差异</strong>：Google Antigravity 最新服务条款已明确允许通过 ACP 第三方界面、子代理或无头 CLI 等官方接口运行未修改的官方运行时，违规可能导致 Antigravity 访问权限暂停（可申诉），暂停不会影响 Google 主账号，但仍禁止提取凭据、原始模型代理及共享转售；其他部分厂商（如 Anthropic Claude 等）对个人订阅账号接入第三方编排仍有限制，使用前请自行核对各厂商最新条款。</li>
        <li><strong>使用注意事项</strong>：对条款收紧的个人订阅账号，跑多轮群聊、自动工作流或较高频率调用优先使用官方按量付费 API Key（或厂商允许的按量追加计费）；勿用于多人共享账号、号池轮询、商业转售或绕过限流；开启写文件、命令执行或桌面操控权限时请核对任务范围与目录。</li>
      </ul>
      <p className="about-v2-hint">免责声明：本项目与 OpenAI、Anthropic、Google、Cursor、Moonshot、腾讯等任何模型或工具厂商均无官方合作、关联或背书。本软件按“现状”提供，用户需自行遵守所接入服务的条款及适用法律法规；因账号使用方式、额度消耗、API 计费、账号限流／封禁或命令执行产生的任何损失与后果，均由用户自行承担。</p>
    </section>
    <section className="about-v2-card" aria-labelledby="about-support-title">
      <h3 id="about-support-title"><Heart size={20} aria-hidden="true" />支持与打赏</h3>
      <p>这是一个开源免费的个人项目。如果它帮你省下了一些时间和折腾成本，欢迎请作者喝杯咖啡，感谢每一份支持。</p>
      <p className="about-v2-hint">打赏完全自愿，不影响任何功能使用。哪里用着不顺手，直接拉源码自己改改或提个 PR 就好；打开微信或支付宝「扫一扫」即可。</p>
      <div className="about-v2-support-codes">
        <figure><figcaption>微信赞赏</figcaption><img src={wechatCode} width={720} height={720} alt="微信赞赏码" /></figure>
        <figure><figcaption>支付宝收钱</figcaption><img src={alipayCode} width={480} height={720} alt="支付宝收钱码" /></figure>
      </div>
    </section>
  </section>
}
