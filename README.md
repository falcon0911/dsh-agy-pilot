<h1 align="center">dsh-agy-pilot</h1>

<p align="center">
  <b>Google Antigravity (<code>agy</code>) 架构师领航 × DeepSeek Harness (<code>dsh</code>) 并发蜂群编排插件</b><br />
  <sub>Intent Interview (<code>/grill-me</code>) · Read-Only Planning · Concurrent DSH Swarm · Top-Down SVG DAG Command Tab · Native Fleet Projection · Independent Audit Loop</sub>
</p>

<p align="center">
  <b>简体中文</b> · <a href="./README.en.md">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/DSH-0.3.x%20%7C%200.4.x-4176e6?style=flat-square" alt="DSH Compatibility" />
  <img src="https://img.shields.io/badge/AGY%20CLI-v1.6%2B-10b981?style=flat-square" alt="AGY CLI" />
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square" alt="Node.js 22+" />
  <a href="https://antigravity.google/terms/"><img src="https://img.shields.io/badge/ToS-Unmodified%20agy%20CLI-2BB673?style=flat-square" alt="Unmodified Official agy CLI" /></a>
  <img src="https://img.shields.io/badge/License-MIT-lightgrey?style=flat-square" alt="MIT License" />
</p>

---

## 这是什么？

`dsh-agy-pilot` 是面向 **DeepSeek Harness（DSH）** 的 Cordis 全栈插件，把 **Google Antigravity CLI（`agy`）** 与 **DSH 并发智能体小队（Agent Swarm）** 各自最强的环节拼成一条完整闭环：

- **AGY 只管头尾**：开头负责深度意图对齐（`/grill-me` 逐题拷问）与只读架构拆解（`--mode plan` + 严格 `--json-schema`）；结尾负责基于真实 `git diff` 与测试输出的独立冷酷终审。
- **DSH 执掌中枢与蜂群**：全程在 DSH Web / CLI 上运行，由 DSH 主对话 AI 调度原生的多模型并发子代理（`subagent` / `ptc`）分波次执行，并完整继承你现有的 DSH 安全护栏、权限策略与 UI 进度卡片。

```text
用户在 DSH 发起任务（开启输入框旁「AGY 领航」开关，或 /grill-run / /team-run）
  │
  ▼
0. 意图预处理（默认：拷问 Grill / 可切：深思 Boost / 直出 Direct）
   ├─ Grill（AGY 模式）：agy_grill 先只读扫库，只挑查不出来的真歧义逐题给推荐选项发问
   ├─ Grill（DSH 省额模式）：由 DSH 自行扫库逐题追问，收敛出《意图规格书》再送 AGY
   └─ Boost 模式：不打扰用户，强迫 AGY 多方案对比 + 故障预演 + 对抗式红队终审
  │
  ▼
1. AGY 架构拆解（agy_plan · 默认 Gemini Neon XHigh · 只读 --mode plan）
   ├─ 若经过 AGY Grill，直接 --resume 复用拷问会话，零上下文丢失、无需二次读库
   ├─ 自动判定执行形态：swarm_parallel（并发蜂群）或 serial_steps（串行防呆，如烧录/运维）
   ├─ 严格划定接口契约 + 每个子任务的 owned_files 文件所有权 + depends_on 波次 DAG
   ├─ 内置冲突防护：若同波次存在文件重叠，自动拆分到后续波次，防止子代理互相覆盖
   └─ 代码仓自动开启外层任务级 git worktree 独立分支，绝不污染 main
  │
  ▼
2. 确认闸门（默认暂停展示拆解计划等你确认；切到 全自动⚡ 或加 --auto 可跳过）
  │
  ▼
3. DSH 智能体小队分波次执行（复用 DSH 原生并发 subagent / ptc 与全部护栏）
   └─ 跑完局部与全局验证命令（global_verify_cmds）收集真实输出
  │
  ▼
4. AGY 独立终审与返工闭环（agy_audit · 采集真实 git diff + 测试输出）
   ├─ PASS       → 返回终审报告与交付摘要（代码仓附分支 / PR 评审指引）
   ├─ NEEDS_FIX  → DSH 仅按问题清单定向返工，复审时自动 --resume 审计会话逐项核验
   └─ 超返工上限 → 停止自动循环（默认最多 2 轮），保留 worktree 与问题清单交人工拍板
```

---

## 核心亮点

### 1. Web 输入框旁「AGY 领航」控制浮层 & 实时进度条
挂载于 DSH Web `conversation.input.right` 与 `conversation.composer.dock` 槽位：
- **自解释文字按钮**：直接显示 **`AGY 领航 · 关`** / **`AGY 领航 · 确认`** / **`AGY 领航 · 全自动⚡`**，AGY 运行中自动显示阶段与计时（如 **`AGY 规划中 00:42`**）；左键三态循环，右键直切 `确认 ↔ 全自动`。
- **输入框上方实时进度条（拒绝黑盒等待）**：平时 0 高度完全隐藏；AGY 在执行拷问、规划或终审时自动浮现，实时展示当前阶段、已耗时、模型名以及 AGY 正在读取的文件/执行的只读命令，并支持一键展开查看完整带时间戳的步骤时间线。
- **视口自适应悬停控制面板**（顶部固定不裁切）：
  - **模型卡选择**：自动读取本机 `agy models` 生成模型卡片（Gemini Neon / Carbon / Helium / Hydrogen、Orchestrator、Claude Opus / Sonnet 等）；
  - **思考强度分段胶囊**：联动展示所选模型支持的强度档位（`Low | Medium | High | XHigh`），支持 **`同模`（规划与审计共用）** 或 **`规划` / `审计` 分开指定**，选择即刻持久化生效，无需重启 DSH；
  - **意图预处理切换**：一键切换 **`拷问 Grill`**（默认） / **`深思 Boost`** / **`直出`**，拷问模式支持切换 **`AGY（同规划模）`** 或 **`DSH（省额度）`**；
  - **实时 5 小时 & 周额度监控**：调用 `agy usage --json`（60s TTL 缓存 + 后台预热 + 并发去重），以绿/橙/红进度条展示剩余百分比、倒计时与北京时间（CST）重置时刻，并自动高亮当前模型对应的额度组。

### 2. 顶层「领航全景」SVG DAG 战情室 & 原生「编队」自动入编（v0.6.x 新增）
彻底打通 AGY 与 DSH 蜂群的全景可视闭环，无需修改任何 DSH 核心或 `@local/dsh-context` 代码：
- **独立「领航全景」Tab（`conversation.view`）**：以三层自顶向下战情室拓扑实时俯视全局：
  - **Tier 0 顶层领航官（AGY）**：紧凑 `98px` 指挥栏，呈现模型与思考强度、一行摘要（可展开全文）及 4 段流水线（`① 拷问` / `② 拆解` / `③ 闸门` / `④ 终审`）+ 轨迹直跳按钮；
  - **Tier 1 DSH 主控**：展示主控真实 Token、`¥` 费用、耗时、步数、上下文进度条与在编蜂群规模；
  - **Tier 2 Wave 1..N 居中依赖 DAG**：自动对 `depends_on` 做传递归约（Transitive Reduction），用彩色三次贝塞尔曲线连接真实上下游；支持**悬停任意任务卡片高亮完整上下游因果链**并淡化无关节点；每张子任务卡直接展示真实 Token、`¥`、耗时、步数、上下文条与文件所有权，点击即钻取子会话；
  - **可缩放交互画布 & 全屏战情室（v0.6.2）**：首屏按窗口高度智能**自动适配全貌**（小图保持 `100%`，复杂多波次大图自动缩进一屏）；支持 **Mac 触控板双指捏合 / `⌘`（`Ctrl`）+ 滚轮**光标锚点缩放（`30% ~ 180%`，不劫持普通上下滚屏）、**左键拖拽平移**（带 `>4px` 阈值防误触）、双击空白切换全貌/`100%`，右上角悬浮工具条提供 `− / 100% / + / ⊡ 适配全貌 / ⛶ 全屏`（`Esc` 退出全屏），单波宽并发最高 6 列自适应铺开；
  - **动态追加子代理 & 二层孙智能体递归 DAG（v0.6.3–v0.6.4）**：支持识别计划外动态追加的子代理（左侧青色虚线直连 `追加` 波次，约 5 秒实时轮询刷新）；配合 DSH `最大递归深度 = 2`，全树递归发现并服务端补全二层孙智能体名称/标签/耗时，父任务卡自动亮起可折叠的 **`↳ N孙 ▾/▸`** 胶囊开关并在下方缩进渲染零交叉孙智能体子行，同时在系统提示词中内置二层所有权护栏（允许只读分片 Map-Reduce，严禁多孙并发写同文件）；
  - **右侧闭环终审回流弧**：从末波右侧带箭头回流至顶层 `④ 终审`，直观呈现「规划 → 主控 → 蜂群 → 终审」完整闭环；顶栏同步汇总 `总计 Token · ¥ · 步数` 与 5h/周配额。
- **影子子代理自动入编原生「编队」（零额外 DeepSeek 消耗）**：`agy_grill`、`agy_plan`、`agy_audit` 执行时自动向 DSH 持久化标准影子子会话（`origin: "subagent"`、`provider: "antigravity"`），实时在原生「编队 → Agent 网络」亮起运行脉冲、保留真实耗时与只读工具步骤轨迹，支持点击钻取完整对话与旧任务一键幂等补录（`POST /api/agy-pilot/sync-fleet`）。

### 3. 安全与工程护栏
- **严格同源鉴权**：所有 Web API（`/api/agy-pilot/state`、`/mode`、`/usage`、`/models`、`/overview`、`/sync-fleet`）均注册在 DSH 原生 `ctx.connection.fetch` 共享连接通道上，**零 `isLoopbackRequest` 免鉴权绕过**，未鉴权请求一律 `HTTP 401`。
- **只读规划与审计硬约束**：每次调用 `agy -p` 自动生成临时 `--settings` 权限文件，显式允许只读探查，同时**硬拒绝**对目标工作区的写入（`write_file(<cwd>/**)`）及变更类 git/fs 命令。
- **全平台原生支持（macOS / Linux / WSL2 / Windows 原生，v0.6.5）**：自动识别官方 Windows 安装路径 `%LOCALAPPDATA%\agy\bin\agy.exe` 及 `.exe`/`.cmd` 优先级；跨平台 `PATH` 分隔符（`;` / `:`）与 Windows `Path` 大小写保护；统一通过官方 `--input-format stream-json` 经由 `stdin` 传输提示词与大段 `git diff`，彻底消除 Windows 8KB/32KB 命令行长度上限与 `cmd.exe` 转义问题，并同步覆盖 Windows 写/删只读护栏。
- **SSH 环境防掉登**：调用 `agy` 子进程时自动剥离 `SSH_CONNECTION / SSH_CLIENT / SSH_TTY`，避免 macOS 下经 SSH 启动时无法读取 Keychain OAuth 凭据。
- **原子落盘**：会话模式、模型偏好与任务运行记录均以 `0600` 权限原子写入 `$DSH_HOME/agy-pilot/`，不落盘任何明文密钥。

---

### 4. 工程可靠性与证据链加固（v0.7.0）
- **入口硬状态机与轮次语义统一**： 在入口硬拦非法阶段（）、已完成/超轮次重审（ / ）与空 （）；支持显式  人工逃生； 统一为总审计轮数（含初审）； 自动校准  与 blocker/major/未过验收项的一致性并确定性派生 ；审计异常回滚保留原  并落盘结构化 。
- **真实单轮挂钟耗时、取消归因与真实阅读记录**：分离宿主挂钟耗时  与 CLI 累计值 （修复  耗时漂移）；统一 （ /  /  /  等）；从  真实采集 。
- **非 Git 目录 manifest-first 轻量基线**：对非 Git 工作区拍轻量指纹基线（5000 文件/深度 8/3s/64KB 单文件/4MB pre-image/50MB LRU 总盘），强制排除敏感文件名、symlink 与构建/依赖目录，超限诚实降级 /；顺修空 Git 仓  识别。
- **Git Diff 证据链 v1**： 失败显式报  不伪装无变更；按 4 档风险 tier 排序 + 按文件独立截断 + tracked/untracked 双向敏感过滤；无损脱敏全量工件落盘  并自动加入只读允许路径；截断提示统一 。
- **只读权限双档制与事后零副作用校验**：（默认，保留只读脚本探查深度）与 （纯只读命令白名单）分平台规则； 收敛至工作区与工件目录并拒绝敏感凭据；执行前后比对工作区写指纹，检出意外写入并告警。

### 5. 增量 Diff、P0 覆盖门禁、越界抓包与 Repo Map（v0.8.0）
- **R2+ 增量 Diff（外部临时 `GIT_INDEX_FILE` 树快照）**：返工复审只展示 `R(N-1) -> R(N)` 增量 diff（支持脏主仓/空仓且绝不污染真实 `.git/index` 或把敏感文件写入 `.git/objects`）；全量基线工件仍保留供按需 `read_file`，增量工件 `audit-rN-delta.diff` 以 `0600` 落盘。
- **真实 `observedReadFiles` 截断 P0 覆盖门禁**：宿主依据 `stream-json` 真实工具调用（绝不信模型自报），若被截断/省略的 P0 核心文件未通过 `read_file`/工件读取/只读命令实际核查，自动将 `PASS` 降级为 `NEEDS_FIX` 并附 `COV-1` 问题；Prompt 提前列出 `REQUIRED INSPECTION (Truncated P0 Files)`。
- **纯本地 `owned_files` 越界抓包**：0 额外 AGY 调用，自动比对变更文件与计划 `owned_files`/`read_only_files`，越界与只读越界项自动写入终审 Prompt、Markdown 与 `boundary_check` 返回值。
- **规划前轻量目录地图 Repo Map**：400ms / 深度 3 / 120 条目 / 4500 字符硬预算，排除敏感文件、依赖/产物目录与 symlink；首轮 `/grill-me` 与独立规划自动预喂目录树、`package.json` 摘要、README 标题与脱敏 Git 快照，复用 `grill_id` 续接时不重复注入。

## 合规与账号安全说明（为什么合规、避免风控风险）

很多开发者关心“在第三方工具里调用 AGY 会不会触发 Google 风控或封号”。本插件在设计之初就把**严格遵守 [Google Antigravity 服务条款](https://antigravity.google/terms/)** 作为第一红线：

1. **仅调用官方未修改 `agy` CLI 的公开能力**：本插件以标准子进程方式调用用户本机安装的官方 `agy` 二进制，仅使用 `agy --help` 公开文档化的非交互参数（`agy -p --mode plan --output-format stream-json --json-schema`、`agy models`、`agy usage --json`、`agy login --status`）——这些能力本就是官方为脚本、编排器与 IDE 扩展集成设计的标准入口。
2. **零逆向、零抓包、零私有协议仿冒**：不反编译、不修改官方二进制，不伪造内部请求头或私有 RPC，不绕过任何客户端校验或反滥用机制。
3. **不接触、不提取、不转发 OAuth 凭据**：身份认证完全由用户在自己机器上运行官方 `agy login` 完成，令牌仅保存在官方 CLI 自管的系统凭据库（如 macOS Keychain）中；本插件**从不读取、缓存、上传或共享**任何账号 Token。
4. **单用户低频调用、严禁多号轮询与限额绕过**：
   - 不支持、也不提供多账号池轮询（Account Pooling / Rotation）、共享转售或绕过 5 小时 / 周限额的功能；
   - 仅在用户主动发起复杂任务的**头尾（意图对齐 / 架构规划 / 终审）**低频调用 AGY，中段高频并发编码由 DSH 自身小队承担；
   - 额度与模型列表查询内置 **60s / 300s 缓存与并发去重**，避免高频轮询触发限流，并在悬停浮层主动提示当前剩余额度以便合理节制使用。

> **免责提示**：本插件为独立开源社区集成工具，非 Google 官方出品。请始终在本人合法授权的个人/企业 Antigravity 账号下按正常开发频率使用，勿用于自动化刷量、转售代理或任何违反 Google Antigravity 服务条款的场景。

---

## 前置条件

1. **DeepSeek Harness（DSH）**：`>= 0.3.0-rc.4` 或 `0.4.x`（Node.js `>= 22`）
2. **Google Antigravity CLI（`agy`）**：安装并与 DSH 运行在同一台主机上，并完成登录：
   - **macOS / Linux / WSL2**：
     ```bash
     curl -fsSL https://antigravity.google/cli/install.sh | bash
     agy login
     agy login --status
     ```
   - **Windows 原生（PowerShell）**（默认安装到 `%LOCALAPPDATA%\agy\bin\agy.exe`，v0.6.5 自动识别）：
     ```powershell
     irm https://antigravity.google/cli/install.ps1 | iex
     agy login
     agy login --status
     ```

---

## 安装指南

### 方式 A：DSH 插件中心一键安装（推荐）

无需手改配置、无需构建步骤，直接在 DSH Web 界面完成安装：

1. 打开 DSH Web 左侧 **插件（Plugins）** 页面；
2. 点击右上角 **「+ 添加插件」**；
3. 在输入框中直接粘贴本仓库地址，点击 **「安装」**：
   ```text
   https://github.com/falcon0911/dsh-agy-pilot
   ```
   （也支持简写 `github:falcon0911/dsh-agy-pilot`）
4. 安装完成后在插件列表中确认开关为 **运行中**，刷新对话页面即可在输入框右侧看到 **`AGY 领航`** 按钮。

### 方式 B：通过 DSH 命令行安装

```bash
dsh plugin --profile web add https://github.com/falcon0911/dsh-agy-pilot
```

### 方式 C：克隆到本地以 `link:` 挂载（二次开发）

```bash
git clone https://github.com/falcon0911/dsh-agy-pilot.git
```

在 `~/.dsh/profiles/web/package.json` 中添加依赖与 bundle：

```json
{
  "dependencies": {
    "dsh-agy-pilot": "link:/path/to/dsh-agy-pilot"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "dsh-agy-pilot"
      ]
    }
  }
}
```

然后安装并重启你的 DSH Web 服务：

```bash
cd ~/.dsh/profiles/web
pnpm install --ignore-scripts
```

---

## 日常用法

### 1. 界面开关（推荐）
打开 DSH Web 对话页，点击输入框右侧的 **`AGY 领航`** 按钮开启，鼠标悬停即可调整模型、思考强度、意图预处理模式并随时查看 5h/周额度；之后直接用自然语言发任务即可。

### 2. 斜杠命令
| 命令 | 作用 |
|---|---|
| `/grill-run [--auto] <需求>` | 从 `/grill-me` 逐题意图拷问起步，聊透后无缝衔接拆解 → 蜂群 → 终审 |
| `/team-run [--auto] <需求>` | 跳过拷问，直接启动「AGY 规划 → DSH 蜂群 → AGY 终审」三段式 |
| `/agy-pilot [on\|auto\|off\|status]` | 切换当前会话领航模式，或查看当前模型、登录态与 5h/周额度 |

### 3. 注册工具（供 DSH 主 Agent 调度）
- `agy_grill`：单轮 `/grill-me` 意图访谈（自动 `--resume` 多轮收敛出 `Intent Brief`）
- `agy_plan`：只读架构拆解、波次 DAG 冲突归一化与外层 `git worktree` 准备（支持 `grill_id` 无缝续接与 `boost: true`）
- `agy_confirm_plan`：用户确认或取消待执行计划
- `agy_audit`：自动采集 `git diff` + 测试输出送 AGY 终审（支持返工复审 `--resume` 与上限熔断）
- `agy_pilot_status`：查看会话状态、运行记录与 `agy` CLI 健康度

---

## 配置项（`cordis.patch.yml`）

插件大多数偏好可直接在 Web 悬停浮层中实时修改并持久化；也可在 profile 的 `cordis.patch.yml` 中覆写默认值：

```yaml
- id: dsh-agy-pilot
  name: "dsh-agy-pilot"
  config:
    agyBin: ""                       # 留空自动查找 ~/.local/bin/agy
    planModel: gemini-4-neon-xhigh   # 默认规划模型
    auditModel: gemini-4-neon-xhigh  # 默认审计模型
    auditSessionMode: fresh          # 首次终审：fresh（独立冷酷审稿）| resume_plan（复用规划会话）
    defaultIntentMode: grill         # 默认意图预处理：grill | boost | direct
    defaultGrillEngine: agy          # 默认拷问引擎：agy | dsh
    maxGrillRounds: 5                # 意图拷问最大轮次（1-8）
    defaultConfirmBeforeExecute: true
    maxReviewRounds: 2               # 最大审计总轮数（含初审，默认 2 = 1 初审 + 1 复审；1-5）
    timeoutMs: 900000                # 单次 AGY 调用超时（毫秒，默认 15 分钟；若经 run_code 包裹须设外层 > 900000）
    readOnlyPolicy: inspect_plus      # 只读权限策略：inspect_plus（默认）| strict（纯只读命令白名单）
    allowSshInspect: false           # 是否允许只读阶段执行 ssh/scp/rsync（默认关）
    strictCoverageGate: true         # P0 截断文件真实阅读覆盖门禁（默认开启）
    enableRepoMap: true              # 规划/首轮拷问前预喂轻量目录地图 Repo Map（默认开启）
    maxDiffChars: 45000              # 传入终审的内联 git diff 上限
```

---

## 项目结构与开发测试

```text
dsh-agy-pilot/
├── index.js                # Cordis 宿主入口与 Config Schema
├── client.js               # DSH Web 按钮、实时进度条、悬停控制浮层与「领航全景」SVG DAG Tab
├── cordis.patch.yml        # Bundle 自动挂载配置
├── lib/
│   ├── host-core.mjs       # 工具、斜杠命令、系统提示词与鉴权 HTTP 路由核心
│   ├── shadow-session.mjs  # AGY 影子子会话投影器（零额外费用入编原生「编队」与历史回填）
│   ├── agy-runner.mjs      # agy CLI 子进程封装（stream-json / usage / models / 只读权限）
│   ├── schemas.mjs         # JSON Schema 契约、DAG 冲突分离与 Markdown 渲染
│   ├── git-worktree.mjs    # 双轨 Git 识别、外层任务 Worktree 与 Diff 采集
│   └── state-store.mjs     # 0600 原子持久化（会话模式 / 偏好 / 任务与拷问记录）
└── tests/                  # 基于 Node 原生 node:test 的单元测试套件（20 项测试）
```

运行语法检查与单元测试（零外部依赖）：

```bash
npm run check
npm test
```

## 开源协议

[MIT License](./LICENSE)
