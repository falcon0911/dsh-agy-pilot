/**
 * Strict JSON Schemas for AGY --json-schema enforcement, DAG wave normalization
 * (automatic file-ownership conflict separation), and readable Markdown renderers.
 *
 * @module dsh-agy-pilot/lib/schemas
 */

import path from 'node:path';

export const TASK_STRATEGIES = Object.freeze(['implement', 'best_of_n', 'simulation', 'review', 'verify']);

/** Strict JSON schema passed to `agy --json-schema` during planning. */
export const PLAN_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'summary',
    'execution_mode',
    'risk_level',
    'needs_worktree',
    'interface_contracts',
    'tasks',
    'global_verify_cmds',
    'acceptance_criteria',
    'risks',
  ],
  properties: {
    summary: {
      type: 'string',
      description: 'Concise overview of the goal, architecture approach, and why this decomposition was chosen.',
    },
    execution_mode: {
      type: 'string',
      enum: ['swarm_parallel', 'serial_steps'],
      description: 'Choose swarm_parallel for independent multi-file work; choose serial_steps for hardware flashing, exclusive device ops, stateful ops, or tightly coupled single-file edits.',
    },
    risk_level: {
      type: 'string',
      enum: ['low', 'medium', 'high'],
    },
    needs_worktree: {
      type: 'boolean',
      description: 'True for Git code changes that should be isolated on a dedicated branch; false for non-git ops, read-only audits, or hardware flashing.',
    },
    project_init_dir: {
      type: 'string',
      description: 'Optional relative subdirectory path when scaffolding a brand-new standalone code project inside a non-git parent directory (e.g. "my-app"). Leave empty string otherwise.',
    },
    milestone_stop_after_wave: {
      type: 'integer',
      minimum: 0,
      description: 'Optional 1-based wave number after which execution pauses at a milestone checkpoint for human review/device test (0 = no pause).',
    },
    interface_contracts: {
      type: 'array',
      items: { type: 'string' },
      description: 'Shared interfaces, schemas, function signatures, file formats, or invariants all subtasks must obey.',
    },
    tasks: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'title',
          'wave',
          'depends_on',
          'role',
          'owned_files',
          'read_only_files',
          'instructions',
          'verify_cmd',
        ],
        properties: {
          id: { type: 'string', description: 'Short stable task id like T1, T2, T3.' },
          title: { type: 'string' },
          wave: { type: 'integer', minimum: 1, description: '1-based execution wave; tasks in the same wave run concurrently only when execution_mode is swarm_parallel and owned_files do not overlap.' },
          depends_on: {
            type: 'array',
            items: { type: 'string' },
          },
          role: { type: 'string', description: 'Recommended DSH worker specialty, e.g. backend, frontend, test, ops.' },
          strategy: {
            type: 'string',
            enum: ['implement', 'best_of_n', 'simulation', 'review', 'verify'],
            description: 'Optional task execution strategy (default implement).',
          },
          allow_grandchildren: {
            type: 'boolean',
            description: 'Optional; true only when this task truly benefits from read-only depth-2 grandchild sharding.',
          },
          model_hint: {
            type: 'string',
            description: 'Optional preferred model name or pattern (e.g. Qwen4-35B-A3B-DUO) so concurrency constraints can be honored.',
          },
          owned_files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Exclusive relative file paths or directory prefixes this subtask may modify. Must NOT overlap with other tasks in the same wave.',
          },
          read_only_files: {
            type: 'array',
            items: { type: 'string' },
          },
          instructions: { type: 'string', description: 'Self-contained actionable instructions for the DSH worker.' },
          verify_cmd: { type: 'string', description: 'Targeted verification command for this subtask, or empty string if N/A.' },
        },
      },
    },
    global_verify_cmds: {
      type: 'array',
      items: { type: 'string' },
      description: 'End-to-end build/lint/test commands to run after all waves finish and before AGY audit.',
    },
    acceptance_criteria: {
      type: 'array',
      items: { type: 'string' },
      description: 'Concrete, verifiable acceptance criteria checked during final AGY audit.',
    },
    risks: {
      type: 'array',
      items: { type: 'string' },
      description: 'Key pitfalls, edge cases, or safety checks workers must respect.',
    },
  },
};

/** Strict JSON schema passed to `agy --json-schema` during /grill-me intent interview. */
export const GRILL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'ready_to_plan',
    'discovered_facts',
    'next_question',
    'remaining_estimate',
    'intent_brief',
  ],
  properties: {
    ready_to_plan: {
      type: 'boolean',
      description: 'True when all material ambiguities are resolved and the intent_brief is decision-complete; false when one more focused question is needed.',
    },
    discovered_facts: {
      type: 'array',
      items: { type: 'string' },
      description: 'Concrete facts discovered by inspecting the codebase/environment so the user is never asked discoverable questions.',
    },
    next_question: {
      type: 'object',
      additionalProperties: false,
      required: ['question', 'rationale', 'options', 'is_multi_select'],
      properties: {
        question: { type: 'string', description: 'Single focused design decision question (empty string when ready_to_plan=true).' },
        rationale: { type: 'string', description: 'Brief 1-sentence reason why this decision matters.' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: '2-4 concise choices with the recommended option first prefixed with "(Recommended) ". Empty when ready_to_plan=true.',
        },
        is_multi_select: { type: 'boolean' },
      },
    },
    remaining_estimate: {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      description: 'Estimated remaining questions after this one (0 when ready_to_plan=true).',
    },
    intent_brief: {
      type: 'object',
      additionalProperties: false,
      required: ['goal', 'scope', 'non_goals', 'decisions', 'constraints', 'acceptance_hints'],
      properties: {
        goal: { type: 'string' },
        scope: { type: 'string' },
        non_goals: { type: 'array', items: { type: 'string' } },
        decisions: { type: 'array', items: { type: 'string' } },
        constraints: { type: 'array', items: { type: 'string' } },
        acceptance_hints: { type: 'array', items: { type: 'string' } },
      },
    },
  },
};

/** Strict JSON schema passed to `agy --json-schema` during auditing. */
export const AUDIT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'verdict',
    'score',
    'summary',
    'acceptance_check',
    'issues',
    'next_action',
  ],
  properties: {
    verdict: {
      type: 'string',
      enum: ['PASS', 'NEEDS_FIX'],
    },
    score: {
      type: 'integer',
      minimum: 0,
      maximum: 100,
    },
    summary: {
      type: 'string',
      description: 'Concise overall audit conclusion.',
    },
    acceptance_check: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['criterion', 'met', 'evidence'],
        properties: {
          criterion: { type: 'string' },
          met: { type: 'boolean' },
          evidence: { type: 'string' },
        },
      },
    },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'severity', 'file', 'line_hint', 'description', 'fix_hint', 'target_task_id'],
        properties: {
          id: { type: 'string' },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
          file: { type: 'string' },
          line_hint: { type: 'string' },
          description: { type: 'string' },
          fix_hint: { type: 'string' },
          target_task_id: { type: 'string' },
        },
      },
    },
    next_action: {
      type: 'string',
      enum: ['deliver', 'rework_targeted', 'escalate_human'],
    },
  },
};

export const CHECKPOINT_VERDICTS = Object.freeze(['CONTINUE', 'STEER', 'HALT']);
export const CHECKPOINT_TRIGGERS = Object.freeze(['milestone_artifacts', 'repeated_errors', 'manual']);
export const VISUAL_CHECK_STATUSES = Object.freeze(['PASS', 'WARN', 'FAIL', 'N/A']);

const VISUAL_CHECK_ROW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['item', 'status', 'evidence'],
  properties: {
    item: { type: 'string' },
    status: { type: 'string', enum: ['PASS', 'WARN', 'FAIL', 'N/A'] },
    evidence: { type: 'string' },
  },
};

/** Strict JSON schema passed to `agy --json-schema` during event-driven mid-flight checkpoint review. */
export const CHECKPOINT_REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'verdict',
    'confidence',
    'diagnosis',
    'findings',
    'visual_checks',
    'steer_prompt',
    'suggested_amendment',
  ],
  properties: {
    verdict: {
      type: 'string',
      enum: ['CONTINUE', 'STEER', 'HALT'],
    },
    confidence: {
      type: 'integer',
      minimum: 0,
      maximum: 100,
    },
    diagnosis: {
      type: 'string',
      description: 'Concise Chinese diagnosis of mid-flight progress, visual/semantic findings, and contract adherence.',
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'category', 'target', 'detail'],
        properties: {
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
          category: { type: 'string', enum: ['visual', 'contract', 'architecture', 'runtime', 'perf'] },
          target: { type: 'string' },
          detail: { type: 'string' },
        },
      },
    },
    visual_checks: {
      type: 'object',
      additionalProperties: false,
      description: 'Dual-table visual verification: (A) baseline_regression vs reference frames; (B) absolute_ux_baseline (clipping/ghost-mesh, clearance/alignment, base clutter, lighting/readability). Empty arrays allowed for non-visual reviews.',
      required: ['baseline_regression', 'absolute_ux_baseline'],
      properties: {
        baseline_regression: {
          type: 'array',
          items: VISUAL_CHECK_ROW_SCHEMA,
        },
        absolute_ux_baseline: {
          type: 'array',
          items: VISUAL_CHECK_ROW_SCHEMA,
        },
      },
    },
    steer_prompt: {
      type: 'string',
      description: 'Directly actionable Chinese steering prompt for DSH when verdict is STEER or HALT; empty string when CONTINUE.',
    },
    suggested_amendment: {
      type: 'object',
      additionalProperties: false,
      required: ['reason', 'drop_task_ids', 'acceptance_criteria', 'milestone_stop_after_wave', 'notes'],
      properties: {
        reason: { type: 'string' },
        drop_task_ids: { type: 'array', items: { type: 'string' } },
        acceptance_criteria: { type: 'array', items: { type: 'string' } },
        milestone_stop_after_wave: { type: 'integer', minimum: 0 },
        notes: { type: 'string' },
      },
    },
  },
};

/** Normalize a relative path for overlap comparisons. */
function normPath(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = path.posix.normalize(raw.replace(/\\/g, '/').trim()).replace(/^\.\//, '').replace(/\/+$/, '');
  return cleaned === '.' ? '' : cleaned;
}

/** Whether two owned_files entries could touch the same path. */
export function pathsOverlap(aRaw, bRaw) {
  const a = normPath(aRaw);
  const b = normPath(bRaw);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes('*') || b.includes('*')) {
    const aPrefix = a.split('*')[0].replace(/\/+$/, '');
    const bPrefix = b.split('*')[0].replace(/\/+$/, '');
    if (!aPrefix || !bPrefix) return true;
    return aPrefix === bPrefix || aPrefix.startsWith(`${bPrefix}/`) || bPrefix.startsWith(`${aPrefix}/`);
  }
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function tasksOverlapFiles(taskA, taskB) {
  for (const fa of taskA.owned_files) {
    for (const fb of taskB.owned_files) {
      if (pathsOverlap(fa, fb)) return true;
    }
  }
  return false;
}

function asStringArray(val) {
  if (!Array.isArray(val)) return [];
  return val.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
}

function globToRegex(pattern) {
  const escaped = String(pattern || '')
    .trim()
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(escaped, 'i');
}

/**
 * Normalize optional modelConstraints declarations into a safe array.
 * @param {unknown} rawList
 */
export function normalizeModelConstraints(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const pattern = typeof item.pattern === 'string' ? item.pattern.trim() : '';
    if (!pattern) continue;
    const rawMax = Number(item.maxConcurrency);
    const maxConcurrency = Number.isFinite(rawMax) && rawMax >= 1 ? Math.round(rawMax) : 1;
    const onRepeatedError = item.onRepeatedError === 'allow_fallback' ? 'allow_fallback' : 'escalate_no_fallback';
    out.push({
      pattern,
      maxConcurrency,
      allowGrandchildren: Boolean(item.allowGrandchildren),
      onRepeatedError,
      note: typeof item.note === 'string' ? item.note.trim() : '',
    });
  }
  return out;
}

/**
 * Return all normalized modelConstraints matching a task's model_hint, role, or title.
 */
export function matchTaskModelConstraint(task, constraints = []) {
  if (!task || !Array.isArray(constraints) || constraints.length === 0) return [];
  const haystack = [task.model_hint, task.role, task.title].filter(Boolean).join(' ');
  if (!haystack) return [];
  return constraints.filter((c) => globToRegex(c.pattern).test(haystack));
}

const GRANDCHILD_HINT_RE = /孙代理|孙智能体|grandchild|递归深度\s*2/i;
const REVIEW_TASK_RE = /评审|专家|审查|review|auditor|critic/i;
const UNBOUNDED_LOOP_RE = /直到.{0,12}(?:完美|达标|通过|9\/10|9\.0|100%)|反复闭环直到|无限循环|until\s+perfect|loop\s+until/i;
const ROUND_CAP_RE = /最多\s*\d+\s*轮|上限|max.{0,10}round|round\s*[≤<=]/i;
const DOC_ONLY_FILE_RE = /\.(?:md|mdx|rst|txt|adoc)$/i;
const IMPL_CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|rb|php|sh|bash|zsh|c|cpp|h|hpp|cs|dart|lua)$/i;
const USAGE_DOC_TEXT_RE = /(?:用法|使用说明|使用指南|操作手册|工具说明|交接文档|环境变量|命令行|参数说明|接口文档|API\s*文档|CLI\s*文档|CLI\s*用法|更新.{0,8}文档|usage|user\s*guide|cli\s*doc|api\s*doc|handoff|changelog|readme)/i;
const USAGE_DOC_FILENAME_RE = /(?:^|\/)(?:readme|changelog|usage|cli|guide|manual|.*handoff.*)\.(?:md|mdx|rst|txt)$/i;

function isDocOnlyUsageTask(task) {
  if (!task || task.strategy === 'verify' || task.strategy === 'review') return false;
  if (!Array.isArray(task.owned_files) || task.owned_files.length === 0) return false;
  if (!task.owned_files.every((f) => DOC_ONLY_FILE_RE.test(f))) return false;
  const text = `${task.title || ''} ${task.instructions || ''}`;
  return USAGE_DOC_TEXT_RE.test(text) || task.owned_files.some((f) => USAGE_DOC_FILENAME_RE.test(f));
}

function isCodeImplTask(task) {
  if (!task || task.strategy === 'review') return false;
  return Array.isArray(task.owned_files) && task.owned_files.some((f) => IMPL_CODE_FILE_RE.test(f));
}

function docTaskReferencesImplPeer(docTask, implTask) {
  // 1. Direct read_only_files overlap with impl owned_files
  if (
    Array.isArray(docTask.read_only_files) &&
    docTask.read_only_files.some((ro) => implTask.owned_files.some((o) => pathsOverlap(ro, o)))
  ) {
    return true;
  }
  // 2. Doc title/instructions mention impl file basename/stem
  const docHaystack = `${docTask.title || ''} ${docTask.instructions || ''}`.toLowerCase();
  for (const f of implTask.owned_files) {
    const base = path.posix.basename(f).toLowerCase();
    const stem = base.replace(/\.[^.]+$/, '');
    if (base.length >= 4 && docHaystack.includes(base)) return true;
    if (stem.length >= 5 && docHaystack.includes(stem)) return true;
  }
  return false;
}

function sameDependsSet(a, b) {
  const sa = [...new Set(Array.isArray(a) ? a : [])].sort();
  const sb = [...new Set(Array.isArray(b) ? b : [])].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

function canReachDependency(fromId, targetId, taskMap) {
  const visited = new Set();
  const stack = [fromId];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === targetId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const t = taskMap.get(cur);
    if (!t) continue;
    for (const dep of t.depends_on) stack.push(dep);
  }
  return false;
}

/**
 * Validate and normalize an AGY plan output:
 * - ensures task ids are unique and dependencies valid & acyclic;
 * - computes topological waves;
 * - if `execution_mode === 'serial_steps'`, forces strictly sequential waves;
 * - if `execution_mode === 'swarm_parallel'`, automatically separates any two
 *   same-wave tasks whose `owned_files` overlap or exceed `modelConstraints`
 *   `maxConcurrency`;
 * - emits non-blocking governance soft alerts in `planAlerts`.
 *
 * @param {unknown} rawPlan
 * @param {{ computeProfile?: 'balanced' | 'local_abundant', modelConstraints?: Array<object> }} [opts]
 * @returns {{ plan: object, warnings: string[], planAlerts: Array<{ level: 'high'|'warn', code: string, message: string }>, waves: Array<{ wave: number, taskIds: string[] }> }}
 */
export function validateAndNormalizePlan(rawPlan, opts = {}) {
  if (!rawPlan || typeof rawPlan !== 'object') {
    throw new Error('AGY plan output is empty or not an object');
  }
  const rawTasks = Array.isArray(rawPlan.tasks) ? rawPlan.tasks : [];
  if (rawTasks.length === 0) {
    throw new Error('AGY plan contains zero tasks');
  }

  const computeProfile = opts?.computeProfile === 'local_abundant' ? 'local_abundant' : 'balanced';
  const modelConstraints = normalizeModelConstraints(opts?.modelConstraints);
  const warnings = [];
  const planAlerts = [];
  const executionMode = rawPlan.execution_mode === 'serial_steps' ? 'serial_steps' : 'swarm_parallel';
  const riskLevel = ['low', 'medium', 'high'].includes(rawPlan.risk_level) ? rawPlan.risk_level : 'medium';

  let projectInitDir = '';
  if (typeof rawPlan.project_init_dir === 'string' && rawPlan.project_init_dir.trim()) {
    const rawSub = rawPlan.project_init_dir.trim().replace(/\\/g, '/');
    if (path.posix.isAbsolute(rawSub) || /^[a-zA-Z]:/.test(rawSub)) {
      warnings.push(`Rejected absolute project_init_dir "${rawPlan.project_init_dir}".`);
    } else {
      const cleaned = normPath(rawSub);
      if (!cleaned || cleaned === '..' || cleaned.startsWith('../') || cleaned.includes('/../')) {
        warnings.push(`Rejected unsafe project_init_dir "${rawPlan.project_init_dir}".`);
      } else {
        projectInitDir = cleaned;
      }
    }
  }

  const rawStopWave = Number.isInteger(rawPlan.milestone_stop_after_wave) && rawPlan.milestone_stop_after_wave > 0
    ? rawPlan.milestone_stop_after_wave
    : 0;

  const seenIds = new Set();
  const tasks = rawTasks.map((item, idx) => {
    const baseId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : `T${idx + 1}`;
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}_${suffix++}`;
    }
    if (id !== baseId) warnings.push(`Duplicate task id "${baseId}" renamed to "${id}".`);
    seenIds.add(id);

    const strategy = TASK_STRATEGIES.includes(item?.strategy) ? item.strategy : 'implement';
    const task = {
      id,
      title: typeof item?.title === 'string' && item.title.trim() ? item.title.trim() : `Subtask ${id}`,
      wave: Number.isInteger(item?.wave) && item.wave >= 1 ? item.wave : 1,
      depends_on: asStringArray(item?.depends_on),
      role: typeof item?.role === 'string' && item.role.trim() ? item.role.trim() : 'worker',
      strategy,
      allow_grandchildren: Boolean(item?.allow_grandchildren),
      model_hint: typeof item?.model_hint === 'string' ? item.model_hint.trim() : '',
      owned_files: asStringArray(item?.owned_files).map(normPath).filter(Boolean),
      read_only_files: asStringArray(item?.read_only_files).map(normPath).filter(Boolean),
      instructions: typeof item?.instructions === 'string' ? item.instructions.trim() : '',
      verify_cmd: typeof item?.verify_cmd === 'string' ? item.verify_cmd.trim() : '',
    };

    const matchedConstraints = matchTaskModelConstraint(task, modelConstraints);
    for (const c of matchedConstraints) {
      if (
        c.allowGrandchildren === false &&
        (task.allow_grandchildren === true || GRANDCHILD_HINT_RE.test(task.instructions))
      ) {
        task.allow_grandchildren = false;
        planAlerts.push({
          level: 'high',
          code: 'MODEL_GRANDCHILDREN_BLOCKED',
          message: `任务 ${task.id} 命中模型约束 "${c.pattern}"（禁派孙代理），宿主已将 allow_grandchildren 强制置为 false。`,
        });
        break;
      }
    }

    return task;
  });

  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  // Filter unknown / self dependencies
  for (const t of tasks) {
    const validDeps = [];
    for (const dep of t.depends_on) {
      if (dep === t.id) {
        warnings.push(`Removed self-dependency on ${t.id}.`);
        continue;
      }
      if (!taskMap.has(dep)) {
        warnings.push(`Removed unknown dependency "${dep}" from ${t.id}.`);
        continue;
      }
      if (!validDeps.includes(dep)) validDeps.push(dep);
    }
    t.depends_on = validDeps;
  }

  const computeTopoOrder = () => {
    const inDegree = new Map(tasks.map((t) => [t.id, t.depends_on.length]));
    const dependents = new Map(tasks.map((t) => [t.id, []]));
    for (const t of tasks) {
      for (const dep of t.depends_on) {
        dependents.get(dep).push(t.id);
      }
    }
    const queue = [];
    for (const t of tasks) {
      if (inDegree.get(t.id) === 0) queue.push(t.id);
    }
    const order = [];
    while (queue.length > 0) {
      const curr = queue.shift();
      order.push(curr);
      for (const nextId of dependents.get(curr)) {
        const nextDeg = inDegree.get(nextId) - 1;
        inDegree.set(nextId, nextDeg);
        if (nextDeg === 0) queue.push(nextId);
      }
    }
    if (order.length !== tasks.length) {
      throw new Error('AGY plan dependency graph contains a cycle');
    }
    return order;
  };

  let topoOrder = computeTopoOrder();

  const assignParallelWaves = (order, emitConflictWarnings = true) => {
    const waveOf = new Map();
    const waveTasks = new Map(); // wave -> Task[]
    for (const id of order) {
      const task = taskMap.get(id);
      const taskConstraints = matchTaskModelConstraint(task, modelConstraints);
      let minWave = 1;
      for (const dep of task.depends_on) {
        minWave = Math.max(minWave, (waveOf.get(dep) ?? 1) + 1);
      }
      // Respect AGY's suggested wave if it's later than dependency floor, unless conflicts force bumping
      let candidateWave = Math.max(minWave, task.wave >= minWave ? task.wave : minWave);
      // Ensure no file overlap and no modelConstraint maxConcurrency breach in candidateWave
      while (true) {
        const peers = waveTasks.get(candidateWave) ?? [];
        const conflicting = peers.find((peer) => tasksOverlapFiles(task, peer));
        if (conflicting) {
          if (emitConflictWarnings) {
            warnings.push(
              `Moved task ${task.id} from wave ${candidateWave} to wave ${candidateWave + 1} to prevent owned_files overlap with ${conflicting.id}.`,
            );
          }
          candidateWave += 1;
          continue;
        }
        const breachedConstraint = taskConstraints.find((c) => {
          const peerMatches = peers.filter((peer) => matchTaskModelConstraint(peer, [c]).length > 0).length;
          return peerMatches >= c.maxConcurrency;
        });
        if (breachedConstraint) {
          if (emitConflictWarnings) {
            warnings.push(
              `Moved task ${task.id} from wave ${candidateWave} to wave ${candidateWave + 1} to respect modelConstraint "${breachedConstraint.pattern}" maxConcurrency=${breachedConstraint.maxConcurrency}.`,
            );
          }
          candidateWave += 1;
          continue;
        }
        break;
      }
      waveOf.set(id, candidateWave);
      task.wave = candidateWave;
      if (!waveTasks.has(candidateWave)) waveTasks.set(candidateWave, []);
      waveTasks.get(candidateWave).push(task);
    }
    return waveTasks;
  };

  // Assign waves respecting dependencies, file-ownership isolation, modelConstraints, and doc-after-impl ordering
  let milestoneStopAfterWave = 0;
  if (executionMode === 'serial_steps') {
    topoOrder.forEach((id, idx) => {
      taskMap.get(id).wave = idx + 1;
    });
    if (rawStopWave > 0) {
      milestoneStopAfterWave = Math.min(rawStopWave, tasks.length);
    }
  } else {
    const initialSuggestedWave = new Map(tasks.map((t) => [t.id, t.wave]));
    const waveTasks = assignParallelWaves(topoOrder, true);

    // Prevent blind-parallel usage/handoff documentation running in the exact same wave as implementation peers
    let addedDocDep = false;
    for (const [w, peers] of waveTasks.entries()) {
      if (peers.length < 2) continue;
      const docPeers = peers.filter((t) => isDocOnlyUsageTask(t));
      const implPeers = peers.filter((t) => isCodeImplTask(t));
      if (docPeers.length === 0 || implPeers.length === 0) continue;
      for (const docTask of docPeers) {
        const directRefs = implPeers.filter((imp) => docTaskReferencesImplPeer(docTask, imp));
        const matchedImpls = directRefs.length > 0
          ? directRefs
          : implPeers.filter((imp) => sameDependsSet(docTask.depends_on, imp.depends_on));
        const safeImplIds = [];
        for (const imp of matchedImpls) {
          if (docTask.depends_on.includes(imp.id)) continue;
          if (canReachDependency(imp.id, docTask.id, taskMap)) continue;
          docTask.depends_on.push(imp.id);
          safeImplIds.push(imp.id);
        }
        if (safeImplIds.length > 0) {
          addedDocDep = true;
          planAlerts.push({
            level: 'warn',
            code: 'BLIND_PARALLEL_DOC_SERIALIZED',
            message: `检测到用法/交接文档任务 ${docTask.id} 与实现任务 ${safeImplIds.join(', ')} 在 Wave ${w} 同波盲并行，已自动串行化（${docTask.id} depends_on ${safeImplIds.join(', ')}）避免文档猜参数返工。`,
          });
        }
      }
    }

    if (addedDocDep) {
      for (const t of tasks) {
        t.wave = initialSuggestedWave.get(t.id) ?? 1;
      }
      topoOrder = computeTopoOrder();
      assignParallelWaves(topoOrder, false);
    }

    // Compact sparse wave numbers (e.g. 1, 3 -> 1, 2)
    const distinctWaves = [...new Set(tasks.map((t) => t.wave))].sort((a, b) => a - b);
    const waveRemap = new Map(distinctWaves.map((w, i) => [w, i + 1]));
    for (const t of tasks) {
      t.wave = waveRemap.get(t.wave);
    }

    if (rawStopWave > 0) {
      if (waveRemap.has(rawStopWave)) {
        milestoneStopAfterWave = waveRemap.get(rawStopWave);
      } else {
        const validLE = distinctWaves.filter((w) => w <= rawStopWave);
        milestoneStopAfterWave = validLE.length > 0
          ? waveRemap.get(validLE[validLE.length - 1])
          : 1;
      }
      milestoneStopAfterWave = Math.max(0, Math.min(distinctWaves.length, milestoneStopAfterWave));
    }
  }

  tasks.sort((a, b) => a.wave - b.wave || topoOrder.indexOf(a.id) - topoOrder.indexOf(b.id));

  const wavesMap = new Map();
  for (const t of tasks) {
    if (!wavesMap.has(t.wave)) wavesMap.set(t.wave, []);
    wavesMap.get(t.wave).push(t.id);
  }
  const waves = [...wavesMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([wave, taskIds]) => ({ wave, taskIds }));

  const globalVerifyCmds = asStringArray(rawPlan.global_verify_cmds);
  const acceptanceCriteria = asStringArray(rawPlan.acceptance_criteria);

  // Non-blocking governance soft alerts
  const taskCount = tasks.length;
  const waveCount = waves.length;
  if (computeProfile === 'balanced') {
    if (taskCount > 22 || waveCount > 7) {
      planAlerts.push({
        level: 'high',
        code: 'SCALE_LIMIT',
        message: `balanced 档位规模偏大（${waveCount} 波 / ${taskCount} 任务，建议 ≤5 波 / ≤14 任务）；建议拆成竖切里程碑并设置停靠点。`,
      });
    } else if (taskCount > 14 || waveCount > 5) {
      planAlerts.push({
        level: 'warn',
        code: 'SCALE_LIMIT',
        message: `balanced 档位规模略高（${waveCount} 波 / ${taskCount} 任务），确认是否可先竖切最小可玩/可用闭环。`,
      });
    }
  } else if (!milestoneStopAfterWave) {
    if (taskCount > 30 || waveCount > 8) {
      planAlerts.push({
        level: 'high',
        code: 'SCALE_LIMIT',
        message: `local_abundant 档位无停靠点且规模过大（${waveCount} 波 / ${taskCount} 任务）；建议设置 milestone_stop_after_wave 分阶段验证。`,
      });
    } else if (taskCount > 20 || waveCount > 6) {
      planAlerts.push({
        level: 'warn',
        code: 'SCALE_LIMIT',
        message: `local_abundant 档位规模较大（${waveCount} 波 / ${taskCount} 任务）且未设停靠点，建议先竖切验证后再扩量。`,
      });
    }
  }

  if (taskCount >= 4) {
    const reviewCount = tasks.filter(
      (t) => t.strategy === 'review' || REVIEW_TASK_RE.test(`${t.role} ${t.title}`),
    ).length;
    if (reviewCount >= 6 || reviewCount > taskCount * 0.4) {
      planAlerts.push({
        level: 'high',
        code: 'REVIEW_THEATER',
        message: `评审类任务占比过高（${reviewCount}/${taskCount}）：外层已有独立 agy_audit，避免同源模型多马甲互评戏剧。`,
      });
    }
  }

  const grandchildCount = tasks.filter(
    (t) => t.allow_grandchildren === true || GRANDCHILD_HINT_RE.test(t.instructions),
  ).length;
  if (grandchildCount > Math.max(2, Math.floor(taskCount * 0.35))) {
    planAlerts.push({
      level: 'high',
      code: 'EXCESSIVE_GRANDCHILDREN',
      message: `孙代理开启比例过高（${grandchildCount}/${taskCount}），易触发并发过载与上下文腐化，建议仅保留少数只读分片任务。`,
    });
  }

  const loopTexts = [
    ...acceptanceCriteria,
    ...globalVerifyCmds,
    ...tasks.map((t) => t.instructions),
  ];
  const hasUnboundedLoop = loopTexts.some((txt) => txt && UNBOUNDED_LOOP_RE.test(txt) && !ROUND_CAP_RE.test(txt));
  if (hasUnboundedLoop) {
    planAlerts.push({
      level: 'high',
      code: 'UNBOUNDED_LOOP_GATE',
      message: '检测到未设轮次上限的循环验收描述（如「直到完美/达标/9/10」），建议补充明确上限（如「最多 2 轮」）。',
    });
  }

  if (waveCount >= 5 && taskCount >= 12 && !milestoneStopAfterWave) {
    planAlerts.push({
      level: 'warn',
      code: 'NO_MILESTONE_STOP',
      message: `多波次大计划（${waveCount} 波 / ${taskCount} 任务）未设置 milestone_stop_after_wave 停靠检查点，建议在中途安排一次人工/真机核验。`,
    });
  }

  for (const a of planAlerts) {
    warnings.push(`[${a.level.toUpperCase()}:${a.code}] ${a.message}`);
  }

  const normalized = {
    summary: typeof rawPlan.summary === 'string' ? rawPlan.summary.trim() : '',
    execution_mode: executionMode,
    risk_level: riskLevel,
    needs_worktree: Boolean(rawPlan.needs_worktree),
    project_init_dir: projectInitDir,
    milestone_stop_after_wave: milestoneStopAfterWave,
    interface_contracts: asStringArray(rawPlan.interface_contracts),
    tasks,
    global_verify_cmds: globalVerifyCmds,
    acceptance_criteria: acceptanceCriteria,
    risks: asStringArray(rawPlan.risks),
  };

  return { plan: normalized, warnings, planAlerts, waves };
}

/**
 * Resolve the effective plan for a run, folding in any `agy_amend_plan` revisions
 * (skipped tasks, updated acceptance_criteria, global_verify_cmds, milestone_stop_after_wave).
 */
export function getEffectivePlan(run) {
  const base = run?.plan && typeof run.plan === 'object' ? run.plan : null;
  if (!base) return null;
  const skippedSet = new Set(Array.isArray(run?.skippedTaskIds) ? run.skippedTaskIds.map(String) : []);
  const tasks = Array.isArray(base.tasks)
    ? base.tasks.map((t) => ({
        ...t,
        skipped: skippedSet.has(String(t.id)),
      }))
    : [];
  const activeTasks = tasks.filter((t) => !t.skipped);

  let acceptanceCriteria = Array.isArray(base.acceptance_criteria) ? [...base.acceptance_criteria] : [];
  let globalVerifyCmds = Array.isArray(base.global_verify_cmds) ? [...base.global_verify_cmds] : [];
  let milestoneStop = Number.isInteger(base.milestone_stop_after_wave) && base.milestone_stop_after_wave > 0
    ? base.milestone_stop_after_wave
    : 0;
  const amendmentNotes = [];

  if (Array.isArray(run?.amendments)) {
    for (const am of run.amendments) {
      if (!am || typeof am !== 'object') continue;
      if (Array.isArray(am.acceptance_criteria)) acceptanceCriteria = [...am.acceptance_criteria];
      if (Array.isArray(am.global_verify_cmds)) globalVerifyCmds = [...am.global_verify_cmds];
      if (Number.isInteger(am.milestone_stop_after_wave) && am.milestone_stop_after_wave >= 0) {
        milestoneStop = am.milestone_stop_after_wave;
      }
      if (typeof am.notes === 'string' && am.notes.trim()) {
        amendmentNotes.push(am.notes.trim());
      }
    }
  }

  return {
    ...base,
    tasks,
    activeTasks,
    skippedTaskIds: [...skippedSet],
    acceptance_criteria: acceptanceCriteria,
    global_verify_cmds: globalVerifyCmds,
    milestone_stop_after_wave: milestoneStop,
    amendmentNotes,
  };
}

/**
 * Evaluate host-observed read coverage for truncated/omitted P0 files.
 * Uses real `observedReadFiles` + `toolSteps` from AGY stream-json
 * (never trusts model self-report).
 */
export function evaluateAuditCoverage({ diffInfo, observedReadFiles = [], toolSteps = [], workDir = '' } = {}) {
  const files = Array.isArray(diffInfo?.manifest?.files) ? diffInfo.manifest.files : [];
  const gateStatuses = new Set(['per_file_truncated', 'omitted', 'manifest_only']);
  const truncatedP0Files = files
    .filter((f) => Number(f?.tier) === 0 && gateStatuses.has(f?.inlineStatus))
    .map((f) => normPath(f.path))
    .filter(Boolean);

  if (truncatedP0Files.length === 0) {
    return {
      applicable: false,
      truncatedP0Files: [],
      coveredFiles: [],
      missingP0Files: [],
      artifactRead: false,
      complete: true,
    };
  }

  const normFsPath = (raw) => String(raw || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const resolvedWorkDir = workDir ? normFsPath(path.resolve(workDir)) : '';
  const artifactPath = normFsPath(diffInfo?.artifactDiffPath || '');
  const artifactBase = artifactPath ? path.posix.basename(artifactPath) : '';

  const observedAbs = new Set();
  const observedRel = new Set();
  for (const raw of Array.isArray(observedReadFiles) ? observedReadFiles : []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const cleaned = normFsPath(raw.trim());
    observedAbs.add(cleaned);
    if (resolvedWorkDir && cleaned.startsWith(`${resolvedWorkDir}/`)) {
      observedRel.add(normPath(cleaned.slice(resolvedWorkDir.length + 1)));
    } else {
      observedRel.add(normPath(cleaned));
    }
  }

  const artifactRead = Boolean(
    artifactPath && (
      [...observedAbs].some((p) => p === artifactPath || p.endsWith(`/${artifactBase}`)) ||
      artifactBase && observedRel.has(artifactBase)
    ),
  );

  const commandStrings = (Array.isArray(toolSteps) ? toolSteps : [])
    .filter((t) => t && (t.toolName === 'run_command' || t.params?.CommandLine || t.params?.command))
    .map((t) => String(t.params?.CommandLine || t.params?.command || t.summary || ''));
  const readonlyCmdRe = /(?:^|\s)(?:git\s+(?:diff|show)|cat|head|tail|sed|rg|grep)\b/i;

  const coveredFiles = [];
  const missingP0Files = [];
  for (const rel of truncatedP0Files) {
    const absCandidate = resolvedWorkDir ? normFsPath(path.resolve(workDir, rel)) : rel;
    const baseName = path.posix.basename(rel);
    const readDirect = observedAbs.has(absCandidate) || observedRel.has(rel) || [...observedAbs].some((p) => p.endsWith(`/${rel}`));
    const readViaCmd = commandStrings.some((cmd) => {
      if (!readonlyCmdRe.test(cmd)) return false;
      if (cmd.includes(rel) || cmd.includes(baseName)) return true;
      if (artifactBase && cmd.includes(artifactBase)) return true;
      return false;
    });
    if (artifactRead || readDirect || readViaCmd) {
      coveredFiles.push(rel);
    } else {
      missingP0Files.push(rel);
    }
  }

  return {
    applicable: true,
    truncatedP0Files,
    coveredFiles,
    missingP0Files,
    artifactRead,
    complete: missingP0Files.length === 0,
  };
}

/**
 * Pure-local check for files changed outside declared `owned_files` boundaries.
 */
export function checkOwnedFilesBoundary({
  diffInfo,
  plan,
  wave = null,
  cumulativeUpToWave = false,
  skippedTaskIds = [],
} = {}) {
  const skippedSet = new Set(Array.isArray(skippedTaskIds) ? skippedTaskIds.map(String) : []);
  const allTasks = Array.isArray(plan?.tasks) ? plan.tasks : [];
  let tasks = allTasks.filter((t) => !t?.skipped && !skippedSet.has(String(t?.id || '')));

  if (Number.isInteger(wave) && wave >= 1) {
    tasks = cumulativeUpToWave
      ? tasks.filter((t) => (Number(t?.wave) || 1) <= wave)
      : tasks.filter((t) => (Number(t?.wave) || 1) === wave);
  }

  const declaredOwned = [];
  const declaredReadOnly = [];
  for (const t of tasks) {
    if (Array.isArray(t?.owned_files)) declaredOwned.push(...t.owned_files);
    if (Array.isArray(t?.read_only_files)) declaredReadOnly.push(...t.read_only_files);
  }
  const ownedClean = [...new Set(declaredOwned.map(normPath).filter(Boolean))];
  const readOnlyClean = [...new Set(declaredReadOnly.map(normPath).filter(Boolean))];

  if (ownedClean.length === 0) {
    return {
      applicable: false,
      declaredOwnedCount: 0,
      checkedFilesCount: 0,
      outOfBoundsFiles: [],
      readOnlyViolations: [],
    };
  }

  let changed = [];
  if (Array.isArray(diffInfo?.manifest?.files) && diffInfo.manifest.files.length > 0) {
    changed = diffInfo.manifest.files.map((f) => normPath(f.path));
  } else if (Array.isArray(diffInfo?.changedFiles)) {
    changed = diffInfo.changedFiles.map((raw) => normPath(String(raw || '').replace(/^[AMD]\s+/, '')));
  }
  changed = [...new Set(changed.filter(Boolean))];

  const outOfBoundsFiles = [];
  const readOnlyViolations = [];
  for (const p of changed) {
    const inOwned = ownedClean.some((o) => pathsOverlap(p, o));
    if (!inOwned) {
      outOfBoundsFiles.push(p);
      if (readOnlyClean.some((ro) => pathsOverlap(p, ro))) {
        readOnlyViolations.push(p);
      }
    }
  }

  return {
    applicable: true,
    declaredOwnedCount: ownedClean.length,
    checkedFilesCount: changed.length,
    outOfBoundsFiles,
    readOnlyViolations,
  };
}

/** Validate & normalize AGY audit output. */
export function validateAndNormalizeAudit(rawAudit, opts = {}) {
  if (!rawAudit || typeof rawAudit !== 'object') {
    throw new Error('AGY audit output is empty or not an object');
  }
  let verdict = rawAudit.verdict === 'PASS' ? 'PASS' : 'NEEDS_FIX';
  const rawScore = Number(rawAudit.score);
  let score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : verdict === 'PASS' ? 90 : 50;
  const consistency_warnings = [];

  const acceptance_check = Array.isArray(rawAudit.acceptance_check)
    ? rawAudit.acceptance_check.map((item) => ({
        criterion: typeof item?.criterion === 'string' ? item.criterion.trim() : '',
        met: Boolean(item?.met),
        evidence: typeof item?.evidence === 'string' ? item.evidence.trim() : '',
      }))
    : [];

  const issues = Array.isArray(rawAudit.issues)
    ? rawAudit.issues.map((item, idx) => ({
        id: typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : `ISS-${idx + 1}`,
        severity: ['blocker', 'major', 'minor'].includes(item?.severity) ? item.severity : 'major',
        file: typeof item?.file === 'string' ? item.file.trim() : '',
        line_hint: typeof item?.line_hint === 'string' ? item.line_hint.trim() : '',
        description: typeof item?.description === 'string' ? item.description.trim() : '',
        fix_hint: typeof item?.fix_hint === 'string' ? item.fix_hint.trim() : '',
        target_task_id: typeof item?.target_task_id === 'string' ? item.target_task_id.trim() : '',
      }))
    : [];

  const coverageAudit = opts.coverageAudit;
  if (
    opts.strictCoverageGate &&
    !opts.forced &&
    verdict === 'PASS' &&
    coverageAudit?.applicable &&
    !coverageAudit.complete
  ) {
    verdict = 'NEEDS_FIX';
    if (score > 79) score = 79;
    const missing = Array.isArray(coverageAudit.missingP0Files) ? coverageAudit.missingP0Files : [];
    issues.push({
      id: 'COV-1',
      severity: 'major',
      file: missing[0] || '',
      line_hint: '',
      description: `被截断的 P0 核心文件未检测到真实只读核查（未 read_file 原文件、未读 diff 工件、也未运行只读命令查探）：${missing.join(', ')}`,
      fix_hint: '请使用 read_file 检查上述文件或完整 diff 工件后再裁决。',
      target_task_id: '',
    });
    consistency_warnings.push(
      `P0 截断文件覆盖门禁触发：以下文件未被真实 read_file / 只读命令覆盖（${missing.join(', ')}），宿主已强制将 PASS 降级为 NEEDS_FIX。`,
    );
  }

  const blockingIssues = issues.filter((i) => i.severity === 'blocker' || i.severity === 'major');
  const unmetCriteria = acceptance_check.filter((c) => !c.met);
  if (verdict === 'PASS' && (blockingIssues.length > 0 || unmetCriteria.length > 0)) {
    verdict = 'NEEDS_FIX';
    if (score > 79) score = 79;
    consistency_warnings.push(
      `模型原判 PASS 与问题/验收不一致（blocking=${blockingIssues.length}, unmet=${unmetCriteria.length}），宿主已强制降级为 NEEDS_FIX。`,
    );
  }

  const hasBounds = Number.isFinite(opts.nextRound) && Number.isFinite(opts.maxRounds);
  const expectedAction = verdict === 'PASS'
    ? 'deliver'
    : hasBounds && opts.nextRound >= opts.maxRounds
      ? 'escalate_human'
      : 'rework_targeted';
  const rawAction = rawAudit.next_action;
  if (['deliver', 'rework_targeted', 'escalate_human'].includes(rawAction) && rawAction !== expectedAction) {
    consistency_warnings.push(`模型 next_action="${rawAction}" 与裁决/轮次不一致，已按宿主规则覆写为 "${expectedAction}"。`);
  }
  const next_action = expectedAction;

  return {
    verdict,
    score,
    summary: typeof rawAudit.summary === 'string' ? rawAudit.summary.trim() : '',
    acceptance_check,
    issues,
    next_action,
    consistency_warnings,
  };
}

/** Validate & normalize AGY /grill-me interview step output. */
export function validateAndNormalizeGrill(rawGrill) {
  if (!rawGrill || typeof rawGrill !== 'object') {
    throw new Error('AGY grill output is empty or not an object');
  }
  const nq = rawGrill.next_question && typeof rawGrill.next_question === 'object' ? rawGrill.next_question : {};
  const question = typeof nq.question === 'string' ? nq.question.trim() : '';
  const options = asStringArray(nq.options);
  const ready = Boolean(rawGrill.ready_to_plan) || !question;

  const ib = rawGrill.intent_brief && typeof rawGrill.intent_brief === 'object' ? rawGrill.intent_brief : {};
  const intent_brief = {
    goal: typeof ib.goal === 'string' ? ib.goal.trim() : '',
    scope: typeof ib.scope === 'string' ? ib.scope.trim() : '',
    non_goals: asStringArray(ib.non_goals),
    decisions: asStringArray(ib.decisions),
    constraints: asStringArray(ib.constraints),
    acceptance_hints: asStringArray(ib.acceptance_hints),
  };

  const rawRem = Number(rawGrill.remaining_estimate);
  const remaining_estimate = ready
    ? 0
    : Number.isFinite(rawRem)
      ? Math.max(0, Math.min(5, Math.round(rawRem)))
      : 1;

  return {
    ready_to_plan: ready,
    discovered_facts: asStringArray(rawGrill.discovered_facts),
    next_question: ready
      ? { question: '', rationale: '', options: [], is_multi_select: false }
      : {
          question,
          rationale: typeof nq.rationale === 'string' ? nq.rationale.trim() : '',
          options: options.length > 0 ? options : ['(Recommended) 按推荐默认方案执行'],
          is_multi_select: Boolean(nq.is_multi_select),
        },
    remaining_estimate,
    intent_brief,
  };
}

/** Render a concise Markdown view for one /grill-me interview step or final Intent Brief. */
export function renderGrillMarkdown(grillRec, grillOut) {
  const lines = [];
  if (grillOut.ready_to_plan) {
    lines.push(`### AGY 意图规格书已就绪（\`${grillRec.grillId}\` · 共 ${grillRec.round} 轮对齐）`);
    const ib = grillOut.intent_brief;
    if (ib.goal) lines.push(`- **核心目标**：${ib.goal}`);
    if (ib.scope) lines.push(`- **范围**：${ib.scope}`);
    if (ib.decisions.length > 0) {
      lines.push('', '**已敲定决策**：');
      for (const d of ib.decisions) lines.push(`- ${d}`);
    }
    if (ib.constraints.length > 0) {
      lines.push('', '**硬性约束**：');
      for (const c of ib.constraints) lines.push(`- ${c}`);
    }
    if (ib.non_goals.length > 0) {
      lines.push('', '**明确不做（Non-goals）**：');
      for (const ng of ib.non_goals) lines.push(`- ${ng}`);
    }
    if (ib.acceptance_hints.length > 0) {
      lines.push('', '**关键验收点**：');
      for (const ah of ib.acceptance_hints) lines.push(`- ${ah}`);
    }
    return lines.join('\n');
  }

  lines.push(`### AGY 意图拷问（\`${grillRec.grillId}\` · 第 ${grillRec.round}/${grillRec.maxRounds} 轮）`);
  if (grillOut.discovered_facts.length > 0) {
    lines.push('', '**AGY 已先探查到的现网/代码事实**：');
    for (const f of grillOut.discovered_facts) lines.push(`- ${f}`);
  }
  lines.push('', `**待决策问题**：${grillOut.next_question.question}`);
  if (grillOut.next_question.rationale) {
    lines.push(`> 原因：${grillOut.next_question.rationale}`);
  }
  lines.push('', '**候选方案**：');
  grillOut.next_question.options.forEach((opt, idx) => {
    lines.push(`${idx + 1}. ${opt}`);
  });
  return lines.join('\n');
}

/** Render a concise Markdown summary of a plan run for DSH chat output. */
export function renderPlanMarkdown(run) {
  const { plan, warnings = [], worktree } = run;
  const modeLabel = plan.execution_mode === 'swarm_parallel' ? '并发蜂群 (swarm_parallel)' : '串行步骤 (serial_steps)';
  const profileLabel = run.computeProfile === 'local_abundant' ? '本地充沛 (local_abundant)' : '均衡 (balanced)';
  const skippedSet = new Set(Array.isArray(run.skippedTaskIds) ? run.skippedTaskIds.map(String) : []);
  const alerts = Array.isArray(run.planAlerts) ? run.planAlerts : [];
  const lines = [
    `### AGY 规划方案（\`${run.runId}\`）`,
    `- **模型**：\`${run.planModel}\` | **执行模式**：${modeLabel} | **算力档位**：${profileLabel} | **风险等级**：\`${plan.risk_level}\``,
  ];

  if (run.continuedFromRunId) {
    lines.push(`- **跨会话接力来源**：\`${run.continuedFromRunId}\``);
  }
  if (plan.project_init_dir) {
    lines.push(`- **新项目 Git 隔离初始化目录**：\`${plan.project_init_dir}\`（确认/执行时仅在该子目录内建 \`.gitignore\` + \`git init\`）`);
  }
  if (plan.milestone_stop_after_wave > 0) {
    lines.push(`- **里程碑停靠点**：Wave ${plan.milestone_stop_after_wave} 收尾后自动暂停待人工/真机核验`);
  }

  if (worktree?.worktreePath) {
    lines.push(`- **任务隔离 Worktree**：\`${worktree.worktreePath}\`（分支 \`${worktree.branch}\`，基线 \`${worktree.baseBranch}\`）`);
  } else if (worktree?.track) {
    lines.push(`- **工作目录**：\`${run.workDir}\`（Git 轨道：\`${worktree.track}\`，未建额外 worktree）`);
  }

  if (plan.summary) {
    lines.push('', `**摘要**：${plan.summary}`);
  }

  if (alerts.length > 0) {
    lines.push('', '**规划治理预警**：');
    for (const a of alerts) {
      lines.push(`- ${a.level === 'high' ? '🔴' : '🟡'} **[${a.code}]** ${a.message}`);
    }
  }

  if (plan.interface_contracts.length > 0) {
    lines.push('', '**公共接口与契约**：');
    for (const c of plan.interface_contracts) lines.push(`- ${c}`);
  }

  lines.push('', '**子任务波次表**：', '| 波次 | ID | 角色 | 子任务 | 独占文件边界 | 依赖 |', '|---:|---|---|---|---|---|');
  for (const t of plan.tasks) {
    const owned = t.owned_files.length > 0 ? t.owned_files.map((f) => `\`${f}\``).join(', ') : '（无写文件/串行操作）';
    const deps = t.depends_on.length > 0 ? t.depends_on.join(', ') : '-';
    const tags = [];
    if (t.strategy && t.strategy !== 'implement') tags.push(t.strategy);
    if (t.model_hint) tags.push(`model:${t.model_hint}`);
    if (t.skipped || skippedSet.has(String(t.id))) tags.push('已裁撤');
    const titleCell = tags.length > 0 ? `${t.title} [${tags.join(' · ')}]` : t.title;
    lines.push(`| Wave ${t.wave} | \`${t.id}\` | ${t.role} | ${titleCell} | ${owned} | ${deps} |`);
  }

  if (plan.global_verify_cmds.length > 0) {
    lines.push('', '**全局验证命令**：');
    for (const cmd of plan.global_verify_cmds) lines.push(`- \`${cmd}\``);
  }

  if (plan.acceptance_criteria.length > 0) {
    lines.push('', '**验收标准**：');
    for (const ac of plan.acceptance_criteria) lines.push(`- ${ac}`);
  }

  if (plan.risks.length > 0) {
    lines.push('', '**关键风险提醒**：');
    for (const r of plan.risks) lines.push(`- ${r}`);
  }

  const nonAlertWarnings = warnings.filter((w) => !/^\[(HIGH|WARN):/.test(String(w || '')));
  if (nonAlertWarnings.length > 0) {
    lines.push('', '**DAG 冲突防护自动调整**：');
    for (const w of nonAlertWarnings) lines.push(`- ${w}`);
  }

  return lines.join('\n');
}

/** Render a concise Markdown summary of an AGY audit result. */
export function renderAuditMarkdown(run, audit, extra = {}) {
  const badge = audit.verdict === 'PASS' ? 'PASS ✅' : 'NEEDS_FIX ❌';
  const lines = [
    `### AGY 终审报告（\`${run.runId}\` · 第 ${run.auditRound}/${run.maxReviewRounds} 轮）`,
    `- **裁决**：**${badge}** | **评分**：${audit.score}/100 | **模型**：\`${run.auditModel}\``,
    `- **结论**：${audit.summary}`,
  ];

  if (audit.acceptance_check.length > 0) {
    lines.push('', '**验收核对**：');
    for (const item of audit.acceptance_check) {
      lines.push(`- [${item.met ? 'x' : ' '}] ${item.criterion}${item.evidence ? ` — ${item.evidence}` : ''}`);
    }
  }

  if (audit.issues.length > 0) {
    lines.push('', '**问题清单**：');
    for (const iss of audit.issues) {
      const loc = iss.file ? `\`${iss.file}${iss.line_hint ? `:${iss.line_hint}` : ''}\`` : '（全局）';
      lines.push(`- **[${iss.severity.toUpperCase()}] ${iss.id}** (${loc}${iss.target_task_id ? ` · ${iss.target_task_id}` : ''})：${iss.description}`);
      if (iss.fix_hint) lines.push(`  - 修复建议：${iss.fix_hint}`);
    }
  }

  if (Array.isArray(audit.consistency_warnings) && audit.consistency_warnings.length > 0) {
    lines.push('', '**宿主一致性校准**：');
    for (const w of audit.consistency_warnings) lines.push(`- ⚠️ ${w}`);
  }
  if (extra.coverageAudit?.applicable) {
    const cov = extra.coverageAudit;
    lines.push('', `**P0 截断文件覆盖核查**：${cov.complete ? '✅ 全部已真实核查' : `❌ 缺失 ${cov.missingP0Files.length} 个文件`}`);
    if (Array.isArray(cov.truncatedP0Files) && cov.truncatedP0Files.length > 0) {
      for (const f of cov.truncatedP0Files) {
        const ok = cov.coveredFiles.includes(f);
        lines.push(`- [${ok ? 'x' : ' '}] \`${f}\`${ok ? '' : ' （未检测到 read_file / 工件读取）'}`);
      }
    }
  }
  if (extra.boundaryCheck?.applicable && extra.boundaryCheck.outOfBoundsFiles.length > 0) {
    const bc = extra.boundaryCheck;
    lines.push('', `**文件边界越界核查**：⚠️ 发现 ${bc.outOfBoundsFiles.length} 个变更超出计划 \`owned_files\` 边界：`);
    for (const f of bc.outOfBoundsFiles) {
      const ro = bc.readOnlyViolations.includes(f);
      lines.push(`- \`${f}\`${ro ? ' **[命中 read_only_files，严重越界]**' : ''}`);
    }
  }
  if (extra.forced) {
    lines.push('', '> **强制复审标记**：本次为 `force_re_audit=true` 人工覆盖触发。');
  }
  if (extra.readonlyViolation?.detected) {
    lines.push('', `> ⚠️ **只读越界告警**：${extra.readonlyViolation.summary || '只读调用期间检测到工作区写变动'}`);
  }
  if (extra.prHint) {
    lines.push('', `> **PR 评审建议**：${extra.prHint}`);
  }
  if (extra.escalated) {
    lines.push('', `> **已达到最大审计总轮数（${run.maxReviewRounds} 轮）**：已停止自动循环，保留工作目录 \`${run.workDir}\` 与上述问题清单交由人工拍板。`);
  }

  return lines.join('\n');
}

function normalizeVisualCheckRows(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const rawStatus = typeof row.status === 'string' ? row.status.trim().toUpperCase() : 'WARN';
      return {
        item: typeof row.item === 'string' ? row.item.trim() : '',
        status: VISUAL_CHECK_STATUSES.includes(rawStatus) ? rawStatus : 'WARN',
        evidence: typeof row.evidence === 'string' ? row.evidence.trim() : '',
      };
    })
    .filter((row) => row.item || row.evidence);
}

/** Validate & normalize AGY event-driven mid-flight checkpoint review output. */
export function validateAndNormalizeCheckpointReview(rawReview) {
  if (!rawReview || typeof rawReview !== 'object') {
    throw new Error('AGY checkpoint review output is empty or not an object');
  }
  let verdict = CHECKPOINT_VERDICTS.includes(rawReview.verdict) ? rawReview.verdict : 'STEER';
  const rawConf = Number(rawReview.confidence);
  const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(100, Math.round(rawConf))) : 80;
  const diagnosis = typeof rawReview.diagnosis === 'string' ? rawReview.diagnosis.trim() : '';
  const consistency_warnings = [];

  const findings = Array.isArray(rawReview.findings)
    ? rawReview.findings.map((f) => ({
        severity: ['blocker', 'major', 'minor'].includes(f?.severity) ? f.severity : 'major',
        category: ['visual', 'contract', 'architecture', 'runtime', 'perf'].includes(f?.category) ? f.category : 'contract',
        target: typeof f?.target === 'string' ? f.target.trim() : '',
        detail: typeof f?.detail === 'string' ? f.detail.trim() : '',
      }))
    : [];

  const rawVc = rawReview.visual_checks && typeof rawReview.visual_checks === 'object'
    ? rawReview.visual_checks
    : {};
  const visual_checks = {
    baseline_regression: normalizeVisualCheckRows(rawVc.baseline_regression),
    absolute_ux_baseline: normalizeVisualCheckRows(rawVc.absolute_ux_baseline),
  };

  if (verdict === 'CONTINUE' && findings.some((f) => f.severity === 'blocker')) {
    verdict = 'STEER';
    consistency_warnings.push('模型原判 CONTINUE 但存在 blocker 级发现，宿主已强制升级为 STEER。');
  }

  const failedAbsoluteUx = visual_checks.absolute_ux_baseline.filter((r) => r.status === 'FAIL');
  const failedBaselineReg = visual_checks.baseline_regression.filter((r) => r.status === 'FAIL');
  if (verdict === 'CONTINUE' && (failedAbsoluteUx.length > 0 || failedBaselineReg.length > 0)) {
    verdict = 'STEER';
    consistency_warnings.push(
      `模型原判 CONTINUE 但视觉双表存在 FAIL 项（基线退化 ${failedBaselineReg.length} / 绝对底线 ${failedAbsoluteUx.length}），宿主已强制升级为 STEER。`,
    );
  }

  let steer_prompt = typeof rawReview.steer_prompt === 'string' ? rawReview.steer_prompt.trim() : '';
  if (verdict !== 'CONTINUE' && !steer_prompt) {
    const lines = [`【AGY 中段体检 ${verdict}】`, diagnosis || '检测到执行期偏航或异常，请按以下要点立即纠偏：'];
    for (const f of findings) {
      lines.push(`- [${f.severity.toUpperCase()}][${f.category}] ${f.target ? `${f.target}: ` : ''}${f.detail}`);
    }
    for (const row of [...failedBaselineReg, ...failedAbsoluteUx]) {
      lines.push(`- [FAIL][visual] ${row.item}: ${row.evidence}`);
    }
    steer_prompt = lines.join('\n');
    consistency_warnings.push('模型未提供 steer_prompt，宿主已基于诊断与发现清单自动合成。');
  }

  const sa = rawReview.suggested_amendment && typeof rawReview.suggested_amendment === 'object'
    ? rawReview.suggested_amendment
    : {};
  const rawStop = Number(sa.milestone_stop_after_wave);
  const suggested_amendment = {
    reason: typeof sa.reason === 'string' ? sa.reason.trim() : '',
    drop_task_ids: asStringArray(sa.drop_task_ids),
    acceptance_criteria: asStringArray(sa.acceptance_criteria),
    milestone_stop_after_wave: Number.isInteger(rawStop) && rawStop >= 0 ? rawStop : 0,
    notes: typeof sa.notes === 'string' ? sa.notes.trim() : '',
  };

  return {
    verdict,
    confidence,
    diagnosis,
    findings,
    visual_checks,
    steer_prompt,
    suggested_amendment,
    consistency_warnings,
  };
}

function escapeMdCell(text) {
  return String(text || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '-';
}

/** Render a concise Markdown summary of an event-driven mid-flight checkpoint review. */
export function renderCheckpointReviewMarkdown(run, wave, review, extra = {}) {
  const badge = review.verdict === 'CONTINUE' ? 'CONTINUE ✅' : review.verdict === 'HALT' ? 'HALT 🛑' : 'STEER 🧭';
  const triggerLabel = `${extra.trigger || 'manual'}${extra.autoTriggered ? ' · 宿主首波自动触发' : ''}`;
  const lines = [
    `### AGY 中段体检（\`${run.runId}\` · Wave ${wave} · ${triggerLabel}）`,
    `- **结论**：**${badge}** | **置信度**：${review.confidence}/100 | **模型**：\`${extra.model || run.auditModel || run.planModel || 'gemini-4-neon-xhigh'}\``,
    `- **诊断**：${review.diagnosis || '(无)'}`,
  ];
  const vc = review.visual_checks || {};
  if (Array.isArray(vc.baseline_regression) && vc.baseline_regression.length > 0) {
    lines.push('', '#### 表 A · 相对基线不退化', '| 检查项 | 状态 | 实证 |', '| :--- | :---: | :--- |');
    for (const row of vc.baseline_regression) {
      lines.push(`| ${escapeMdCell(row.item)} | ${row.status} | ${escapeMdCell(row.evidence)} |`);
    }
  }
  if (Array.isArray(vc.absolute_ux_baseline) && vc.absolute_ux_baseline.length > 0) {
    lines.push('', '#### 表 B · 绝对体验底线（穿模 / 净空 / 底座杂物）', '| 检查项 | 状态 | 实证 |', '| :--- | :---: | :--- |');
    for (const row of vc.absolute_ux_baseline) {
      lines.push(`| ${escapeMdCell(row.item)} | ${row.status} | ${escapeMdCell(row.evidence)} |`);
    }
  }
  if (Array.isArray(review.findings) && review.findings.length > 0) {
    lines.push('', '**发现清单**：');
    for (const f of review.findings) {
      lines.push(`- **[${f.severity.toUpperCase()}][${f.category}]**${f.target ? ` \`${f.target}\`` : ''}：${f.detail}`);
    }
  }
  if (review.verdict !== 'CONTINUE' && review.steer_prompt) {
    lines.push('', '**建议纠偏指令（需人工一键确认发送）**：', '', review.steer_prompt);
  }
  if (Array.isArray(review.consistency_warnings) && review.consistency_warnings.length > 0) {
    lines.push('', '**宿主一致性校准**：');
    for (const w of review.consistency_warnings) lines.push(`- ⚠️ ${w}`);
  }
  return lines.join('\n');
}
