<h1 align="center">dsh-agy-pilot</h1>

<p align="center">
  <b>Google Antigravity (<code>agy</code>) Lead Architect &amp; Auditor × DeepSeek Harness (<code>dsh</code>) Concurrent Agent Swarm</b><br />
  <sub>Intent Interview (<code>/grill-me</code>) · Read-Only Planning · Concurrent DSH Swarm · Top-Down SVG DAG Command Tab · Native Fleet Projection · Independent Audit Loop</sub>
</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <b>English</b>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/DSH-0.3.x%20%7C%200.4.x-4176e6?style=flat-square" alt="DSH Compatibility" />
  <img src="https://img.shields.io/badge/AGY%20CLI-v1.6%2B-10b981?style=flat-square" alt="AGY CLI" />
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square" alt="Node.js 22+" />
  <a href="https://antigravity.google/terms/"><img src="https://img.shields.io/badge/ToS-Unmodified%20agy%20CLI-2BB673?style=flat-square" alt="Unmodified Official agy CLI" /></a>
  <img src="https://img.shields.io/badge/License-MIT-lightgrey?style=flat-square" alt="MIT License" />
</p>

---

## Overview

`dsh-agy-pilot` is a full-stack Cordis plugin for **DeepSeek Harness (DSH)** that pairs **Google Antigravity CLI (`agy`)** with **DSH's concurrent subagent swarm**, combining the strongest capabilities of both runtimes:

- **AGY owns the bookends**: deep intent alignment (`/grill-me` structured interview) and read-only architectural decomposition (`--mode plan` + strict `--json-schema`) at the start; independent, ruthless auditing over real `git diff` and test output at the end.
- **DSH owns orchestration & execution**: everything runs natively inside DSH Web / CLI. The DSH main agent coordinates DSH's built-in multi-model concurrent subagents (`subagent` / `ptc`) wave by wave while keeping all of your existing DSH guardrails, approval policies, and native UI cards intact.

```text
User triggers a task in DSH (Composer toggle button, /grill-run, or /team-run)
  │
  ▼
0. Intent Preprocessing (Default: Grill / Optional: Boost / Direct)
   ├─ Grill (AGY engine): agy_grill inspects the repo read-only first, then asks ONE
   │  high-leverage decision question at a time with (Recommended) options until aligned
   ├─ Grill (DSH quota-saver engine): DSH interviews you locally and passes an Intent Brief
   └─ Boost mode: skips Q&A and enables multi-perspective trade-offs, pre-mortem risk
      analysis, and adversarial red-team auditing (ideal with Auto⚡ mode)
  │
  ▼
1. AGY Architect Planning (agy_plan · default Gemini Neon XHigh · read-only --mode plan)
   ├─ Seamlessly --resume's the AGY Grill conversation when linked via grill_id
   ├─ Decides execution mode: swarm_parallel (concurrent) vs serial_steps (e.g. hardware flashing/ops)
   ├─ Emits strict JSON DAG with interface_contracts, exclusive owned_files, and depends_on waves
   ├─ Built-in conflict sanitizer automatically splits any overlapping owned_files into sequential waves
   └─ Creates an isolated outer task-level git worktree branch for code repos (never pollutes main)
  │
  ▼
2. Confirmation Gate (pauses for user approval by default; skip with Auto⚡ or --auto)
  │
  ▼
3. DSH Agent Swarm Execution (native concurrent subagent waves + real verification commands)
  │
  ▼
4. AGY Independent Audit & Rework Loop (agy_audit · real git diff + test output)
   ├─ PASS       → delivers final audit report & branch/PR guidance
   ├─ NEEDS_FIX  → DSH dispatches targeted fixes for listed issues; re-audit --resume's audit session
   └─ Cap hit    → stops automatic looping (default max 2 rounds) and escalates to human review
```

---

## Key Features

### 1. Composer Toggle Button, Live Progress Dock & Antigravity-Style Hover Popover
Mounted in DSH Web's `conversation.input.right` and `conversation.composer.dock` slots:
- **Self-Explanatory Mode Labels**: displays **`AGY 领航 · 关`** / **`AGY 领航 · 确认`** / **`AGY 领航 · 全自动⚡`** directly on the button (and switches to live timers like **`AGY 规划中 00:42`** while AGY is running). Left-click cycles all 3 modes; right-click toggles `Confirm ↔ Auto`.
- **Transparent Live Progress Dock**: stays hidden at 0px when idle; automatically appears right above the composer whenever AGY is grilling, planning, or auditing — showing live elapsed time, model name, current read-only tool call/file, and an expandable timestamped activity timeline.
- **Viewport-Safe Hover Popover** (sticky header, never clipped on welcome or chat pages):
  - **Live AGY Model Cards**: dynamically populated from `agy models` (Gemini Neon / Carbon / Helium / Hydrogen, Orchestrator, Claude Opus / Sonnet);
  - **Reasoning Effort Segmented Pills**: shows the exact effort tiers supported by the selected model (`Low | Medium | High | XHigh`), with **`Same Model`** or independent **`Plan` / `Audit`** model assignment — persisted instantly with **zero DSH restart**;
  - **Intent Preprocessing Selector**: switch between **`Grill`** (default), **`Boost`**, and **`Direct`**, plus toggle the grill engine between **`AGY`** (best quality, seamless `--resume`) and **`DSH`** (saves AGY quota);
  - **Live 5-Hour & Weekly Quota Bars**: backed by `agy usage --json` (60s TTL cache + background warm-up + in-flight deduplication), displaying color-coded remaining percentages, countdowns, reset timestamps, and automatic highlighting of the active model's quota group.

### 2. Top-Down War-Room SVG DAG Command Tab & Native Fleet Projection (New in v0.6.x)
Full top-down visibility across AGY and your DSH agent swarm with zero patches to DSH core or `@local/dsh-context`:
- **Dedicated `Pilot Command` (`领航全景`) Tab (`conversation.view`)**: renders a compact single-screen 3-tier War-Room topology:
  - **Tier 0 AGY Apex Commander (`98px`)**: displays active model/effort, collapsible one-line summary, and a 4-stage horizontal pipeline (`① Grill` / `② Plan` / `③ Gate` / `④ Audit`) with direct trajectory jump buttons;
  - **Tier 1 DSH Lead Coordinator**: shows real tokens, cost, duration, step count, context pressure bar, and live swarm count;
  - **Tier 2 Centered Wave 1..N Dependency DAG**: applies transitive edge reduction to `depends_on` and renders color-coded cubic Bezier curves; **hovering any task card highlights its full upstream/downstream causal chain** while dimming unrelated nodes; every card surfaces real tokens, cost, duration, steps, context fill bar, and owned files, and clicks straight into the child session;
  - **Interactive Zoom/Pan Canvas & Fullscreen War-Room (v0.6.2)**: smart **Auto Fit-to-View** on first open (small graphs stay crisp `100%`; large multi-wave DAGs auto-fit cleanly above the floating composer), cursor-anchored **trackpad pinch / `⌘` (`Ctrl`) + wheel zoom** (`30%–180%`, never hijacking normal page scrolling), **drag-to-pan** (with `>4px` click threshold), double-click fit/`100%` toggle, floating top-right HUD (`− / 100% / + / Fit / Fullscreen`, `Esc` exits), and up to 6 concurrent columns per wave;
  - **Closed-Loop Audit Feedback Arc**: sweeps up the right margin from the final wave straight back into Tier 0 `④ Audit`, while the top bar aggregates total swarm tokens, cost, steps, and live 5h/weekly AGY quotas.
- **Native Fleet Shadow Subagent Projection (Zero Extra DeepSeek Billing)**: `agy_grill`, `agy_plan`, and `agy_audit` automatically persist durable DSH shadow subagent sessions (`origin: "subagent"`, `provider: "antigravity"`), so AGY appears natively in DSH's Fleet / Agent Network with live running pulse, authentic durations, full read-only tool transcripts, and one-click idempotent historical backfill (`POST /api/agy-pilot/sync-fleet`).

### 3. Security & Reliability by Design
- **Strict Shared-Channel Authentication**: all HTTP endpoints (`/api/agy-pilot/state`, `/mode`, `/usage`, `/models`, `/overview`, `/sync-fleet`) register exclusively through DSH's `ctx.connection.fetch` — inheriting Harness authentication and Host/Origin checks with **zero loopback auth bypass** (unauthenticated calls return `HTTP 401`).
- **Hard Read-Only Sandboxing for AGY**: every `agy -p` call passes a temporary `--settings` permission policy that allows read-only inspection while explicitly denying `write_file(<cwd>/**)` and mutating git/filesystem commands.
- **Native Cross-Platform Support (macOS / Linux / WSL2 / Native Windows, v0.6.5)**: auto-detects the official Windows install path `%LOCALAPPDATA%\agy\bin\agy.exe` (preferring `.exe` over `.cmd`/`.bat`), uses platform-aware `PATH` delimiters (`;` / `:`) while preserving Windows `Path` casing, launches `.cmd` shims safely via `ComSpec` without Node 22/24 `EINVAL` or `DEP0190`, delivers arbitrarily large prompts/diffs via official `--input-format stream-json` over `stdin` (eliminating Windows 8KB/32KB command-line limits), and extends read-only command denies for Windows.
- **SSH Auth Resilience**: strips `SSH_CONNECTION`, `SSH_CLIENT`, and `SSH_TTY` from `agy` subprocess environments so macOS Keychain OAuth stays reliable even when DSH or tests run over SSH.
- **Atomic Persistence**: session modes, model preferences, grill transcripts, and run state are written atomically with `0600` permissions under `$DSH_HOME/agy-pilot/`.

---

### 4. Reliability & Evidence Chain Hardening (v0.7.0)
- **Hard Audit State Machine**: entry gates block invalid phases (`AUDIT_PHASE_BLOCKED`), finalized/cap re-audits (`AUDIT_ALREADY_FINALIZED` / `AUDIT_MAX_ROUNDS_REACHED`), and empty `verification_summary` (`VERIFICATION_SUMMARY_REQUIRED`), with explicit `force_re_audit=true` override; `maxReviewRounds` unified as total audit rounds including initial audit; host-side consistency downgrade for inconsistent `PASS` verdicts and deterministic `next_action`; audit failures roll back to `prevPhase` with structured `lastError`.
- **Accurate Per-Round Wall Time, Abort Attribution & Observed Reads**: separates `wallDurationSeconds` from CLI cumulative `agyCumulativeDurationSeconds` (fixing `--resume` drift); unified `errorCode` (`PLUGIN_UNLOAD` / `CALLER_TIMEOUT` / `USER_ABORT` / `HARD_TIMEOUT` etc.); captures real `observedReadFiles` directly from `stream-json` tool events.
- **Non-Git Manifest-First Baseline**: budget-guarded fingerprints & small text pre-images (5000 files / depth 8 / 3s / 64KB per file / 4MB pre-image / 50MB LRU cap) with sensitive/symlink/build exclusions and honest `manifest_only`/`partial` degradation; fixes `git_unborn_head` vs `not_a_git_repo` classification.
- **Git Diff Evidence Chain v1**: explicit `git_error` without pretending no changes; 4-tier risk ordering + per-file independent truncation + dual tracked/untracked sensitive filtering + `0600` redacted full diff artifacts mounted into read-only paths; unified `read_file` hints.
- **Dual Read-Only Policies & Post-Call Write Fingerprint**: `inspect_plus` (default, preserves `/grill-me` scripting depth) and `strict` (read-only allowlist per platform); scoped `read_file` to workspace + artifact paths with credential denies; before/after workspace write fingerprint detects unexpected mutations.

### 5. Incremental Delta Diff, P0 Coverage Gate, Boundary Check & Repo Map (v0.8.0)
- **R2+ Incremental Delta Diff (External Temp `GIT_INDEX_FILE` Trees)**: Rework rounds receive only the `R(N-1) -> R(N)` delta diff (handles dirty working trees/unborn repos without touching real `.git/index` and never hashes sensitive files into `.git/objects`); full baseline artifact stays available for on-demand `read_file` and `audit-rN-delta.diff` is persisted with `0600`.
- **Host-Observed P0 Truncation Coverage Gate**: Uses real `stream-json` tool calls (`observedReadFiles` / read-only commands) — never trusting model self-report — to downgrade `PASS` to `NEEDS_FIX` (`COV-1`) if any truncated/omitted P0 core file was not actually inspected; prompts pre-declare `REQUIRED INSPECTION (Truncated P0 Files)`.
- **Pure-Local `owned_files` Boundary Check**: Zero extra AGY calls; compares changed files against declared `owned_files` / `read_only_files` and surfaces out-of-bounds and read-only violations directly into the audit prompt, Markdown, and `boundary_check`.
- **Lightweight Pre-Scan Repo Map**: Hard-capped at 400ms / depth 3 / 120 entries / 4500 chars, excluding sensitive files, build/dependency dirs, and symlinks; pre-fed into round-1 `/grill-me` and standalone planning (skipped when resuming a grill conversation).

## Compliance & Account Safety

A common question when integrating Google Antigravity (`agy`) with external orchestrators is whether it risks violating Google policies or triggering account suspension. `dsh-agy-pilot` is architected from day one to stay strictly aligned with the [Google Antigravity Terms of Service](https://antigravity.google/terms/):

1. **Unmodified Official `agy` CLI Only**: the plugin spawns your locally installed official `agy` binary using only documented, public non-interactive CLI flags (`agy -p --mode plan --output-format stream-json --json-schema`, `agy models`, `agy usage --json`, `agy login --status`) — the exact sanctioned interfaces Google ships for scripts, CI, and tool integrations.
2. **Zero Reverse Engineering or Protocol Spoofing**: no patched binaries, no private RPC emulation, no spoofed headers, and no circumvention of permission or anti-abuse checks.
3. **Zero Credential Extraction or Forwarding**: authentication happens solely through your own local `agy login` flow managed by the official CLI (e.g., macOS Keychain). This plugin **never reads, logs, caches, exports, or proxies** OAuth tokens.
4. **Single-Account, Low-Frequency Usage & Rate-Limit Respect**:
   - No multi-account pooling/rotation, no shared quota reselling, and no rate-limit bypasses;
   - AGY is invoked only at low-frequency human-initiated bookends (intent alignment, planning, and final audit), while high-volume parallel execution runs on your own DSH worker models;
   - Built-in **60s / 300s TTL caching and in-flight deduplication** prevent polling bursts against `agy usage` / `agy models`, while surfacing official 5-hour and weekly limits right in the UI so you stay cleanly within quota.

> **Disclaimer**: This is an independent community open-source plugin and is not affiliated with or endorsed by Google. Always use it with your own authorized Antigravity account for legitimate personal/team development in compliance with Google's Terms of Service.

---

## Prerequisites

1. **DeepSeek Harness (DSH)** `>= 0.3.0-rc.4` or `0.4.x` (Node.js `>= 22`)
2. **Google Antigravity CLI (`agy`)** installed and authenticated on the same host as DSH:
   - **macOS / Linux / WSL2**:
     ```bash
     curl -fsSL https://antigravity.google/cli/install.sh | bash
     agy login
     agy login --status
     ```
   - **Native Windows (PowerShell)** (installs to `%LOCALAPPDATA%\agy\bin\agy.exe`, auto-detected in v0.6.5+):
     ```powershell
     irm https://antigravity.google/cli/install.ps1 | iex
     agy login
     agy login --status
     ```

---

## Installation

### Option A: One-Click Install via DSH Web Plugins UI (Recommended)

Zero manual config and zero build scripts required:

1. Open **Plugins** in the DSH Web sidebar;
2. Click **"+ Add Plugin"** in the top-right corner;
3. Paste the GitHub repository URL and click **Install**:
   ```text
   https://github.com/falcon0911/dsh-agy-pilot
   ```
   *(Shorthand `github:falcon0911/dsh-agy-pilot` also works.)*
4. Ensure the plugin toggle is **Running**, then refresh your chat view to see the **`AGY 领航`** button beside the composer.

### Option B: Install via DSH CLI

```bash
dsh plugin --profile web add https://github.com/falcon0911/dsh-agy-pilot
```

### Option C: Clone Locally & Link (For Development)

```bash
git clone https://github.com/falcon0911/dsh-agy-pilot.git
```

Add it to `~/.dsh/profiles/web/package.json`:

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

Then install and restart your DSH Web profile:

```bash
cd ~/.dsh/profiles/web
pnpm install --ignore-scripts
```

---

## Usage

### 1. Composer Button & Popover
Click the **`AGY 领航`** button beside the DSH composer to turn on pilot mode. Hover over the button anytime to pick your AGY model card, reasoning effort, intent mode (`Grill / Boost / Direct`), and monitor live 5h/weekly quota bars.

### 2. Slash Commands
| Command | Description |
|---|---|
| `/grill-run [--auto] <request>` | Start with `/grill-me` intent alignment, then seamlessly plan → DSH swarm → AGY audit |
| `/team-run [--auto] <request>` | Jump directly into AGY Plan → DSH Swarm → AGY Audit |
| `/agy-pilot [on\|auto\|off\|status]` | Toggle session pilot mode or inspect active models, CLI auth, and 5h/weekly quota |

### 3. Registered Tools
- `agy_grill`: single-turn `/grill-me` interview (auto-resumes until `ready_to_plan: true` with an `Intent Brief`)
- `agy_plan`: read-only architectural planning, DAG file-conflict normalization, and outer git worktree creation (`grill_id` & `boost` supported)
- `agy_confirm_plan`: approve or cancel a planned run
- `agy_audit`: collects real `git diff` + verification output for independent AGY review (with `--resume` rework loop and round cap)
- `agy_pilot_status`: inspects session mode, recent runs, and `agy` CLI health

---

## Configuration (`cordis.patch.yml`)

Most preferences can be toggled live from the hover popover. Profile-level defaults can also be set in `cordis.patch.yml`:

```yaml
- id: dsh-agy-pilot
  name: "dsh-agy-pilot"
  config:
    agyBin: ""                       # Auto-detects ~/.local/bin/agy when empty
    planModel: gemini-4-neon-xhigh   # Default architect model
    auditModel: gemini-4-neon-xhigh  # Default auditor model
    auditSessionMode: fresh          # Round 1 audit: fresh | resume_plan
    defaultIntentMode: grill         # Default intent mode: grill | boost | direct
    defaultGrillEngine: agy          # Default grill engine: agy | dsh
    maxGrillRounds: 5                # Max interview rounds (1-8)
    defaultConfirmBeforeExecute: true
    maxReviewRounds: 2               # Max total audit rounds including initial audit (1-5)
    timeoutMs: 900000                # Single AGY invocation timeout (ms; use outer > 900000 if wrapped in run_code)
    readOnlyPolicy: inspect_plus      # Read-only policy: inspect_plus (default) | strict
    allowSshInspect: false           # Allow ssh/scp/rsync during read-only phases (default false)
    strictCoverageGate: true         # Strict P0 truncated-file inspection coverage gate (default true)
    enableRepoMap: true              # Pre-feed lightweight Repo Map before planning/first grill round (default true)
    maxDiffChars: 45000              # Inline git diff cap sent to audit
```

---

## Project Structure & Tests

```text
dsh-agy-pilot/
├── index.js                # Cordis host entry point & Config schema
├── client.js               # DSH Web composer toggle, live progress dock, popover & Pilot Command SVG DAG tab
├── cordis.patch.yml        # Bundle auto-registration patch
├── lib/
│   ├── host-core.mjs       # Tools, slash commands, prompt guardrails, authenticated HTTP routes
│   ├── shadow-session.mjs  # Shadow subagent session projector (native Fleet integration & historical backfill)
│   ├── agy-runner.mjs      # agy CLI wrapper (stream-json / usage / models / read-only settings)
│   ├── schemas.mjs         # JSON Schemas, DAG conflict separation, Markdown renderers
│   ├── git-worktree.mjs    # Git repo track classifier, outer task worktree & diff collector
│   └── state-store.mjs     # 0600 atomic persistence (modes, prefs, grills, runs)
└── tests/                  # Zero-dependency unit tests using Node's built-in node:test (20 tests)
```

Run syntax checks and unit tests:

```bash
npm run check
npm test
```

## License

[MIT License](./LICENSE)
