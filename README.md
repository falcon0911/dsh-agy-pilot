<h1 align="center">dsh-agy-pilot</h1>

<p align="center">
  <b>Google Antigravity (<code>agy</code>) 架构师领航 × DeepSeek Harness (<code>dsh</code>) 并发蜂群编排插件</b><br />
  <sub>Intent Interview (<code>/grill-me</code>) · Read-Only Planning · Concurrent DSH Swarm · Independent Audit & Rework Loop · Shadow Fleet Projection & Top-Down Pilot Command View</sub>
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

### 2. 原生「编队」影子入编 & 「🧭 领航全景」顶层上帝视角（v0.6.0）
- **原生「编队」影子子会话投影（零额外 DeepSeek 费用）**：每次运行 `agy_grill` / `agy_plan` / `agy_audit`，插件自动通过 DSH 原生持久化接口创建真实只读影子子会话（`origin: "subagent"`，`provider: "antigravity"`），实时写入 AGY 读仓步骤、真实 Token 统计与完整计划/审计报告：
  - 无需修改 `dsh-context`，**AGY 节点（`agy-grill` / `agy-architect` / `agy-auditor-r1`）自动出现在原生「编队 → Agent 网络」**，运行中实时呼吸闪烁，点击节点直接钻取完整 AGY 轨迹；
  - 历史已完成会话可在「领航全景」里**一键同步入编**（幂等无重复），且绝不误计 DeepSeek 人民币账单。
- **专属「🧭 领航全景」顶层指挥台 Tab**（挂载于 `conversation.view`）：
  - 以 **👑 顶层 AGY 领航官 → 🎯 中层 DSH 主控调度官 → 🐝 底层按 Wave 波次展开的蜂群任务矩阵** 三层金字塔俯视全局；
  - 实时联动 DSH `sessions.list`，把规划中的 `T1..TN` 自动匹配到真实子 Agent 状态卡片（运行中/已完成/文件所有权），点击任意节点直接跳转进入对应子会话。

### 3. 安全与工程护栏
- **严格同源鉴权**：所有 Web API（`/api/agy-pilot/state`、`/mode`、`/usage`、`/models`、`/overview`、`/sync-fleet`）均注册在 DSH 原生 `ctx.connection.fetch` 共享连接通道上，**零 `isLoopbackRequest` 免鉴权绕过**，未鉴权请求一律 `HTTP 401`。
- **只读规划与审计硬约束**：每次调用 `agy -p` 自动生成临时 `--settings` 权限文件，显式允许只读探查，同时**硬拒绝**对目标工作区的写入（`write_file(<cwd>/**)`）及变更类 git/fs 命令。
- **SSH 环境防掉登**：调用 `agy` 子进程时自动剥离 `SSH_CONNECTION / SSH_CLIENT / SSH_TTY`，避免 macOS 下经 SSH 启动时无法读取 Keychain OAuth 凭据。
- **原子落盘**：会话模式、模型偏好与任务运行记录均以 `0600` 权限原子写入 `$DSH_HOME/agy-pilot/`，不落盘任何明文密钥。

---

## 合规与账号安全说明（为什么合规、避免风控风险）

很多开发者关心“在第三方工具里调用 AGY 会不会触发 Google 风控或封号”。本插件在设计之初就把**严格遵守 [Google Antigravity 服务条款](https://antigravity.google/terms/)** 作为第一红线：

1. **仅调用官方未修改 `agy` CLI 的公开能力**：本插件以标准子进程方式调用用户本机安装的官方 `agy` 二进制，仅使用 `agy --help` 公开文档化的非交互参数（`agy -p --mode plan --output-format stream-json --json-schema`、`agy models`、`agy usage --json`、`agy login --status`）——这些能力本就是官方为脚本、编排器与 IDE 扩展集成设计的标准入口。
2. **零逆向、零抓包、零私有协议仿冒**：不反编译、不修改官方二进制，不伪造内部请求头或私有 RPC，不绕过任何客户端校验或反滥用机制。
3. **不接触、不提取、不转发 OAuth 凭据**：身份认证完全由用户在自己机器上运行官方 `agy login` 完成，令牌仅保存在官方 CLI 自管的系统凭据库（如 macOS Keychain）中；本插件**从不读取、缓存、上传或共享**任何账号 Token。
4. **单用户低频调用、严禁多号轮询与限额绕过**：
   - 不支持、也不提供多账号池轮询（Account Pooling / Rotation）、共享转售或绕过 5 小时 / 周限额的功能；
   - 仅在用户主动发起复杂任务的**头尾（意图对齐 / 架构规划 / 终审）**低频调用 AGY，中段高频并发编码由 DSH 自身小队承担；
   - 额度与模型列表查询内置 **60s / 300s 缓存与并发去重**，避免高频轮询触发限流，并在悬停浮层主动提示当前剩余额度以便合理节制使用。

> **Google Antigravity 官方 FAQ 原文背书（[antigravity.google/docs/faq](https://antigravity.google/docs/faq)）**：
>
> *"Running the unmodified Antigravity harness through its supported interfaces is permitted—including wrapping it with a third-party UI (for example, via Agent Client Protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms..."*
>
> **免责提示**：本插件为独立开源社区集成工具，非 Google 官方出品。请始终在本人合法授权的个人/企业 Antigravity 账号下按正常开发频率使用，勿用于自动化刷量、转售代理或任何违反 Google Antigravity 服务条款的场景。

---

## 前置条件

1. **DeepSeek Harness（DSH）**：`>= 0.3.0-rc.4` 或 `0.4.x`（Node.js `>= 22`）
2. **Google Antigravity CLI（`agy`）**：安装并与 DSH 运行在同一台主机上，并完成登录：
   ```bash
   curl -fsSL https://antigravity.google/cli/install.sh | bash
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
    defaultComputeProfile: balanced  # 算力规划档位：balanced | local_abundant
    modelConstraints: []             # 可选本地模型并发/禁孙代理/禁静默降级声明
    maxGrillRounds: 5                # 意图拷问最大轮次（1-8）
    defaultConfirmBeforeExecute: true
    maxReviewRounds: 2               # 审计总轮数上限（含初审，1-5）
    checkpointReviewModel: ""        # 中段体检模型（留空沿用审计/规划模型）
    maxCheckpointReviews: 3          # 单次任务最大 AGY 中段体检次数（1-6）
    autoVisualCheckpointReview: true # 首个产出截图工件的波次宿主默认强制触发 1 次双表视觉体检
    leadWriteGuard: block            # D0 主控写源码护栏：block（硬拦截）| warn（仅提醒）| off
    leadReadStreakThreshold: 3       # D0 主控连续直读源码早刹阈值（2-10，健康轮次 0 消耗）
    timeoutMs: 900000                # 单次 AGY 调用超时（毫秒，默认 15 分钟）
    maxDiffChars: 45000              # 传入终审的内联 git diff 上限
```

### v0.9.0 规划治理与执行闭环升级
- **双算力档位 (`computeProfile`)**：默认 `balanced`（竖切稳健、控规模），可一键切 `local_abundant`（本地充沛算力：解锁竖切深迭、`best_of_n` 多候选赛马、`simulation` 大规模真值仿真，仍禁止大爆炸瀑布与同源评审戏剧）；支持 `/agy-pilot profile balanced|local_abundant`。
- **非 Git 三层自动兜底**：新建子项目（`project_init_dir`）自动写安全 `.gitignore` + `git init` + 零配置波次 commit；存量非 Git 目录自动拍波次增量快照（零污染原目录）；巨型混合目录拒绝建 `.git`。
- **零 AGY 消耗本地波次闸门 (`agy_wave_checkpoint`)**：每波结束检查 `owned_files` 越界、自动记录 Git/快照检查点、命中 `milestone_stop_after_wave` 时机械停靠 (`checkpoint_paused`)；提供只读 `preview_rollback`（破坏性写盘回滚留待 v0.9.1 专项验证后启用）。
- **轻量 Schema 软预警与模型护栏 (`modelConstraints`)**：超规模/评审占比过高/孙代理过多/无上限循环门禁时在确认卡红黄灯预警（不硬卡死）；受限模型自动按波次限并发、禁孙代理，并在协议层禁止刷探针与静默降级。
- **中途修订 (`agy_amend_plan`) 与跨会话接力 (`continue_from_run_id`)**：中途裁撤任务或调整验收标准后，`agy_audit` 自动按最新合同审查、看板标灰已裁撤节点；新规划自动将同会话未确认旧计划标 `superseded`；新会话可继承 `handoffSummary` 无缝接力下一里程碑。
- **看板三段式匹配修复**：协议强制子代理名带 `T<n>-` 前缀，`client.js` 增加 `T<n>` → 唯一角色 slug → 唯一词元重叠三段式匹配，彻底告别任务卡全灰进「追加」。

### v0.9.1 事件驱动中段体检与「一键纠偏卡」
- **事件驱动 AGY 中段体检（`agy_wave_checkpoint(ai_review=true)`）**：不做高频轮询，仅在两类高价值节点触发（① 首次出 E2E 截图/首版集成工件；② 连续报错熔断），用 `read_file` 实看本地截图/参考图与语义证据，输出三态 `CONTINUE / STEER / HALT` 与可选 `suggested_amendment`（`maxCheckpointReviews` 默认 3 次上限）。
- **「一键纠偏 / 高危停机卡」与鉴权路由 `POST /api/agy-pilot/steer`**：`STEER / HALT` 时自动停靠 `checkpoint_paused` 并落盘 `pending_steer`（**绝不自动覆盖 Goal**）；在「领航全景」展示可编辑纠偏指令、投递模式（`排队 Queue` / `插队 Steer`）、可选同步修订合同按钮，人工确认后直投 DSH 主控；若当前会话未活跃则返回 `409 AGENT_NOT_ACTIVE` 并提示一键复制。
- **工件路径安全净化**：`sanitizeCheckpointArtifactPaths` 严格拦截敏感文件名、非法后缀、路径穿越/符号链接逃逸、超大文件并限制最多 8 个路径；非工作区参考图父目录按需注入 `extraReadPaths`。

### v0.9.2 D0 主控防写码硬护栏与规划消胶水
- **D0 主控写前硬拦（`ctx.tools.guard`）**：在 `swarm_parallel` 执行阶段，通过 DSH 原生 `ctx.tools.guard`（同时覆盖直调与 PTC `run_code` 子调用）硬拦截 D0 主控使用 `write` / `edit` / `apply_patch` / `str_replace_editor` 改写业务源码或子任务 `owned_files`，以及通过 `bash` 重定向/内联脚本写源码；**完全不误伤 D1/D2 子代理（`delegationDepth >= 1`）、`serial_steps`、文档简报（`docs/`、`*.md`）与 `git commit`/测试验证**。可按 `leadWriteGuard: block | warn | off` 配置。
- **健康轮次 0 消耗连读源码早刹（`tools/post-execute`）**：平时不追加任何 token；仅当 D0 主控在 `swarm_parallel` 下连续直读源码达到 `leadReadStreakThreshold`（默认 3 份）时，在 turn 末尾通过 `additionalContexts` 注入一条简短早刹提醒，并在派发 `subagent` / 波次检查点后自动清零。
- **规划层消胶水（`buildPlanPrompt`）**：禁止波次间遗留“无主胶水层/共享底座活”，强制将资产拉取、公共加载器、SW 缓存等拆为独立具名 `T0`/`T_prep` 任务并明确 `owned_files`，避免 D0 主控空闲顺手下场写码。

### v0.9.3 实证缺陷闭环：波次检查点净化、实时 HEAD 接力、首波双表视觉体检与规划防盲并行
- **[P0] `agy_wave_checkpoint` 工件净化与 `prev..HEAD` 并集越界核验**：`commitWaveCheckpoint` 严禁扫入 `reviews/`、`test-results/`、`playwright-report/`、临时日志（`*.log`/`*.out`/`.started`）以及未在 `owned_files` 中的二进制/媒体文件（PNG/JPG/MP4 等），并自动卸载误暂存工件；`collectWaveDeltaUnion` 取 `prevCheckpoint..HEAD` 已提交差异与工作区树增量并集，彻底堵死 D0 提前手工 `git commit` 绕过 `owned_files` 边界核验的漏洞。
- **[P1] `handoffSummary` 实时同步 `HEAD` 与 `HEAD^{tree}`**：`agy_audit` 终审完成及 `continue_from_run_id` 跨会话接力时，通过 `inspectGitHeadRefs` 实时读取 worktree 最新 `git rev-parse HEAD` 与 `HEAD^{tree}`，确保返工与归档提交不再丢失。
- **[P1] 宿主强制首波视觉中段体检 + 视觉双表模板**：`autoVisualCheckpointReview: true` 默认对首个产出截图/裁剪图工件的波次由宿主层自动触发 1 次 `ai_review`（`discoverWaveVisualArtifacts` 自动排除静态图标/贴图并优先抽检高清裁剪图 + 均匀分布全屏图）；审图模板与 `CHECKPOINT_REVIEW_SCHEMA` 升级为「表 A：相对基线不退化 + 表 B：绝对体验底线（穿模/重影、空间净空与对齐、底座杂物、光影可读性）」双表，任何表 B `FAIL` 自动将 `CONTINUE` 升级为 `STEER`。
- **[P2] 规划层禁止「实现与用法文档同波盲并行」**：在 `buildPlanPrompt` 与 `validateAndNormalizePlan` 双层约束；若检测到用法/CLI/交接文档任务与代码实现任务同波盲并行，自动补充 `depends_on` 串行化并输出 `BLIND_PARALLEL_DOC_SERIALIZED` 预警。
- **[P2] 中文目录 Worktree Slug 清洗与规划期去重读文件**：`sanitizeWorktreeSegment` 剥离前导/尾随连字符与点号（`示例项目App` → `App-...`，纯中文目录回落 `repo-...`，杜绝 `-App-...` 被误判为 CLI flag）；`buildPlanPrompt` 加入规划期批读/禁重复读约束与 `boostMode` 架构级探索预算，`runAgyStructured` 去除重复进度刷屏并输出 `readTelemetry`，`buildRepoMap` 自动透出子目录 `package.json`（如 `web/package.json`）。

---

## 项目结构与开发测试

```text
dsh-agy-pilot/
├── index.js                # Cordis 宿主入口与 Config Schema
├── client.js               # DSH Web 按钮与悬停模型/强度/额度浮层
├── cordis.patch.yml        # Bundle 自动挂载配置
├── lib/
│   ├── host-core.mjs       # 工具、斜杠命令、系统提示词与鉴权 HTTP 路由核心
│   ├── agy-runner.mjs      # agy CLI 子进程封装（stream-json / usage / models / 只读权限）
│   ├── schemas.mjs         # JSON Schema 契约、DAG 冲突分离与 Markdown 渲染
│   ├── git-worktree.mjs    # 双轨 Git 识别、外层任务 Worktree 与 Diff 采集
│   └── state-store.mjs     # 0600 原子持久化（会话模式 / 偏好 / 任务与拷问记录）
└── tests/                  # 基于 Node 原生 node:test 的单元测试套件
```

运行语法检查与单元测试（零外部依赖）：

```bash
npm run check
npm test
```

## 开源协议

[MIT License](./LICENSE)
