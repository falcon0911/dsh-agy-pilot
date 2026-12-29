<h1 align="center">dsh-agy-pilot</h1>

<p align="center">
  <b>Google Antigravity (<code>agy</code>) Lead Architect &amp; Auditor × DeepSeek Harness (<code>dsh</code>) Concurrent Agent Swarm</b><br />
  <sub>Intent Interview (<code>/grill-me</code>) · Read-Only Planning · Concurrent DSH Swarm · Independent Audit &amp; Rework Loop · Shadow Fleet Projection &amp; Top-Down Pilot Command View</sub>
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

### 2. Native Fleet Shadow Projection & Top-Down "Pilot Command" Tab (v0.6.0)
- **Shadow Subagent Sessions in Native Fleet (Zero Extra DeepSeek Cost)**: Every `agy_grill`, `agy_plan`, and `agy_audit` call mirrors its live prompt, read-only tool steps, real token usage, and final structured output into a durable DSH child session (`origin: "subagent"`, `provider: "antigravity"`):
  - Works out of the box with `dsh-context` (zero forks/patches): **`agy-grill` / `agy-architect` / `agy-auditor-r1` appear directly inside the native Fleet Agent Network** with live running pulses and click-to-inspect transcripts;
  - Already-completed sessions can be backfilled idempotently with one click from the Pilot Command view, and non-DeepSeek `provider: "antigravity"` prevents misbilling DeepSeek cost estimates.
- **Dedicated Top-Down "Pilot Command" (`领航全景`) Tab** (mounted in `conversation.view`):
  - Renders a true 3-tier command pyramid: **👑 AGY Pilot (Apex) → 🎯 DSH Lead Coordinator → 🐝 Wave-Grouped Swarm Matrix**;
  - Subscribes live to DSH's `sessions.list`, matching planned `T1..TN` tasks to running/completed subagents with file-ownership chips and one-click jump into any worker or AGY shadow session.

### 3. Security & Reliability by Design
- **Strict Shared-Channel Authentication**: all HTTP endpoints (`/api/agy-pilot/state`, `/mode`, `/usage`, `/models`, `/overview`, `/sync-fleet`) register exclusively through DSH's `ctx.connection.fetch` — inheriting Harness authentication and Host/Origin checks with **zero loopback auth bypass** (unauthenticated calls return `HTTP 401`).
- **Hard Read-Only Sandboxing for AGY**: every `agy -p` call passes a temporary `--settings` permission policy that allows read-only inspection while explicitly denying `write_file(<cwd>/**)` and mutating git/filesystem commands.
- **SSH Auth Resilience**: strips `SSH_CONNECTION`, `SSH_CLIENT`, and `SSH_TTY` from `agy` subprocess environments so macOS Keychain OAuth stays reliable even when DSH or tests run over SSH.
- **Atomic Persistence**: session modes, model preferences, grill transcripts, and run state are written atomically with `0600` permissions under `$DSH_HOME/agy-pilot/`.

---

## Compliance & Account Safety

A common question when integrating Google Antigravity (`agy`) with external orchestrators is whether it risks violating Google policies or triggering account suspension. `dsh-agy-pilot` is architected from day one to stay strictly aligned with the [Google Antigravity Terms of Service](https://antigravity.google/terms/):

1. **Unmodified Official `agy` CLI Only**: the plugin spawns your locally installed official `agy` binary using only documented, public non-interactive CLI flags (`agy -p --mode plan --output-format stream-json --json-schema`, `agy models`, `agy usage --json`, `agy login --status`) — the exact sanctioned interfaces Google ships for scripts, CI, and tool integrations.
2. **Zero Reverse Engineering or Protocol Spoofing**: no patched binaries, no private RPC emulation, no spoofed headers, and no circumvention of permission or anti-abuse checks.
3. **Zero Credential Extraction or Forwarding**: authentication happens solely through your own local `agy login` flow managed by the official CLI (e.g., macOS Keychain). This plugin **never reads, logs, caches, exports, or proxies** OAuth tokens.
4. **Single-Account, Low-Frequency Usage & Rate-Limit Respect**:
   - No multi-account pooling/rotation, no shared quota reselling, and no rate-limit bypasses;
   - AGY is invoked only at low-frequency human-initiated bookends (intent alignment, planning, and final audit), while high-volume parallel execution runs on your own DSH worker models;
   - Built-in **60s / 300s TTL caching and in-flight deduplication** prevent polling bursts against `agy usage` / `agy models`, while surfacing official 5-hour and weekly limits right in the UI so you stay cleanly within quota.

> **Official Google Antigravity FAQ Confirmation ([antigravity.google/docs/faq](https://antigravity.google/docs/faq))**:
>
> *"Running the unmodified Antigravity harness through its supported interfaces is permitted—including wrapping it with a third-party UI (for example, via Agent Client Protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms..."*
>
> **Disclaimer**: This is an independent community open-source plugin and is not affiliated with or endorsed by Google. Always use it with your own authorized Antigravity account for legitimate personal/team development in compliance with Google's Terms of Service.

---

## Prerequisites

1. **DeepSeek Harness (DSH)** `>= 0.3.0-rc.4` or `0.4.x` (Node.js `>= 22`)
2. **Google Antigravity CLI (`agy`)** installed and authenticated on the same host as DSH:
   ```bash
   curl -fsSL https://antigravity.google/cli/install.sh | bash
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
    defaultComputeProfile: balanced  # Compute profile: balanced | local_abundant
    modelConstraints: []             # Optional model concurrency/grandchildren/fault constraints
    maxGrillRounds: 5                # Max interview rounds (1-8)
    defaultConfirmBeforeExecute: true
    maxReviewRounds: 2               # Max total audit rounds including initial audit (1-5)
    checkpointReviewModel: ""        # Optional model ID for mid-flight checkpoint review
    maxCheckpointReviews: 3          # Max event-driven checkpoint reviews per run (1-6)
    autoVisualCheckpointReview: true # Host-enforced dual-table visual review on first screenshot wave
    leadWriteGuard: block            # D0 Lead source-write guard in swarm_parallel: block | warn | off
    leadReadStreakThreshold: 3       # Consecutive D0 source reads before zero-overhead brake (2-10)
    timeoutMs: 900000                # Single AGY invocation timeout (ms)
    maxDiffChars: 45000              # Inline git diff cap sent to audit
```

### v0.9.0 Planning Governance & Execution Loop
- **Dual Compute Profiles (`computeProfile`)**: `balanced` (default concise vertical-slice) vs `local_abundant` (unlocks `best_of_n`, `simulation`, and tight vertical-slice loops while still forbidding big-bang waterfalls and review theater). Toggle live in the popover or via `/agy-pilot profile balanced|local_abundant`.
- **Three-Tier Non-Git Safety**: new standalone subprojects (`project_init_dir`) get safe `.gitignore` + `git init` + zero-config wave commits; existing non-Git dirs stay untouched with budgeted wave snapshots; preexisting mixed/large dirs refuse `git init`.
- **Zero-AGY Wave Checkpoint Gate (`agy_wave_checkpoint`)**: validates `owned_files` boundaries, records Git commit (isolated branches/subprojects only) or snapshot checkpoints, pauses mechanically at `milestone_stop_after_wave` (`checkpoint_paused`), and offers read-only `preview_rollback` (destructive write rollback is reserved for v0.9.1).
- **Non-Blocking Plan Alerts & `modelConstraints`**: surfaces red/yellow governance alerts (`SCALE_LIMIT`, `REVIEW_THEATER`, `EXCESSIVE_GRANDCHILDREN`, `UNBOUNDED_LOOP_GATE`, `NO_MILESTONE_STOP`), separates same-wave tasks exceeding `maxConcurrency`, blocks disallowed grandchildren, and instructs circuit-breaking without silent model fallback.
- **Mid-Flight Amendments (`agy_amend_plan`) & Cross-Session Continuation (`continue_from_run_id`)**: amends active contracts so `agy_audit` and the DAG stay aligned; auto-supersedes stale `awaiting_confirmation` runs; supports clean milestone handoff across sessions.
- **3-Pass DAG Worker Matching**: enforces `T<n>-` subagent naming in protocol and falls back to unique role slug and token-overlap matching in `client.js`.

### v0.9.1 Event-Driven Mid-Flight Checkpoint Review & One-Click Steer Card
- **Event-Driven AGY Mid-Flight Inspection (`agy_wave_checkpoint(ai_review=true)`)**: fires only on high-value events (first E2E visual/integrated artifacts or repeated error circuit-breakers), reads screenshots/references via `read_file`, and returns `CONTINUE / STEER / HALT` plus optional `suggested_amendment` (capped by `maxCheckpointReviews`, default 3).
- **One-Click Steer / Halt Card & `POST /api/agy-pilot/steer`**: `STEER`/`HALT` pauses at `checkpoint_paused` and saves `pending_steer` (**never auto-sends or overrides Goal**); the War-Room UI lets the user edit the prompt, optionally sync `suggested_amendment`, choose `Queue` or `Steer` delivery, and deliver directly into the live DSH session via authenticated `ctx.agents` (returns `409 AGENT_NOT_ACTIVE` + copyable text when inactive).
- **Artifact Path Sandboxing**: `sanitizeCheckpointArtifactPaths` rejects sensitive filenames, disallowed extensions, path traversal/symlink escapes, and oversized files, capping at 8 paths.

### v0.9.2 D0 Lead Write Hard-Guard, Zero-Overhead Read-Streak Brake & Anti-Glue Planning
- **D0 Lead Write Hard-Guard (`ctx.tools.guard`)**: During `swarm_parallel` execution, blocks D0 Lead mutation calls (`write`/`edit`/`apply_patch`/`str_replace_editor` and shell source writes) targeting worker `owned_files` or business source code across both direct calls and PTC `run_code` sub-calls. Exempts D1/D2 subagents (`delegationDepth >= 1`), `serial_steps`, docs/briefs, verification commands, and `git commit`. Configurable via `leadWriteGuard: block | warn | off`.
- **Zero-Overhead Consecutive Source-Read Brake (`tools/post-execute`)**: Injects 0 bytes on healthy turns; only appends one concise `additionalContexts` nudge after `leadReadStreakThreshold` (default 3) consecutive direct source reads by D0 Lead, resetting on `subagent` dispatch or checkpoints.
- **Anti-Glue Planning (`buildPlanPrompt`)**: Requires shared preparation tasks (asset fetches/compression, shared loaders, SW caches, test harnesses) to be explicit named tasks (`T0`/`T_prep`) with `owned_files` so the D0 Lead never absorbs unassigned glue work or idles during single-worker bottleneck waves.

### v0.9.3 Empirical Hardening: Checkpoint Hygiene, Live HEAD Handoff, Auto First-Visual Review & Planning Discipline
- **[P0] Clean Wave Checkpoints & `prev..HEAD` Boundary Union**: `commitWaveCheckpoint` excludes `reviews/`, `test-results/`, `playwright-report/`, transient logs (`*.log`/`*.out`/`.started`), and unowned/oversized binary media (PNG/JPG/MP4, etc.), unstaging them if pre-staged. `collectWaveDeltaUnion` unions committed `prevCheckpoint..HEAD` changes with working-tree deltas so early manual `git commit` calls by D0 can never bypass `owned_files` boundary checks.
- **[P1] Live `HEAD` / `HEAD^{tree}` Sync in `handoffSummary`**: `buildRunHandoffSummary` and `continue_from_run_id` read live `git rev-parse HEAD` and `HEAD^{tree}` via `inspectGitHeadRefs`, ensuring post-rework and archive commits are never lost on milestone handoff.
- **[P1] Host-Enforced First-Visual Checkpoint Review & Dual-Table Rubric**: With `autoVisualCheckpointReview: true`, the host automatically triggers one visual `ai_review` on the first wave producing screenshot/crop artifacts (`discoverWaveVisualArtifacts` prioritizes crops + evenly spaced screenshots while excluding static icons/textures). `CHECKPOINT_REVIEW_SCHEMA` and prompts enforce dual tables (`baseline_regression` + `absolute_ux_baseline` covering clipping/ghost meshes, clearance/alignment, base clutter, and readability), upgrading any `CONTINUE` with a visual `FAIL` to `STEER`.
- **[P2] No Blind-Parallel Docs with Implementation**: Both `buildPlanPrompt` and `validateAndNormalizePlan` prevent usage/CLI/handoff doc tasks from running blindly in the same wave as code implementation peers, automatically injecting `depends_on` and emitting `BLIND_PARALLEL_DOC_SERIALIZED`.
- **[P2] Unicode Worktree Slug Sanitization & Planning Read Deduplication**: `sanitizeWorktreeSegment` strips leading/trailing hyphens and dots so Chinese/Unicode repo names never yield flag-like paths (`-App-...`). `buildPlanPrompt` enforces batched, non-duplicate architect-level reads in `boostMode`, `runAgyStructured` deduplicates progress emissions and reports `readTelemetry`, and `buildRepoMap` surfaces immediate child `package.json` manifests (e.g. `web/package.json`).

---

## Project Structure & Tests

```text
dsh-agy-pilot/
├── index.js                # Cordis host entry point & Config schema
├── client.js               # DSH Web composer toggle & hover control/quota popover
├── cordis.patch.yml        # Bundle auto-registration patch
├── lib/
│   ├── host-core.mjs       # Tools, slash commands, prompt guardrails, authenticated HTTP routes
│   ├── agy-runner.mjs      # agy CLI wrapper (stream-json / usage / models / read-only settings)
│   ├── schemas.mjs         # JSON Schemas, DAG conflict separation, Markdown renderers
│   ├── git-worktree.mjs    # Git repo track classifier, outer task worktree & diff collector
│   └── state-store.mjs     # 0600 atomic persistence (modes, prefs, grills, runs)
└── tests/                  # Zero-dependency unit tests using Node's built-in node:test
```

Run syntax checks and unit tests:

```bash
npm run check
npm test
```

## License

[MIT License](./LICENSE)
