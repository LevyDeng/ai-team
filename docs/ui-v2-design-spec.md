# AI 小队 · UI v2 设计与架构规范（方案 A：换壳不换芯）

> 当前集成以主线为准。下面保留贡献者的设计记录，不代表所有功能已迁移，也不代表现有后端已替换。
> 新版默认不启用。电脑端在「设置 → 通用设置 → 界面版本」切换，新旧版共用同一个工作区。新版也可通过右上角菜单返回旧版。
> 手机端可在同一配对连接下单独选择界面。高级角色配置及未迁移操作继续在旧版使用。
> 账户额度在新旧界面均可手动刷新 Antigravity CLI 的官方 JSON 结果（1.5.28+）。本机原生终端面板保留作备用；未采用 PR 中会把缺失值转成 0% 的解析方式。
> macOS 默认保留现有 Electron 应用身份，只更新 Dock 图标、界面及后台任务显示。重新签名的 .app 外壳仅可通过 AI_TEAM_MAC_BRANDED_APP=1 显式启用，以免影响现有钥匙串访问。


> 本文档作为 `feat/ui-v2` 分支前端重构的单一设计事实来源（Single Source of Truth）。
> 目标：**保留现有 Electron 主进程与 `window.desk` 后端能力，用现代前端技术栈（Vite + React + TypeScript + Tailwind CSS v4 + shadcn/ui + Zustand）重塑一套具备旗舰桌面质感的多 Agent 协作工作台。**

---

## 1. 设计原则

1. **原生桌面质感，消除“网页套壳感”**：融合标题栏、品牌级 Dock 图标、符合 macOS/Windows 习惯的窗口拖拽与键盘导航。
2. **现代 AI 工作台流式阅读，而非传统 IM 聊天室**：居中阅读列、AI 回复去厚重气泡、工具调用卡片化、高信噪比。
3. **克制而有实体触感的微动效**：响应快（`75–180ms`）、不阻塞操作、所有交互控件五态完整，并严格尊重 `prefers-reduced-motion`。
4. **明度分层替代生硬框线**：弱化描边对比度，通过背景层级（Rail → Sidebar → Canvas → Elevated Card）建立秩序。
5. **100% 延续多主题基因**：保留并升级全部 8 套主题（跟随系统、浅色、护眼绿、暖纸米、雾霭蓝、深色、静谧暗绿、柔暖夜色）。

---

## 2. Electron 窗口外壳与品牌规范

### 2.1 融合标题栏（Unified Title Bar）
- **macOS**：
  - `BrowserWindow` 启用 `titleBarStyle: 'hiddenInset'`，`trafficLightPosition: { x: 14, y: 14 }`。
  - 窗口顶部预留 `40px` 高度的拖拽安全区（`-webkit-app-region: drag`），所有按钮、输入框、下拉框必须标记 `-webkit-app-region: no-drag`。
  - 左侧主导航 `rail` 顶部留白 `44px`，让原生红黄绿交通灯自然嵌入左侧顶区，不再出现独立的系统灰条。
- **Windows**：
  - 启用 `titleBarStyle: 'hidden'` + `titleBarOverlay`（随当前主题动态同步 `color` 与 `symbolColor`，高度 `40px`），右侧顶栏预留窗口控制按钮避让区（`padding-right: 138px`）。
- **验收要点**：拖拽顶栏空白区可移动窗口、双击可缩放/还原、全屏模式下红黄绿灯隐藏时左侧顶部留白平滑收起。

### 2.2 品牌 Dock 图标（v2）
- 告别开发态原生 Electron 原子图标与现有扁平单色线框 [app-icon.svg](../desktop/workbench/icons/app-icon.svg)。
- **视觉规范**：
  - 画布 `1024×1024`，遵循 macOS Squircle 安全边距（内容占画布约 `82%`，圆角约 `22.5%`）。
  - **底色**：深邃翡翠渐变（左上 `#1e9e5a` → 右下 `#0e5a36`），叠加极细内高光描边（`rgba(255,255,255,0.18)`）与微弱环境投影。
  - **主体符号**：体现「AI 小队 · 多角色协同」的**双交叠对话/协作节点徽记**（前景纯白主气泡 + 轻半透明副气泡或星芒汇合点），保证在 Dock `32px / 48px` 缩略尺寸下依然锐利清晰、一眼区别于普通聊天软件。
- **工程接入**：
  - 开发态启动时在 macOS 调用 `app.dock.setIcon(iconPngPath)` 即时生效；
  - 打包态同步提供 `.icns`（macOS）与 `.ico` / `.png`（Windows）。

---

## 3. 布局骨架与空间分配

```text
+-------------------------------------------------------------------------+
| [● ● ●]   |  [项目切换 ▾]  [⋯] [+]  |  新的项目 · 参与角色  [🔍] [设置]  | 40–52px 融合顶栏
+-----------+-------------------------+-----------------------------------+
|  Rail     |  [🔍 搜索会话或消息...] |                                   |
|  (56px)   |  [全部][单聊][群聊][流] |     居中阅读列 (max-width: 840px) | [右侧工具抽屉]
|           |                         |     · 用户消息：列内右对齐轻胶囊  | 默认收起为 48px
|  项目     |  ● 新的项目      20:56  |     · AI 回复：清爽文档流         | 极简图标栏；
|  角色     |    2人 · 等待开始对话   |     · 工具活动：单行折叠时间线    | 展开 380px
|  技能     |  ○ GPT, 帮我找一下...   |                                   | (可拖拽调宽)
|  位置     |                         |   [● GPT 发言中 · 1/1轮] [停止]   |
|  设置     |                         |  +-----------------------------+  |
|           |                         |  | 发送消息，输入 @ 选择角色…  |  |
|  [手机]   |  [● 0个运行中] [用量][台]|  | [📎][📷][🎤] [模型][强度][发]|  |
+-----------+-------------------------+-----------------------------------+
```

### 关键尺寸约定
| 区域 | 尺寸 | 说明 |
|---|---|---|
| 左侧主导航 `Rail` | `56px` 固定 | 图标 `20px`，选中态采用左侧 `2.5px` 主题色指示条 + 轻底色；取消大号文字块 |
| 侧边栏 `Sidebar` | 默认 `260px`（可拖拽 `220–360px`） | 顶部只留“项目切换 + 搜索 + 胶囊筛选”；排序与导入收纳在项目 `⋯` / `+` 菜单 |
| 聊天顶栏 `Chat Header` | `52px` 固定 | 融合拖拽区，标题 `15px` 加粗，参与角色头像 `26px` 叠放（带上下文环形进度条） |
| 居中阅读列 | `max-width: 840px`，左右 `padding: 24px` | 大屏居中，彻底消除左右视线横跳 |
| 右侧工具栏 `Tools Rail` | 收起 `48px` 无边框图标列；展开 `380px`（可拖拽） | “终端”与“任务输出”必须使用不同 Lucide 图标（如 `Terminal` vs `Activity`） |

---

## 4. 色彩、主题与排版 Token

### 4.1 语义 CSS 变量映射（对齐 shadcn/ui）
所有组件禁止写死色值，统一使用以下语义变量，通过 `:root[data-theme="..."]` 切换全部 **8 套主题**：

- **层级背景**：`--bg-rail` / `--bg-sidebar` / `--bg-canvas` / `--bg-surface` / `--bg-elevated`
- **边框**：`--border-subtle`（常规分割线，低对比度）/ `--border-default`（输入框、卡片）/ `--border-strong`（悬停强调）
- **文本**：`--text-primary` / `--text-secondary` / `--text-muted`
- **品牌与状态**：`--accent`（主按钮与核心激活态）/ `--accent-hover` / `--accent-soft`（选中底色与用户轻胶囊）/ `--accent-fg` / `--warning` / `--danger` / `--focus-ring`

> **深色主题（`dark`）基准参考**：`--bg-rail: #12151a`、`--bg-sidebar: #161a20`、`--bg-canvas: #1a1e25`、`--bg-surface: #21262f`、`--bg-elevated: #282e39`、`--border-subtle: rgba(255,255,255,0.07)`、`--border-default: rgba(255,255,255,0.12)`、`--accent: #18964c`。
> 其余 7 套主题（`light` / `eyecare` / `warm-paper` / `mist-blue` / `forest-night` / `warm-night` / `system`）沿用 [themes.js](../desktop/workbench/themes.js) 的色相与护眼理念，按同一明度梯度映射。

### 4.2 排版与圆角阶梯
- **正文字体**：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif`
- **等宽字体**：`"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace`
- **字号阶梯**：
  - 页面/聊天标题：`15px–16px`（`font-weight: 600`）
  - 聊天正文：`14.5px`（`line-height: 1.65`）
  - 会话列表标题 / 表单标签：`13.5px`（`font-weight: 500`）
  - 工具栏 / 按钮 / 菜单项：`13px`
  - 辅助说明 / 时间戳 / Badge：`11.5px–12px`
- **圆角阶梯**：`--radius-sm: 6px`（标签/复选框）、`--radius-md: 8px`（按钮/输入框/菜单项）、`--radius-lg: 12px`（卡片/气泡/下拉面板）、`--radius-xl: 16px`（输入卡片/对话框）。

---

## 5. 统一控件体系与微动效规范

### 5.1 控件视觉约定（基于 shadcn/ui）
1. **Button（4 变体 × 3 尺寸）**
   - 变体：`primary`（实心主题绿，全屏同一视图最多 1–2 处）、`secondary`（`--bg-surface` + `--border-default`）、`ghost`（透明底，悬停显浅底）、`danger`（默认柔和红字/浅红底，仅确认弹窗主按钮用实心红）。
   - 尺寸：`sm (28px)`、`md (34px)`、`lg (40px)`；图标按钮正方形 `28×28` / `32×32`。
   - **五态**：`default` / `hover`（底色与边框轻提亮）/ `active`（`scale(0.98)` 微按压）/ `focus-visible`（`2px` 柔和焦点环）/ `disabled`（`opacity: 0.45`）。
2. **Checkbox 与 Toggle Switch 语义分离**
   - **多选场景**（如角色选择、批量勾选）：使用定制圆角 **Checkbox**（`16×16`，圆角 `5px`，带勾选 SVG 轻弹动效），整行 `<label>` 可点击。
   - **即时开关场景**（如“AI 判断提前结束”、“保持唤醒”、“语音直发”）：使用紧凑 **Toggle Switch**（`30×17px` 胶囊滑块）。
3. **Select / Input / Dropdown / Dialog / Toast**
   - 统一 `32px / 34px` 高度与圆角，禁止不同工具栏中下拉框高矮不一或文本被截断（如推理强度选择器）。

### 5.2 微动效规范（Motion Tokens）
- **统一缓动**：`--ease-out: cubic-bezier(0.16, 1, 0.3, 1)`
- **时长阶梯**：
  - `--duration-press: 75ms`（按钮按压、Checkbox 勾选）
  - `--duration-fast: 120ms`（hover 变色、导航切换、消息操作栏淡入）
  - `--duration-normal: 150ms`（Dropdown / Popover 展开：`opacity 0→1` + `translateY(4px→0)` + `scale(0.98→1)`；工具活动卡片展开）
  - `--duration-modal: 180ms`（Dialog 淡入微缩放、Toast 滑入、右侧抽屉展开）
- **无障碍降级**：`@media (prefers-reduced-motion: reduce)` 下所有位移与缩放归零，仅保留纯状态色切换。

---

## 6. M1 核心聊天页详细设计

1. **AI 消息（清爽文档流）**
   - 左侧 `32×32` 圆形头像，右侧内容区直接排布：
     - **元信息行**：`角色名（14px 加粗）` + `模型名胶囊（11.5px 浅底）` + 弱化的次级诊断（`本机 · CLI · 缓存 87%`，悬停或点击展开详情）。
     - **正文区**：无厚重灰底框与边框，Markdown 标题、列表、表格、代码块（带语言标签与一键复制按钮）清晰排版。
     - **底部栏**：时间戳靠左或靠右稳定对齐；`任务输出 / 复制全文 / 复制诊断` 悬浮显现且**不挤压时间戳位置**。
2. **用户消息**
   - 位于居中 `840px` 列内靠右对齐，最大宽度 `78%`，采用 `--accent-soft` 浅色圆角胶囊，附件与图片以紧凑缩略图卡片附着其下。
3. **工具活动时间线卡片（Activity Card）**
   - 默认收起为单行紧凑胶囊：`[状态图标] 已完成 · 运行命令 / 1 项工具调用 [▾]`（执行中显示柔和旋转/呼吸绿点）。
   - 点击平滑展开命令详情、输出摘要与「查看完整任务输出」快捷跳转。
4. **运行态状态胶囊（替代原顶部告警横幅）**
   - 移除聊天顶栏下方横贯全屏的绿底横幅与刺眼纯红「强制结束」按钮。
   - 改为紧贴输入卡片上方的居中/左对齐轻胶囊：`● GPT 发言中 · 第 1/1 轮`，右侧紧跟轻量 `立即插队` 与柔和红字 `停止` 按钮。
5. **统一圆角输入卡片（Composer Card）**
   - 独立微抬升背景（`--bg-surface`）+ 柔和边框，聚焦时边框亮起主题色光晕。
   - 上区：多行自适应 `textarea` + 右上角轻图标「展开/收起」；若有群聊模式，在卡片顶部单行紧凑展示 `接力讨论 ▾ · 发言顺序 · 轮数 · 调整顺序`。
   - 下区：左侧「附件 / 图片 / 语音」图标 + 完整不截断的模型/推理强度选择器；右侧快捷键提示 + 主色 `发送 ▾` 分裂按钮。

---

## 7. 前端工程与双轨接入契约（给 @GPT 的落地要点）

1. **目录结构**
   ```text
   desktop/
     ui/                     # 新增：Vite + React + TS + Tailwind + shadcn/ui 源码
       src/
         api/desk.ts         # window.desk 完整类型声明与安全封装
         stores/             # Zustand 切片（app / chat / tools / ui）
         components/ui/      # shadcn/ui 基础控件
         components/chat/    # 消息流、工具活动卡片、输入卡片、运行态胶囊
         components/layout/  # 融合顶栏、Rail、Sidebar、ToolsDrawer
         pages/              # ChatPage / RolesPage / SkillsPage / LocationsPage / SettingsPage
         styles/themes.css   # 8 套主题语义 Token
     workbench/
       ui-dist/              # Vite 构建输出目录（本地 file:// 加载）
       index.html            # 旧版保留不动（供回退与 phone-bridge.cjs 使用）
   ```
2. **主进程双轨与安全白名单**
   - 更新 [main.cjs](../desktop/workbench/main.cjs#L263) 的 IPC sender 校验：允许 `workbench/index.html` 与 `workbench/ui-dist/index.html`；仅在显式开发环境变量（如 `AI_TEAM_UI_DEV_URL` 且限定 `127.0.0.1` / `localhost`）时允许开发服务器 URL。
   - 增加 UI 切换开关（默认或 `--ui=v2` 加载新版，`--ui=legacy` 回退旧版）。
3. **里程碑验收清单**
   - **M0 验收**：Electron 启动呈现融合 Title Bar + 新版品牌 Dock 图标 + 8 套主题切换 + `window.desk.snapshot()` 数据正常接入，旧版 `--ui=legacy` 可正常回退。
   - **M1 验收**：核心群聊/单聊全流程跑通（发消息、流式回复、工具活动卡片展开、Markdown 复制、图片预览、运行态停止/插队、项目切换与导入）。
   - **M2–M4**：依次迁入右侧工具抽屉（终端/任务输出/文件）→ 管理页（角色/技能/位置/设置）→ 工作流与目标模式 → 默认切换。

## 8. M0 本地运行与验收

在仓库根目录运行。首次预览前请先退出已打开的 AI 小队，应用使用单实例锁。

```sh
npm --prefix desktop/ui ci
npm --prefix desktop/ui run build
./ai-team.command --ui=v2
```

默认打开 UI v2。仓库启动器会在构建缺失或源码更新时先构建新版。可从顶栏「返回旧版」切换，也可用 `./ai-team.command --ui=legacy` 显式启动旧版。前端开发可运行 `npm --prefix desktop/ui run dev` 持续生成本地静态文件，再在 Electron 中重新加载。渲染进程继续从本地文件加载并沿用 CSP，IPC 仅接受当前工作台主窗口的顶层页面。

```sh
npm --prefix desktop start -- --workbench-ui-smoke --ui=v2
npm --prefix desktop start -- --workbench-ui-smoke --ui=legacy
```

M0 类型定义覆盖当前前端用到的快照、主题和切换接口，其他接口随业务页迁移补齐。Windows 便携包构建会纳入新版静态产物。品牌图标提供 PNG、ICNS 和 ICO，macOS 运行时使用 PNG。本仓库当前没有 macOS 安装包构建流程，ICNS 可供后续打包使用。

## 9. M1 对话预览

沿用 M0 的启动方式。新版可切换项目、筛选会话、新建单聊或群聊，并从指定位置导入 Codex 与 Claude 会话。会话侧栏按名称和最近一条消息筛选。对话支持加载更早的消息、流式回复、Markdown、按需展开工具活动和预览图片。

输入区可点名、选用技能、添加文件、粘贴剪贴板图片、调用系统听写，并可调整群聊模式、首位发言人、轮数和提前结束选项。单聊支持修改对话模型和推理强度。后续里程碑分别迁入项目工具、管理页和工作流。

M1 冒烟使用独立工作区、模拟 Agent 和临时 Codex 会话验证交互，不需要使用真实模型账户或扫描用户的 CLI 会话目录。

## 10. M2 项目工具与对话操作

右侧快捷栏提供项目终端、任务输出和项目文件。工具抽屉可拖拽调整，聚焦分隔线后也可用左右方向键调整。项目终端保留多个标签，任务输出可查看日志或连接受支持的 Codex／Claude 角色，项目文件支持目录导航和文本预览。

融合顶栏提供对话名称、参与角色和默认发言角色设置。工作台菜单提供账号用量、原生额度、保持唤醒、重启、退出和旧版入口。输入卡片将群聊策略移到卡片上方，添加紧凑技能菜单、图标展开按钮和图片附件缩略图。

M2 冒烟使用真实本机 PTY、隔离的项目及附件数据，并使用模拟响应验证交互终端和原生额度的渲染与 IPC 生命周期。


## 11. M4 工作流与统一界面

群聊顶栏「工作流与目标」提供可编辑的节点画布、已保存流程、预约启动、AI 草稿审阅、目标模式与运行记录。旧版团队或 AI 分步流程可继续运行，配置通过结构化 JSON 保留原字段。目标模式支持设置负责人、验收条件、轮次、独立复验，以及运行中的目标修改与交付验收。

桌面和手机浏览器加载同一套 UI v2 构建。桌面仍由 Electron IPC 提供数据，手机继续使用既有二维码或密钥配对、HTTP 调用和 WebSocket 更新。窄屏使用可收起的会话列表和底部导航。设备授权维护在电脑端进行。显式选择旧版时，手机连接也随工作台回退。

使用已构建的 UI 运行 `npm --prefix desktop start -- --workbench-ui-smoke`。冒烟会启动仅绑定回环地址的手机服务，用 390px 宽窗口完成配对、收发消息与工作流画布验证。
