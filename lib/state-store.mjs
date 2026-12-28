/**
 * Persistent state store for dsh-agy-pilot.
 *
 * Stores per-session pilot modes (`off` | `confirm` | `auto`) and run records
 * atomically under `~/.dsh/agy-pilot/` with 0600 permissions.
 *
 * @module dsh-agy-pilot/lib/state-store
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const PILOT_MODES = Object.freeze(['off', 'confirm', 'auto']);
export const INTENT_MODES = Object.freeze(['grill', 'boost', 'direct']);
export const GRILL_ENGINES = Object.freeze(['agy', 'dsh']);
export const COMPUTE_PROFILES = Object.freeze(['balanced', 'local_abundant']);

export const ACTIVE_RUN_PHASES = new Set([
  'planning',
  'awaiting_confirmation',
  'executing',
  'checkpoint_paused',
  'auditing',
  'needs_fix',
]);

export function resolveDefaultStateDir() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'agy-pilot');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const body = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmpPath, body, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort permission tightening
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export class PilotStateStore {
  /**
   * @param {string} [rootDir]
   */
  constructor(rootDir = resolveDefaultStateDir()) {
    this.rootDir = rootDir;
    this.runsDir = path.join(rootDir, 'runs');
    this.grillsDir = path.join(rootDir, 'grills');
    this.modesFile = path.join(rootDir, 'session-modes.json');
    this.prefsFile = path.join(rootDir, 'preferences.json');
    /** @type {Map<string, 'off'|'confirm'|'auto'>} */
    this.sessionModes = new Map();
    /** @type {{ planModel?: string, auditModel?: string, syncModels?: boolean, intentMode?: string, grillEngine?: string }} */
    this.modelPrefs = {};
    /** @type {Map<string, object>} */
    this.runs = new Map();
    /** @type {Map<string, object>} */
    this.grills = new Map();
    /** @type {Map<string, string>} sessionId -> latest runId */
    this.sessionLatestRun = new Map();
    this._load();
  }

  _load() {
    const rawModes = readJsonSafe(this.modesFile, {});
    if (rawModes && typeof rawModes === 'object') {
      for (const [sid, mode] of Object.entries(rawModes)) {
        if (PILOT_MODES.includes(mode)) {
          this.sessionModes.set(sid, mode);
        }
      }
    }
    const rawPrefs = readJsonSafe(this.prefsFile, {});
    if (rawPrefs && typeof rawPrefs === 'object') {
      if (typeof rawPrefs.planModel === 'string' && rawPrefs.planModel.trim()) {
        this.modelPrefs.planModel = rawPrefs.planModel.trim();
      }
      if (typeof rawPrefs.auditModel === 'string' && rawPrefs.auditModel.trim()) {
        this.modelPrefs.auditModel = rawPrefs.auditModel.trim();
      }
      if (typeof rawPrefs.syncModels === 'boolean') {
        this.modelPrefs.syncModels = rawPrefs.syncModels;
      }
      if (INTENT_MODES.includes(rawPrefs.intentMode)) {
        this.modelPrefs.intentMode = rawPrefs.intentMode;
      }
      if (GRILL_ENGINES.includes(rawPrefs.grillEngine)) {
        this.modelPrefs.grillEngine = rawPrefs.grillEngine;
      }
      if (COMPUTE_PROFILES.includes(rawPrefs.computeProfile)) {
        this.modelPrefs.computeProfile = rawPrefs.computeProfile;
      }
    }
    try {
      if (fs.existsSync(this.grillsDir)) {
        const files = fs.readdirSync(this.grillsDir).filter((f) => f.endsWith('.json'));
        for (const f of files) {
          const rec = readJsonSafe(path.join(this.grillsDir, f), null);
          if (rec && typeof rec.grillId === 'string') this.grills.set(rec.grillId, rec);
        }
      }
    } catch {
      // Non-fatal
    }
    try {
      if (fs.existsSync(this.runsDir)) {
        const files = fs.readdirSync(this.runsDir).filter((f) => f.endsWith('.json'));
        const loaded = [];
        for (const f of files) {
          const rec = readJsonSafe(path.join(this.runsDir, f), null);
          if (rec && typeof rec.runId === 'string') loaded.push(rec);
        }
        loaded.sort((a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')));
        for (const rec of loaded) {
          this.runs.set(rec.runId, rec);
          if (rec.sessionId) this.sessionLatestRun.set(rec.sessionId, rec.runId);
        }
      }
    } catch {
      // Non-fatal on corrupt/missing runs dir
    }
  }

  /** @param {string} sessionId */
  getSessionMode(sessionId) {
    if (!sessionId) return 'off';
    return this.sessionModes.get(sessionId) ?? 'off';
  }

  /**
   * @param {string} sessionId
   * @param {'off'|'confirm'|'auto'} mode
   */
  setSessionMode(sessionId, mode) {
    if (!sessionId) throw new Error('sessionId is required');
    if (!PILOT_MODES.includes(mode)) {
      throw new Error(`Invalid pilot mode "${mode}". Expected one of: ${PILOT_MODES.join(', ')}`);
    }
    if (mode === 'off') {
      this.sessionModes.delete(sessionId);
    } else {
      this.sessionModes.set(sessionId, mode);
    }
    writeJsonAtomic(this.modesFile, Object.fromEntries(this.sessionModes.entries()));
    return mode;
  }

  /** Get persisted model & intent preferences (empty fields fall back to plugin config). */
  getModelPreferences() {
    return {
      planModel: this.modelPrefs.planModel || null,
      auditModel: this.modelPrefs.auditModel || null,
      syncModels: typeof this.modelPrefs.syncModels === 'boolean' ? this.modelPrefs.syncModels : true,
      intentMode: INTENT_MODES.includes(this.modelPrefs.intentMode) ? this.modelPrefs.intentMode : null,
      grillEngine: GRILL_ENGINES.includes(this.modelPrefs.grillEngine) ? this.modelPrefs.grillEngine : null,
      computeProfile: COMPUTE_PROFILES.includes(this.modelPrefs.computeProfile) ? this.modelPrefs.computeProfile : null,
    };
  }

  /**
   * Persist live model & intent preferences selected from the UI popover.
   * @param {{ planModel?: string, auditModel?: string, syncModels?: boolean, intentMode?: string, grillEngine?: string, computeProfile?: string }} patch
   */
  setModelPreferences(patch) {
    if (!patch || typeof patch !== 'object') return this.getModelPreferences();
    if (typeof patch.syncModels === 'boolean') {
      this.modelPrefs.syncModels = patch.syncModels;
    }
    if (typeof patch.planModel === 'string' && patch.planModel.trim()) {
      this.modelPrefs.planModel = patch.planModel.trim();
    }
    if (typeof patch.auditModel === 'string' && patch.auditModel.trim()) {
      this.modelPrefs.auditModel = patch.auditModel.trim();
    }
    if (INTENT_MODES.includes(patch.intentMode)) {
      this.modelPrefs.intentMode = patch.intentMode;
    }
    if (GRILL_ENGINES.includes(patch.grillEngine)) {
      this.modelPrefs.grillEngine = patch.grillEngine;
    }
    if (COMPUTE_PROFILES.includes(patch.computeProfile)) {
      this.modelPrefs.computeProfile = patch.computeProfile;
    }
    if (this.modelPrefs.syncModels !== false && typeof patch.planModel === 'string' && patch.planModel.trim() && !patch.auditModel) {
      this.modelPrefs.auditModel = this.modelPrefs.planModel;
    }
    writeJsonAtomic(this.prefsFile, this.modelPrefs);
    return this.getModelPreferences();
  }

  /** Mint a short readable grill interview ID like `gr-20261224-a1b2c3`. */
  mintGrillId() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const rand = crypto.randomBytes(3).toString('hex');
    return `gr-${y}${m}${d}-${rand}`;
  }

  saveGrill(grill) {
    const now = new Date().toISOString();
    const record = {
      ...grill,
      createdAt: grill.createdAt || now,
      updatedAt: now,
    };
    this.grills.set(record.grillId, record);
    writeJsonAtomic(path.join(this.grillsDir, `${record.grillId}.json`), record);
    return record;
  }

  getGrill(grillId) {
    if (!grillId) return undefined;
    return this.grills.get(grillId);
  }

  listGrillsForSession(sessionId, limit = 5) {
    if (!sessionId) return [];
    return [...this.grills.values()]
      .filter((g) => g.sessionId === sessionId)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, limit);
  }

  getLatestGrillForSession(sessionId) {
    return this.listGrillsForSession(sessionId, 1)[0];
  }

  /** Generate a short readable run ID like `ap-20261224-a1b2c3`. */
  mintRunId() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const rand = crypto.randomBytes(3).toString('hex');
    return `ap-${y}${m}${d}-${rand}`;
  }

  /** Save or update a run record atomically. */
  saveRun(run) {
    const now = new Date().toISOString();
    const record = {
      ...run,
      createdAt: run.createdAt || now,
      updatedAt: now,
    };
    this.runs.set(record.runId, record);
    if (record.sessionId) {
      this.sessionLatestRun.set(record.sessionId, record.runId);
    }
    writeJsonAtomic(path.join(this.runsDir, `${record.runId}.json`), record);
    return record;
  }

  /** Update a run's live progress note (in-memory + throttled disk persistence). */
  appendProgress(runId, message) {
    const run = this.runs.get(runId);
    if (!run) return;
    const entry = { at: new Date().toISOString(), text: String(message).slice(0, 300) };
    const tail = Array.isArray(run.progressTail) ? [...run.progressTail, entry].slice(-20) : [entry];
    run.lastProgress = entry.text;
    run.progressTail = tail;
    run.updatedAt = entry.at;
    // Keep memory instant; persist on meaningful updates
    try {
      writeJsonAtomic(path.join(this.runsDir, `${run.runId}.json`), run);
    } catch {
      // Ignore transient disk write errors during streaming progress
    }
  }

  /**
   * Mark any stale `awaiting_confirmation` runs for the same session as `superseded`
   * WITHOUT overwriting `this.sessionLatestRun`.
   * @param {string} sessionId
   * @param {string} newRunId
   * @returns {string[]}
   */
  supersedePendingRunsForSession(sessionId, newRunId) {
    if (!sessionId) return [];
    const now = new Date().toISOString();
    const supersededIds = [];
    for (const r of this.runs.values()) {
      if (r.sessionId === sessionId && r.runId !== newRunId && r.phase === 'awaiting_confirmation') {
        const updated = {
          ...r,
          phase: 'superseded',
          supersededBy: newRunId,
          lastProgress: `已被新规划 ${newRunId} 替代`,
          updatedAt: now,
        };
        this.runs.set(updated.runId, updated);
        writeJsonAtomic(path.join(this.runsDir, `${updated.runId}.json`), updated);
        supersededIds.push(updated.runId);
      }
    }
    return supersededIds;
  }

  getRun(runId) {
    if (!runId) return undefined;
    return this.runs.get(runId);
  }

  getLatestRunForSession(sessionId) {
    if (!sessionId) return undefined;
    const id = this.sessionLatestRun.get(sessionId);
    return id ? this.runs.get(id) : undefined;
  }

  getActiveRunForSession(sessionId) {
    const latest = this.getLatestRunForSession(sessionId);
    if (!latest) return undefined;
    return ACTIVE_RUN_PHASES.has(latest.phase) ? latest : undefined;
  }

  listRecentRuns(sessionId, limit = 5) {
    const all = [...this.runs.values()]
      .filter((r) => !sessionId || r.sessionId === sessionId)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return all.slice(0, limit);
  }
}
