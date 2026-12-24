/**
 * dsh-agy-pilot — Browser half v0.5.0.
 *
 * - Compact self-explanatory rounded-rectangle button in `conversation.input.right`:
 *   `AGY 领航 · 关` / `AGY 领航 · 确认` / `AGY 领航 · 全自动⚡` (and live elapsed
 *   timer `AGY 规划中 00:42` while AGY is actively working).
 * - Live transparent progress bar in `conversation.composer.dock` (hidden at 0px
 *   when idle; auto-expands directly above the composer whenever AGY is grilling,
 *   planning, or auditing, with an expandable timestamped step timeline).
 * - Viewport-safe hover popover (never clips off the top on new/welcome pages,
 *   with sticky header, AGY model cards, reasoning effort pills, intent mode &
 *   grill engine switcher, and live 5h/weekly quota bars).
 *
 * All requests go through DSH's authenticated same-origin connection channel.
 */

window.__ModuleLoader__.load({
	id: 'dsh-agy-pilot',
	factory(require) {
		const React = require('react');
		const h = React.createElement;
		const { useCallback, useEffect, useRef, useState } = React;

		const createPortal = (() => {
			try {
				const dom = require('react-dom');
				if (typeof dom?.createPortal === 'function') return dom.createPortal.bind(dom);
				if (typeof dom?.default?.createPortal === 'function') return dom.default.createPortal.bind(dom.default);
			} catch {
				// Fallback to inline render when react-dom is unavailable
			}
			return null;
		})();

		const NS = 'agy-pilot';
		const STATE_PATH = '/api/agy-pilot/state';
		const MODE_PATH = '/api/agy-pilot/mode';
		const USAGE_PATH = '/api/agy-pilot/usage';
		const MODELS_PATH = '/api/agy-pilot/models';

		const CSS = [
			/* Button in conversation.input.right */
			'.dsh-ap_root{display:flex;flex:0 0 auto;align-items:center;min-width:0;position:relative;margin-inline-end:6px}',
			'.dsh-ap_btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:5px;',
			'height:22px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.32));',
			'border-radius:var(--dsw-radius-sm,6px);background:transparent;',
			'color:var(--dsw-alias-label-secondary,#8a94a6);cursor:pointer;white-space:nowrap;',
			'font:inherit;font-size:11px;font-weight:500;line-height:1;letter-spacing:.01em;',
			'transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease}',
			'.dsh-ap_btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12));',
			'border-color:var(--dsw-alias-border-selected,rgba(128,128,128,.5));color:var(--dsw-alias-label-primary,currentColor)}',
			'.dsh-ap_btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4176e6)}',
			'.dsh-ap_btn[data-mode="confirm"]{color:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4176e6);',
			'border-color:rgba(65,118,230,.55);background:rgba(65,118,230,.12)}',
			'.dsh-ap_btn[data-mode="auto"]{color:#d97706;border-color:rgba(217,119,6,.58);background:rgba(217,119,6,.13)}',
			'.dsh-ap_btn[data-busy="true"]{color:#2563eb;border-color:rgba(37,99,235,.65);background:rgba(37,99,235,.14)}',
			'.dsh-ap_dot{width:6px;height:6px;border-radius:999px;flex:0 0 auto;background:currentColor;opacity:.45}',
			'.dsh-ap_btn[data-mode="confirm"] .dsh-ap_dot,.dsh-ap_btn[data-mode="auto"] .dsh-ap_dot,.dsh-ap_btn[data-busy="true"] .dsh-ap_dot{opacity:1}',
			'.dsh-ap_btn[data-busy="true"] .dsh-ap_dot{animation:dsh-ap-pulse 1.1s ease-in-out infinite}',
			'@keyframes dsh-ap-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.25;transform:scale(.72)}}',
			'@media (prefers-reduced-motion:reduce){.dsh-ap_btn[data-busy="true"] .dsh-ap_dot,.dsh-ap_dockDot{animation:none}}',

			/* Live Progress Bar Dock in conversation.composer.dock (eliminates black-box waiting) */
			'.dsh-ap_dock{box-sizing:border-box;width:100%;margin-bottom:6px;padding:7px 10px;border-radius:9px;',
			'border:1px solid rgba(65,118,230,.38);background:var(--dsw-alias-bg-layer-2,rgba(65,118,230,.08));',
			'color:var(--dsw-alias-label-primary,inherit);font-size:12px;line-height:1.35}',
			'.dsh-ap_dockTop{display:flex;align-items:center;gap:8px;min-width:0}',
			'.dsh-ap_dockDot{width:8px;height:8px;border-radius:999px;flex:0 0 auto;background:#3b82f6;',
			'box-shadow:0 0 0 3px rgba(59,130,246,.22);animation:dsh-ap-pulse 1.1s ease-in-out infinite}',
			'.dsh-ap_dockStage{font-weight:600;color:#3b82f6;white-space:nowrap;flex:0 0 auto}',
			'.dsh-ap_dockTimer{font-size:11px;font-variant-numeric:tabular-nums;padding:1px 5px;border-radius:4px;',
			'background:rgba(59,130,246,.14);color:#3b82f6;font-weight:600;white-space:nowrap;flex:0 0 auto}',
			'.dsh-ap_dockModel{font-size:10px;color:var(--dsw-alias-label-secondary,#8a94a6);white-space:nowrap;flex:0 0 auto}',
			'.dsh-ap_dockStep{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
			'font-size:11px;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_dockToggle{flex:0 0 auto;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3));',
			'border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary,#8a94a6);',
			'font:inherit;font-size:10px;padding:2px 6px;cursor:pointer;white-space:nowrap}',
			'.dsh-ap_dockToggle:hover{color:var(--dsw-alias-label-primary,inherit);border-color:rgba(65,118,230,.5)}',
			'.dsh-ap_dockLog{margin-top:6px;padding-top:6px;border-top:1px dashed var(--dsw-alias-border-l1,rgba(128,128,128,.22));',
			'max-height:130px;overflow-y:auto;display:flex;flex-direction:column;gap:3px;font-size:11px}',
			'.dsh-ap_dockRow{display:flex;gap:7px;align-items:baseline}',
			'.dsh-ap_dockAt{font-size:10px;color:var(--dsw-alias-label-secondary,#8a94a6);font-variant-numeric:tabular-nums;flex:0 0 auto}',
			'.dsh-ap_dockMsg{color:var(--dsw-alias-label-primary,inherit);word-break:break-word}',

			/* Hover Popover (viewport-safe, sticky header so top is NEVER clipped) */
			'.dsh-ap_pop{position:fixed;z-index:9999;width:332px;max-width:calc(100vw - 24px);overflow-y:auto;box-sizing:border-box;',
			'padding:0 12px 10px;border-radius:11px;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.28));',
			'background:var(--dsw-alias-bg-layer-1,#1b1f27);color:var(--dsw-alias-label-primary,#eef2f7);',
			'box-shadow:0 12px 32px rgba(0,0,0,.28),0 2px 10px rgba(0,0,0,.16);',
			'font-family:var(--dsw-font-family,system-ui,-apple-system,sans-serif);font-size:12px;line-height:1.35}',
			'.dsh-ap_popHead{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:6px;',
			'margin:0 -12px 8px;padding:9px 12px 7px;',
			'background:var(--dsw-alias-bg-layer-1,#1b1f27);',
			'border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.18))}',
			'.dsh-ap_popTitle{display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px;white-space:nowrap}',
			'.dsh-ap_modeSeg{display:inline-flex;align-items:center;padding:1px;border-radius:7px;',
			'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.16));gap:1px}',
			'.dsh-ap_modeOpt{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);',
			'font:inherit;font-size:10px;padding:2px 6px;border-radius:5px;cursor:pointer;white-space:nowrap}',
			'.dsh-ap_modeOpt:hover{color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_modeOpt[data-active="true"]{background:var(--dsw-alias-bg-layer-1,#272d38);color:var(--dsw-alias-label-primary,#fff);font-weight:600}',
			'.dsh-ap_modeOpt[data-active="true"][data-val="confirm"]{color:#4176e6}',
			'.dsh-ap_modeOpt[data-active="true"][data-val="auto"]{color:#d97706}',
			'.dsh-ap_refreshBtn{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;',
			'padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);',
			'cursor:pointer;font-size:13px;line-height:1;flex:0 0 auto}',
			'.dsh-ap_refreshBtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,currentColor)}',
			'.dsh-ap_refreshBtn:disabled{opacity:.45;cursor:progress}',

			/* Mode legend bar */
			'.dsh-ap_modeHint{font-size:10px;color:var(--dsw-alias-label-secondary,#8a94a6);margin:-3px 0 7px;line-height:1.35}',

			/* Model cards + effort + intent */
			'.dsh-ap_sec{margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}',
			'.dsh-ap_secHead{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px}',
			'.dsh-ap_secTitle{font-size:11px;font-weight:600;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_scopeSeg{display:inline-flex;align-items:center;padding:1px;border-radius:6px;',
			'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14));gap:1px}',
			'.dsh-ap_scopeBtn{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);',
			'font:inherit;font-size:10px;padding:1px 6px;border-radius:5px;cursor:pointer;white-space:nowrap}',
			'.dsh-ap_scopeBtn[data-active="true"]{background:var(--dsw-alias-bg-layer-1,#272d38);color:var(--dsw-alias-label-primary,#fff);font-weight:600}',
			'.dsh-ap_modelGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;margin-bottom:6px}',
			'.dsh-ap_modelCard{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:1px;',
			'padding:4px 7px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.22));',
			'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,inherit);',
			'cursor:pointer;text-align:left;font:inherit;transition:border-color 120ms ease,background-color 120ms ease}',
			'.dsh-ap_modelCard:hover{border-color:rgba(96,146,255,.5);background:rgba(65,118,230,.08)}',
			'.dsh-ap_modelCard[data-active="true"]{border-color:#4176e6;background:rgba(65,118,230,.15)}',
			'.dsh-ap_modelName{font-size:11px;font-weight:600;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}',
			'.dsh-ap_modelMeta{font-size:9px;color:var(--dsw-alias-label-secondary,#8a94a6)}',
			'.dsh-ap_effortRow{display:flex;align-items:center;justify-content:space-between;gap:8px}',
			'.dsh-ap_effortLabel{font-size:11px;color:var(--dsw-alias-label-secondary,#9aa4b2);white-space:nowrap}',
			'.dsh-ap_effortPills{display:inline-flex;align-items:center;gap:3px;flex-wrap:wrap;justify-content:flex-end}',
			'.dsh-ap_effortBtn{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.26));border-radius:5px;',
			'background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);font:inherit;font-size:10px;',
			'font-weight:500;padding:2px 7px;cursor:pointer;line-height:1.2;transition:all 120ms ease}',
			'.dsh-ap_effortBtn:hover{border-color:rgba(96,146,255,.55);color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_effortBtn[data-active="true"]{border-color:#4176e6;background:#4176e6;color:#fff;font-weight:600}',
			'.dsh-ap_intentRow{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:6px;padding-top:6px;',
			'border-top:1px dashed var(--dsw-alias-border-l1,rgba(128,128,128,.18))}',
			'.dsh-ap_engineRow{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:4px}',
			'.dsh-ap_intentBtn{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.26));border-radius:5px;',
			'background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);font:inherit;font-size:10px;',
			'font-weight:500;padding:2px 6px;cursor:pointer;line-height:1.2;transition:all 120ms ease}',
			'.dsh-ap_intentBtn:hover{border-color:rgba(96,146,255,.55);color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_intentBtn[data-active="true"]{border-color:#10b981;background:rgba(16,185,129,.18);color:#10b981;font-weight:600}',
			'.dsh-ap_intentBtn[data-active="true"][data-intent="boost"]{border-color:#a855f7;background:rgba(168,85,247,.18);color:#a855f7}',
			'.dsh-ap_intentBtn[data-active="true"][data-intent="direct"]{border-color:#64748b;background:rgba(100,116,139,.2);color:var(--dsw-alias-label-primary,inherit)}',

			/* Quota bars */
			'.dsh-ap_group{margin-bottom:7px}',
			'.dsh-ap_group:last-of-type{margin-bottom:0}',
			'.dsh-ap_groupName{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#9aa4b2);margin-bottom:3px;',
			'display:flex;align-items:center;justify-content:space-between}',
			'.dsh-ap_group[data-primary="true"] .dsh-ap_groupName{color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_groupTag{font-size:9px;font-weight:500;padding:1px 5px;border-radius:4px;background:rgba(65,118,230,.18);color:#4176e6}',
			'.dsh-ap_bucket{margin-bottom:4px}',
			'.dsh-ap_bucket:last-child{margin-bottom:0}',
			'.dsh-ap_bRow{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:2px}',
			'.dsh-ap_bLabel{font-size:11px;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_bPct{font-size:11px;font-weight:600;font-variant-numeric:tabular-nums}',
			'.dsh-ap_bar{height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.22));overflow:hidden;margin-bottom:2px}',
			'.dsh-ap_barFill{height:100%;border-radius:999px;transition:width 240ms ease}',
			'.dsh-ap_reset{font-size:10px;color:var(--dsw-alias-label-secondary,#8a94a6);font-variant-numeric:tabular-nums}',
			'.dsh-ap_muted{font-size:11px;color:var(--dsw-alias-label-secondary,#8a94a6);padding:4px 0}',
			'.dsh-ap_err{font-size:11px;color:var(--dsw-alias-state-error-primary,#ef4444);padding:4px 0;word-break:break-word}',
			'.dsh-ap_foot{margin-top:7px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.18));',
			'font-size:10px;color:var(--dsw-alias-label-secondary,#8a94a6);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}',
			'.dsh-ap_runNote{margin-top:6px;padding:5px 7px;border-radius:6px;font-size:10px;',
			'background:rgba(65,118,230,.1);color:var(--dsw-alias-label-primary,inherit);word-break:break-word}',
		].join('');

		function installStyles() {
			if (typeof document === 'undefined' || !document.head) return undefined;
			const tag = document.createElement('style');
			tag.dataset.agyPilot = '1';
			tag.textContent = CSS;
			document.head.append(tag);
			return () => tag.remove();
		}

		function barColor(pct) {
			if (pct <= 15) return '#ef4444';
			if (pct <= 40) return '#f59e0b';
			return '#22c55e';
		}

		function formatCstTime(iso, includeDate) {
			if (!iso) return '';
			const ms = Date.parse(iso);
			if (!Number.isFinite(ms)) return '';
			const d = new Date(ms + 8 * 3600 * 1000);
			const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
			const dd = String(d.getUTCDate()).padStart(2, '0');
			const hh = String(d.getUTCHours()).padStart(2, '0');
			const mi = String(d.getUTCMinutes()).padStart(2, '0');
			return includeDate ? `${mm}/${dd} ${hh}:${mi} CST` : `${hh}:${mi} CST`;
		}

		function formatClockCst(iso) {
			if (!iso) return '';
			const ms = Date.parse(iso);
			if (!Number.isFinite(ms)) return '';
			const d = new Date(ms + 8 * 3600 * 1000);
			const hh = String(d.getUTCHours()).padStart(2, '0');
			const mi = String(d.getUTCMinutes()).padStart(2, '0');
			const ss = String(d.getUTCSeconds()).padStart(2, '0');
			return `${hh}:${mi}:${ss}`;
		}

		function formatElapsed(startedAtIso, nowMs) {
			if (!startedAtIso) return '00:00';
			const startMs = Date.parse(startedAtIso);
			if (!Number.isFinite(startMs)) return '00:00';
			const sec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
			const mm = String(Math.floor(sec / 60)).padStart(2, '0');
			const ss = String(sec % 60).padStart(2, '0');
			return `${mm}:${ss}`;
		}

		function formatResetLabel(iso, windowKind) {
			if (!iso) return '重置时间未知';
			const ms = Date.parse(iso);
			if (!Number.isFinite(ms)) return '重置时间未知';
			const diffSec = Math.max(0, Math.floor((ms - Date.now()) / 1000));
			const days = Math.floor(diffSec / 86400);
			const hours = Math.floor((diffSec % 86400) / 3600);
			const mins = Math.floor((diffSec % 3600) / 60);

			let countdown;
			if (diffSec < 60) countdown = '即将重置';
			else if (days > 0) countdown = `${days}天${hours}小时后重置`;
			else if (hours > 0) countdown = `${hours}小时${mins}分钟后重置`;
			else countdown = `${mins}分钟后重置`;

			const cst = formatCstTime(iso, windowKind === 'weekly' || days > 0);
			return cst ? `${countdown}（${cst}）` : countdown;
		}

		function findFamilyAndEffort(families, modelId) {
			for (const fam of families) {
				for (const ef of fam.efforts || []) {
					if (ef.modelId === modelId) return { family: fam, effort: ef };
				}
			}
			return { family: families[0] || null, effort: families[0]?.efforts?.[0] || null };
		}

		function pickEffortInFamily(family, preferredEffort) {
			const list = family?.efforts || [];
			if (list.length === 0) return null;
			const exact = list.find((e) => e.effort === preferredEffort);
			if (exact) return exact;
			return list[list.length - 1];
		}

		function shortModelLabel(families, modelId) {
			if (!modelId) return '-';
			const found = findFamilyAndEffort(families, modelId);
			if (found.effort?.modelId === modelId) {
				return found.effort.effort === 'default'
					? found.family.displayName
					: `${found.family.displayName} (${found.effort.label})`;
			}
			return modelId;
		}

		function stageTitle(kind) {
			if (kind === 'grilling') return 'AGY 拷问中';
			if (kind === 'auditing') return 'AGY 终审中';
			return 'AGY 规划中';
		}

		// ── Shared per-session state store (shared between Button and Progress Dock) ──
		const sessionStore = (() => {
			/** @type {Map<string, { state: object, listeners: Set<Function>, timer: any }>} */
			const entries = new Map();

			const ensure = (sid) => {
				if (!entries.has(sid)) {
					entries.set(sid, {
						state: {
							mode: 'off',
							activeRun: null,
							liveActivity: null,
							config: null,
						},
						listeners: new Set(),
						timer: null,
						inFlight: false,
					});
				}
				return entries.get(sid);
			};

			const emit = (sid) => {
				const entry = entries.get(sid);
				if (!entry) return;
				for (const fn of entry.listeners) {
					try { fn(); } catch {}
				}
			};

			const pollOnce = async (sid) => {
				if (!sid) return;
				const entry = ensure(sid);
				if (entry.inFlight) return;
				entry.inFlight = true;
				try {
					const res = await fetch(`${STATE_PATH}?sessionId=${encodeURIComponent(sid)}`, {
						method: 'GET',
						credentials: 'same-origin',
						cache: 'no-store',
					});
					if (!res.ok) return;
					const data = await res.json();
					if (data?.ok !== true) return;
					entry.state = {
						mode: data.mode === 'confirm' || data.mode === 'auto' ? data.mode : 'off',
						activeRun: data.activeRun ?? null,
						liveActivity: data.liveActivity ?? null,
						config: data.config ?? entry.state.config,
					};
					emit(sid);
				} catch {
					// Ignore transient network errors
				} finally {
					entry.inFlight = false;
					scheduleNext(sid);
				}
			};

			const scheduleNext = (sid) => {
				const entry = entries.get(sid);
				if (!entry || entry.listeners.size === 0) return;
				if (entry.timer) clearTimeout(entry.timer);
				const busy = Boolean(
					entry.state.liveActivity ||
					(entry.state.activeRun && (entry.state.activeRun.phase === 'planning' || entry.state.activeRun.phase === 'auditing')),
				);
				const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
				const delayMs = hidden ? 10000 : busy ? 1500 : 3000;
				entry.timer = setTimeout(() => {
					entry.timer = null;
					pollOnce(sid);
				}, delayMs);
			};

			return {
				get(sid) {
					if (!sid) return { mode: 'off', activeRun: null, liveActivity: null, config: null };
					return ensure(sid).state;
				},
				patch(sid, partial) {
					if (!sid) return;
					const entry = ensure(sid);
					entry.state = { ...entry.state, ...partial };
					emit(sid);
				},
				refresh(sid) {
					if (sid) pollOnce(sid);
				},
				subscribe(sid, fn) {
					if (!sid) return () => {};
					const entry = ensure(sid);
					const wasEmpty = entry.listeners.size === 0;
					entry.listeners.add(fn);
					if (wasEmpty) {
						pollOnce(sid);
					}
					return () => {
						entry.listeners.delete(fn);
						if (entry.listeners.size === 0 && entry.timer) {
							clearTimeout(entry.timer);
							entry.timer = null;
						}
					};
				},
			};
		})();

		/** Derive unified live activity (from in-flight liveActivity or activeRun planning/auditing fallback). */
		function resolveLiveActivity(snapshot) {
			if (snapshot.liveActivity) return snapshot.liveActivity;
			const run = snapshot.activeRun;
			if (run && (run.phase === 'planning' || run.phase === 'auditing')) {
				return {
					kind: run.phase,
					id: run.runId,
					model: snapshot.config?.planModel || 'gemini-4-neon-xhigh',
					startedAt: run.startedAt || run.updatedAt,
					updatedAt: run.updatedAt,
					lastProgress: run.lastProgress || '正在运行中...',
					events: Array.isArray(run.progressTail) ? run.progressTail : [],
				};
			}
			return null;
		}

		// ── Slot 1: Live Progress Dock directly above the composer ──────────────────
		function AgyProgressDock(props) {
			const { sessionId } = props;
			const [, bump] = useState(0);
			const [expanded, setExpanded] = useState(false);
			const [nowMs, setNowMs] = useState(() => Date.now());

			useEffect(() => sessionStore.subscribe(sessionId, () => bump((v) => v + 1)), [sessionId]);

			const snap = sessionStore.get(sessionId);
			const live = resolveLiveActivity(snap);

			useEffect(() => {
				if (!live) return undefined;
				setNowMs(Date.now());
				const t = setInterval(() => setNowMs(Date.now()), 1000);
				return () => clearInterval(t);
			}, [Boolean(live), live?.startedAt]);

			if (!live) return null;

			const elapsed = formatElapsed(live.startedAt, nowMs);
			const events = Array.isArray(live.events) ? live.events : [];

			return h(
				'div',
				{ className: 'dsh-ap_dock', role: 'status', 'aria-live': 'polite' },
				h(
					'div',
					{ className: 'dsh-ap_dockTop' },
					h('span', { className: 'dsh-ap_dockDot', 'aria-hidden': 'true' }),
					h('span', { className: 'dsh-ap_dockStage' }, stageTitle(live.kind)),
					h('span', { className: 'dsh-ap_dockTimer' }, elapsed),
					live.model && h('span', { className: 'dsh-ap_dockModel' }, live.model),
					h('span', { className: 'dsh-ap_dockStep', title: live.lastProgress }, live.lastProgress || '正在深度思考...'),
					h(
						'button',
						{
							type: 'button',
							className: 'dsh-ap_dockToggle',
							onClick: () => setExpanded((v) => !v),
						},
						expanded ? `收起 ▴` : `过程 (${events.length}) ▾`,
					),
				),
				expanded &&
					events.length > 0 &&
					h(
						'div',
						{ className: 'dsh-ap_dockLog' },
						events.map((ev, idx) =>
							h(
								'div',
								{ key: `${ev.at}-${idx}`, className: 'dsh-ap_dockRow' },
								h('span', { className: 'dsh-ap_dockAt' }, formatClockCst(ev.at)),
								h('span', { className: 'dsh-ap_dockMsg' }, ev.text),
							),
						),
					),
			);
		}

		// ── Hover Popover (viewport-safe positioning, sticky header) ───────────────
		function PilotPopover(props) {
			const {
				anchorRect,
				mode,
				activeRun,
				liveActivity,
				usage,
				usageLoading,
				modelsData,
				modelsLoading,
				planModel,
				auditModel,
				syncModels,
				intentMode,
				grillEngine,
				savingModel,
				onSelectMode,
				onSelectModel,
				onRefreshAll,
				onMouseEnter,
				onMouseLeave,
			} = props;

			const [editScope, setEditScope] = useState(syncModels ? 'both' : 'plan');
			useEffect(() => {
				if (syncModels && editScope !== 'both') setEditScope('both');
			}, [syncModels, editScope]);

			const popWidth = 332;
			const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
			const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
			const left = anchorRect
				? Math.max(12, Math.min(vw - popWidth - 12, anchorRect.left + anchorRect.width / 2 - popWidth / 2))
				: 12;

			// Viewport-safe vertical placement: never clip above top=12px or below bottom=12px
			let posStyle;
			if (anchorRect) {
				const spaceAbove = Math.floor(anchorRect.top - 16);
				const spaceBelow = Math.floor(vh - anchorRect.bottom - 16);
				if (spaceAbove >= 360 || spaceAbove >= spaceBelow) {
					posStyle = {
						left: `${Math.round(left)}px`,
						bottom: `${Math.max(12, Math.round(vh - anchorRect.top + 8))}px`,
						maxHeight: `${Math.max(200, Math.min(spaceAbove, vh - 24))}px`,
					};
				} else {
					posStyle = {
						left: `${Math.round(left)}px`,
						top: `${Math.max(12, Math.round(anchorRect.bottom + 8))}px`,
						maxHeight: `${Math.max(200, Math.min(spaceBelow, vh - 24))}px`,
					};
				}
			} else {
				posStyle = { left: '12px', bottom: '56px', maxHeight: `${Math.max(200, vh - 72)}px` };
			}

			const families = Array.isArray(modelsData?.families) ? modelsData.families : [];
			const activeModelId = editScope === 'audit' ? auditModel : planModel;
			const { family: currentFamily, effort: currentEffort } = findFamilyAndEffort(families, activeModelId);

			const handleCardClick = (fam) => {
				const targetEffort = pickEffortInFamily(fam, currentEffort?.effort || 'xhigh');
				if (!targetEffort) return;
				if (editScope === 'both') {
					onSelectModel({ planModel: targetEffort.modelId, auditModel: targetEffort.modelId, syncModels: true });
				} else if (editScope === 'plan') {
					onSelectModel({ planModel: targetEffort.modelId, syncModels: false });
				} else {
					onSelectModel({ auditModel: targetEffort.modelId, syncModels: false });
				}
			};

			const handleEffortClick = (ef) => {
				if (editScope === 'both') {
					onSelectModel({ planModel: ef.modelId, auditModel: ef.modelId, syncModels: true });
				} else if (editScope === 'plan') {
					onSelectModel({ planModel: ef.modelId, syncModels: false });
				} else {
					onSelectModel({ auditModel: ef.modelId, syncModels: false });
				}
			};

			const handleScopeSwitch = (nextScope) => {
				setEditScope(nextScope);
				if (nextScope === 'both' && planModel) {
					onSelectModel({ planModel, auditModel: planModel, syncModels: true });
				} else if (nextScope !== 'both' && syncModels) {
					onSelectModel({ syncModels: false });
				}
			};

			const usedGroups = new Set();
			for (const mid of [planModel, auditModel]) {
				if (/^claude|gpt|openai/i.test(mid || '')) usedGroups.add('claude');
				else if (mid) usedGroups.add('gemini');
			}

			const groups = Array.isArray(usage?.groups) ? usage.groups : [];
			const loadingAny = usageLoading || modelsLoading;
			const modeExplain =
				mode === 'off'
					? '当前关闭：普通聊天不调用 AGY（遇到大活主控会按需提醒）'
					: mode === 'confirm'
						? '确认模式：AGY 拆完任务暂停等你点同意，再派 DSH 小队并发执行'
						: '全自动⚡：AGY 拆完跳过暂停，直接派 DSH 小队干完并送 AGY 终审';

			const card = h(
				'div',
				{
					className: 'dsh-ap_pop',
					role: 'dialog',
					'aria-label': 'AGY 领航模型与额度设置',
					style: posStyle,
					onMouseEnter,
					onMouseLeave,
				},
				h(
					'div',
					{ className: 'dsh-ap_popHead' },
					h('div', { className: 'dsh-ap_popTitle' }, h('span', null, 'AGY 领航')),
					h(
						'div',
						{ className: 'dsh-ap_modeSeg', role: 'group', 'aria-label': '领航模式' },
						[
							{ val: 'off', label: '关', tip: '关闭领航：普通聊天不调用 AGY' },
							{ val: 'confirm', label: '确认', tip: '确认模式：规划拆解后暂停等你确认再派小队' },
							{ val: 'auto', label: '全自动⚡', tip: '全自动模式：拆解后直接派小队干到底并终审' },
						].map((opt) =>
							h(
								'button',
								{
									key: opt.val,
									type: 'button',
									className: 'dsh-ap_modeOpt',
									title: opt.tip,
									'data-val': opt.val,
									'data-active': mode === opt.val ? 'true' : 'false',
									onClick: (e) => {
										e.preventDefault();
										e.stopPropagation();
										onSelectMode(opt.val);
									},
								},
								opt.label,
							),
						),
					),
					h(
						'button',
						{
							type: 'button',
							className: 'dsh-ap_refreshBtn',
							disabled: loadingAny,
							title: '立即刷新模型与额度',
							'aria-label': '立即刷新模型与额度',
							onClick: (e) => {
								e.preventDefault();
								e.stopPropagation();
								onRefreshAll();
							},
						},
						loadingAny ? '…' : '↻',
					),
				),
				h('div', { className: 'dsh-ap_modeHint' }, modeExplain),

				// 2. AGY Model Cards + Reasoning Effort + Intent Preprocessing
				h(
					'div',
					{ className: 'dsh-ap_sec' },
					h(
						'div',
						{ className: 'dsh-ap_secHead' },
						h('span', { className: 'dsh-ap_secTitle' }, savingModel ? '模型选择（保存中...）' : '模型与思考强度'),
						h(
							'div',
							{ className: 'dsh-ap_scopeSeg' },
							[
								{ id: 'both', label: '同模', tip: '规划与终审共用同一个模型' },
								{ id: 'plan', label: '规划', tip: '单独指定开头规划模型' },
								{ id: 'audit', label: '审计', tip: '单独指定结尾终审模型' },
							].map((sc) =>
								h(
									'button',
									{
										key: sc.id,
										type: 'button',
										className: 'dsh-ap_scopeBtn',
										title: sc.tip,
										'data-active': editScope === sc.id ? 'true' : 'false',
										onClick: (e) => {
											e.preventDefault();
											e.stopPropagation();
											handleScopeSwitch(sc.id);
										},
									},
									sc.label,
								),
							),
						),
					),
					modelsLoading && families.length === 0
						? h('div', { className: 'dsh-ap_muted' }, '正在读取 AGY 可用模型...')
						: families.length === 0
							? h('div', { className: 'dsh-ap_err' }, `模型列表读取失败：${modelsData?.error || '请确认本机 agy 已登录'}`)
							: h(
									React.Fragment,
									null,
									h(
										'div',
										{ className: 'dsh-ap_modelGrid' },
										families.map((fam) => {
											const isActive = currentFamily?.familyId === fam.familyId;
											const tierSummary =
												fam.efforts.length > 1
													? fam.efforts.map((e) => e.label).join('/')
													: '默认档';
											return h(
												'button',
												{
													key: fam.familyId,
													type: 'button',
													className: 'dsh-ap_modelCard',
													'data-family': fam.familyId,
													'data-active': isActive ? 'true' : 'false',
													onClick: (e) => {
														e.preventDefault();
														e.stopPropagation();
														handleCardClick(fam);
													},
												},
												h('span', { className: 'dsh-ap_modelName' }, fam.displayName),
												h('span', { className: 'dsh-ap_modelMeta' }, tierSummary),
											);
										}),
									),
									currentFamily &&
										currentFamily.efforts.length > 1 &&
										h(
											'div',
											{ className: 'dsh-ap_effortRow' },
											h('span', { className: 'dsh-ap_effortLabel' }, '思考强度'),
											h(
												'div',
												{ className: 'dsh-ap_effortPills', role: 'group', 'aria-label': '思考强度' },
												currentFamily.efforts.map((ef) => {
													const active = ef.modelId === activeModelId;
													return h(
														'button',
														{
															key: ef.modelId,
															type: 'button',
															className: 'dsh-ap_effortBtn',
															'data-effort': ef.effort,
															'data-model': ef.modelId,
															'data-active': active ? 'true' : 'false',
															onClick: (e) => {
																e.preventDefault();
																e.stopPropagation();
																handleEffortClick(ef);
															},
														},
														ef.label,
													);
												}),
											),
										),
								),
					h(
						'div',
						{ className: 'dsh-ap_intentRow' },
						h('span', { className: 'dsh-ap_effortLabel' }, '意图预处理'),
						h(
							'div',
							{ className: 'dsh-ap_effortPills', role: 'group', 'aria-label': '意图预处理' },
							[
								{ id: 'grill', label: '拷问 Grill' },
								{ id: 'boost', label: '深思 Boost' },
								{ id: 'direct', label: '直出' },
							].map((it) =>
								h(
									'button',
									{
										key: it.id,
										type: 'button',
										className: 'dsh-ap_intentBtn',
										'data-intent': it.id,
										'data-active': intentMode === it.id ? 'true' : 'false',
										onClick: (e) => {
											e.preventDefault();
											e.stopPropagation();
											onSelectModel({ intentMode: it.id });
										},
									},
									it.label,
								),
							),
						),
					),
					intentMode === 'grill' &&
						h(
							'div',
							{ className: 'dsh-ap_engineRow' },
							h('span', { className: 'dsh-ap_effortLabel' }, '拷问引擎'),
							h(
								'div',
								{ className: 'dsh-ap_effortPills', role: 'group', 'aria-label': '拷问引擎' },
								[
									{ id: 'agy', label: 'AGY（同规划模）' },
									{ id: 'dsh', label: 'DSH（省额度）' },
								].map((en) =>
									h(
										'button',
										{
											key: en.id,
											type: 'button',
											className: 'dsh-ap_intentBtn',
											'data-engine': en.id,
											'data-active': grillEngine === en.id ? 'true' : 'false',
											onClick: (e) => {
												e.preventDefault();
												e.stopPropagation();
												onSelectModel({ grillEngine: en.id });
											},
										},
										en.label,
									),
								),
							),
						),
				),

				// 3. Quota section
				usageLoading && groups.length === 0
					? h('div', { className: 'dsh-ap_muted' }, '正在读取 AGY 5小时 / 周额度...')
					: usage?.ok === false && groups.length === 0
						? h('div', { className: 'dsh-ap_err' }, `额度读取失败：${usage.error || '请确认本机 agy CLI 已登录'}`)
						: groups.map((group) => {
								const isGemini = /gemini/i.test(group.name || '');
								const groupKey = isGemini ? 'gemini' : 'claude';
								const isPrimary = usedGroups.has(groupKey);
								return h(
									'div',
									{ key: group.name, className: 'dsh-ap_group', 'data-primary': isPrimary ? 'true' : 'false' },
									h(
										'div',
										{ className: 'dsh-ap_groupName' },
										h('span', null, isGemini ? 'Gemini 模型组' : 'Claude & GPT 模型组'),
										isPrimary && h('span', { className: 'dsh-ap_groupTag' }, '当前使用'),
									),
									(group.buckets || []).map((b) => {
										const pct = Number.isFinite(b.remainingPercent) ? b.remainingPercent : 0;
										const color = barColor(pct);
										const label = b.window === '5h' ? '5 小时额度' : '周额度';
										return h(
											'div',
											{ key: b.id || b.window, className: 'dsh-ap_bucket' },
											h(
												'div',
												{ className: 'dsh-ap_bRow' },
												h('span', { className: 'dsh-ap_bLabel' }, label),
												h('span', { className: 'dsh-ap_bPct', style: { color } }, `${pct}%`),
											),
											h(
												'div',
												{ className: 'dsh-ap_bar' },
												h('div', { className: 'dsh-ap_barFill', style: { width: `${pct}%`, background: color } }),
											),
											h('div', { className: 'dsh-ap_reset' }, formatResetLabel(b.resetTime, b.window)),
										);
									}),
								);
							}),

				(liveActivity || activeRun) &&
					h(
						'div',
						{ className: 'dsh-ap_runNote' },
						liveActivity
							? `${stageTitle(liveActivity.kind)}：${liveActivity.lastProgress || '正在思考...'}`
							: `当前任务：${activeRun.runId} [${activeRun.phase}]${activeRun.lastProgress ? ` · ${activeRun.lastProgress}` : ''}`,
					),

				h(
					'div',
					{ className: 'dsh-ap_foot' },
					h(
						'span',
						null,
						`${intentMode === 'grill' ? `拷问(${grillEngine === 'dsh' ? 'DSH' : 'AGY'})` : intentMode === 'boost' ? '深思' : '直出'} · ` +
							(planModel === auditModel
								? shortModelLabel(families, planModel)
								: `规:${shortModelLabel(families, planModel)} / 审:${shortModelLabel(families, auditModel)}`),
					),
					h('span', null, usage?.fetchedAt ? `更新 ${formatClockCst(usage.fetchedAt)} CST` : ''),
				),
			);

			if (createPortal && typeof document !== 'undefined' && document.body) {
				return createPortal(card, document.body);
			}
			return card;
		}

		// ── Slot 2: Self-Explanatory Composer Toggle Button ────────────────────────
		function AgyPilotControl(props) {
			const { sessionId } = props;
			const [, bump] = useState(0);
			const [saving, setSaving] = useState(false);
			const [hoverOpen, setHoverOpen] = useState(false);
			const [anchorRect, setAnchorRect] = useState(null);
			const [nowMs, setNowMs] = useState(() => Date.now());

			const [usage, setUsage] = useState(null);
			const [usageLoading, setUsageLoading] = useState(false);

			const [modelsData, setModelsData] = useState(null);
			const [modelsLoading, setModelsLoading] = useState(false);
			const [planModel, setPlanModel] = useState('gemini-4-neon-xhigh');
			const [auditModel, setAuditModel] = useState('gemini-4-neon-xhigh');
			const [syncModels, setSyncModels] = useState(true);
			const [intentMode, setIntentMode] = useState('grill');
			const [grillEngine, setGrillEngine] = useState('agy');
			const [savingModel, setSavingModel] = useState(false);

			const mountedRef = useRef(true);
			const btnRef = useRef(null);
			const openTimerRef = useRef(null);
			const closeTimerRef = useRef(null);

			const clearHoverTimers = useCallback(() => {
				if (openTimerRef.current) {
					clearTimeout(openTimerRef.current);
					openTimerRef.current = null;
				}
				if (closeTimerRef.current) {
					clearTimeout(closeTimerRef.current);
					closeTimerRef.current = null;
				}
			}, []);

			useEffect(() => sessionStore.subscribe(sessionId, () => bump((v) => v + 1)), [sessionId]);

			const snap = sessionStore.get(sessionId);
			const mode = snap.mode;
			const activeRun = snap.activeRun;
			const live = resolveLiveActivity(snap);

			useEffect(() => {
				if (snap.config?.planModel) setPlanModel(snap.config.planModel);
				if (snap.config?.auditModel) setAuditModel(snap.config.auditModel);
				if (typeof snap.config?.syncModels === 'boolean') setSyncModels(snap.config.syncModels);
				if (snap.config?.intentMode) setIntentMode(snap.config.intentMode);
				if (snap.config?.grillEngine) setGrillEngine(snap.config.grillEngine);
			}, [snap.config]);

			useEffect(() => {
				if (!live) return undefined;
				setNowMs(Date.now());
				const t = setInterval(() => setNowMs(Date.now()), 1000);
				return () => clearInterval(t);
			}, [Boolean(live), live?.startedAt]);

			const fetchUsage = useCallback(async (force = false) => {
				setUsageLoading(true);
				try {
					const url = force ? `${USAGE_PATH}?force=1` : USAGE_PATH;
					const res = await fetch(url, {
						method: 'GET',
						credentials: 'same-origin',
						cache: 'no-store',
					});
					if (!res.ok) return;
					const data = await res.json();
					if (mountedRef.current && data && typeof data === 'object') {
						setUsage(data);
					}
				} catch {
					// Keep previous cached usage
				} finally {
					if (mountedRef.current) setUsageLoading(false);
				}
			}, []);

			const fetchModels = useCallback(async (force = false) => {
				setModelsLoading(true);
				try {
					const url = force ? `${MODELS_PATH}?force=1` : MODELS_PATH;
					const res = await fetch(url, {
						method: 'GET',
						credentials: 'same-origin',
						cache: 'no-store',
					});
					if (!res.ok) return;
					const data = await res.json();
					if (!mountedRef.current || !data || typeof data !== 'object') return;
					setModelsData(data);
					if (data.planModel) setPlanModel(data.planModel);
					if (data.auditModel) setAuditModel(data.auditModel);
					if (typeof data.syncModels === 'boolean') setSyncModels(data.syncModels);
					if (data.intentMode) setIntentMode(data.intentMode);
					if (data.grillEngine) setGrillEngine(data.grillEngine);
				} catch {
					// Keep previous cached models
				} finally {
					if (mountedRef.current) setModelsLoading(false);
				}
			}, []);

			useEffect(() => {
				mountedRef.current = true;
				fetchUsage(false);
				fetchModels(false);
				return () => {
					mountedRef.current = false;
					clearHoverTimers();
				};
			}, [fetchUsage, fetchModels, clearHoverTimers]);

			const updateMode = useCallback(async (nextMode) => {
				if (!sessionId || saving) return;
				setSaving(true);
				const prev = mode;
				sessionStore.patch(sessionId, { mode: nextMode });
				try {
					const res = await fetch(MODE_PATH, {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ sessionId, mode: nextMode }),
					});
					if (!res.ok) {
						if (mountedRef.current) sessionStore.patch(sessionId, { mode: prev });
						return;
					}
					const data = await res.json();
					if (mountedRef.current && data?.ok === true && data.mode) {
						sessionStore.patch(sessionId, { mode: data.mode });
					}
				} catch {
					if (mountedRef.current) sessionStore.patch(sessionId, { mode: prev });
				} finally {
					if (mountedRef.current) setSaving(false);
				}
			}, [sessionId, mode, saving]);

			const updateModels = useCallback(async (patch) => {
				if (savingModel) return;
				setSavingModel(true);
				const prevPlan = planModel;
				const prevAudit = auditModel;
				const prevSync = syncModels;
				const prevIntent = intentMode;
				const prevEngine = grillEngine;
				if (patch.planModel) setPlanModel(patch.planModel);
				if (patch.auditModel) setAuditModel(patch.auditModel);
				if (typeof patch.syncModels === 'boolean') setSyncModels(patch.syncModels);
				if (patch.intentMode) setIntentMode(patch.intentMode);
				if (patch.grillEngine) setGrillEngine(patch.grillEngine);
				try {
					const res = await fetch(MODELS_PATH, {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(patch),
					});
					if (!res.ok) {
						if (mountedRef.current) {
							setPlanModel(prevPlan);
							setAuditModel(prevAudit);
							setSyncModels(prevSync);
							setIntentMode(prevIntent);
							setGrillEngine(prevEngine);
						}
						return;
					}
					const data = await res.json();
					if (mountedRef.current && data?.ok === true) {
						if (data.planModel) setPlanModel(data.planModel);
						if (data.auditModel) setAuditModel(data.auditModel);
						if (typeof data.syncModels === 'boolean') setSyncModels(data.syncModels);
						if (data.intentMode) setIntentMode(data.intentMode);
						if (data.grillEngine) setGrillEngine(data.grillEngine);
					}
				} catch {
					if (mountedRef.current) {
						setPlanModel(prevPlan);
						setAuditModel(prevAudit);
						setSyncModels(prevSync);
						setIntentMode(prevIntent);
						setGrillEngine(prevEngine);
					}
				} finally {
					if (mountedRef.current) setSavingModel(false);
				}
			}, [savingModel, planModel, auditModel, syncModels, intentMode, grillEngine]);

			const onPrimaryClick = useCallback((event) => {
				event.preventDefault();
				event.stopPropagation();
				const next = mode === 'off' ? 'confirm' : mode === 'confirm' ? 'auto' : 'off';
				updateMode(next);
			}, [mode, updateMode]);

			const onContextMenu = useCallback((event) => {
				event.preventDefault();
				event.stopPropagation();
				const next = mode === 'auto' ? 'confirm' : 'auto';
				updateMode(next);
			}, [mode, updateMode]);

			const scheduleOpen = useCallback(() => {
				clearHoverTimers();
				openTimerRef.current = setTimeout(() => {
					if (!mountedRef.current) return;
					if (btnRef.current && typeof btnRef.current.getBoundingClientRect === 'function') {
						setAnchorRect(btnRef.current.getBoundingClientRect());
					}
					setHoverOpen(true);
					fetchUsage(false);
					fetchModels(false);
				}, 110);
			}, [clearHoverTimers, fetchUsage, fetchModels]);

			const scheduleClose = useCallback(() => {
				clearHoverTimers();
				closeTimerRef.current = setTimeout(() => {
					if (mountedRef.current) setHoverOpen(false);
				}, 200);
			}, [clearHoverTimers]);

			const keepOpen = useCallback(() => {
				clearHoverTimers();
			}, [clearHoverTimers]);

			const refreshAll = useCallback(() => {
				fetchUsage(true);
				fetchModels(true);
				sessionStore.refresh(sessionId);
			}, [fetchUsage, fetchModels, sessionId]);

			const busy = Boolean(live);
			const btnLabel = busy
				? `${stageTitle(live.kind)} ${formatElapsed(live.startedAt, nowMs)}`
				: mode === 'confirm'
					? 'AGY 领航 · 确认'
					: mode === 'auto'
						? 'AGY 领航 · 全自动⚡'
						: 'AGY 领航 · 关';

			return h(
				'div',
				{
					className: 'dsh-ap_root',
					onMouseEnter: scheduleOpen,
					onMouseLeave: scheduleClose,
				},
				h(
					'button',
					{
						ref: btnRef,
						type: 'button',
						className: 'dsh-ap_btn',
						'data-mode': mode,
						'data-busy': busy ? 'true' : 'false',
						disabled: saving || !sessionId,
						'aria-label': btnLabel,
						'aria-pressed': mode !== 'off',
						onClick: onPrimaryClick,
						onContextMenu,
					},
					h('span', { className: 'dsh-ap_dot', 'aria-hidden': 'true' }),
					h('span', null, btnLabel),
				),
				hoverOpen &&
					h(PilotPopover, {
						anchorRect,
						mode,
						activeRun,
						liveActivity: live,
						usage,
						usageLoading,
						modelsData,
						modelsLoading,
						planModel,
						auditModel,
						syncModels,
						intentMode,
						grillEngine,
						savingModel,
						onSelectMode: updateMode,
						onSelectModel: updateModels,
						onRefreshAll: refreshAll,
						onMouseEnter: keepOpen,
						onMouseLeave: scheduleClose,
					}),
			);
		}

		return {
			name: 'dsh-agy-pilot',
			inject: ['slots', 'locale'],
			apply(ctx) {
				ctx.effect(installStyles, 'dsh-agy-pilot: styles');
				ctx.effect(
					() =>
						ctx.locale.register(NS, {
							zh: { 'btn.label': 'AGY 领航' },
							en: { 'btn.label': 'AGY Pilot' },
						}),
					'dsh-agy-pilot: locale',
				);
				ctx.slots.inject('conversation.input.right', () =>
					ctx.slots.register(
						{ name: 'conversation.input.right', id: 'agy-pilot', order: 45, locale: NS },
						AgyPilotControl,
					),
				);
				ctx.slots.inject('conversation.composer.dock', () =>
					ctx.slots.register(
						{ name: 'conversation.composer.dock', id: 'agy-pilot-dock', order: 10, locale: NS },
						AgyProgressDock,
					),
				);
			},
		};
	},
});
