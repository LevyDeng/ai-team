# AI 小队 · ai-team

AI 小队是一个中文优先的桌面工作台，提供 Windows 和 macOS 源码启动入口。你可以在同一个项目里让多个 AI 分工，使用本机或 Linux VPS 上的 Claude Code、Codex CLI 等工具。桌面端使用「AI 小队」，仓库与命令行标识使用 `ai-team`。

## 快速上手

### 切换工作台界面

旧版是默认界面。在「设置 → 通用设置 → 界面版本」可以试用新版，也可以从新版右上角菜单切回旧版。切换使用同一个本地工作区，不会另建聊天数据库；电脑端切换会重新启动工作台。部分高级操作仍使用旧版。

手机连接页可单独使用新版或旧版（访问地址带上 `?ui=v2` 或 `?ui=legacy`），切换不需要重新配对。新版手机顶栏有阅读模式，导航栏末尾的手机图标用于切换横竖屏。项目终端和角色交互终端底部有触屏快捷键。 手机端点开回复中的 MP4 或 WebM 链接即可在工作台内预览；视频须位于电脑本机已配置的项目目录内，不需要上传。能否播放取决于手机浏览器支持的编码，优先用 H.264 编码的 MP4。 从页面内容区向左滑可以关弹窗、收起侧栏或退出阅读模式；系统保留的屏幕边缘返回手势不在网页控制范围内。

1. 安装带 npm 的 Node.js 24，再安装一个受支持的 Agent，例如 Claude Code 或 Codex CLI，并准备好账号。
2. 安装 Git 后运行 `git clone https://github.com/LevyDeng/ai-team.git`。Windows 双击 `ai-team.cmd`，macOS 在访达双击 `ai-team.command`，也可在终端运行 `./ai-team.command`。首次打开会下载 Electron 和依赖。
3. 在「角色」中选择 Agent 和运行位置。用原生账号时，可以在角色设置中点「登录原生账号」。
4. 在「项目」里添加该角色运行位置上的工作目录，并邀请角色。然后新建单聊或群聊，发送一条短消息测试。

只用本机角色时，可以直接启动。想在 Linux VPS 上运行角色时，按[安装与连接指南](docs/SETUP.md)添加 SSH 位置或运行自动安装。每个角色只需要其所在位置的项目目录。

**macOS 推荐用 Git 克隆安装，不要用 GitHub 的 Source code (zip) 当安装包。** Git 版启动后会自动检查正式版本；有新版时，在「设置 → 更新中心」点「更新并重启」。应用只快进到官方发布标签，不会覆盖本地修改。也可退出应用后，在项目目录运行 `git pull --ff-only`，再通过 `ai-team.command` 启动；该命令跟随主分支，可能包含未发布改动。

已经使用源码 ZIP？如果当前版本已有「更新并重启」，可在发现新版后点同一个按钮。应用会检查本地源码是否匹配对应的正式标签，匹配后原地接入 Git 再更新，保留 `.runtime/` 和 `.env`。不匹配时会停止，不会覆盖文件。

如果旧源码 ZIP 没有「更新并重启」（v0.1.9 及更早版本），无需单独下载脚本或手动迁移数据：先退出应用，在原解压目录的终端里执行下面这条命令即可原地接入 Git 并升级到最新 `main`（会保留 `.runtime/`、`.env` 和 `desktop/node_modules/`；如自己修改过项目源码请先备份）：

```sh
test -f ai-team.command && test ! -e .git && (
  git init -q && git symbolic-ref HEAD refs/heads/main &&
  git remote add origin https://github.com/LevyDeng/ai-team.git &&
  git fetch origin main --tags &&
  ver=$(node -p "require('./desktop/package.json').version" 2>/dev/null || true) &&
  { [ -n "$ver" ] && git rev-parse -q --verify "refs/tags/v$ver" >/dev/null && git read-tree "refs/tags/v$ver" || true; } &&
  git reset --hard origin/main &&
  git branch --set-upstream-to=origin/main main ||
  { rm -rf .git; echo "接入未完成，现有聊天和配置未受影响，请检查网络后重试。"; false; }
)
```

完成后重新双击 `ai-team.command` 启动，之后即可直接在「设置 → 更新中心」点「更新并重启」。首次启动可用 `./ai-team.command --prepare-only` 检查 Electron 和本机依赖。

在 macOS 的「系统设置 → 键盘 → 听写」中开启系统听写，再点击消息框旁的麦克风。识别文字会进入草稿，可按 Esc 结束听写。也可在输入框内使用键盘麦克风键或系统听写快捷键。

macOS 上的远端角色可使用普通 SSH 位置，手机可通过局域网配对。本机 Windows-MCP 桌面操控、内置 Relay VPS 连接，以及通过 Windows-MCP 反向隧道的公网手机配对功能需在 Windows 上运行。

## 可以做什么

- **单聊和群聊**：输入 `@` 指定发言角色，或让多个角色按顺序接力、独立作答。可以设置轮数、队列和主持人。
- **[AI 项目总览](docs/Relay-Desk-Workbench.md#ai-项目总览)** 让 AI 跨项目查找会话、成员和进度，按需查看已有摘要，或为合适的会话准备转交草稿。
- **[资源中心](docs/Relay-Desk-Workbench.md#资源中心)** 按机器协调编译、渲染、测帧和桌面操作。可以查看实时负载、等待队列和测试期间的外部干扰，避免把别的任务引起的卡顿归咎于代码。
- **工作流**：从目标生成步骤预览，确认后开始。自动选人的步骤启动时读取最新的「领域 × 职责」评分，关键步骤也可以指定名单。
- **项目工具**：查看任务输出，打开本机或远程的终端和文件，或在有相应权限的角色中使用项目工具。
- **[Git 与工作树](docs/Relay-Desk-Workbench.md#git-与工作树)** 可以给不同对话绑定独立目录，比较两套方案的改动，邀请角色审查，再合并并清理工作树。
- **技能与额度**：可管理全局技能、通过 `/` 调用技能，并在额度中心查看已接入的账号用量。

更多操作见[中文工作台使用说明](docs/Relay-Desk-Workbench.md)。服务器部署参数和常见连接问题见[进阶配置与排障](docs/ADVANCED.md)。

## 配置与数据

真实的 `.env`、SSH 私钥、API 密钥、账号登录文件和 `.runtime/` 下的对话数据应保存在本机。仓库中的 [`.env.example`](.env.example) 是服务器配置模板。

## 合规提示与免责声明

- **仅作本地工作台**：AI 小队是单人使用的本地桌面工作台，仅调用用户自行安装的官方 CLI、官方协议入口（如 ACP）或官方 API；不内置、不代管、不转售任何账号，也不导出、复制或解密其他客户端的登录凭据。
- **各厂商订阅条款差异**：
  - **Google Antigravity**：根据 Google 最新更新的 [Antigravity 服务条款](https://antigravity.google/terms)，通过官方支持的接口运行**未经修改的 Antigravity 运行环境**——包括通过 ACP（Agent Client Protocol）封装第三方界面、作为工具或子代理被其他编排工具调用、以无头模式运行官方 CLI，以及使用 MCP／Skills／插件等官方扩展——已获明确允许；但仍严格禁止提取 OAuth 等凭据在官方运行时之外使用、修改／绕过运行时将其作为原始模型代理，或跨多用户共享／拼车／转售个人额度。条款同时明确，违规可能导致 Antigravity 访问权限被暂停（提供申诉恢复通道），不会影响更广泛的 Google 主账号。
  - **其他订阅账号风险**：部分 AI 厂商仍对**个人订阅账号**接入第三方编排工具、多轮自动化工作流或非官方界面有严格限制（例如 Anthropic Claude 等），存在被限流、拦截甚至账号受限的风险。各厂商条款随时可能调整，请在启用前自行核对最新服务条款。
- **使用注意事项**：
  - 对条款收紧的个人订阅账号，跑多轮群聊、自动工作流或较高频率调用时**优先使用官方按量付费 API Key**（或厂商允许的按量追加计费），谨慎使用主力个人订阅账号进行重度自动编排；
  - 勿用于多人共享账号、号池轮询、商业转售／中转代理，或绕过速率限制与认证校验；
  - 开启写文件、执行命令或桌面操控权限时，请注意核对任务范围与工作目录。
- **免责声明**：本项目与 OpenAI、Anthropic、Google、Cursor、Moonshot、腾讯等任何模型或工具厂商均无官方合作、关联或背书。本软件按“现状”提供，用户需自行遵守所接入服务的条款及适用法律法规；因账号使用方式、额度消耗、API 计费、账号限流／封禁或命令执行产生的任何损失与后果，均由用户自行承担。

## 开发测试

在项目根目录运行：

```powershell
Set-Location desktop
npm ci
npm test
```

## 关于与支持

在桌面端打开「设置 → 关于」，即可查看项目简介、GitHub 仓库链接，以及微信赞赏码和支付宝收钱码。
