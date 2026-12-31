# AI 小队 · ai-team

AI 小队是一个中文优先的本地多 Agent 桌面工作台，支持 Windows 与 macOS 源码启动。你可以在同一个项目内组织多个 AI 角色分工协作，统一接入本机或 Linux VPS 上的 Claude Code、Codex CLI、Google Antigravity（ACP）等工具与官方 API。

> 桌面端产品名称为「AI 小队」，仓库与命令行标识为 `ai-team`。

---

## 核心特性

- **多角色单聊与群聊**：支持 `@` 指定发言角色，或多角色接力讨论、独立作答；内置轮数控制、待发送队列、主持人摘要压缩以及上下文自动压缩实时提示。
- **可视化工作流编排**：从目标生成步骤预览，确认后按节点推进；自动选人步骤在启动时读取最新的「领域 × 职责」评分，关键节点支持手动指定角色。
- **多引擎执行体验**：
  - 按实际输出顺序交错展示思考摘要、工具调用与阶段说明，完成后自动折叠执行过程并保留最终答复；
  - 工具调用支持就地展开查看各自输出（保留右侧整轮顺序任务日志与交互终端）；
  - 支持 Codex App Server 与 Antigravity ACP 聊天内交互审批、阻塞/非阻塞提问卡片及问答历史回显（敏感输入自动脱敏）；
  - 支持吸底任务步骤进度条，统一适配 Antigravity、Codex 与 Claude 的任务步骤；
  - 支持导入 Codex、Claude Code 与 Antigravity 本地会话。
- **内置项目工作区**：集成项目终端、带语法高亮与行号定位的文件预览器（支持 Markdown 渲染/源码切换），以及内置 Git 变更审阅（Diff、勾选文件提交、跟踪分支推送与任务级变更摘要）。
- **跨端访问与技能额度**：提供局域网 / 反向隧道手机网页端适配、全局技能管理与 `/` 技能调用、图片应用内预览与多账号额度中心。

---

## 快速开始

### 1. 环境准备

- **Node.js 24**（含 `npm`）
- **Git**
- 至少安装并登录一个受支持的 Agent CLI（如 Claude Code、Codex CLI、Antigravity 等）或准备好官方 API Key

### 2. 克隆与启动

```sh
git clone https://github.com/LevyDeng/ai-team.git
cd ai-team
```

- **Windows**：双击 `ai-team.cmd`
- **macOS**：在访达中双击 `ai-team.command`，或在终端运行 `./ai-team.command`

首次启动会自动下载 Electron 与运行依赖（macOS 可用 `./ai-team.command --prepare-only` 仅检查并准备依赖）。

### 3. 基础配置

1. 在「角色」中选择 Agent 类型与运行位置；使用原生账号时，点击「登录原生账号」。
2. 在「项目」中添加对应运行位置上的工作目录并邀请角色。
3. 新建单聊或群聊，发送一条短消息验证连通性。

只使用本机角色时可直接启动；如需在 Linux VPS 上运行角色，请参考 [安装与连接指南](docs/SETUP.md) 添加 SSH 位置或执行自动安装（每个角色只需配置其所在位置的项目目录）。

### 4. 界面版本与手机端

- **桌面端切换界面**：旧版为默认界面，可在「设置 → 通用设置 → 界面版本」切换试用 UI v2，也可从新版右上角菜单切回旧版。两个版本共用同一个本地工作区与聊天数据库，切换时会自动重启工作台（部分高级操作仍保留在旧版）。
- **手机连接页**：访问地址附加 `?ui=v2` 或 `?ui=legacy` 可独立切换界面版本，无需重新配对。新版手机顶栏提供阅读模式，导航栏末尾手机图标可切换横竖屏，项目终端与交互终端底部提供触屏快捷键。
- **手机端手势与视频**：在回复中点击电脑本机项目目录内的 MP4 / WebM 链接即可工作台内直接预览（无需上传，优先使用 H.264 编码 MP4）；从页面内容区向左滑可关闭弹窗、收起侧栏或退出阅读模式（系统边缘返回手势仍由系统控制）。

### 5. 更新与源码 ZIP 迁移

**macOS 推荐始终使用 Git 克隆安装，不建议使用 GitHub 的 Source code (zip)。**

- Git 版本启动后会自动检查正式发布版本；发现新版时，在「设置 → 更新中心」点击「更新并重启」（仅快进至官方发布标签，不会覆盖本地修改）。
- 也可退出应用后运行 `git pull --ff-only` 再启动（跟随 `main` 分支，可能包含未发布改动）。
- 已使用源码 ZIP 且当前版本包含「更新并重启」时，点击后应用会校验源码与正式标签匹配，匹配后原地接入 Git 并保留 `.runtime/` 与 `.env`；不匹配则停止且不覆盖文件。

<details>
<summary>旧源码 ZIP（v0.1.9 及更早版本）原地接入 Git 升级命令</summary>

先退出应用，在原解压目录的终端执行以下命令即可原地接入 Git 并升级到最新 `main`（保留 `.runtime/`、`.env` 和 `desktop/node_modules/`；如自行修改过源码请先备份）：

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

完成后重新双击 `ai-team.command` 启动，后续即可通过「设置 → 更新中心」一键更新。

</details>

### 6. 平台差异说明

- **macOS 系统听写**：在「系统设置 → 键盘 → 听写」开启系统听写后，点击消息框旁麦克风即可语音输入到草稿，按 `Esc` 结束听写；也可直接使用键盘听写快捷键。
- **macOS vs Windows**：macOS 上的远端角色可使用普通 SSH 位置，手机可通过局域网配对；本机 Windows-MCP 桌面操控、内置 Relay VPS 连接，以及经由 Windows-MCP 反向隧道的公网手机配对需在 Windows 上运行。

---

## 目录结构

```text
ai-team/
├── desktop/                # Electron 桌面端主进程与核心工作台逻辑
│   ├── workbench/          # 工作台后端（会话、多引擎协议、Git/文件工具、桥接服务）
│   ├── ui/                 # UI v2 前端（React 19 + TypeScript + Vite + Tailwind + Radix UI）
│   └── test/               # 桌面端单元测试与协议测试
├── server/                 # Relay 服务端与远程连接脚本
├── docs/                   # 安装、使用、架构与设计文档
├── tests/                  # 根目录集成/脚本测试
├── AGENTS.md               # 项目开发与 AI 协作规范
└── .env.example            # 服务端配置模板
```

---

## 本地开发与测试

### 后端与 Electron 工作台

```sh
cd desktop
npm ci
npm test
```

常用脚本：
- `npm start`：前台启动工作台
- `npm run classic`：以旧版界面启动
- `npm run smoke:workbench`：运行工作台 Electron 冒烟测试

### UI v2 前端开发

```sh
cd desktop/ui
npm ci
npm run typecheck   # TypeScript 类型检查
npm run build       # 构建生产产物到 desktop/workbench/ui-dist/
npm run dev         # 监听模式构建
```

### 配置与本地数据

- 真实的 `.env`、SSH 私钥、API 密钥、账号登录凭据以及 `.runtime/` 下的对话数据库仅保留在本机，切勿提交到仓库。
- 仓库中的 [`.env.example`](.env.example) 为服务端配置模板；本地临时验证脚本、截图与宣传视频素材统一放置在根目录 `.tmp/` 下。

---

## 协作说明

欢迎通过 Issue 或 Pull Request 参与改进。提交改动前请遵循以下约定：

### 1. 开发与提交流程

1. 从最新 `main` 创建独立功能或修复分支（如 `feat/xxx`、`fix/xxx`），保持单次 PR 聚焦明确主题。
2. 改动涉及前端界面时，请重新执行 `cd desktop/ui && npm run build` 确认类型检查与构建通过；改动涉及后端逻辑时，请补充并运行对应 `desktop/test/` 单元测试。
3. PR 描述建议说明：**改动动机、主要变更、兼容性影响与实际验证范围**（未覆盖的平台或环境请如实注明）。

### 2. 提交信息规范（Vue 风格）

采用 Vue 风格 Conventional Commits，**允许中英文混用**：

```text
type(module): desc

body/list

footer
```

- **`type`**：`feat`（新功能）、`fix`（修复）、`docs`（文档）、`style`（样式/格式）、`refactor`（重构）、`perf`（性能优化）、`test`（测试）、`build`（构建/依赖）、`ci`（CI）、`chore`（杂项）、`revert`（回滚）。
- **`module`**（跨仓库全局改动可省略）：模块简称，如 `ui`、`chat`、`git`、`acp`、`codex`、`mobile`、`workflow`、`workbench`、`docs`、`readme`。
- **`desc`**：简洁描述本次改动。
- **`body/list`**（可选，复杂改动建议填写）：以段落或列表补充背景与要点。
- **`footer`**（可选）：破坏性变更（`BREAKING CHANGE: ...`）或关联单号（`Refs #2`、`Closes #...`）。

示例：

```text
feat(chat): 支持工具调用内联输出展示

- 按工具 ID 关联 Codex / Claude / ACP 的执行输出并懒加载读取
- 保留右侧「任务输出」Tab 展示整轮原始流式日志
- 补齐多引擎单元测试与桌面/390px 窄屏验证

Refs #2
```

### 3. 代码与界面约定

- **面向用户的界面**：所有导航、菜单、按钮、提示、空状态和程序生成的错误文案默认使用**简体中文**；保留产品名、模型 ID、命令、路径、厂商原始输出及用户自写内容。
- **代码与测试**：源码注释、内部标识符、开发日志与测试夹具默认使用英文。
- **AI 协作规则**：完整项目级开发约束见 [AGENTS.md](AGENTS.md)。

---

## 相关文档

- [安装与连接指南](docs/SETUP.md)
- [中文工作台使用说明](docs/Relay-Desk-Workbench.md)
- [进阶配置与排障](docs/ADVANCED.md)
- [UI v2 设计规范](docs/ui-v2-design-spec.md)
- [便携版打包与发布说明](docs/PORTABLE-RELEASE.md)

---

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

---

## 许可证与支持

- **许可证**：本仓库暂未指定开源许可证（未包含 `LICENSE` 文件），代码使用与分发权限以原作者仓库声明为准。
- **关于与支持**：在桌面端打开「设置 → 关于」，即可查看项目简介、GitHub 仓库链接，以及微信赞赏码和支付宝收钱码。
