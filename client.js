/**
 * dsh-agy-pilot — Browser half v0.9.3.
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
		const OVERVIEW_PATH = '/api/agy-pilot/overview';
		const SYNC_FLEET_PATH = '/api/agy-pilot/sync-fleet';
		const STEER_PATH = '/api/agy-pilot/steer';
		let agyLogoSeq = 0;
		const AGY_ARCH_PATH = 'M85.973 89.344c5.25 3.937 13.125 1.312 5.907-5.906-21.657-21-17.063-78.75-43.97-78.75-26.905 0-22.312 57.75-43.968 78.75-7.875 7.874.656 9.843 5.906 5.906C30.192 75.563 28.88 51.28 47.911 51.28c19.031 0 17.719 24.282 38.062 38.063Z';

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
			'.dsh-ap_agyIcon{display:inline-block;flex:none;vertical-align:middle;transition:opacity 140ms ease}',
			'.dsh-ap_btn[data-mode="off"][data-busy="false"] .dsh-ap_agyIcon{opacity:.82}',
			'.dsh-ap_btn:hover .dsh-ap_agyIcon,.dsh-ap_btn[data-mode="confirm"] .dsh-ap_agyIcon,.dsh-ap_btn[data-mode="auto"] .dsh-ap_agyIcon,.dsh-ap_btn[data-busy="true"] .dsh-ap_agyIcon{opacity:1}',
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

			/* ── Pilot Command Top-Down War-Room SVG Topology Tab (conversation.view) ── */
			'.dsh-ap_cmdWrap{box-sizing:border-box;width:100%;height:100%;overflow-y:auto;padding:12px 18px 280px;',
			'background:var(--dsw-alias-bg-layer-0,transparent);color:var(--dsw-alias-label-primary,inherit);',
			'font-family:var(--dsw-font-family,system-ui,-apple-system,sans-serif);font-size:12px;line-height:1.4}',
			'.dsh-ap_cmdInner{max-width:1180px;margin:0 auto;display:flex;flex-direction:column;gap:10px}',
			'.dsh-ap_cmdTop{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;',
			'padding:7px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.2));',
			'background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.04))}',
			'.dsh-ap_cmdTitleGroup{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}',
			'.dsh-ap_cmdTitle{font-size:13px;font-weight:700;letter-spacing:-.01em;display:inline-flex;align-items:center;gap:5px;white-space:nowrap}',
			'.dsh-ap_cmdActions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
			'.dsh-ap_badge{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.24));background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.07));color:var(--dsw-alias-label-secondary,#64748b);font-variant-numeric:tabular-nums}',
			'.dsh-ap_badge[data-tone="blue"]{border-color:rgba(59,130,246,.42);background:rgba(59,130,246,.1);color:#2563eb}',
			'.dsh-ap_badge[data-tone="green"]{border-color:rgba(16,185,129,.42);background:rgba(16,185,129,.11);color:#059669}',
			'.dsh-ap_badge[data-tone="amber"]{border-color:rgba(245,158,11,.45);background:rgba(245,158,11,.12);color:#d97706}',
			'.dsh-ap_badge[data-tone="red"]{border-color:rgba(239,68,68,.45);background:rgba(239,68,68,.11);color:#dc2626}',
			'.dsh-ap_badge[data-tone="purple"]{border-color:rgba(139,92,246,.45);background:rgba(139,92,246,.11);color:#7c3aed}',
			'.dsh-ap_syncBtn{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:7px;border:1px solid rgba(59,130,246,.55);',
			'background:rgba(59,130,246,.12);color:#2563eb;font:inherit;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;transition:all 140ms ease}',
			'.dsh-ap_syncBtn:hover:not(:disabled){background:#2563eb;color:#fff;border-color:#2563eb}',
			'.dsh-ap_syncBtn:disabled{opacity:.55;cursor:wait}',
			'.dsh-ap_ghostBtn{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:6px;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.26));background:transparent;color:var(--dsw-alias-label-secondary,#64748b);',
			'font:inherit;font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap}',
			'.dsh-ap_ghostBtn:hover:not(:disabled){color:var(--dsw-alias-label-primary,inherit);border-color:rgba(59,130,246,.5);background:rgba(59,130,246,.06)}',
			'.dsh-ap_runSelect{padding:2px 7px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.26));',
			'background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:11px}',

			/* War-Room Interactive Zoom/Pan Graph Stage */
			'.dsh-ap_graphCard{position:relative;border-radius:14px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.22));',
			'background-color:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.025));',
			'background-image:radial-gradient(rgba(100,116,139,.17) 1px,transparent 1px);background-size:20px 20px;',
			'overflow:hidden;padding:0;touch-action:none}',
			'.dsh-ap_graphCard[data-fullscreen="true"]{width:calc(100vw - 28px);height:calc(100vh - 28px);border-radius:16px;',
			'background-color:var(--dsw-alias-bg-layer-0,#ffffff);box-shadow:0 24px 80px rgba(15,23,42,.38)}',
			'.dsh-ap_fsBackdrop{position:fixed;inset:0;z-index:2147483640;background:rgba(15,23,42,.44);backdrop-filter:blur(4px);',
			'display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box}',
			'.dsh-ap_viewport{position:absolute;inset:0;overflow:hidden;cursor:grab;user-select:none}',
			'.dsh-ap_viewport[data-dragging="true"]{cursor:grabbing}',
			'.dsh-ap_canvas{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}',
			'.dsh-ap_hud{position:absolute;top:10px;right:12px;z-index:16;display:inline-flex;align-items:center;gap:2px;padding:3px 4px;',
			'border-radius:9px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.24));',
			'background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.92));backdrop-filter:blur(8px);box-shadow:0 3px 12px rgba(15,23,42,.09)}',
			'.dsh-ap_hudBtn{display:inline-flex;align-items:center;justify-content:center;gap:3px;height:24px;min-width:24px;padding:0 7px;',
			'border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,inherit);',
			'font:inherit;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;font-variant-numeric:tabular-nums}',
			'.dsh-ap_hudBtn:hover{background:rgba(59,130,246,.12);color:#2563eb}',
			'.dsh-ap_hudBtn[data-active="true"]{background:rgba(59,130,246,.16);color:#2563eb}',
			'.dsh-ap_hudSep{width:1px;height:14px;background:var(--dsw-alias-border-l1,rgba(128,128,128,.24));margin:0 2px}',
			'.dsh-ap_fsHeader{position:absolute;top:10px;left:12px;z-index:16;display:inline-flex;align-items:center;gap:7px;padding:4px 10px;',
			'border-radius:9px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.24));',
			'background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.92));backdrop-filter:blur(8px);box-shadow:0 3px 12px rgba(15,23,42,.08);',
			'font-size:12px;font-weight:700;max-width:calc(100% - 310px);overflow:hidden}',
			'.dsh-ap_canvasHint{position:absolute;left:12px;bottom:8px;z-index:14;padding:2px 8px;border-radius:999px;',
			'font-size:10px;color:var(--dsw-alias-label-secondary,#64748b);background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.82));',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16));pointer-events:none;opacity:.82}',
			'.dsh-ap_svg{position:absolute;inset:0;z-index:0;pointer-events:none;overflow:visible}',
			'@keyframes dsh-ap-dash{to{stroke-dashoffset:-24}}',
			'.dsh-ap_flowEdge{stroke-dasharray:6 6;animation:dsh-ap-dash 1.2s linear infinite}',
			'.dsh-ap_edge{transition:opacity 150ms ease,stroke-width 150ms ease}',
			'.dsh-ap_edgePill{position:absolute;z-index:2;transform:translate(-50%,-50%);padding:1px 8px;border-radius:999px;',
			'font-size:10px;font-weight:600;white-space:nowrap;pointer-events:none;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.24));background:var(--dsw-alias-bg-layer-1,#ffffff);',
			'color:var(--dsw-alias-label-secondary,#64748b);box-shadow:0 1px 4px rgba(15,23,42,.06)}',
			'.dsh-ap_loopPill{position:absolute;z-index:2;transform:translate(-50%,-50%);writing-mode:vertical-rl;text-orientation:mixed;',
			'padding:7px 3px;border-radius:999px;font-size:10px;font-weight:700;letter-spacing:.04em;white-space:nowrap;pointer-events:none;',
			'border:1px solid rgba(16,185,129,.42);background:var(--dsw-alias-bg-layer-1,#ffffff);color:#059669;box-shadow:0 1px 4px rgba(15,23,42,.06)}',
			'.dsh-ap_loopPill[data-tone="amber"]{border-color:rgba(245,158,11,.48);color:#d97706}',
			'.dsh-ap_loopPill[data-tone="purple"]{border-color:rgba(139,92,246,.48);color:#7c3aed}',

			/* Wave Rail Label */
			'.dsh-ap_waveRail{position:absolute;left:4px;z-index:1;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;',
			'width:38px;padding:4px 2px;border-radius:8px;font-size:10px;font-weight:800;letter-spacing:.02em;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.22));border-left-width:3px;background:var(--dsw-alias-bg-layer-1,#ffffff);',
			'color:var(--dsw-alias-label-primary,inherit);pointer-events:none;font-variant-numeric:tabular-nums}',
			'.dsh-ap_waveRailSub{font-size:9px;font-weight:600;color:var(--dsw-alias-label-secondary,#64748b)}',
			'.dsh-ap_waveRail[data-sub="true"]{left:12px;width:36px;padding:3px 2px;font-size:9px;border-style:dashed;border-left-style:solid;opacity:.92}',

			/* Tier 0: Compact Apex AGY Commander Node (absolute positioned on canvas) */
			'.dsh-ap_apexNode{position:absolute;z-index:2;box-sizing:border-box;padding:9px 12px;border-radius:12px;',
			'border:1.5px solid rgba(59,130,246,.5);',
			'background:linear-gradient(135deg,rgba(59,130,246,.08),rgba(139,92,246,.06) 55%,var(--dsw-alias-bg-layer-1,#ffffff));',
			'box-shadow:0 4px 18px rgba(37,99,235,.09);display:flex;flex-direction:column;justify-content:space-between;gap:6px}',
			'.dsh-ap_apexNode[data-busy="true"]{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.16),0 6px 22px rgba(37,99,235,.15)}',
			'.dsh-ap_apexRow1{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}',
			'.dsh-ap_apexLeft{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto}',
			'.dsh-ap_apexAvatar{width:24px;height:24px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;',
			'background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.92));border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.24));flex:0 0 auto}',
			'.dsh-ap_apexTitle{font-size:12px;font-weight:700;white-space:nowrap}',
			'.dsh-ap_titleInline{display:inline-flex;align-items:center;justify-content:center;gap:6px}',
			'.dsh-ap_apexOneLine{font-size:11px;color:var(--dsw-alias-label-secondary,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:0}',
			'.dsh-ap_pipeRow{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}',
			'.dsh-ap_pipePill{box-sizing:border-box;padding:4px 7px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.22));',
			'background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.82));display:flex;flex-direction:column;gap:2px;min-width:0}',
			'.dsh-ap_pipePill[data-state="done"]{border-color:rgba(16,185,129,.42)}',
			'.dsh-ap_pipePill[data-state="active"]{border-color:#3b82f6;background:rgba(59,130,246,.08)}',
			'.dsh-ap_pipePill[data-state="warn"]{border-color:rgba(245,158,11,.5)}',
			'.dsh-ap_pipeHead{display:flex;align-items:center;justify-content:space-between;gap:4px}',
			'.dsh-ap_pipeName{font-size:11px;font-weight:700;white-space:nowrap}',
			'.dsh-ap_pipeVal{font-size:10px;font-weight:600;color:#059669;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}',
			'.dsh-ap_pipeVal[data-tone="blue"]{color:#2563eb}',
			'.dsh-ap_pipeVal[data-tone="amber"]{color:#d97706}',
			'.dsh-ap_pipeVal[data-tone="muted"]{color:var(--dsw-alias-label-secondary,#8a94a6)}',
			'.dsh-ap_pipeActions{display:flex;align-items:center;gap:4px;overflow:hidden}',
			'.dsh-ap_miniBtn{display:inline-flex;align-items:center;gap:2px;padding:0 5px;height:16px;border-radius:4px;border:1px solid rgba(59,130,246,.35);',
			'background:rgba(59,130,246,.08);color:#2563eb;font:inherit;font-size:10px;font-weight:600;cursor:pointer;white-space:nowrap}',
			'.dsh-ap_miniBtn:hover{background:#2563eb;color:#fff;border-color:#2563eb}',
			'.dsh-ap_pipeSub{font-size:10px;color:var(--dsw-alias-label-secondary,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',

			/* Tier 1: Compact DSH Lead Coordinator Node */
			'.dsh-ap_leadNode{position:absolute;z-index:2;box-sizing:border-box;padding:8px 12px;border-radius:11px;',
			'border:1.5px solid rgba(16,185,129,.45);background:var(--dsw-alias-bg-layer-1,#ffffff);',
			'box-shadow:0 3px 12px rgba(15,23,42,.06);display:flex;flex-direction:column;justify-content:space-between;gap:4px}',
			'.dsh-ap_leadTop{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}',
			'.dsh-ap_leadLeft{display:flex;align-items:center;gap:7px;min-width:0;flex:1 1 auto}',
			'.dsh-ap_leadAvatar{padding:2px 6px;border-radius:6px;background:rgba(16,185,129,.14);color:#059669;',
			'border:1px solid rgba(16,185,129,.35);font-weight:700;font-size:10px;white-space:nowrap;flex:0 0 auto}',
			'.dsh-ap_leadTitle{font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
			'.dsh-ap_leadMeta{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--dsw-alias-label-secondary,#64748b);font-variant-numeric:tabular-nums}',

			/* Tier 2: Compact DAG Task Worker Node */
			'.dsh-ap_dagNode{position:absolute;z-index:2;box-sizing:border-box;padding:7px 9px 6px;border-radius:10px;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.24));border-top-width:2.5px;',
			'background:var(--dsw-alias-bg-layer-1,#ffffff);box-shadow:0 2px 8px rgba(15,23,42,.04);',
			'display:flex;flex-direction:column;justify-content:space-between;gap:3px;text-align:left;',
			'transition:opacity 150ms ease,transform 120ms ease,box-shadow 150ms ease}',
			'.dsh-ap_dagNode[data-clickable="true"]{cursor:pointer}',
			'.dsh-ap_dagNode[data-clickable="true"]:hover{z-index:4;transform:translateY(-2px);box-shadow:0 6px 16px rgba(37,99,235,.14)}',
			'.dsh-ap_dagNode[data-dim="true"]{opacity:.38}',
			'.dsh-ap_dagNode[data-lit="true"]{box-shadow:0 0 0 2px rgba(59,130,246,.32),0 6px 16px rgba(37,99,235,.14)}',
			'.dsh-ap_dagNode[data-status="running"]{box-shadow:0 0 0 2px rgba(59,130,246,.35)}',
			'.dsh-ap_dagNode[data-status="skipped"]{opacity:.48;border-style:dashed;filter:grayscale(.6)}',
			'.dsh-ap_dagHead{display:flex;align-items:center;justify-content:space-between;gap:5px;min-width:0}',
			'.dsh-ap_dagHeadRight{display:flex;align-items:center;gap:4px;flex:0 0 auto}',
			'.dsh-ap_dagIdWrap{display:flex;align-items:center;gap:5px;min-width:0}',
			'.dsh-ap_dagId{font-size:10px;font-weight:800;padding:1px 5px;border-radius:4px;white-space:nowrap;flex:0 0 auto}',
			'.dsh-ap_dagAgent{font-size:11px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_subToggle{display:inline-flex;align-items:center;gap:2px;padding:0 5px;height:16px;border-radius:999px;',
			'border:1px solid rgba(96,165,250,.55);background:rgba(59,130,246,.16);color:#60a5fa;',
			'font:inherit;font-size:9.5px;font-weight:700;line-height:1;cursor:pointer;white-space:nowrap;transition:all 120ms ease}',
			'.dsh-ap_subToggle:hover{filter:brightness(1.15);box-shadow:0 0 0 1px currentColor}',
			'.dsh-ap_subToggle[data-running="true"]{border-color:rgba(96,165,250,.75);background:rgba(59,130,246,.24);color:#60a5fa}',
			'.dsh-ap_subNode{position:absolute;z-index:2;box-sizing:border-box;padding:6px 8px 5px;border-radius:9px;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.22));border-left-width:3px;',
			'background:var(--dsw-alias-bg-layer-1,#ffffff);box-shadow:0 2px 7px rgba(15,23,42,.04);',
			'display:flex;flex-direction:column;justify-content:space-between;gap:2px;text-align:left;cursor:pointer;',
			'transition:opacity 150ms ease,transform 120ms ease,box-shadow 150ms ease}',
			'.dsh-ap_subNode:hover{z-index:4;transform:translateY(-2px);box-shadow:0 5px 14px rgba(37,99,235,.14)}',
			'.dsh-ap_subNode[data-dim="true"]{opacity:.34}',
			'.dsh-ap_subNode[data-lit="true"]{box-shadow:0 0 0 2px rgba(59,130,246,.32),0 5px 14px rgba(37,99,235,.14)}',
			'.dsh-ap_subNode[data-status="running"]{box-shadow:0 0 0 2px rgba(59,130,246,.35)}',
			'.dsh-ap_subTag{font-size:9px;font-weight:800;padding:1px 4px;border-radius:4px;white-space:nowrap;flex:0 0 auto}',
			'.dsh-ap_statusDot{width:6px;height:6px;border-radius:999px;display:inline-block;background:#94a3b8;flex:0 0 auto}',
			'.dsh-ap_statusDot[data-s="running"]{background:#3b82f6;animation:dsh-ap-pulse 1.1s ease-in-out infinite}',
			'.dsh-ap_statusDot[data-s="done"]{background:#10b981}',
			'.dsh-ap_dagTitle{font-size:11px;color:var(--dsw-alias-label-secondary,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
			'.dsh-ap_dagMetrics{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#64748b)}',
			'.dsh-ap_dagMetricStrong{font-weight:700;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_ctxTrack{height:3px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.18));overflow:hidden}',
			'.dsh-ap_ctxFill{height:100%;border-radius:999px}',
			'.dsh-ap_dagFiles{display:flex;align-items:center;gap:4px;overflow:hidden}',
			'.dsh-ap_fileChip{font-size:9px;padding:0 4px;border-radius:3px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;',
			'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.1));color:var(--dsw-alias-label-secondary,#64748b);',
			'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:130px}',

			/* Collapsible Details Drawers */
			'.dsh-ap_summaryBox{padding:10px 14px;border-radius:10px;border:1px solid rgba(59,130,246,.3);background:rgba(59,130,246,.05);font-size:12px;line-height:1.55}',
			'.dsh-ap_details{border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.2));',
			'background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.03));overflow:hidden}',
			'.dsh-ap_detailsHead{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;',
			'border:0;background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12px;font-weight:600;cursor:pointer;text-align:left}',
			'.dsh-ap_detailsBody{padding:0 12px 10px;border-top:1px dashed var(--dsw-alias-border-l1,rgba(128,128,128,.18));font-size:12px}',
			'.dsh-ap_list{margin:6px 0 0;padding-left:18px;display:flex;flex-direction:column;gap:4px}',
			'.dsh-ap_emptyBox{max-width:680px;margin:24px auto;padding:24px;border-radius:14px;text-align:center;',
			'border:1px dashed var(--dsw-alias-border-l1,rgba(128,128,128,.3));background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.03))}',
			'.dsh-ap_toast{padding:7px 12px;border-radius:8px;font-size:11px;font-weight:500;',
			'border:1px solid rgba(16,185,129,.4);background:rgba(16,185,129,.1);color:#059669}',
			'.dsh-ap_toast[data-err="true"]{border-color:rgba(239,68,68,.45);background:rgba(239,68,68,.1);color:#dc2626}',
			'.dsh-ap_alertBanner{padding:7px 12px;border-radius:8px;font-size:11px;line-height:1.45;',
			'border:1px solid rgba(245,158,11,.45);background:rgba(245,158,11,.09);color:var(--dsw-alias-label-primary,inherit);',
			'display:flex;flex-direction:column;gap:3px}',
			'.dsh-ap_alertBanner[data-high="true"]{border-color:rgba(239,68,68,.48);background:rgba(239,68,68,.09)}',
			'.dsh-ap_intentBtn[data-active="true"][data-profile="local_abundant"]{border-color:#06b6d4;background:rgba(6,182,212,.18);color:#06b6d4}',
			'.dsh-ap_steerCard{padding:12px 14px;border-radius:12px;border:1.5px solid rgba(245,158,11,.55);',
			'background:rgba(245,158,11,.09);display:flex;flex-direction:column;gap:8px}',
			'.dsh-ap_steerCard[data-verdict="HALT"]{border-color:rgba(239,68,68,.65);background:rgba(239,68,68,.09)}',
			'.dsh-ap_steerHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
			'.dsh-ap_steerTitle{font-size:13px;font-weight:700;display:inline-flex;align-items:center;gap:6px}',
			'.dsh-ap_steerDiagnosis{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_steerFindings{margin:0;padding-left:18px;font-size:11.5px;line-height:1.45;display:flex;flex-direction:column;gap:3px}',
			'.dsh-ap_steerTextarea{box-sizing:border-box;width:100%;min-height:110px;max-height:260px;resize:vertical;padding:8px 10px;border-radius:8px;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.06));',
			'color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12px;line-height:1.5}',
			'.dsh-ap_steerBar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11px}',
			'.dsh-ap_steerActions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
			'.dsh-ap_steerBtn{display:inline-flex;align-items:center;gap:4px;padding:5px 11px;border-radius:7px;font:inherit;font-size:11.5px;font-weight:600;cursor:pointer;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3));background:transparent;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_steerBtn[data-tone="primary"]{border-color:#2563eb;background:#2563eb;color:#fff}',
			'.dsh-ap_steerBtn[data-tone="danger"]{border-color:#dc2626;background:#dc2626;color:#fff}',
			'.dsh-ap_steerBtn:disabled{opacity:.55;cursor:wait}',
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

		function AgyLogoIcon({ size = 14, className }) {
			const [uid] = useState(() => `dsh-ap-agy-${++agyLogoSeq}`);
			const cls = className ? `dsh-ap_agyIcon ${className}` : 'dsh-ap_agyIcon';
			return h(
				'svg',
				{
					xmlns: 'http://www.w3.org/2000/svg',
					viewBox: '0 0 96 96',
					width: size,
					height: size,
					fill: 'none',
					'aria-hidden': 'true',
					focusable: 'false',
					className: cls,
				},
				h(
					'defs',
					null,
					h('clipPath', { id: `${uid}-c` }, h('path', { d: AGY_ARCH_PATH })),
					h(
						'linearGradient',
						{ id: `${uid}-b`, x1: '8', y1: '90', x2: '88', y2: '12', gradientUnits: 'userSpaceOnUse' },
						h('stop', { offset: '0%', stopColor: '#00B95C' }),
						h('stop', { offset: '35%', stopColor: '#FBBC04' }),
						h('stop', { offset: '68%', stopColor: '#FC413D' }),
						h('stop', { offset: '100%', stopColor: '#3186FF' }),
					),
					h(
						'radialGradient',
						{ id: `${uid}-g`, cx: '12', cy: '76', r: '34', gradientUnits: 'userSpaceOnUse' },
						h('stop', { offset: '0%', stopColor: '#00B95C', stopOpacity: '1' }),
						h('stop', { offset: '62%', stopColor: '#00B95C', stopOpacity: '0.55' }),
						h('stop', { offset: '100%', stopColor: '#00B95C', stopOpacity: '0' }),
					),
					h(
						'radialGradient',
						{ id: `${uid}-y`, cx: '30', cy: '24', r: '32', gradientUnits: 'userSpaceOnUse' },
						h('stop', { offset: '0%', stopColor: '#FFE432', stopOpacity: '1' }),
						h('stop', { offset: '62%', stopColor: '#FBBC04', stopOpacity: '0.55' }),
						h('stop', { offset: '100%', stopColor: '#FBBC04', stopOpacity: '0' }),
					),
					h(
						'radialGradient',
						{ id: `${uid}-r`, cx: '68', cy: '18', r: '36', gradientUnits: 'userSpaceOnUse' },
						h('stop', { offset: '0%', stopColor: '#FC413D', stopOpacity: '1' }),
						h('stop', { offset: '62%', stopColor: '#FC413D', stopOpacity: '0.55' }),
						h('stop', { offset: '100%', stopColor: '#FC413D', stopOpacity: '0' }),
					),
					h(
						'radialGradient',
						{ id: `${uid}-u`, cx: '76', cy: '78', r: '42', gradientUnits: 'userSpaceOnUse' },
						h('stop', { offset: '0%', stopColor: '#3186FF', stopOpacity: '1' }),
						h('stop', { offset: '62%', stopColor: '#3186FF', stopOpacity: '0.58' }),
						h('stop', { offset: '100%', stopColor: '#3186FF', stopOpacity: '0' }),
					),
				),
				h('path', { d: AGY_ARCH_PATH, fill: `url(#${uid}-b)` }),
				h(
					'g',
					{ clipPath: `url(#${uid}-c)` },
					h('circle', { cx: '12', cy: '76', r: '34', fill: `url(#${uid}-g)` }),
					h('circle', { cx: '30', cy: '24', r: '32', fill: `url(#${uid}-y)` }),
					h('circle', { cx: '68', cy: '18', r: '36', fill: `url(#${uid}-r)` }),
					h('circle', { cx: '76', cy: '78', r: '42', fill: `url(#${uid}-u)` }),
				),
			);
		}

		function stageTitle(kind) {
			if (kind === 'grilling') return 'AGY 拷问中';
			if (kind === 'auditing') return 'AGY 终审中';
			if (kind === 'checkpoint_review') return 'AGY 中段体检中';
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
					h(AgyLogoIcon, { size: 14 }),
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
				computeProfile,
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
					h('div', { className: 'dsh-ap_popTitle' }, h(AgyLogoIcon, { size: 15 }), h('span', null, 'AGY 领航')),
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
					h(
						'div',
						{ className: 'dsh-ap_engineRow' },
						h('span', { className: 'dsh-ap_effortLabel' }, '算力档位'),
						h(
							'div',
							{ className: 'dsh-ap_effortPills', role: 'group', 'aria-label': '算力档位' },
							[
								{ id: 'balanced', label: '均衡 Balanced' },
								{ id: 'local_abundant', label: '本地充沛 Local+' },
							].map((cp) =>
								h(
									'button',
									{
										key: cp.id,
										type: 'button',
										className: 'dsh-ap_intentBtn',
										'data-profile': cp.id,
										'data-active': (computeProfile || 'balanced') === cp.id ? 'true' : 'false',
										onClick: (e) => {
											e.preventDefault();
											e.stopPropagation();
											onSelectModel({ computeProfile: cp.id });
										},
									},
									cp.label,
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
						`${intentMode === 'grill' ? `拷问(${grillEngine === 'dsh' ? 'DSH' : 'AGY'})` : intentMode === 'boost' ? '深思' : '直出'} · ${(computeProfile || 'balanced') === 'local_abundant' ? 'Local+' : 'Balanced'} · ` +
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
			const [computeProfile, setComputeProfile] = useState('balanced');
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
				if (snap.config?.computeProfile) setComputeProfile(snap.config.computeProfile);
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
					if (data.computeProfile) setComputeProfile(data.computeProfile);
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
				const prevProfile = computeProfile;
				if (patch.planModel) setPlanModel(patch.planModel);
				if (patch.auditModel) setAuditModel(patch.auditModel);
				if (typeof patch.syncModels === 'boolean') setSyncModels(patch.syncModels);
				if (patch.intentMode) setIntentMode(patch.intentMode);
				if (patch.grillEngine) setGrillEngine(patch.grillEngine);
				if (patch.computeProfile) setComputeProfile(patch.computeProfile);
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
							setComputeProfile(prevProfile);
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
						if (data.computeProfile) setComputeProfile(data.computeProfile);
					}
				} catch {
					if (mountedRef.current) {
						setPlanModel(prevPlan);
						setAuditModel(prevAudit);
						setSyncModels(prevSync);
						setIntentMode(prevIntent);
						setGrillEngine(prevEngine);
						setComputeProfile(prevProfile);
					}
				} finally {
					if (mountedRef.current) setSavingModel(false);
				}
			}, [savingModel, planModel, auditModel, syncModels, intentMode, grillEngine, computeProfile]);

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
					h(AgyLogoIcon, { size: 14 }),
					busy && h('span', { className: 'dsh-ap_dot', 'aria-hidden': 'true' }),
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
						computeProfile,
						savingModel,
						onSelectMode: updateMode,
						onSelectModel: updateModels,
						onRefreshAll: refreshAll,
						onMouseEnter: keepOpen,
						onMouseLeave: scheduleClose,
					}),
			);
		}

		// ── Slot 3: Top-Down War-Room SVG DAG Command Tab (`conversation.view`) ────
		const WAVE_COLORS = ['#10b981', '#3b82f6', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4'];

		function waveAccentColor(waveNum) {
			const idx = Math.max(0, (Number(waveNum) || 1) - 1) % WAVE_COLORS.length;
			return WAVE_COLORS[idx];
		}

		function hexToRgba(hex, alpha) {
			const clean = String(hex || '#3b82f6').replace('#', '');
			if (clean.length !== 6) return `rgba(59,130,246,${alpha})`;
			const r = parseInt(clean.slice(0, 2), 16);
			const g = parseInt(clean.slice(2, 4), 16);
			const b = parseInt(clean.slice(4, 6), 16);
			return `rgba(${r},${g},${b},${alpha})`;
		}

		function phaseBadgeMeta(phase, liveKind) {
			if (liveKind === 'grilling') return { label: 'AGY 拷问中', tone: 'blue' };
			if (liveKind === 'planning' || phase === 'planning') return { label: 'AGY 规划中', tone: 'blue' };
			if (liveKind === 'auditing' || phase === 'auditing') return { label: 'AGY 终审中', tone: 'purple' };
			if (phase === 'awaiting_confirmation') return { label: '等待确认', tone: 'amber' };
			if (phase === 'executing') return { label: '蜂群执行中', tone: 'blue' };
			if (phase === 'checkpoint_paused') return { label: '停靠待验 ⏸', tone: 'amber' };
			if (phase === 'passed') return { label: '终审通过 ✓', tone: 'green' };
			if (phase === 'needs_fix') return { label: '需定向返工', tone: 'amber' };
			if (phase === 'escalated') return { label: '达上限交人工', tone: 'red' };
			if (phase === 'failed') return { label: '规划失败', tone: 'red' };
			if (phase === 'cancelled') return { label: '已取消', tone: 'muted' };
			if (phase === 'superseded') return { label: '已替代', tone: 'muted' };
			return { label: '待命', tone: 'muted' };
		}

		function extractTaskTag(text) {
			const m = String(text || '').match(/(?:^|[\s\-_/[(])t(\d+)(?:[\s\-_:\])]|$)/i);
			return m ? `T${m[1]}` : null;
		}

		function normSlug(text) {
			return String(text || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
		}

		function tokenizeForMatch(text) {
			const raw = String(text || '').toLowerCase();
			const parts = raw.split(/[^a-z0-9\u4e00-\u9fa5]+/).filter((t) => t.length >= 2);
			return new Set(parts.filter((t) => !['src', 'lib', 'app', 'ts', 'tsx', 'js', 'mjs', 'json', 'md', 'test', 'spec', 'index', 'worker', 'task', 'sub'].includes(t)));
		}

		/**
		 * 3-pass deterministic worker -> planned task matcher:
		 * 1) Explicit `T<n>` tag in name/label/title;
		 * 2) Exact normalized slug match between worker short name and task role (only when unique among remaining unmatched tasks);
		 * 3) Token-overlap scoring against role + title + owned_files basenames (strictly unique top score >= 2).
		 */
		function matchWorkersToPlannedTasks(tasks, dshWorkers, catalogNameById, catalogLabelById) {
			const safeTasks = Array.isArray(tasks) ? tasks : [];
			const safeWorkers = Array.isArray(dshWorkers) ? dshWorkers : [];
			const plannedTaskIds = new Set(safeTasks.map((t) => String(t.id || '').toUpperCase()).filter(Boolean));
			const workerByTag = new Map();
			const workerTagById = new Map();
			const remainingWorkers = [];

			// Pass 1: exact T<n> tag
			for (const w of safeWorkers) {
				const catName = catalogNameById.get(w.id) || '';
				const catLabel = catalogLabelById.get(w.id) || '';
				const subLabel = w.projectionValues?.subagent?.label || w.projections?.subagent?.label || '';
				const tag =
					extractTaskTag(catName) ||
					extractTaskTag(catLabel) ||
					extractTaskTag(subLabel) ||
					extractTaskTag(w.title) ||
					extractTaskTag(w.displayTitle);
				if (tag) workerTagById.set(w.id, tag);
				if (tag && plannedTaskIds.has(tag) && !workerByTag.has(tag)) {
					workerByTag.set(tag, w);
				} else {
					remainingWorkers.push(w);
				}
			}

			// Pass 2: unique normalized slug match on worker short name vs task.role
			const remainingPass3 = [];
			for (const w of remainingWorkers) {
				const shortName = catalogNameById.get(w.id) || w.projectionValues?.subagent?.name || w.projections?.subagent?.name || '';
				const wSlug = normSlug(shortName);
				if (!wSlug || wSlug.length < 3) {
					remainingPass3.push(w);
					continue;
				}
				const candidates = safeTasks.filter((t) => {
					const tid = String(t.id || '').toUpperCase();
					if (!tid || workerByTag.has(tid)) return false;
					return normSlug(t.role) === wSlug;
				});
				if (candidates.length === 1) {
					const tid = String(candidates[0].id || '').toUpperCase();
					workerByTag.set(tid, w);
					workerTagById.set(w.id, tid);
				} else {
					remainingPass3.push(w);
				}
			}

			// Pass 3: unique token-overlap score >= 2
			const unmatchedWorkers = [];
			for (const w of remainingPass3) {
				const shortName = catalogNameById.get(w.id) || w.projectionValues?.subagent?.name || w.projections?.subagent?.name || '';
				const label = catalogLabelById.get(w.id) || w.projectionValues?.subagent?.label || w.projections?.subagent?.label || w.title || w.displayTitle || '';
				const wTokens = tokenizeForMatch(`${shortName} ${label}`);
				if (wTokens.size === 0) {
					unmatchedWorkers.push(w);
					continue;
				}
				let bestScore = 0;
				let bestTask = null;
				let tie = false;
				for (const t of safeTasks) {
					const tid = String(t.id || '').toUpperCase();
					if (!tid || workerByTag.has(tid)) continue;
					const fileBases = (Array.isArray(t.owned_files) ? t.owned_files : [])
						.map((f) => String(f || '').split('/').pop() || '')
						.join(' ');
					const tTokens = tokenizeForMatch(`${t.role || ''} ${t.title || ''} ${fileBases}`);
					let score = 0;
					for (const tok of wTokens) {
						if (tTokens.has(tok)) score += 1;
					}
					if (score > bestScore) {
						bestScore = score;
						bestTask = t;
						tie = false;
					} else if (score === bestScore && score > 0) {
						tie = true;
					}
				}
				if (bestTask && bestScore >= 2 && !tie) {
					const tid = String(bestTask.id || '').toUpperCase();
					workerByTag.set(tid, w);
					workerTagById.set(w.id, tid);
				} else {
					unmatchedWorkers.push(w);
				}
			}

			return { workerByTag, unmatchedWorkers, workerTagById };
		}

		function isAgyShadowSession(summary, knownShadowIds) {
			if (!summary) return false;
			if (knownShadowIds.has(summary.id)) return true;
			const label = String(summary.title || summary.displayTitle || '');
			if (/^AGY\s*(意图拷问|架构规划|终审)/i.test(label)) return true;
			const pv = summary.projectionValues || {};
			const descProvider = summary.projections?.subagent?.provider || pv.subagent?.provider;
			if (descProvider === 'agy-pilot') return true;
			return false;
		}

		function readSessionsSnapshot(hostCtx) {
			try {
				const svc = hostCtx?.get?.('sessions');
				const snap = typeof svc?.list?.getSnapshot === 'function' ? svc.list.getSnapshot() : null;
				return snap && typeof snap === 'object' ? snap : null;
			} catch {
				return null;
			}
		}

		function openSessionInWorkspace(hostCtx, targetId) {
			if (!targetId) return;
			try {
				const ws = hostCtx?.get?.('uiWorkspace');
				if (typeof ws?.openSession === 'function') {
					ws.openSession(targetId);
				}
			} catch {
				// Ignore navigation errors
			}
		}

		function formatShortDuration(sec) {
			if (!Number.isFinite(sec) || sec < 0) return '';
			const s = Math.round(sec);
			if (s < 60) return `${s}s`;
			const m = Math.floor(s / 60);
			const r = s % 60;
			return r > 0 ? `${m}m${r}s` : `${m}m`;
		}

		function formatDurationMs(ms) {
			if (!Number.isFinite(ms) || ms <= 0) return '';
			return formatShortDuration(ms / 1000);
		}

		function formatCompactTokens(n) {
			if (!Number.isFinite(n) || n <= 0) return '';
			if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
			if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
			if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
			return String(Math.round(n));
		}

		function formatCnyFromUsd(usd) {
			if (!Number.isFinite(usd) || usd < 0) return '';
			const cny = usd / 0.15;
			if (cny <= 0) return '';
			return `¥${cny >= 1 ? cny.toFixed(2) : cny.toPrecision(2)}`;
		}

		function formatPct(pct) {
			if (!Number.isFinite(pct) || pct < 0) return '';
			const rounded = Math.round(pct * 10) / 10;
			return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
		}

		function sumCostTokens(cost) {
			if (!cost || typeof cost !== 'object') return 0;
			let total = 0;
			for (const prov of Object.values(cost)) {
				if (!prov || typeof prov !== 'object') continue;
				for (const model of Object.values(prov)) {
					if (!model || typeof model !== 'object') continue;
					for (const tier of ['peak', 'off']) {
						const b = model[tier];
						if (!b || typeof b !== 'object') continue;
						total +=
							(Number.isFinite(b.uncached) ? b.uncached : 0) +
							(Number.isFinite(b.cacheRead) ? b.cacheRead : 0) +
							(Number.isFinite(b.cacheWrite) ? b.cacheWrite : 0) +
							(Number.isFinite(b.output) ? b.output : 0);
					}
				}
			}
			return total;
		}

		function extractSessionMetrics(summary, isRoot = false, headOverride = null, descMeta = null) {
			if (!summary || typeof summary !== 'object') {
				return { tokens: 0, costUsd: null, durationMs: null, steps: null, ctxPct: null };
			}
			const pv = summary.projectionValues && typeof summary.projectionValues === 'object' ? summary.projectionValues : {};
			const tl =
				(headOverride && typeof headOverride === 'object' ? headOverride : null) ||
				(pv.contextTimeline && typeof pv.contextTimeline === 'object' ? pv.contextTimeline : null);

			// 1. Billed tokens (matches dsh-context exactly)
			let tokens = 0;
			const tu = pv.tokenUsage;
			if (tu && typeof tu === 'object') {
				const sum =
					(Number.isFinite(tu.uncachedInputTokens) ? tu.uncachedInputTokens : 0) +
					(Number.isFinite(tu.outputTokens) ? tu.outputTokens : 0) +
					(Number.isFinite(tu.cacheReadTokens) ? tu.cacheReadTokens : 0) +
					(Number.isFinite(tu.cacheWriteTokens) ? tu.cacheWriteTokens : 0);
				if (sum > 0) tokens = sum;
			}
			if (tokens === 0 && tl?.cost) {
				tokens = sumCostTokens(tl.cost);
			}

			// 2. Cost & step counts (from contextTimeline if available)
			const costUsd =
				tl?.costRead?.ready === true && typeof tl.costRead.usd === 'number' && Number.isFinite(tl.costRead.usd)
					? tl.costRead.usd
					: null;
			const steps =
				typeof tl?.counts?.steps === 'number' && Number.isFinite(tl.counts.steps)
					? tl.counts.steps
					: Array.isArray(tl?.requests)
						? tl.requests.length
						: null;

			// 3. Duration ms (prefer subagentTiming settledMs from client or server-hydrated descendantMeta)
			let subagentMs = null;
			const st = pv.subagentTiming;
			if (st && typeof st === 'object') {
				const settled = Number.isFinite(st.settledMs) ? st.settledMs : 0;
				const activeSpan =
					st.active && Number.isFinite(st.active.through) && Number.isFinite(st.active.since)
						? Math.max(0, st.active.through - st.active.since)
						: 0;
				if (settled + activeSpan > 0) subagentMs = settled + activeSpan;
			}
			if (subagentMs === null && Number.isFinite(descMeta?.durationMs) && descMeta.durationMs > 0) {
				subagentMs = descMeta.durationMs;
			}
			const wallMs = typeof tl?.timing?.wallMs === 'number' && tl.timing.wallMs > 0 ? tl.timing.wallMs : null;
			const durationMs = isRoot ? (wallMs ?? subagentMs) : (subagentMs ?? wallMs);

			// 4. Context window pressure %
			let ctxPct = null;
			const cp = pv.contextPressure;
			if (cp && typeof cp === 'object' && typeof cp.contextWindow === 'number' && cp.contextWindow > 0) {
				const used =
					typeof cp.projectedTokens === 'number'
						? cp.projectedTokens
						: typeof cp.pressureTokens === 'number'
							? cp.pressureTokens
							: null;
				if (used !== null && used >= 0) {
					ctxPct = Math.min(100, (used / cp.contextWindow) * 100);
				}
			} else if (tl?.current && typeof tl.current.total === 'number' && tl.current.total >= 0) {
				const win =
					(typeof tl.contextWindow === 'number' && tl.contextWindow > 0 && tl.contextWindow) ||
					(typeof tl.window === 'number' && tl.window > 0 && tl.window) ||
					(typeof tl.modelContextWindow === 'number' && tl.modelContextWindow > 0 && tl.modelContextWindow) ||
					null;
				if (win) {
					ctxPct = Math.min(100, (tl.current.total / win) * 100);
				}
			}

			return { tokens, costUsd, durationMs, steps, ctxPct };
		}

		function reduceTransitiveEdges(tasks) {
			const idSet = new Set();
			const adj = new Map();
			for (const t of tasks) {
				const id = String(t.id || '').toUpperCase();
				if (!id) continue;
				idSet.add(id);
				if (!adj.has(id)) adj.set(id, new Set());
			}
			const rawEdges = [];
			for (const t of tasks) {
				const to = String(t.id || '').toUpperCase();
				if (!to || !idSet.has(to)) continue;
				const deps = Array.isArray(t.depends_on) ? t.depends_on : [];
				for (const d of deps) {
					const from = String(d || '').toUpperCase();
					if (!from || from === to || !idSet.has(from)) continue;
					if (!adj.get(from).has(to)) {
						adj.get(from).add(to);
						rawEdges.push({ from, to });
					}
				}
			}

			// Compute reachability via DFS excluding direct edge (u -> v)
			const canReachViaIntermediate = (start, target) => {
				const visited = new Set();
				const stack = [];
				for (const next of adj.get(start) || []) {
					if (next === target) continue;
					stack.push(next);
					visited.add(next);
				}
				while (stack.length > 0) {
					const cur = stack.pop();
					if (cur === target) return true;
					for (const nxt of adj.get(cur) || []) {
						if (!visited.has(nxt)) {
							visited.add(nxt);
							stack.push(nxt);
						}
					}
				}
				return false;
			};

			const reduced = rawEdges.filter((e) => !canReachViaIntermediate(e.from, e.to));
			return { reduced, rawEdges };
		}

		function computeLineageSet(focusId, rawEdges) {
			if (!focusId) return null;
			const set = new Set([focusId]);
			const upMap = new Map();
			const downMap = new Map();
			for (const e of rawEdges) {
				if (!downMap.has(e.from)) downMap.set(e.from, []);
				downMap.get(e.from).push(e.to);
				if (!upMap.has(e.to)) upMap.set(e.to, []);
				upMap.get(e.to).push(e.from);
			}
			const walk = (start, map) => {
				const stack = [start];
				while (stack.length > 0) {
					const cur = stack.pop();
					for (const nxt of map.get(cur) || []) {
						if (!set.has(nxt)) {
							set.add(nxt);
							stack.push(nxt);
						}
					}
				}
			};
			walk(focusId, upMap);
			walk(focusId, downMap);
			return set;
		}

		function buildSubEdgePath(parentPos, subPos) {
			const x1 = parentPos.cx;
			const y1 = parentPos.y + parentPos.h;
			const x2 = subPos.cx;
			const y2 = subPos.y;
			const midY = Math.round(y1 + (y2 - y1) * 0.52);
			return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
		}

		function computeCommandGraphLayout({ canvasW, sortedWaves, unmatchedWorkers, hasAuditLoop, expandedSubsByNodeId }) {
			const subsMap = expandedSubsByNodeId instanceof Map ? expandedSubsByNodeId : new Map();
			const hasExtraDispatch = sortedWaves.length > 0 && unmatchedWorkers.length > 0;
			const railW = hasExtraDispatch ? 62 : 52;
			const loopW = hasAuditLoop ? 54 : 14;
			const gapX = 18;
			const subGapX = 14;
			const maxPerRow = 6;

			// Build unified wave rows (planned waves + optional appended/rework workers wave)
			const waveGroups = sortedWaves.map(([waveNum, waveTasks]) => ({
				key: `wave-${waveNum}`,
				label: `W${waveNum}`,
				waveNum,
				color: waveAccentColor(waveNum),
				items: waveTasks.map((t) => ({
					id: String(t.id || '').toUpperCase(),
					kind: 'task',
					task: t,
				})),
			}));

			if (unmatchedWorkers.length > 0) {
				const extraNum = (sortedWaves.length > 0 ? sortedWaves[sortedWaves.length - 1][0] : 0) + 1;
				waveGroups.push({
					key: 'wave-extra',
					label: sortedWaves.length > 0 ? '追加' : 'W1',
					waveNum: extraNum,
					color: '#06b6d4',
					items: unmatchedWorkers.map((w, idx) => ({
						id: `EXTRA-${idx + 1}`,
						kind: 'extra',
						worker: w,
					})),
				});
			}

			// Allow wide concurrent waves (or wide grandchild fan-out rows) to expand naturally on the zoomable canvas
			const subRowWidths = waveGroups.map((g) => {
				let total = 0;
				for (const it of g.items) total += (subsMap.get(it.id) || []).length;
				return Math.min(maxPerRow, total);
			});
			const widestRow = Math.max(1, ...waveGroups.map((g) => Math.min(maxPerRow, g.items.length)), ...subRowWidths);
			const minWideInner = widestRow >= 5 ? widestRow * 204 + (widestRow - 1) * gapX + 24 : 640;
			const graphW = Math.max(Math.min(1140, Math.max(760, canvasW)), minWideInner + railW + loopW);
			const innerLeft = railW;
			const innerW = Math.max(640, graphW - railW - loopW);
			const cx = Math.round(innerLeft + innerW / 2);

			const topPad = 14;
			const apexW = Math.min(innerW - 12, 820);
			const apexH = 98;
			const apex = { x: Math.round(cx - apexW / 2), y: topPad, w: apexW, h: apexH, cx };

			const gap01 = 36;
			const leadW = Math.min(innerW - 40, 490);
			const leadH = 64;
			const lead = { x: Math.round(cx - leadW / 2), y: apex.y + apex.h + gap01, w: leadW, h: leadH, cx };

			const gap12 = 34;
			const cardH = 90;
			const subCardH = 74;
			const rowGapY = 34;
			const subRowGapY = 14;
			const subBranchGapY = 26;

			const nodePos = new Map();
			const subNodePos = new Map();
			const subEdges = [];
			const waveRails = [];
			let cursorY = lead.y + lead.h + gap12;

			for (const grp of waveGroups) {
				const grpStartY = cursorY;
				const chunks = [];
				for (let i = 0; i < grp.items.length; i += maxPerRow) {
					chunks.push(grp.items.slice(i, i + maxPerRow));
				}

				for (let ci = 0; ci < chunks.length; ci++) {
					const rowItems = chunks[ci];
					const count = rowItems.length;
					const idealW = count === 1 ? 248 : count === 2 ? 232 : count === 3 ? 224 : 216;
					const cardW = Math.max(168, Math.min(idealW, Math.floor((innerW - gapX * (count - 1)) / count)));
					const rowTotalW = count * cardW + (count - 1) * gapX;
					const startX = Math.round(cx - rowTotalW / 2);

					for (let j = 0; j < count; j++) {
						const item = rowItems[j];
						const x = startX + j * (cardW + gapX);
						nodePos.set(item.id, {
							id: item.id,
							x,
							y: cursorY,
							w: cardW,
							h: cardH,
							cx: Math.round(x + cardW / 2),
							cy: Math.round(cursorY + cardH / 2),
							waveNum: grp.waveNum,
							color: grp.color,
							item,
						});
					}
					cursorY += cardH + (ci < chunks.length - 1 ? subRowGapY : 0);
				}

				const grpEndY = cursorY;
				waveRails.push({
					key: grp.key,
					label: grp.label,
					waveNum: grp.waveNum,
					color: grp.color,
					count: grp.items.length,
					items: grp.items,
					isSub: false,
					y: Math.round((grpStartY + grpEndY) / 2 - 20),
				});

				// Lay out expanded depth-2+ grandchildren for parents in this Wave, ordered by parent X (zero crossings)
				const parentsWithSubs = grp.items
					.map((it) => ({ item: it, pos: nodePos.get(it.id), subs: subsMap.get(it.id) || [] }))
					.filter((p) => p.pos && p.subs.length > 0)
					.sort((a, b) => a.pos.x - b.pos.x);

				if (parentsWithSubs.length > 0) {
					const orderedSubs = [];
					for (const p of parentsWithSubs) {
						for (const sub of p.subs) {
							orderedSubs.push({ sub, parentPos: p.pos });
						}
					}

					cursorY += subBranchGapY;
					const subStartY = cursorY;
					const subChunks = [];
					for (let i = 0; i < orderedSubs.length; i += maxPerRow) {
						subChunks.push(orderedSubs.slice(i, i + maxPerRow));
					}

					const singleParent = parentsWithSubs.length === 1 ? parentsWithSubs[0] : null;
					for (let si = 0; si < subChunks.length; si++) {
						const rowSubs = subChunks[si];
						const count = rowSubs.length;
						const idealSubW = count === 1 ? 214 : count === 2 ? 204 : count === 3 ? 196 : 186;
						const subW = Math.max(154, Math.min(idealSubW, Math.floor((innerW - subGapX * (count - 1)) / count)));
						const rowTotalW = count * subW + (count - 1) * subGapX;
						const anchorCx = singleParent ? singleParent.pos.cx : cx;
						const startX = Math.round(
							Math.max(innerLeft, Math.min(innerLeft + innerW - rowTotalW, anchorCx - rowTotalW / 2)),
						);

						for (let j = 0; j < count; j++) {
							const { sub, parentPos } = rowSubs[j];
							const x = startX + j * (subW + subGapX);
							const sPos = {
								id: sub.id,
								parentNodeId: parentPos.id,
								x,
								y: cursorY,
								w: subW,
								h: subCardH,
								cx: Math.round(x + subW / 2),
								cy: Math.round(cursorY + subCardH / 2),
								color: grp.color,
								sub,
							};
							subNodePos.set(sub.id, sPos);
							subEdges.push({
								id: `${parentPos.id}->${sub.id}`,
								parentNodeId: parentPos.id,
								subId: sub.id,
								pathD: buildSubEdgePath(parentPos, sPos),
								targetX: sPos.cx,
								targetY: sPos.y,
								sourceX: parentPos.cx,
								sourceY: parentPos.y + parentPos.h,
								color: grp.color,
								running: Boolean(sub.summary?.running),
							});
						}
						cursorY += subCardH + (si < subChunks.length - 1 ? 12 : 0);
					}

					const subEndY = cursorY;
					const subDoneCount = orderedSubs.filter((x) => !x.sub.summary?.running).length;
					const subRailLabel = singleParent ? `↳ ${singleParent.item.kind === 'task' ? singleParent.item.id : '孙'}` : '↳ 孙';
					waveRails.push({
						key: `${grp.key}-sub`,
						label: subRailLabel,
						waveNum: grp.waveNum,
						color: grp.color,
						count: orderedSubs.length,
						doneCount: subDoneCount,
						items: [],
						isSub: true,
						y: Math.round((subStartY + subEndY) / 2 - 18),
					});
				}

				cursorY += rowGapY;
			}

			const contentBottomY = waveGroups.length > 0 ? cursorY - rowGapY : lead.y + lead.h + 44;
			const height = contentBottomY + 20;

			// Compute right-margin feedback arc geometry if audits exist
			let auditArc = null;
			if (hasAuditLoop) {
				const laneX = graphW - 22;
				let startY = waveGroups.length > 0 ? contentBottomY - Math.round(cardH / 2) : lead.y + Math.round(lead.h / 2);
				const lastWave = waveGroups[waveGroups.length - 1];
				let startX = lead.x + lead.w;
				if (lastWave && lastWave.items.length > 0) {
					const rightmost = lastWave.items
						.map((it) => nodePos.get(it.id))
						.filter(Boolean)
						.reduce((best, cur) => (cur.x + cur.w > best.x + best.w ? cur : best));
					if (rightmost) {
						startX = rightmost.x + rightmost.w;
						startY = rightmost.cy;
					}
				}
				const targetX = apex.x + apex.w + 4;
				const targetY = apex.y + Math.round(apex.h * 0.68);
				const r = 18;
				const pathD = [
					`M ${startX} ${startY}`,
					`L ${laneX - r} ${startY}`,
					`Q ${laneX} ${startY} ${laneX} ${startY - r}`,
					`L ${laneX} ${targetY + r}`,
					`Q ${laneX} ${targetY} ${laneX - r} ${targetY}`,
					`L ${targetX} ${targetY}`,
				].join(' ');
				auditArc = {
					pathD,
					labelX: laneX,
					labelY: Math.round((startY + targetY) / 2),
				};
			}

			// Compute left-gutter command branch from Lead -> dynamically appended workers (e.g. T7 / rework)
			const extraEdges = [];
			if (hasExtraDispatch) {
				const extraGrp = waveGroups.find((g) => g.key === 'wave-extra');
				if (extraGrp && extraGrp.items.length > 0) {
					const gutterX = 52;
					const leadExitX = lead.x;
					const leadExitY = lead.y + Math.round(lead.h * 0.62);
					const r = 12;
					for (const it of extraGrp.items) {
						const pos = nodePos.get(it.id);
						if (!pos) continue;
						const busY = pos.y - 16;
						const pathD = [
							`M ${leadExitX} ${leadExitY}`,
							`L ${gutterX + r} ${leadExitY}`,
							`Q ${gutterX} ${leadExitY} ${gutterX} ${leadExitY + r}`,
							`L ${gutterX} ${busY - r}`,
							`Q ${gutterX} ${busY} ${gutterX + r} ${busY}`,
							`L ${pos.cx - r} ${busY}`,
							`Q ${pos.cx} ${busY} ${pos.cx} ${busY + r}`,
							`L ${pos.cx} ${pos.y}`,
						].join(' ');
						extraEdges.push({
							id: it.id,
							pathD,
							targetX: pos.cx,
							targetY: pos.y,
							running: Boolean(it.worker?.running),
						});
					}
				}
			}

			return {
				width: graphW,
				height,
				cx,
				apex,
				lead,
				nodePos,
				subNodePos,
				subEdges,
				waveRails,
				waveGroups,
				auditArc,
				extraEdges,
			};
		}

		function buildEdgePath(from, to) {
			if (from.y === to.y) {
				// Same-row dependency: gentle overhead arc
				const x1 = from.cx;
				const y1 = from.y;
				const x2 = to.cx;
				const y2 = to.y;
				const liftY = from.y - 16;
				return `M ${x1} ${y1} C ${x1} ${liftY}, ${x2} ${liftY}, ${x2} ${y2}`;
			}
			const x1 = from.cx;
			const y1 = from.y + from.h;
			const x2 = to.cx;
			const y2 = to.y;
			const dy = y2 - y1;
			const c1y = Math.round(y1 + Math.min(44, dy * 0.48));
			const c2y = Math.round(y2 - Math.min(44, dy * 0.48));
			return `M ${x1} ${y1} C ${x1} ${c1y}, ${x2} ${c2y}, ${x2} ${y2}`;
		}

		const MIN_ZOOM = 0.3;
		const MAX_ZOOM = 1.8;

		function clampNum(v, lo, hi) {
			return Math.max(lo, Math.min(hi, v));
		}

		function computeFitTransform(vpW, vpH, gW, gH) {
			const safeVpW = Math.max(320, vpW || 960);
			const safeVpH = Math.max(260, vpH || 560);
			const padX = 22;
			const padTop = 44;
			const padBot = 28;
			const zoom = clampNum(
				Math.min((safeVpW - padX * 2) / Math.max(1, gW), (safeVpH - padTop - padBot) / Math.max(1, gH)),
				MIN_ZOOM,
				1.0,
			);
			const x = Math.round((safeVpW - gW * zoom) / 2);
			const y = Math.round(padTop + Math.max(0, (safeVpH - padTop - padBot - gH * zoom) / 2));
			return { x, y, zoom };
		}

		function AgyPilotCommandView(props) {
			const { sessionId, hostCtx } = props;
			const [overview, setOverview] = useState(null);
			const [loading, setLoading] = useState(true);
			const [selectedRunId, setSelectedRunId] = useState('');
			const [usage, setUsage] = useState(null);
			const [syncing, setSyncing] = useState(false);
			const [toast, setToast] = useState(null);
			const [showSummaryBox, setShowSummaryBox] = useState(false);
			const [showCheckpointDetails, setShowCheckpointDetails] = useState(false);
			const [showGrillDetails, setShowGrillDetails] = useState(false);
			const [showAuditDetails, setShowAuditDetails] = useState(false);
			const [steerDraft, setSteerDraft] = useState({ id: '', text: '' });
			const [steerDelivery, setSteerDelivery] = useState('queue');
			const [steerApplyAmendment, setSteerApplyAmendment] = useState(true);
			const [steerSubmitting, setSteerSubmitting] = useState(false);
			const [hoveredTaskId, setHoveredTaskId] = useState(null);
			const [hoveredSubId, setHoveredSubId] = useState(null);
			const [expandedOverrides, setExpandedOverrides] = useState(() => ({}));
			const [workerHeads, setWorkerHeads] = useState({});
			const [livePollTick, setLivePollTick] = useState(0);
			const [nowMs, setNowMs] = useState(() => Date.now());
			const [sessionsSnap, setSessionsSnap] = useState(() => readSessionsSnapshot(hostCtx));
			const [wrapSize, setWrapSize] = useState(() => ({
				w: 1120,
				h: typeof window !== 'undefined' ? window.innerHeight : 900,
			}));
			const [stageSize, setStageSize] = useState({ w: 1080, h: 560 });
			const [fullscreen, setFullscreen] = useState(false);
			const [view, setView] = useState({ x: 0, y: 12, zoom: 1 });
			const [animating, setAnimating] = useState(false);
			const [isDragging, setIsDragging] = useState(false);

			const wrapRef = useRef(null);
			const stageRef = useRef(null);
			const viewportRef = useRef(null);
			const viewRef = useRef(view);
			viewRef.current = view;
			const stageSizeRef = useRef(stageSize);
			stageSizeRef.current = stageSize;
			const layoutSizeRef = useRef({ w: 1080, h: 850 });
			const dragRef = useRef(null);
			const suppressClickUntilRef = useRef(0);
			const autoFitKeyRef = useRef('');
			const probedWorkersRef = useRef(new Set());
			const mountedRef = useRef(true);

			// Measure outer width and true browser viewport height so normal stage clears floating bottom composer
			useEffect(() => {
				const el = wrapRef.current;
				const update = () => {
					const w = Math.floor(el?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth - 280 : 1120));
					const h = typeof window !== 'undefined' ? window.innerHeight : 900;
					if (w > 200 && h > 200) {
						setWrapSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
					}
				};
				update();
				window.addEventListener('resize', update);
				let ro = null;
				if (el && typeof ResizeObserver === 'function') {
					ro = new ResizeObserver(update);
					ro.observe(el);
				}
				return () => {
					window.removeEventListener('resize', update);
					if (ro) ro.disconnect();
				};
			}, [Boolean(overview?.run || overview?.grill || overview?.liveActivity)]);

			useEffect(() => {
				const el = stageRef.current;
				if (!el) return undefined;
				const update = () => {
					const w = Math.floor(el.clientWidth || 0);
					const h = Math.floor(el.clientHeight || 0);
					if (w > 200 && h > 160) {
						setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
					}
				};
				update();
				if (typeof ResizeObserver === 'function') {
					const ro = new ResizeObserver(update);
					ro.observe(el);
					return () => ro.disconnect();
				}
				window.addEventListener('resize', update);
				return () => window.removeEventListener('resize', update);
			}, [Boolean(overview?.run || overview?.grill || overview?.liveActivity), fullscreen]);

			// Escape key exits fullscreen war-room view
			useEffect(() => {
				if (!fullscreen) return undefined;
				const onKey = (e) => {
					if (e.key === 'Escape') setFullscreen(false);
				};
				window.addEventListener('keydown', onKey);
				return () => window.removeEventListener('keydown', onKey);
			}, [fullscreen]);

			// Interactive wheel handler: Ctrl/Cmd+Wheel & trackpad pinch zoom at cursor; normal scroll never hijacked
			useEffect(() => {
				const vpEl = viewportRef.current;
				if (!vpEl) return undefined;
				const onWheel = (e) => {
					if (e.ctrlKey || e.metaKey) {
						e.preventDefault();
						const rect = vpEl.getBoundingClientRect();
						const mx = e.clientX - rect.left;
						const my = e.clientY - rect.top;
						const cur = viewRef.current;
						const rawFactor = Math.exp(-e.deltaY * 0.008);
						const factor = clampNum(rawFactor, 0.84, 1.19);
						const nextZoom = clampNum(cur.zoom * factor, MIN_ZOOM, MAX_ZOOM);
						if (Math.abs(nextZoom - cur.zoom) < 0.0005) return;
						const ratio = nextZoom / cur.zoom;
						setAnimating(false);
						setView({
							x: mx - (mx - cur.x) * ratio,
							y: my - (my - cur.y) * ratio,
							zoom: nextZoom,
						});
					} else if (fullscreen) {
						// In fullscreen mode (no page behind), plain two-finger trackpad scroll pans smoothly
						e.preventDefault();
						const cur = viewRef.current;
						setAnimating(false);
						setView({
							x: cur.x - e.deltaX,
							y: cur.y - e.deltaY,
							zoom: cur.zoom,
						});
					}
				};
				vpEl.addEventListener('wheel', onWheel, { passive: false });
				return () => vpEl.removeEventListener('wheel', onWheel);
			}, [Boolean(overview?.run || overview?.grill || overview?.liveActivity), fullscreen]);

			// Window pointermove / pointerup for drag-to-pan with >4px click threshold
			useEffect(() => {
				const onMove = (e) => {
					const drag = dragRef.current;
					if (!drag) return;
					const dx = e.clientX - drag.startX;
					const dy = e.clientY - drag.startY;
					if (!drag.moved && Math.hypot(dx, dy) > 4) {
						drag.moved = true;
						setIsDragging(true);
					}
					if (drag.moved) {
						setAnimating(false);
						setView((cur) => ({
							x: drag.origX + dx,
							y: drag.origY + dy,
							zoom: cur.zoom,
						}));
					}
				};
				const onUp = () => {
					const drag = dragRef.current;
					if (!drag) return;
					if (drag.moved) {
						suppressClickUntilRef.current = Date.now() + 200;
					}
					dragRef.current = null;
					setIsDragging(false);
				};
				window.addEventListener('pointermove', onMove);
				window.addEventListener('pointerup', onUp);
				window.addEventListener('pointercancel', onUp);
				return () => {
					window.removeEventListener('pointermove', onMove);
					window.removeEventListener('pointerup', onUp);
					window.removeEventListener('pointercancel', onUp);
				};
			}, []);

			const fitToView = useCallback((animate = true) => {
				const vpEl = viewportRef.current;
				const vpW = vpEl?.clientWidth || stageSizeRef.current.w;
				const vpH = vpEl?.clientHeight || stageSizeRef.current.h;
				const { w: gW, h: gH } = layoutSizeRef.current;
				setAnimating(Boolean(animate));
				setView(computeFitTransform(vpW, vpH, gW, gH));
			}, []);

			const resetTo100 = useCallback((animate = true) => {
				const vpEl = viewportRef.current;
				const vpW = vpEl?.clientWidth || stageSizeRef.current.w;
				const { w: gW } = layoutSizeRef.current;
				setAnimating(Boolean(animate));
				setView({ x: Math.round((vpW - gW) / 2), y: 44, zoom: 1 });
			}, []);

			const zoomByStep = useCallback((mult) => {
				const vpEl = viewportRef.current;
				const vpW = vpEl?.clientWidth || stageSizeRef.current.w;
				const vpH = vpEl?.clientHeight || stageSizeRef.current.h;
				const cx = vpW / 2;
				const cy = vpH / 2;
				const cur = viewRef.current;
				const nextZoom = clampNum(Math.round(cur.zoom * mult * 100) / 100, MIN_ZOOM, MAX_ZOOM);
				const ratio = nextZoom / cur.zoom;
				setAnimating(true);
				setView({
					x: cx - (cx - cur.x) * ratio,
					y: cy - (cy - cur.y) * ratio,
					zoom: nextZoom,
				});
			}, []);

			const handleViewportPointerDown = useCallback((e) => {
				if (e.button !== 0) return;
				if (e.target?.closest?.('.dsh-ap_hud, .dsh-ap_miniBtn, .dsh-ap_subToggle, .dsh-ap_fsHeader')) return;
				dragRef.current = {
					startX: e.clientX,
					startY: e.clientY,
					origX: viewRef.current.x,
					origY: viewRef.current.y,
					moved: false,
				};
			}, []);

			const handleViewportDoubleClick = useCallback(
				(e) => {
					if (e.target?.closest?.('.dsh-ap_hud, .dsh-ap_dagNode, .dsh-ap_subNode, .dsh-ap_apexNode, .dsh-ap_leadNode, button')) return;
					const cur = viewRef.current;
					const vpEl = viewportRef.current;
					const vpW = vpEl?.clientWidth || stageSizeRef.current.w;
					const vpH = vpEl?.clientHeight || stageSizeRef.current.h;
					const { w: gW, h: gH } = layoutSizeRef.current;
					const fit = computeFitTransform(vpW, vpH, gW, gH);
					if (Math.abs(cur.zoom - 1) < 0.06 && fit.zoom < 0.96) {
						fitToView(true);
					} else if (vpEl) {
						const rect = vpEl.getBoundingClientRect();
						const mx = e.clientX - rect.left;
						const my = e.clientY - rect.top;
						const ratio = 1 / cur.zoom;
						setAnimating(true);
						setView({
							x: mx - (mx - cur.x) * ratio,
							y: my - (my - cur.y) * ratio,
							zoom: 1,
						});
					} else {
						resetTo100(true);
					}
				},
				[fitToView, resetTo100],
			);

			// Subscribe to live DSH sessions.list & trigger subagent projection hydration
			useEffect(() => {
				setSessionsSnap(readSessionsSnapshot(hostCtx));
				try {
					const svc = hostCtx?.get?.('sessions');
					if (typeof svc?.refreshSubagents === 'function' && sessionId) {
						svc.refreshSubagents(sessionId).catch(() => {});
					}
					if (typeof svc?.list?.subscribe === 'function') {
						return svc.list.subscribe(() => {
							setSessionsSnap(readSessionsSnapshot(hostCtx));
						});
					}
				} catch {
					// Optional service
				}
				return undefined;
			}, [hostCtx, sessionId]);

			const fetchOverview = useCallback(async (runIdOverride = '', force = false) => {
				if (!sessionId) return;
				try {
					const qs = new URLSearchParams({ sessionId });
					const targetRunId = runIdOverride || selectedRunId;
					if (targetRunId) qs.set('runId', targetRunId);
					if (force) qs.set('force', '1');
					const res = await fetch(`${OVERVIEW_PATH}?${qs.toString()}`, {
						method: 'GET',
						credentials: 'same-origin',
						cache: 'no-store',
					});
					if (!res.ok) return;
					const data = await res.json();
					if (mountedRef.current && data?.ok === true) {
						setOverview(data);
					}
				} catch {
					// Keep last good snapshot
				} finally {
					if (mountedRef.current) setLoading(false);
				}
			}, [sessionId, selectedRunId]);

			const fetchQuota = useCallback(async (force = false) => {
				try {
					const res = await fetch(force ? `${USAGE_PATH}?force=1` : USAGE_PATH, {
						method: 'GET',
						credentials: 'same-origin',
						cache: 'no-store',
					});
					if (!res.ok) return;
					const data = await res.json();
					if (mountedRef.current && data && typeof data === 'object') setUsage(data);
				} catch {
					// Ignore
				}
			}, []);

			useEffect(() => {
				mountedRef.current = true;
				setLoading(true);
				setSelectedRunId('');
				setHoveredTaskId(null);
				setHoveredSubId(null);
				setExpandedOverrides({});
				probedWorkersRef.current = new Set();
				fetchOverview('');
				fetchQuota(false);
				let tickCount = 0;
				const poll = setInterval(() => {
					if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
					tickCount += 1;
					fetchOverview('');
					// Periodically hydrate newly spawned/running subagents & live metrics (~5s cadence)
					if (tickCount % 2 === 0) {
						try {
							const svc = hostCtx?.get?.('sessions');
							if (typeof svc?.refreshSubagents === 'function' && sessionId) {
								svc.refreshSubagents(sessionId).catch(() => {});
							}
						} catch {
							// Optional
						}
						if (mountedRef.current) setLivePollTick((v) => v + 1);
					}
				}, 2500);
				return () => {
					mountedRef.current = false;
					clearInterval(poll);
				};
			}, [sessionId, hostCtx, fetchOverview, fetchQuota]);

			const liveActivity = overview?.liveActivity || null;
			useEffect(() => {
				if (!liveActivity) return undefined;
				setNowMs(Date.now());
				const t = setInterval(() => setNowMs(Date.now()), 1000);
				return () => clearInterval(t);
			}, [Boolean(liveActivity), liveActivity?.startedAt]);

			const handleSyncFleet = useCallback(async () => {
				if (!sessionId || syncing) return;
				setSyncing(true);
				setToast(null);
				try {
					const res = await fetch(SYNC_FLEET_PATH, {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							sessionId,
							runId: overview?.run?.runId || selectedRunId || undefined,
						}),
					});
					const data = await res.json();
					if (!res.ok || data?.ok !== true) {
						setToast({ err: true, text: data?.error || '同步失败' });
						return;
					}
					if (data.overview) setOverview(data.overview);
					try {
						const svc = hostCtx?.get?.('sessions');
						if (typeof svc?.refreshSubagents === 'function' && sessionId) {
							await svc.refreshSubagents(sessionId).catch(() => {});
						}
					} catch {
						// Optional service
					}
					setSessionsSnap(readSessionsSnapshot(hostCtx));
					setToast({
						err: false,
						text:
							data.createdCount > 0
								? `已将 ${data.createdCount} 个 AGY 领航节点入编原生「编队」，切换到「编队」Tab 即可查看并点击钻取。`
								: '所有 AGY 领航节点均已入编原生「编队」。',
					});
				} catch (err) {
					setToast({ err: true, text: `同步请求异常：${err?.message || err}` });
				} finally {
					if (mountedRef.current) setSyncing(false);
				}
			}, [sessionId, syncing, overview?.run?.runId, selectedRunId, hostCtx]);

			// Collect current root session & full descendant tree (depth 1 + depth 2+ grandchildren)
			// Merge server-hydrated overview.descendantMeta so cold depth-2+ grandchildren always get exact names, labels, order & durations
			const rawById = sessionsSnap?.byId && typeof sessionsSnap.byId === 'object' ? sessionsSnap.byId : {};
			const serverDescMeta =
				overview?.descendantMeta && typeof overview.descendantMeta === 'object' ? overview.descendantMeta : {};
			const byId = { ...rawById };
			for (const [cid, dm] of Object.entries(serverDescMeta)) {
				if (!cid || !dm || typeof dm !== 'object') continue;
				if (!byId[cid]) {
					byId[cid] = {
						id: cid,
						parentId: dm.parentId || '',
						origin: 'subagent',
						running: Boolean(dm.running),
						displayTitle: dm.label || dm.name || cid,
						title: dm.label || dm.name || cid,
						createdAt: dm.createdAt || 0,
						updatedAt: dm.createdAt || 0,
					};
				}
			}
			const currentSummary = byId[sessionId] || null;
			const isSubagentView = currentSummary?.origin === 'subagent' && Boolean(currentSummary?.parentId);

			// Walk parentId chain up to the true top-level root session (handles depth-2+ grandchild views)
			let rootAncestorId = currentSummary?.parentId || '';
			if (isSubagentView && rootAncestorId) {
				const seenAnc = new Set([sessionId]);
				let curAnc = rootAncestorId;
				while (curAnc && !seenAnc.has(curAnc)) {
					seenAnc.add(curAnc);
					const ancSummary = byId[curAnc];
					if (ancSummary?.origin === 'subagent' && ancSummary.parentId) {
						curAnc = ancSummary.parentId;
					} else {
						break;
					}
				}
				rootAncestorId = curAnc;
			}

			const run = overview?.run || null;
			const grill = overview?.grill || null;
			const recentRuns = Array.isArray(overview?.recentRuns) ? overview.recentRuns : [];
			const fleetBridge = overview?.fleetBridge || { available: false, unsyncedCount: 0, syncedCount: 0 };

			// Build child short-name, label, and catalog-order lookup across server descendantMeta + client projections
			const catalogNameById = new Map();
			const catalogLabelById = new Map();
			const catalogOrderByParent = new Map();
			for (const [cid, dm] of Object.entries(serverDescMeta)) {
				if (!cid || !dm || typeof dm !== 'object') continue;
				if (typeof dm.name === 'string' && dm.name) catalogNameById.set(cid, dm.name);
				if (typeof dm.label === 'string' && dm.label) catalogLabelById.set(cid, dm.label);
				if (typeof dm.parentId === 'string' && dm.parentId && Number.isFinite(dm.order)) {
					if (!catalogOrderByParent.has(dm.parentId)) catalogOrderByParent.set(dm.parentId, new Map());
					catalogOrderByParent.get(dm.parentId).set(cid, dm.order);
				}
			}
			const ingestCatalog = (summary) => {
				if (!summary || !summary.id) return;
				const rawCatalog = summary?.projectionValues?.subagentCatalog;
				if (!Array.isArray(rawCatalog)) return;
				const orderMap = catalogOrderByParent.get(summary.id) || new Map();
				rawCatalog.forEach((item, idx) => {
					if (item && typeof item.id === 'string') {
						if (!orderMap.has(item.id)) orderMap.set(item.id, idx);
						if (typeof item.name === 'string' && item.name) catalogNameById.set(item.id, item.name);
						if (typeof item.label === 'string' && item.label) catalogLabelById.set(item.id, item.label);
					}
				});
				if (orderMap.size > 0) catalogOrderByParent.set(summary.id, orderMap);
			};
			ingestCatalog(currentSummary);

			const childrenByParentId = new Map();
			for (const s of Object.values(byId)) {
				if (!s || !s.id || !s.parentId || s.parentId === s.id) continue;
				if (!childrenByParentId.has(s.parentId)) childrenByParentId.set(s.parentId, []);
				childrenByParentId.get(s.parentId).push(s);
			}
			const sortChildrenOf = (parentId, list) => {
				const ord = catalogOrderByParent.get(parentId);
				return [...list].sort((a, b) => {
					if (ord) {
						const ia = ord.get(a.id);
						const ib = ord.get(b.id);
						if (ia !== undefined || ib !== undefined) {
							if (ia === undefined) return 1;
							if (ib === undefined) return -1;
							return ia - ib;
						}
					}
					return (a.createdAt || a.updatedAt || 0) - (b.createdAt || b.updatedAt || 0);
				});
			};

			const knownShadowIds = new Set();
			if (grill?.shadowSessionId) knownShadowIds.add(grill.shadowSessionId);
			for (const sh of Array.isArray(run?.shadowSessions) ? run.shadowSessions : []) {
				if (sh?.id) knownShadowIds.add(sh.id);
			}

			const allChildren = sortChildrenOf(sessionId, childrenByParentId.get(sessionId) || []);
			const agyShadowsLive = allChildren.filter((s) => isAgyShadowSession(s, knownShadowIds));
			const dshWorkers = allChildren.filter((s) => !isAgyShadowSession(s, knownShadowIds));

			// Recursive BFS from each depth-1 worker to collect all depth >= 2 grandchildren
			const allDescendants = [];
			const descendantsByWorkerId = new Map();
			const visitedDesc = new Set([sessionId, ...allChildren.map((c) => c.id)]);
			for (const w of dshWorkers) {
				ingestCatalog(w);
				const list = [];
				const queue = sortChildrenOf(w.id, childrenByParentId.get(w.id) || []).map((c) => ({
					summary: c,
					depth: 2,
					directParentId: w.id,
				}));
				while (queue.length > 0) {
					const item = queue.shift();
					const s = item.summary;
					if (!s || !s.id || visitedDesc.has(s.id)) continue;
					if (isAgyShadowSession(s, knownShadowIds)) continue;
					visitedDesc.add(s.id);
					ingestCatalog(s);
					list.push(item);
					allDescendants.push(item);
					const deeper = sortChildrenOf(s.id, childrenByParentId.get(s.id) || []);
					for (const d of deeper) {
						queue.push({ summary: d, depth: item.depth + 1, directParentId: s.id });
					}
				}
				if (list.length > 0) {
					descendantsByWorkerId.set(w.id, list);
				}
			}

			// Recursively hydrate depth-2 grandchild projections for depth-1 workers (once per idle worker + live for running/cataloged workers)
			const workerProbeKey = dshWorkers
				.map((w) => {
					const catLen = Array.isArray(w.projectionValues?.subagentCatalog) ? w.projectionValues.subagentCatalog.length : 0;
					return `${w.id}:${w.running ? 1 : 0}:${catLen}`;
				})
				.join(',');
			useEffect(() => {
				if (isSubagentView || dshWorkers.length === 0) return;
				try {
					const svc = hostCtx?.get?.('sessions');
					if (typeof svc?.refreshSubagents !== 'function') return;
					for (const w of dshWorkers) {
						const hasCat = Array.isArray(w.projectionValues?.subagentCatalog) && w.projectionValues.subagentCatalog.length > 0;
						const firstProbe = !probedWorkersRef.current.has(w.id);
						if (firstProbe || w.running || hasCat) {
							probedWorkersRef.current.add(w.id);
							svc.refreshSubagents(w.id).catch(() => {});
						}
					}
				} catch {
					// Optional service
				}
			}, [hostCtx, isSubagentView, workerProbeKey, livePollTick]);

			// Optionally hydrate rich lead + depth-1 + depth-2+ metrics (tokens, ¥ cost, steps, duration, context %)
			// from @local/dsh-context's warm cache when installed (fails silently if absent).
			const hasActiveExecution = Boolean(
				currentSummary?.running ||
					dshWorkers.some((w) => w.running) ||
					allDescendants.some((d) => d.summary?.running) ||
					run?.phase === 'executing' ||
					run?.phase === 'needs_fix',
			);
			const metricsIdsKey = [
				sessionId,
				...dshWorkers.map((w) => `${w.id}:${w.updatedAt || 0}:${w.running ? 1 : 0}`),
				...allDescendants.map((d) => `${d.summary.id}:${d.summary.updatedAt || 0}:${d.summary.running ? 1 : 0}`),
			]
				.filter(Boolean)
				.join(',');
			const metricsLiveEpoch = hasActiveExecution ? livePollTick : 0;
			useEffect(() => {
				if (!metricsIdsKey) return undefined;
				const ids = [sessionId, ...dshWorkers.map((w) => w.id), ...allDescendants.map((d) => d.summary.id)].filter(Boolean);
				let cancelled = false;
				(async () => {
					try {
						const next = {};
						// Chunk into batches of <= 64 to respect dsh-context's MAX_HEAD_IDS = 64 limit on mega-swarms
						for (let i = 0; i < ids.length; i += 64) {
							if (cancelled) return;
							const chunk = ids.slice(i, i + 64);
							const res = await fetch('/api/dsh-context/heads', {
								method: 'POST',
								credentials: 'same-origin',
								headers: { 'Content-Type': 'application/json' },
								body: JSON.stringify({ ids: chunk }),
							});
							if (!res.ok || cancelled) continue;
							const raw = await res.json();
							const table = raw && typeof raw === 'object' ? (raw.value || raw.heads || raw.data || raw) : null;
							if (!table || typeof table !== 'object' || cancelled) continue;
							for (const id of chunk) {
								const entry = table[id];
								if (entry && typeof entry === 'object') {
									const head = entry.head && typeof entry.head === 'object' ? entry.head : entry;
									if (head && typeof head === 'object') next[id] = head;
								}
							}
						}
						if (Object.keys(next).length > 0 && mountedRef.current) {
							setWorkerHeads((prev) => ({ ...prev, ...next }));
						}
					} catch {
						// @local/dsh-context not installed or unreachable — fallback cleanly to sessions.list
					}
				})();
				return () => {
					cancelled = true;
				};
			}, [metricsIdsKey, metricsLiveEpoch]);

			const tasks = Array.isArray(run?.plan?.tasks) ? run.plan.tasks : [];
			const { workerByTag, unmatchedWorkers, workerTagById } = matchWorkersToPlannedTasks(
				tasks,
				dshWorkers,
				catalogNameById,
				catalogLabelById,
			);
			const skippedTaskSet = new Set(Array.isArray(run?.skippedTaskIds) ? run.skippedTaskIds.map((id) => String(id).toUpperCase()) : []);
			const waveCheckpoints = Array.isArray(run?.waveCheckpoints) ? run.waveCheckpoints : [];
			const checkpointByWave = new Map(waveCheckpoints.map((cp) => [Number(cp.wave), cp]));
			const checkpointDoneTaskSet = new Set();
			for (const cp of waveCheckpoints) {
				if (Array.isArray(cp.completedTaskIds)) {
					for (const id of cp.completedTaskIds) checkpointDoneTaskSet.add(String(id).toUpperCase());
				}
			}
			const amendments = Array.isArray(run?.amendments) ? run.amendments : [];
			const planAlerts = Array.isArray(run?.planAlerts) ? run.planAlerts : [];
			const checkpointReviews = Array.isArray(run?.checkpointReviews) ? run.checkpointReviews : [];
			const pendingSteer = run?.pendingSteer && run.pendingSteer.status === 'pending' ? run.pendingSteer : null;
			const effectiveSteerText = pendingSteer
				? steerDraft.id === pendingSteer.id
					? steerDraft.text
					: pendingSteer.steerPrompt || ''
				: '';
			const pendingSteerAmendment = pendingSteer?.suggestedAmendment || null;
			const hasSteerAmendmentChanges = Boolean(
				pendingSteerAmendment &&
					((Array.isArray(pendingSteerAmendment.drop_task_ids) && pendingSteerAmendment.drop_task_ids.length > 0) ||
						(Array.isArray(pendingSteerAmendment.acceptance_criteria) && pendingSteerAmendment.acceptance_criteria.length > 0) ||
						(Number(pendingSteerAmendment.milestone_stop_after_wave) > 0) ||
						Boolean(pendingSteerAmendment.notes)),
			);
			const submitSteerAction = async (actionName) => {
				if (!pendingSteer || !run?.runId || steerSubmitting) return;
				setSteerSubmitting(true);
				try {
					const payload = {
						sessionId,
						runId: run.runId,
						steerId: pendingSteer.id,
						action: actionName,
						...(actionName === 'send'
							? {
									message: effectiveSteerText,
									delivery: steerDelivery,
									applyAmendment: steerApplyAmendment && hasSteerAmendmentChanges,
							  }
							: {}),
					};
					const res = await fetch(STEER_PATH, {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(payload),
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok || data?.ok !== true) {
						setToast({
							err: true,
							text: data?.code === 'AGENT_NOT_ACTIVE'
								? `${data.error || '会话未活跃，请复制指令手工发送'}`
								: data?.error || `操作失败 (HTTP ${res.status})`,
						});
						return;
					}
					setToast({
						err: false,
						text: actionName === 'dismiss'
							? '已忽略本次体检建议，继续执行后续波次'
							: `${steerDelivery === 'steer' ? '已立即插队注入纠偏指令' : '已排队发送纠偏指令'}${data.amendmentApplied ? '（已同步修订计划合同）' : ''}`,
					});
					setSteerDraft({ id: '', text: '' });
					if (data.overview) setOverview(data.overview);
					fetchOverview(run.runId, true);
				} catch (err) {
					setToast({ err: true, text: `发送纠偏失败：${err?.message || String(err)}` });
				} finally {
					setSteerSubmitting(false);
				}
			};
			const copySteerText = async () => {
				try {
					if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
						await navigator.clipboard.writeText(effectiveSteerText);
					} else if (typeof document !== 'undefined') {
						const ta = document.createElement('textarea');
						ta.value = effectiveSteerText;
						document.body.appendChild(ta);
						ta.select();
						document.execCommand?.('copy');
						ta.remove();
					}
					setToast({ err: false, text: '已复制纠偏指令到剪贴板' });
				} catch {
					setToast({ err: true, text: '复制失败，请手动全选文本复制' });
				}
			};
			let effectiveStopWave = Number(run?.plan?.milestone_stop_after_wave) || 0;
			for (const am of amendments) {
				if (Number.isInteger(am?.milestone_stop_after_wave) && am.milestone_stop_after_wave >= 0) {
					effectiveStopWave = am.milestone_stop_after_wave;
				}
			}

			const wavesMap = new Map();
			for (const t of tasks) {
				const wNum = Number(t.wave) || 1;
				if (!wavesMap.has(wNum)) wavesMap.set(wNum, []);
				wavesMap.get(wNum).push(t);
			}
			const sortedWaves = [...wavesMap.entries()].sort((a, b) => a[0] - b[0]);

			const shadowByRole = {
				grill:
					(run?.shadowSessions || []).find((s) => s.role === 'grill') ||
					(grill?.shadowSessionId ? { id: grill.shadowSessionId, name: grill.shadowName || 'agy-grill', role: 'grill' } : null),
				architect: (run?.shadowSessions || []).find((s) => s.role === 'architect') || null,
				auditors: (run?.shadowSessions || []).filter((s) => s.role === 'auditor'),
			};

			// Compute real aggregated metrics for Lead + depth-1 workers + depth-2+ grandchildren
			const leadMetrics = extractSessionMetrics(currentSummary, true, workerHeads[sessionId] || null);
			let swarmTokens = leadMetrics.tokens;
			let swarmCostUsd = leadMetrics.costUsd ?? 0;
			let hasAnyCost = leadMetrics.costUsd !== null;
			let swarmSteps = leadMetrics.steps ?? 0;
			let hasAnySteps = leadMetrics.steps !== null;
			const workerMetricsById = new Map();
			for (const w of dshWorkers) {
				const m = extractSessionMetrics(w, false, workerHeads[w.id] || null, serverDescMeta[w.id] || null);
				workerMetricsById.set(w.id, m);
				swarmTokens += m.tokens;
				if (m.costUsd !== null) {
					swarmCostUsd += m.costUsd;
					hasAnyCost = true;
				}
				if (m.steps !== null) {
					swarmSteps += m.steps;
					hasAnySteps = true;
				}
			}
			for (const d of allDescendants) {
				const s = d.summary;
				const m = extractSessionMetrics(s, false, workerHeads[s.id] || null, serverDescMeta[s.id] || null);
				workerMetricsById.set(s.id, m);
				swarmTokens += m.tokens;
				if (m.costUsd !== null) {
					swarmCostUsd += m.costUsd;
					hasAnyCost = true;
				}
				if (m.steps !== null) {
					swarmSteps += m.steps;
					hasAnySteps = true;
				}
			}

			const runningWorkersCount =
				dshWorkers.filter((w) => w.running).length + allDescendants.filter((d) => d.summary?.running).length;
			const phaseMeta = phaseBadgeMeta(run?.phase, liveActivity?.kind);
			const geminiGroup =
				(Array.isArray(usage?.groups) ? usage.groups : []).find((g) => /gemini/i.test(g.name || '')) ||
				usage?.groups?.[0] ||
				null;

			// Map depth-2+ grandchildren to their parent layout node IDs (T1..TN or EXTRA-i) with auto-expand when total <= 8
			const defaultSubsExpanded = allDescendants.length <= 8;
			const isParentExpanded = (nodeId) =>
				Object.prototype.hasOwnProperty.call(expandedOverrides, nodeId)
					? Boolean(expandedOverrides[nodeId])
					: defaultSubsExpanded;
			const toggleParentExpanded = useCallback(
				(nodeId) => {
					setExpandedOverrides((prev) => {
						const cur = Object.prototype.hasOwnProperty.call(prev, nodeId) ? Boolean(prev[nodeId]) : defaultSubsExpanded;
						return { ...prev, [nodeId]: !cur };
					});
				},
				[defaultSubsExpanded],
			);

			const totalSubsByNodeId = new Map();
			const expandedSubsByNodeId = new Map();
			const buildSubItems = (workerId, parentNodeId) => {
				const rawList = descendantsByWorkerId.get(workerId);
				if (!rawList || rawList.length === 0) return [];
				return rawList.map((entry, idx) => {
					const s = entry.summary;
					const shortName =
						catalogNameById.get(s.id) ||
						s.projectionValues?.subagent?.name ||
						s.projections?.subagent?.name ||
						`sub-${idx + 1}`;
					const label =
						catalogLabelById.get(s.id) ||
						s.projectionValues?.subagent?.label ||
						s.projections?.subagent?.label ||
						s.title ||
						s.displayTitle ||
						shortName;
					return {
						id: `SUB-${s.id}`,
						sessionId: s.id,
						parentNodeId,
						depth: entry.depth,
						directParentId: entry.directParentId,
						summary: s,
						shortName,
						label,
					};
				});
			};
			for (const t of tasks) {
				const tid = String(t.id || '').toUpperCase();
				const w = workerByTag.get(tid);
				if (!w) continue;
				const subItems = buildSubItems(w.id, tid);
				if (subItems.length > 0) {
					totalSubsByNodeId.set(tid, subItems);
					if (isParentExpanded(tid)) expandedSubsByNodeId.set(tid, subItems);
				}
			}
			unmatchedWorkers.forEach((w, idx) => {
				const eid = `EXTRA-${idx + 1}`;
				const subItems = buildSubItems(w.id, eid);
				if (subItems.length > 0) {
					totalSubsByNodeId.set(eid, subItems);
					if (isParentExpanded(eid)) expandedSubsByNodeId.set(eid, subItems);
				}
			});
			const expandedParentsSig = [...expandedSubsByNodeId.entries()]
				.map(([k, v]) => `${k}:${v.length}`)
				.sort()
				.join(',');

			const audits = Array.isArray(run?.audits) ? run.audits : [];
			const hasAuditLoop = audits.length > 0 || liveActivity?.kind === 'auditing';
			const hasGraphData = Boolean(!isSubagentView && (run || grill || liveActivity));

			// Compute SVG DAG layout BEFORE early returns so Auto-Fit effect keeps strict React hook order
			const { reduced: reducedEdges, rawEdges } = reduceTransitiveEdges(tasks);
			const stageBaseW = Math.max(760, Math.min(1140, (stageSize.w || wrapSize.w || 1080) - 8));
			const layout = computeCommandGraphLayout({
				canvasW: stageBaseW,
				sortedWaves,
				unmatchedWorkers,
				hasAuditLoop,
				expandedSubsByNodeId,
			});
			layoutSizeRef.current = { w: layout.width, h: layout.height };

			// Option A (Smart Auto Fit-to-View, capped at 100%):
			// Small DAGs render crisp at 100%; larger multi-wave DAGs auto-fit cleanly above the floating composer.
			const maxNormalStageH = Math.max(410, Math.min(760, Math.floor((wrapSize.h || 900) - 345)));
			const normalStageH = Math.max(400, Math.min(maxNormalStageH, layout.height + 68));
			const autoFitKey = hasGraphData
				? `${sessionId}|${run?.runId || ''}|${fullscreen ? 'fs' : 'norm'}|${tasks.length}|${unmatchedWorkers.length}|${expandedParentsSig}|${hasAuditLoop ? 1 : 0}|${Math.round(stageSize.w / 20)}x${Math.round(stageSize.h / 20)}`
				: '';

			useEffect(() => {
				if (!hasGraphData || !autoFitKey) return;
				if (autoFitKeyRef.current === autoFitKey) return;
				const vpEl = viewportRef.current;
				const vpW = vpEl?.clientWidth || stageSize.w;
				const vpH = vpEl?.clientHeight || (fullscreen ? window.innerHeight - 28 : normalStageH);
				if (vpW < 220 || vpH < 180) return;
				autoFitKeyRef.current = autoFitKey;
				setAnimating(false);
				setView(computeFitTransform(vpW, vpH, layout.width, layout.height));
			}, [hasGraphData, autoFitKey, stageSize.w, stageSize.h, fullscreen, normalStageH, layout.width, layout.height]);

			if (isSubagentView) {
				const isGrandchildView = Boolean(rootAncestorId && currentSummary?.parentId && rootAncestorId !== currentSummary.parentId);
				return h(
					'div',
					{ className: 'dsh-ap_cmdWrap' },
					h(
						'div',
						{ className: 'dsh-ap_emptyBox' },
						h(
							'div',
							{ className: 'dsh-ap_titleInline', style: { fontSize: '15px', fontWeight: 700, marginBottom: '6px' } },
							h(AgyLogoIcon, { size: 17 }),
							h('span', null, isGrandchildView ? '当前位于二层孙智能体会话' : '当前位于子 Agent 会话'),
						),
						h(
							'div',
							{ style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary,#64748b)', marginBottom: '12px' } },
							'领航全景指挥台归属于顶层主控会话。点击下方按钮返回主控俯视整支蜂群：',
						),
						h(
							'div',
							{ style: { display: 'flex', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' } },
							h(
								'button',
								{
									type: 'button',
									className: 'dsh-ap_syncBtn',
									onClick: () => openSessionInWorkspace(hostCtx, rootAncestorId || currentSummary.parentId),
								},
								'← 返回主控会话的领航全景',
							),
							isGrandchildView &&
								h(
									'button',
									{
										type: 'button',
										className: 'dsh-ap_ghostBtn',
										onClick: () => openSessionInWorkspace(hostCtx, currentSummary.parentId),
									},
									'↑ 返回直接父节点',
								),
						),
					),
				);
			}

			if (loading && !overview) {
				return h(
					'div',
					{ className: 'dsh-ap_cmdWrap' },
					h('div', { className: 'dsh-ap_emptyBox' }, '正在加载 AGY 领航全景与实时蜂群拓扑...'),
				);
			}

			if (!run && !grill && !liveActivity) {
				return h(
					'div',
					{ className: 'dsh-ap_cmdWrap' },
					h(
						'div',
						{ className: 'dsh-ap_emptyBox' },
						h(
							'div',
							{ className: 'dsh-ap_titleInline', style: { fontSize: '16px', fontWeight: 700, marginBottom: '6px' } },
							h(AgyLogoIcon, { size: 18 }),
							h('span', null, 'AGY 领航全景 · 待命'),
						),
						h(
							'div',
							{ style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary,#64748b)', marginBottom: '12px', lineHeight: 1.55 } },
							'当前会话尚未启动 AGY 领航任务。打开输入框右侧的「AGY 领航」开关，或直接发送 `/grill-run <需求>` / `/team-run <需求>`，这里将以单屏拓扑图实时呈现「AGY 顶层领航官 → DSH 主控 → Wave 依赖 DAG 蜂群 → 终审闭环」。',
						),
						h(
							'div',
							{ style: { display: 'flex', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' } },
							h(
								'span',
								{ className: 'dsh-ap_badge', 'data-tone': overview?.mode === 'off' ? 'muted' : 'blue' },
								`当前模式：${overview?.mode === 'auto' ? '全自动⚡' : overview?.mode === 'confirm' ? '确认模式' : '关闭'}`,
							),
							h('span', { className: 'dsh-ap_badge' }, `规划模型：${overview?.config?.planModel || 'gemini-4-neon-xhigh'}`),
							dshWorkers.length > 0 &&
								h('span', { className: 'dsh-ap_badge', 'data-tone': 'green' }, `当前会话已有 ${dshWorkers.length} 个 DSH 子 Agent`),
						),
					),
				);
			}

			const grillDone = Boolean(grill?.status === 'ready' || run?.plan);
			const planDone = Boolean(run?.plan);
			const confirmDone = Boolean(run && !['planning', 'awaiting_confirmation', 'failed', 'cancelled'].includes(run.phase));
			const latestAudit = audits.length > 0 ? audits[audits.length - 1] : null;
			const auditState =
				liveActivity?.kind === 'auditing'
					? 'active'
					: latestAudit?.verdict === 'PASS'
						? 'done'
						: latestAudit?.verdict === 'NEEDS_FIX'
							? 'warn'
							: 'idle';
			const lineageSet = hoveredTaskId ? computeLineageSet(hoveredTaskId, rawEdges) : null;

			// Identify Wave-root nodes (nodes with no incoming reduced edge) for Lead fan-out curves
			const hasIncoming = new Set(reducedEdges.map((e) => e.to));
			const fanoutTargets = [];
			for (const pos of layout.nodePos.values()) {
				if (pos.item.kind === 'task' && !hasIncoming.has(pos.id)) {
					fanoutTargets.push(pos);
				} else if (pos.item.kind === 'extra' && sortedWaves.length === 0) {
					fanoutTargets.push(pos);
				}
			}

			const auditLoopColor =
				liveActivity?.kind === 'auditing'
					? '#7c3aed'
					: latestAudit?.verdict === 'PASS'
						? '#10b981'
						: '#f59e0b';
			const auditLoopTone =
				liveActivity?.kind === 'auditing'
					? 'purple'
					: latestAudit?.verdict === 'PASS'
						? 'green'
						: 'amber';
			const auditLoopLabel =
				liveActivity?.kind === 'auditing'
					? '终审中…'
					: latestAudit
						? `终审 R${latestAudit.round} ${latestAudit.verdict}${Number.isFinite(latestAudit.score) ? ` · ${latestAudit.score}` : ''}`
						: '终审回传';

			const shortDir = String(run?.workDir || run?.originCwd || currentSummary?.cwd || '').replace(
				/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/,
				'~',
			);
			const leadMetricParts = [];
			if (leadMetrics.tokens > 0) leadMetricParts.push(formatCompactTokens(leadMetrics.tokens));
			if (leadMetrics.costUsd !== null) leadMetricParts.push(formatCnyFromUsd(leadMetrics.costUsd));
			if (leadMetrics.durationMs) leadMetricParts.push(formatDurationMs(leadMetrics.durationMs));
			if (leadMetrics.steps !== null && leadMetrics.steps > 0) leadMetricParts.push(`${leadMetrics.steps} 步`);

			const swarmTotalParts = [];
			if (swarmTokens > 0) swarmTotalParts.push(formatCompactTokens(swarmTokens));
			if (hasAnyCost && swarmCostUsd > 0) swarmTotalParts.push(formatCnyFromUsd(swarmCostUsd));
			if (hasAnySteps && swarmSteps > 0) swarmTotalParts.push(`${swarmSteps} 步`);

			const zoomPct = Math.round(view.zoom * 100);
			const gridStep = Math.max(10, Math.round(20 * view.zoom * 10) / 10);

			const graphStageEl = h(
				'section',
				{
					ref: stageRef,
					className: 'dsh-ap_graphCard',
					'data-fullscreen': fullscreen ? 'true' : 'false',
					style: {
						height: fullscreen ? undefined : `${normalStageH}px`,
						backgroundSize: `${gridStep}px ${gridStep}px`,
						backgroundPosition: `${Math.round(view.x)}px ${Math.round(view.y)}px`,
					},
				},
				// Fullscreen compact top-left title pill
				fullscreen &&
					h(
						'div',
						{ className: 'dsh-ap_fsHeader' },
						h('span', { className: 'dsh-ap_titleInline' }, h(AgyLogoIcon, { size: 15 }), h('span', null, 'AGY 领航全景')),
						h('span', { className: 'dsh-ap_badge', 'data-tone': phaseMeta.tone }, phaseMeta.label),
						swarmTotalParts.length > 0 && h('span', { className: 'dsh-ap_badge' }, `总计 ${swarmTotalParts.join(' · ')}`),
					),

				// Floating Zoom / Fit / Fullscreen HUD (top-right)
				h(
					'div',
					{ className: 'dsh-ap_hud', role: 'toolbar', 'aria-label': '画布缩放与视图控制' },
					h(
						'button',
						{
							type: 'button',
							className: 'dsh-ap_hudBtn',
							title: '缩小 (⌘/Ctrl + 滚轮)',
							'aria-label': '缩小',
							onClick: () => zoomByStep(1 / 1.18),
						},
						'−',
					),
					h(
						'button',
						{
							type: 'button',
							className: 'dsh-ap_hudBtn',
							'data-active': Math.abs(view.zoom - 1) < 0.02 ? 'true' : 'false',
							title: '点击恢复 100% 原始尺寸',
							onClick: () => resetTo100(true),
						},
						`${zoomPct}%`,
					),
					h(
						'button',
						{
							type: 'button',
							className: 'dsh-ap_hudBtn',
							title: '放大 (⌘/Ctrl + 滚轮)',
							'aria-label': '放大',
							onClick: () => zoomByStep(1.18),
						},
						'+',
					),
					h('span', { className: 'dsh-ap_hudSep', 'aria-hidden': 'true' }),
					h(
						'button',
						{
							type: 'button',
							className: 'dsh-ap_hudBtn',
							title: '一键将全量波次适配进当前一屏',
							onClick: () => fitToView(true),
						},
						'⊡ 适配全貌',
					),
					h(
						'button',
						{
							type: 'button',
							className: 'dsh-ap_hudBtn',
							'data-active': fullscreen ? 'true' : 'false',
							title: fullscreen ? '退出全屏战情室 (Esc)' : '全屏战情室视图 (Esc 退出)',
							onClick: () => setFullscreen((v) => !v),
						},
						fullscreen ? '✕ 退出全屏' : '⛶ 全屏',
					),
				),

				// Subtle bottom-left gesture hint
				h(
					'div',
					{ className: 'dsh-ap_canvasHint' },
					fullscreen
						? '拖拽或双指滑动平移 · 双指捏合 / ⌘+滚轮 缩放 · 双击切换 100% · Esc 退出'
						: '拖拽平移 · 双指捏合 / ⌘+滚轮 缩放 · 双击切换全貌/100%',
				),

				// Interactive Pan & Zoom Viewport
				h(
					'div',
					{
						ref: viewportRef,
						className: 'dsh-ap_viewport',
						'data-dragging': isDragging ? 'true' : 'false',
						onPointerDown: handleViewportPointerDown,
						onDoubleClick: handleViewportDoubleClick,
					},
					h(
						'div',
						{
							className: 'dsh-ap_canvas',
							style: {
								width: `${layout.width}px`,
								height: `${layout.height}px`,
								transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})`,
								transition: animating ? 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none',
							},
						},
							// ── SVG Edge Layer ──
							h(
								'svg',
								{
									className: 'dsh-ap_svg',
									width: layout.width,
									height: layout.height,
									viewBox: `0 0 ${layout.width} ${layout.height}`,
									'aria-hidden': 'true',
								},
								h(
									'defs',
									null,
									h(
										'linearGradient',
										{ id: 'dsh-ap-trunk-grad', x1: '0', y1: '0', x2: '0', y2: '1' },
										h('stop', { offset: '0%', stopColor: '#3b82f6' }),
										h('stop', { offset: '100%', stopColor: '#10b981' }),
									),
									h(
										'marker',
										{
											id: 'dsh-ap-audit-arrow',
											viewBox: '0 0 10 10',
											refX: '8',
											refY: '5',
											markerWidth: '6',
											markerHeight: '6',
											orient: 'auto-start-reverse',
										},
										h('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: auditLoopColor }),
									),
								),

								// Tier 0 -> Tier 1 Trunk
								h('path', {
									d: `M ${layout.apex.cx} ${layout.apex.y + layout.apex.h} L ${layout.lead.cx} ${layout.lead.y}`,
									fill: 'none',
									stroke: 'url(#dsh-ap-trunk-grad)',
									strokeWidth: 2.2,
									className: liveActivity ? 'dsh-ap_flowEdge' : undefined,
								}),
								h('circle', { cx: layout.apex.cx, cy: layout.apex.y + layout.apex.h, r: 3, fill: '#3b82f6' }),
								h('circle', { cx: layout.lead.cx, cy: layout.lead.y, r: 3, fill: '#10b981' }),

								// Tier 1 -> Root Wave Fan-out Curves
								fanoutTargets.map((target) => {
									const d = buildEdgePath(layout.lead, target);
									const lit = !lineageSet || lineageSet.has(target.id);
									return h(
										'g',
										{ key: `fan-${target.id}` },
										h('path', {
											d,
											fill: 'none',
											stroke: target.color,
											strokeWidth: lit && lineageSet ? 2.2 : 1.7,
											strokeOpacity: lit ? 0.78 : 0.16,
											className: runningWorkersCount > 0 ? 'dsh-ap_edge dsh-ap_flowEdge' : 'dsh-ap_edge',
										}),
										h('circle', { cx: target.cx, cy: target.y, r: 2.6, fill: target.color, fillOpacity: lit ? 0.9 : 0.2 }),
									);
								}),

								// Transitively Reduced Wave Dependency DAG Curves
								reducedEdges.map((edge) => {
									const from = layout.nodePos.get(edge.from);
									const to = layout.nodePos.get(edge.to);
									if (!from || !to) return null;
									const d = buildEdgePath(from, to);
									const isSkip = Math.abs((to.waveNum || 1) - (from.waveNum || 1)) > 1;
									const isLit = !lineageSet || (lineageSet.has(edge.from) && lineageSet.has(edge.to));
									const strokeColor = lineageSet && isLit ? '#2563eb' : to.color;
									return h(
										'g',
										{ key: `dag-${edge.from}-${edge.to}` },
										h('path', {
											d,
											fill: 'none',
											stroke: strokeColor,
											strokeWidth: lineageSet && isLit ? 2.4 : isSkip ? 1.3 : 1.65,
											strokeOpacity: lineageSet ? (isLit ? 0.95 : 0.12) : isSkip ? 0.42 : 0.62,
											strokeDasharray: isSkip ? '4 3' : undefined,
											className: 'dsh-ap_edge',
										}),
										h('circle', {
											cx: from.cx,
											cy: from.y + from.h,
											r: 2.2,
											fill: strokeColor,
											fillOpacity: lineageSet ? (isLit ? 0.95 : 0.12) : 0.6,
										}),
										h('circle', {
											cx: to.cx,
											cy: to.y,
											r: 2.6,
											fill: strokeColor,
											fillOpacity: lineageSet ? (isLit ? 0.95 : 0.12) : 0.78,
										}),
									);
								}),

								// Parent -> Expanded Depth-2+ Grandchild Sub-Branch Curves
								Array.isArray(layout.subEdges) &&
									layout.subEdges.map((se) => {
										const isLit = hoveredSubId
											? hoveredSubId === se.subId
											: !lineageSet || lineageSet.has(se.parentNodeId);
										const strokeColor = lineageSet && isLit ? '#4f46e5' : se.color;
										return h(
											'g',
											{ key: `sub-edge-${se.id}` },
											h('path', {
												d: se.pathD,
												fill: 'none',
												stroke: strokeColor,
												strokeWidth: isLit && (lineageSet || hoveredSubId) ? 2.1 : se.running ? 1.9 : 1.45,
												strokeOpacity: lineageSet || hoveredSubId ? (isLit ? 0.92 : 0.14) : 0.72,
												strokeDasharray: se.running ? '5 4' : undefined,
												className: se.running ? 'dsh-ap_edge dsh-ap_flowEdge' : 'dsh-ap_edge',
											}),
											h('circle', {
												cx: se.sourceX,
												cy: se.sourceY,
												r: 2.2,
												fill: strokeColor,
												fillOpacity: lineageSet || hoveredSubId ? (isLit ? 0.95 : 0.14) : 0.72,
											}),
											h('circle', {
												cx: se.targetX,
												cy: se.targetY,
												r: 2.5,
												fill: strokeColor,
												fillOpacity: lineageSet || hoveredSubId ? (isLit ? 0.95 : 0.14) : 0.85,
											}),
										);
									}),

								// Left-Gutter Command Dispatch Curves (Lead -> Appended / Follow-up Subagents e.g. T7)
								Array.isArray(layout.extraEdges) &&
									layout.extraEdges.map((ee) => {
										const eeLit = !lineageSet || lineageSet.has(ee.id);
										return h(
											'g',
											{ key: `extra-edge-${ee.id}` },
											h('path', {
												d: ee.pathD,
												fill: 'none',
												stroke: '#06b6d4',
												strokeWidth: lineageSet && eeLit ? 2.2 : ee.running ? 2.1 : 1.65,
												strokeOpacity: lineageSet ? (eeLit ? 0.95 : 0.18) : 0.78,
												strokeDasharray: '5 4',
												className: ee.running ? 'dsh-ap_edge dsh-ap_flowEdge' : 'dsh-ap_edge',
											}),
											h('circle', {
												cx: ee.targetX,
												cy: ee.targetY,
												r: 2.8,
												fill: '#06b6d4',
												fillOpacity: lineageSet ? (eeLit ? 0.95 : 0.2) : 0.9,
											}),
										);
									}),

								// Closed-Loop Right-Margin Audit Feedback Arc
								layout.auditArc &&
									h('path', {
										d: layout.auditArc.pathD,
										fill: 'none',
										stroke: auditLoopColor,
										strokeWidth: 2,
										strokeOpacity: 0.78,
										strokeDasharray: liveActivity?.kind === 'auditing' ? '6 5' : '5 4',
										markerEnd: 'url(#dsh-ap-audit-arrow)',
										className: liveActivity?.kind === 'auditing' ? 'dsh-ap_flowEdge' : undefined,
									}),
							),

							// Trunk midpoint pill
							h(
								'div',
								{
									className: 'dsh-ap_edgePill',
									style: {
										left: `${layout.apex.cx}px`,
										top: `${Math.round(layout.apex.y + layout.apex.h + (layout.lead.y - (layout.apex.y + layout.apex.h)) / 2)}px`,
									},
								},
								planDone ? `▼ 下发 ${sortedWaves.length} 波 · ${tasks.length} 任务` : '▼ 指挥调度',
							),

							// Right-margin audit feedback label
							layout.auditArc &&
								h(
									'div',
									{
										className: 'dsh-ap_loopPill',
										'data-tone': auditLoopTone,
										style: { left: `${layout.auditArc.labelX}px`, top: `${layout.auditArc.labelY}px` },
									},
									auditLoopLabel,
								),

							// ── TIER 0: COMPACT AGY APEX COMMANDER NODE ──
							h(
								'div',
								{
									className: 'dsh-ap_apexNode',
									'data-busy': liveActivity ? 'true' : 'false',
									style: {
										left: `${layout.apex.x}px`,
										top: `${layout.apex.y}px`,
										width: `${layout.apex.w}px`,
										height: `${layout.apex.h}px`,
									},
								},
								h(
									'div',
									{ className: 'dsh-ap_apexRow1' },
									h(
										'div',
										{ className: 'dsh-ap_apexLeft' },
										h('span', { className: 'dsh-ap_apexAvatar', title: 'AGY' }, h(AgyLogoIcon, { size: 16 })),
										h('span', { className: 'dsh-ap_apexTitle' }, 'AGY 顶层领航官'),
										h(
											'span',
											{ className: 'dsh-ap_badge', 'data-tone': 'purple' },
											run?.planModel || grill?.planModel || overview?.config?.planModel || 'gemini-4-neon-xhigh',
										),
										liveActivity &&
											h(
												'span',
												{ className: 'dsh-ap_badge', 'data-tone': 'blue' },
												`${stageTitle(liveActivity.kind)} ${formatElapsed(liveActivity.startedAt, nowMs)}`,
											),
										h(
											'span',
											{
												className: 'dsh-ap_apexOneLine',
												title: run?.plan?.summary || grill?.intentBrief?.goal || '',
											},
											liveActivity
												? liveActivity.lastProgress
												: run?.plan?.summary || grill?.intentBrief?.goal || '只读扫库 · 架构拆解 · 独立终审',
										),
									),
									run?.plan?.summary &&
										h(
											'button',
											{
												type: 'button',
												className: 'dsh-ap_miniBtn',
												onClick: () => setShowSummaryBox((v) => !v),
											},
											showSummaryBox ? '收起摘要' : '摘要 ▾',
										),
								),
								h(
									'div',
									{ className: 'dsh-ap_pipeRow' },
									// Pill 1: Grill
									h(
										'div',
										{
											className: 'dsh-ap_pipePill',
											'data-state': liveActivity?.kind === 'grilling' ? 'active' : grill ? (grillDone ? 'done' : 'active') : 'idle',
										},
										h(
											'div',
											{ className: 'dsh-ap_pipeHead' },
											h('span', { className: 'dsh-ap_pipeName' }, '① 拷问'),
											h(
												'span',
												{ className: 'dsh-ap_pipeVal', 'data-tone': grill ? (grillDone ? 'green' : 'blue') : 'muted' },
												grill ? `${grill.round}/${grill.maxRounds} 轮` : '跳过',
											),
										),
										h(
											'div',
											{ className: 'dsh-ap_pipeActions' },
											shadowByRole.grill?.id &&
												h(
													'button',
													{
														type: 'button',
														className: 'dsh-ap_miniBtn',
														onClick: () => {
															setFullscreen(false);
															openSessionInWorkspace(hostCtx, shadowByRole.grill.id);
														},
													},
													'轨迹 ↗',
												),
											grill
												? h(
														'button',
														{
															type: 'button',
															className: 'dsh-ap_miniBtn',
															onClick: () => setShowGrillDetails((v) => !v),
														},
														showGrillDetails ? '收起' : '规格书',
													)
												: h('span', { className: 'dsh-ap_pipeSub' }, '直出规划'),
										),
									),
									// Pill 2: Architect Plan
									h(
										'div',
										{
											className: 'dsh-ap_pipePill',
											'data-state': liveActivity?.kind === 'planning' ? 'active' : planDone ? 'done' : 'idle',
										},
										h(
											'div',
											{ className: 'dsh-ap_pipeHead' },
											h('span', { className: 'dsh-ap_pipeName' }, '② 拆解'),
											h(
												'span',
												{ className: 'dsh-ap_pipeVal', 'data-tone': planDone ? 'green' : liveActivity?.kind === 'planning' ? 'blue' : 'muted' },
												planDone ? `${sortedWaves.length}波·${tasks.length}任务` : '等待中',
											),
										),
										h(
											'div',
											{ className: 'dsh-ap_pipeActions' },
											shadowByRole.architect?.id &&
												h(
													'button',
													{
														type: 'button',
														className: 'dsh-ap_miniBtn',
														onClick: () => {
															setFullscreen(false);
															openSessionInWorkspace(hostCtx, shadowByRole.architect.id);
														},
													},
													'轨迹 ↗',
												),
											h(
												'span',
												{ className: 'dsh-ap_pipeSub' },
												planDone ? formatShortDuration(run?.planWallDurationSeconds ?? run?.planDurationSeconds) || '零重叠边界' : '只读扫库中',
											),
										),
									),
									// Pill 3: Execution Gate
									h(
										'div',
										{
											className: 'dsh-ap_pipePill',
											'data-state': run?.phase === 'awaiting_confirmation' ? 'warn' : confirmDone ? 'done' : 'idle',
										},
										h(
											'div',
											{ className: 'dsh-ap_pipeHead' },
											h('span', { className: 'dsh-ap_pipeName' }, '③ 闸门'),
											h(
												'span',
												{
													className: 'dsh-ap_pipeVal',
													'data-tone': run?.phase === 'awaiting_confirmation' ? 'amber' : confirmDone ? 'green' : 'muted',
												},
												run?.phase === 'awaiting_confirmation' ? '待确认' : confirmDone ? '已放行 ✓' : '待定',
											),
										),
										h(
											'div',
											{ className: 'dsh-ap_pipeActions' },
											h(
												'span',
												{ className: 'dsh-ap_pipeSub', title: run?.worktree?.branch || shortDir },
												run?.worktree?.created ? `🌿 ${run.worktree.branch}` : shortDir || '-',
											),
										),
									),
									// Pill 4: Independent Audit
									h(
										'div',
										{ className: 'dsh-ap_pipePill', 'data-state': auditState },
										h(
											'div',
											{ className: 'dsh-ap_pipeHead' },
											h('span', { className: 'dsh-ap_pipeName' }, '④ 终审'),
											h(
												'span',
												{
													className: 'dsh-ap_pipeVal',
													'data-tone':
														latestAudit?.verdict === 'PASS'
															? 'green'
															: latestAudit?.verdict === 'NEEDS_FIX'
																? 'amber'
																: liveActivity?.kind === 'auditing'
																	? 'blue'
																	: 'muted',
												},
												latestAudit
													? `R${latestAudit.round} ${latestAudit.verdict}${Number.isFinite(latestAudit.score) ? ` (${latestAudit.score})` : ''}`
													: `0/${run?.maxReviewRounds || 2} 轮`,
											),
										),
										h(
											'div',
											{ className: 'dsh-ap_pipeActions' },
											shadowByRole.auditors.slice(-2).map((sh) =>
												h(
													'button',
													{
														key: sh.id,
														type: 'button',
														className: 'dsh-ap_miniBtn',
														onClick: () => {
															setFullscreen(false);
															openSessionInWorkspace(hostCtx, sh.id);
														},
													},
													`R${sh.round || 1} ↗`,
												),
											),
											audits.length > 0
												? h(
														'button',
														{
															type: 'button',
															className: 'dsh-ap_miniBtn',
															onClick: () => setShowAuditDetails((v) => !v),
														},
														showAuditDetails ? '收起' : '详情',
													)
												: h('span', { className: 'dsh-ap_pipeSub' }, '完工后独立审阅'),
										),
									),
								),
							),

							// ── TIER 1: COMPACT DSH LEAD COORDINATOR NODE ──
							h(
								'div',
								{
									className: 'dsh-ap_leadNode',
									style: {
										left: `${layout.lead.x}px`,
										top: `${layout.lead.y}px`,
										width: `${layout.lead.w}px`,
										height: `${layout.lead.h}px`,
									},
								},
								h(
									'div',
									{ className: 'dsh-ap_leadTop' },
									h(
										'div',
										{ className: 'dsh-ap_leadLeft' },
										h('span', { className: 'dsh-ap_leadAvatar' }, '主控'),
										h(
											'span',
											{
												className: 'dsh-ap_leadTitle',
												title: currentSummary?.displayTitle || currentSummary?.title || 'DSH 主控调度官',
											},
											currentSummary?.displayTitle || currentSummary?.title || 'DSH 主控调度官',
										),
									),
									h(
										'span',
										{ className: 'dsh-ap_badge', 'data-tone': currentSummary?.running ? 'blue' : 'green' },
										currentSummary?.running ? '运行中' : '就绪',
									),
								),
								h(
									'div',
									{ className: 'dsh-ap_leadMeta' },
									h(
										'span',
										{ style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
										leadMetricParts.length > 0 ? leadMetricParts.join(' · ') : shortDir || sessionId,
									),
									h(
										'span',
										{ style: { whiteSpace: 'nowrap', flex: '0 0 auto' } },
										`蜂群 ${dshWorkers.length} 节点`,
										allDescendants.length > 0 ? ` (+${allDescendants.length} 孙)` : '',
										runningWorkersCount > 0 ? ` · ${runningWorkersCount} 运行中` : '',
										leadMetrics.ctxPct !== null ? ` · ${formatPct(leadMetrics.ctxPct)}` : '',
									),
								),
								leadMetrics.ctxPct !== null &&
									h(
										'div',
										{ className: 'dsh-ap_ctxTrack' },
										h('div', {
											className: 'dsh-ap_ctxFill',
											style: { width: `${Math.max(3, Math.min(100, leadMetrics.ctxPct))}%`, background: '#10b981' },
										}),
									),
							),

							// ── Left Wave Rail Labels (including indented depth-2 grandchild sub-rows) ──
							layout.waveRails.map((rail) => {
								const hasCp = !rail.isSub && checkpointByWave.has(Number(rail.waveNum));
								const isStopWave = !rail.isSub && effectiveStopWave > 0 && Number(rail.waveNum) === effectiveStopWave;
								const activeItems = rail.isSub
									? []
									: rail.items.filter((it) => it.kind === 'extra' || !skippedTaskSet.has(it.id));
								const doneCount = rail.isSub
									? rail.doneCount || 0
									: activeItems.filter((it) => {
											if (it.kind === 'extra') return !it.worker.running;
											const w = workerByTag.get(it.id);
											return Boolean((w && !w.running) || checkpointDoneTaskSet.has(it.id) || hasCp);
										}).length;
								const totalCount = rail.isSub ? rail.count : activeItems.length;
								const railTitleSuffix = `${hasCp ? ' ✓检查点已记录' : ''}${isStopWave ? ' ⏸里程碑停靠点' : ''}`;
								return h(
									'div',
									{
										key: rail.key,
										className: 'dsh-ap_waveRail',
										'data-sub': rail.isSub ? 'true' : 'false',
										style: { top: `${rail.y}px`, borderLeftColor: rail.color },
										title: `${rail.label}：${doneCount}/${totalCount} 已完成${railTitleSuffix}`,
									},
									h('span', { style: { color: rail.color } }, `${rail.label}${hasCp ? '✓' : ''}${isStopWave ? '⏸' : ''}`),
									h('span', { className: 'dsh-ap_waveRailSub' }, `${doneCount}/${totalCount}`),
								);
							}),

							// ── TIER 2: CENTERED COMPACT DAG TASK NODES ──
							[...layout.nodePos.values()].map((pos) => {
								const isExtra = pos.item.kind === 'extra';
								const task = isExtra ? null : pos.item.task;
								const isSkipped = !isExtra && skippedTaskSet.has(pos.id);
								const matched = isExtra ? pos.item.worker : workerByTag.get(pos.id) || null;
								const cpDone = !isExtra && (checkpointDoneTaskSet.has(pos.id) || checkpointByWave.has(Number(pos.waveNum)));
								const status = isSkipped
									? 'skipped'
									: matched
										? (matched.running ? 'running' : 'done')
										: cpDone
											? 'done'
											: 'pending';
								const metrics = matched ? workerMetricsById.get(matched.id) || extractSessionMetrics(matched, false) : null;
								const agentShortName = matched
									? catalogNameById.get(matched.id) || matched.projections?.subagent?.name || (task?.role ? `${task.role}` : 'worker')
									: task?.role || '待派发';
								const owned = Array.isArray(task?.owned_files) ? task.owned_files : [];
								const isDim = Boolean(lineageSet && !lineageSet.has(pos.id));
								const isLit = Boolean(lineageSet && lineageSet.has(pos.id));

								const leftMetric = [];
								if (metrics?.tokens > 0) leftMetric.push(formatCompactTokens(metrics.tokens));
								if (metrics?.costUsd !== null && metrics?.costUsd !== undefined) leftMetric.push(formatCnyFromUsd(metrics.costUsd));
								const rightMetric = [];
								if (metrics?.durationMs) rightMetric.push(formatDurationMs(metrics.durationMs));
								if (metrics?.steps !== null && metrics?.steps !== undefined && metrics.steps > 0) {
									rightMetric.push(`${metrics.steps}步`);
								} else if (metrics?.ctxPct !== null && metrics?.ctxPct !== undefined) {
									rightMetric.push(formatPct(metrics.ctxPct));
								}

								const deps = Array.isArray(task?.depends_on) ? task.depends_on : [];
								const extraBadge = isExtra ? workerTagById.get(matched?.id) || '追加' : task.id;
								const titleText = isExtra
									? catalogLabelById.get(matched?.id) ||
										matched?.projectionValues?.subagent?.label ||
										matched?.projections?.subagent?.label ||
										matched?.title ||
										matched?.displayTitle ||
										matched?.id
									: task.title;
								const nodeSubs = totalSubsByNodeId.get(pos.id) || [];
								const hasNodeSubs = nodeSubs.length > 0;
								const isSubsExp = hasNodeSubs && expandedSubsByNodeId.has(pos.id);
								const hasRunningSub = hasNodeSubs && nodeSubs.some((s) => s.summary?.running);

								return h(
									'div',
									{
										key: pos.id,
										className: 'dsh-ap_dagNode',
										'data-status': status,
										'data-clickable': matched ? 'true' : 'false',
										'data-dim': isDim ? 'true' : 'false',
										'data-lit': isLit ? 'true' : 'false',
										role: matched ? 'button' : undefined,
										tabIndex: matched ? 0 : undefined,
										style: {
											left: `${pos.x}px`,
											top: `${pos.y}px`,
											width: `${pos.w}px`,
											height: `${pos.h}px`,
											borderTopColor: pos.color,
										},
										title: `${extraBadge} · ${titleText}${hasNodeSubs ? `\n下属孙智能体：${nodeSubs.length} 个` : ''}${owned.length ? `\n负责文件：${owned.join(', ')}` : ''}${deps.length ? `\n前置依赖：${deps.join(', ')}` : ''}`,
										onMouseEnter: isExtra && !hasNodeSubs ? undefined : () => setHoveredTaskId(pos.id),
										onMouseLeave: isExtra && !hasNodeSubs ? undefined : () => setHoveredTaskId((cur) => (cur === pos.id ? null : cur)),
										onClick: matched
											? () => {
													if (Date.now() < suppressClickUntilRef.current) return;
													setFullscreen(false);
													openSessionInWorkspace(hostCtx, matched.id);
												}
											: undefined,
										onKeyDown: matched
											? (e) => {
													if (e.key === 'Enter' || e.key === ' ') {
														e.preventDefault();
														openSessionInWorkspace(hostCtx, matched.id);
													}
												}
											: undefined,
									},
									h(
										'div',
										{ className: 'dsh-ap_dagHead' },
										h(
											'div',
											{ className: 'dsh-ap_dagIdWrap' },
											h(
												'span',
												{
													className: 'dsh-ap_dagId',
													style: { background: hexToRgba(pos.color, 0.14), color: pos.color },
												},
												extraBadge,
											),
											h('span', { className: 'dsh-ap_dagAgent' }, agentShortName),
										),
										h(
											'div',
											{ className: 'dsh-ap_dagHeadRight' },
											hasNodeSubs &&
												h(
													'button',
													{
														type: 'button',
														className: 'dsh-ap_subToggle',
														'data-running': hasRunningSub ? 'true' : 'false',
														'aria-expanded': isSubsExp ? 'true' : 'false',
														style: hasRunningSub
															? undefined
															: {
																	color: pos.color,
																	background: hexToRgba(pos.color, 0.16),
																	borderColor: hexToRgba(pos.color, 0.48),
																},
														title: `点击${isSubsExp ? '折叠' : '展开'} ${nodeSubs.length} 个下属孙智能体`,
														onClick: (e) => {
															e.preventDefault();
															e.stopPropagation();
															toggleParentExpanded(pos.id);
														},
													},
													`↳ ${nodeSubs.length}孙 ${isSubsExp ? '▾' : '▸'}`,
												),
											h('span', { className: 'dsh-ap_statusDot', 'data-s': status, title: status === 'running' ? '运行中' : status === 'done' ? '已完成' : '待派发' }),
										),
									),
									h('div', { className: 'dsh-ap_dagTitle' }, titleText),
									h(
										'div',
										{ className: 'dsh-ap_dagMetrics' },
										h(
											'span',
											{ className: leftMetric.length > 0 ? 'dsh-ap_dagMetricStrong' : undefined },
											isSkipped
												? '已裁撤'
												: leftMetric.length > 0
													? leftMetric.join(' · ')
													: status === 'done'
														? (matched ? '已完成 ↗' : '检查点 ✓')
														: status === 'running'
															? '执行中…'
															: '待派发',
										),
										h(
											'span',
											null,
											rightMetric.length > 0
												? rightMetric.join(' · ')
												: metrics?.ctxPct !== null && metrics?.ctxPct !== undefined
													? formatPct(metrics.ctxPct)
													: deps.length > 0
														? `← ${deps.slice(0, 3).join(',')}`
														: '',
										),
									),
									metrics?.ctxPct !== null &&
										metrics?.ctxPct !== undefined &&
										h(
											'div',
											{ className: 'dsh-ap_ctxTrack', title: `上下文占用 ${formatPct(metrics.ctxPct)}` },
											h('div', {
												className: 'dsh-ap_ctxFill',
												style: { width: `${Math.max(4, Math.min(100, metrics.ctxPct))}%`, background: pos.color },
											}),
										),
									owned.length > 0 &&
										h(
											'div',
											{ className: 'dsh-ap_dagFiles' },
											h('span', { className: 'dsh-ap_fileChip' }, owned[0]),
											owned.length > 1 && h('span', { className: 'dsh-ap_fileChip' }, `+${owned.length - 1}`),
										),
								);
							}),

							// ── TIER 3: EXPANDED DEPTH-2+ GRANDCHILD SUBAGENT CARDS ──
							layout.subNodePos &&
								[...layout.subNodePos.values()].map((sPos) => {
									const sub = sPos.sub;
									const s = sub.summary;
									const status = s?.running ? 'running' : 'done';
									const metrics = workerMetricsById.get(sub.sessionId) || extractSessionMetrics(s, false);
									const isLit = hoveredSubId
										? hoveredSubId === sPos.id
										: Boolean(lineageSet && lineageSet.has(sPos.parentNodeId));
									const isDim = hoveredSubId
										? hoveredSubId !== sPos.id
										: Boolean(lineageSet && !lineageSet.has(sPos.parentNodeId));

									const leftMetric = [];
									if (metrics?.tokens > 0) leftMetric.push(formatCompactTokens(metrics.tokens));
									if (metrics?.costUsd !== null && metrics?.costUsd !== undefined) leftMetric.push(formatCnyFromUsd(metrics.costUsd));
									const rightMetric = [];
									if (metrics?.durationMs) rightMetric.push(formatDurationMs(metrics.durationMs));
									if (metrics?.steps !== null && metrics?.steps !== undefined && metrics.steps > 0) {
										rightMetric.push(`${metrics.steps}步`);
									} else if (metrics?.ctxPct !== null && metrics?.ctxPct !== undefined) {
										rightMetric.push(formatPct(metrics.ctxPct));
									}

									const depthBadge = sub.depth > 2 ? `↳ L${sub.depth}` : '↳ 孙';

									return h(
										'div',
										{
											key: sPos.id,
											className: 'dsh-ap_subNode',
											'data-status': status,
											'data-dim': isDim ? 'true' : 'false',
											'data-lit': isLit ? 'true' : 'false',
											role: 'button',
											tabIndex: 0,
											style: {
												left: `${sPos.x}px`,
												top: `${sPos.y}px`,
												width: `${sPos.w}px`,
												height: `${sPos.h}px`,
												borderLeftColor: sPos.color,
											},
											title: `${depthBadge} ${sub.shortName} · ${sub.label}（点击钻取查看孙智能体轨迹）`,
											onMouseEnter: () => {
												setHoveredSubId(sPos.id);
												setHoveredTaskId(sPos.parentNodeId);
											},
											onMouseLeave: () => {
												setHoveredSubId((cur) => (cur === sPos.id ? null : cur));
												setHoveredTaskId((cur) => (cur === sPos.parentNodeId ? null : cur));
											},
											onClick: () => {
												if (Date.now() < suppressClickUntilRef.current) return;
												setFullscreen(false);
												openSessionInWorkspace(hostCtx, sub.sessionId);
											},
											onKeyDown: (e) => {
												if (e.key === 'Enter' || e.key === ' ') {
													e.preventDefault();
													openSessionInWorkspace(hostCtx, sub.sessionId);
												}
											},
										},
										h(
											'div',
											{ className: 'dsh-ap_dagHead' },
											h(
												'div',
												{ className: 'dsh-ap_dagIdWrap' },
												h(
													'span',
													{
														className: 'dsh-ap_subTag',
														style: { background: hexToRgba(sPos.color, 0.14), color: sPos.color },
													},
													depthBadge,
												),
												h('span', { className: 'dsh-ap_dagAgent' }, sub.shortName),
											),
											h('span', { className: 'dsh-ap_statusDot', 'data-s': status, title: status === 'running' ? '运行中' : '已完成' }),
										),
										h('div', { className: 'dsh-ap_dagTitle' }, sub.label),
										h(
											'div',
											{ className: 'dsh-ap_dagMetrics' },
											h(
												'span',
												{ className: leftMetric.length > 0 ? 'dsh-ap_dagMetricStrong' : undefined },
												leftMetric.length > 0 ? leftMetric.join(' · ') : status === 'running' ? '执行中…' : '已完成 ↗',
											),
											h('span', null, rightMetric.join(' · ')),
										),
										metrics?.ctxPct !== null &&
											metrics?.ctxPct !== undefined &&
											h(
												'div',
												{ className: 'dsh-ap_ctxTrack', title: `上下文占用 ${formatPct(metrics.ctxPct)}` },
												h('div', {
													className: 'dsh-ap_ctxFill',
													style: { width: `${Math.max(4, Math.min(100, metrics.ctxPct))}%`, background: sPos.color },
												}),
											),
									);
								}),

							// Waiting notice when no wave tasks exist yet
							layout.waveGroups.length === 0 &&
								h(
									'div',
									{
										className: 'dsh-ap_edgePill',
										style: { left: `${layout.cx}px`, top: `${layout.lead.y + layout.lead.h + 26}px` },
									},
									liveActivity ? `正在等待 AGY ${stageTitle(liveActivity.kind)} 输出波次计划...` : '暂无波次子任务',
								),
						),
					),
				);

			return h(
				'div',
				{ ref: wrapRef, className: 'dsh-ap_cmdWrap' },
				h(
					'div',
					{ className: 'dsh-ap_cmdInner' },
					// ── Compact Single-Row Top Bar ──
					h(
						'div',
						{ className: 'dsh-ap_cmdTop' },
						h(
							'div',
							{ className: 'dsh-ap_cmdTitleGroup' },
							h('span', { className: 'dsh-ap_cmdTitle' }, h(AgyLogoIcon, { size: 16 }), h('span', null, 'AGY 领航全景')),
							h('span', { className: 'dsh-ap_badge', 'data-tone': phaseMeta.tone }, phaseMeta.label),
							run?.plan?.execution_mode &&
								h(
									'span',
									{ className: 'dsh-ap_badge', 'data-tone': run.plan.execution_mode === 'swarm_parallel' ? 'blue' : 'amber' },
									run.plan.execution_mode === 'swarm_parallel' ? '⚡ 蜂群并发' : '⛓️ 串行',
								),
							run?.computeProfile === 'local_abundant' &&
								h('span', { className: 'dsh-ap_badge', 'data-tone': 'purple', title: '本地充沛算力规划档位' }, '本地充沛 ⚡'),
							amendments.length > 0 &&
								h('span', { className: 'dsh-ap_badge', 'data-tone': 'amber', title: '计划已中途修订，终审按最新合同验收' }, `修订 v${amendments.length}`),
							run?.continuedFromRunId &&
								h('span', { className: 'dsh-ap_badge', 'data-tone': 'blue', title: `跨会话接力自 ${run.continuedFromRunId}` }, `接力自 ${run.continuedFromRunId.split('-').pop()}`),
							run?.plan?.risk_level &&
								h(
									'span',
									{
										className: 'dsh-ap_badge',
										'data-tone': run.plan.risk_level === 'high' ? 'red' : run.plan.risk_level === 'medium' ? 'amber' : 'green',
									},
									`风险 ${run.plan.risk_level.toUpperCase()}`,
								),
							swarmTotalParts.length > 0 &&
								h(
									'span',
									{
										className: 'dsh-ap_badge',
										title:
											allDescendants.length > 0
												? `主控 + 全体 DSH 蜂群（含 ${allDescendants.length} 个孙智能体）累计消耗`
												: '主控 + 全体 DSH 蜂群子 Agent 累计消耗',
									},
									`总计 ${swarmTotalParts.join(' · ')}`,
								),
							recentRuns.length > 1 &&
								h(
									'select',
									{
										className: 'dsh-ap_runSelect',
										value: run?.runId || '',
										'aria-label': '切换领航任务记录',
										onChange: (e) => {
											const nextId = e.target.value;
											setSelectedRunId(nextId);
											fetchOverview(nextId);
										},
									},
									recentRuns.map((r) => h('option', { key: r.runId, value: r.runId }, `${r.runId} [${r.phase}]`)),
								),
						),
						h(
							'div',
							{ className: 'dsh-ap_cmdActions' },
							geminiGroup &&
								(geminiGroup.buckets || []).map((b) => {
									const pct = Number.isFinite(b.remainingPercent) ? b.remainingPercent : 0;
									return h(
										'span',
										{ key: b.id || b.window, className: 'dsh-ap_badge', title: 'AGY Gemini 剩余配额' },
										b.window === '5h' ? '5h ' : '周 ',
										h('strong', { style: { color: barColor(pct) } }, `${pct}%`),
									);
								}),
							fleetBridge.available && fleetBridge.unsyncedCount > 0
								? h(
										'button',
										{
											type: 'button',
											className: 'dsh-ap_syncBtn',
											disabled: syncing,
											onClick: handleSyncFleet,
										},
										syncing ? '正在同步...' : `✦ 同步进原生「编队」 (+${fleetBridge.unsyncedCount})`,
									)
								: (fleetBridge.syncedCount > 0 || agyShadowsLive.length > 0) &&
									h(
										'span',
										{ className: 'dsh-ap_badge', 'data-tone': 'green' },
										`✓ 原生编队已入编 ${Math.max(fleetBridge.syncedCount, agyShadowsLive.length)} 节点`,
									),
							h(
								'button',
								{
									type: 'button',
									className: 'dsh-ap_ghostBtn',
									onClick: () => {
										fetchOverview('', true);
										fetchQuota(true);
										probedWorkersRef.current = new Set();
										try {
											const svc = hostCtx?.get?.('sessions');
											if (typeof svc?.refreshSubagents === 'function' && sessionId) {
												svc.refreshSubagents(sessionId).catch(() => {});
												for (const w of dshWorkers) {
													svc.refreshSubagents(w.id).catch(() => {});
												}
											}
										} catch {
											// Optional
										}
										setLivePollTick((v) => v + 1);
									},
								},
								'↻ 刷新',
							),
						),
					),

					toast && h('div', { className: 'dsh-ap_toast', 'data-err': toast.err ? 'true' : 'false' }, toast.text),

					planAlerts.length > 0 &&
						h(
							'div',
							{
								className: 'dsh-ap_alertBanner',
								'data-high': planAlerts.some((a) => a.level === 'high') ? 'true' : 'false',
							},
							planAlerts.map((a, idx) =>
								h('div', { key: `${a.code}-${idx}` }, `${a.level === 'high' ? '🔴' : '🟡'} [${a.code}] ${a.message}`),
							),
						),

					// ── One-Click Steer / Halt Card (Event-Driven Mid-Flight Checkpoint Review) ──
					pendingSteer &&
						h(
							'div',
							{ className: 'dsh-ap_steerCard', 'data-verdict': pendingSteer.verdict || 'STEER' },
							h(
								'div',
								{ className: 'dsh-ap_steerHead' },
								h(
									'span',
									{ className: 'dsh-ap_steerTitle' },
									pendingSteer.verdict === 'HALT' ? '🛑 高危停机 HALT' : '🧭 建议纠偏 STEER',
									` · Wave ${pendingSteer.wave}`,
								),
								h(
									'span',
									{ className: 'dsh-ap_badge', 'data-tone': pendingSteer.verdict === 'HALT' ? 'red' : 'amber' },
									`触发: ${pendingSteer.trigger || 'manual'} · 置信度 ${pendingSteer.confidence ?? '-'}%`,
								),
							),
							pendingSteer.diagnosis && h('div', { className: 'dsh-ap_steerDiagnosis' }, pendingSteer.diagnosis),
							Array.isArray(pendingSteer.findings) && pendingSteer.findings.length > 0 &&
								h(
									'ul',
									{ className: 'dsh-ap_steerFindings' },
									pendingSteer.findings.map((f, idx) =>
										h(
											'li',
											{ key: `sf-${idx}` },
											`[${String(f.severity || 'major').toUpperCase()}][${f.category || 'contract'}]${f.target ? ` ${f.target}` : ''}：${f.detail || ''}`,
										),
									),
								),
							h('textarea', {
								className: 'dsh-ap_steerTextarea',
								value: effectiveSteerText,
								onChange: (e) => setSteerDraft({ id: pendingSteer.id, text: e.target.value }),
								placeholder: '可直接编辑纠偏指令后再发送给 DSH 主控...',
							}),
							h(
								'div',
								{ className: 'dsh-ap_steerBar' },
								h(
									'div',
									{ style: { display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
									h(
										'label',
										{ style: { display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' } },
										h('input', {
											type: 'radio',
											name: `steer-delivery-${pendingSteer.id}`,
											checked: steerDelivery === 'queue',
											onChange: () => setSteerDelivery('queue'),
										}),
										'排队送达 Queue',
									),
									h(
										'label',
										{ style: { display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' } },
										h('input', {
											type: 'radio',
											name: `steer-delivery-${pendingSteer.id}`,
											checked: steerDelivery === 'steer',
											onChange: () => setSteerDelivery('steer'),
										}),
										'立即插队 Steer',
									),
								hasSteerAmendmentChanges &&
									h(
										'label',
										{ style: { display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' } },
										h('input', {
											type: 'checkbox',
											checked: steerApplyAmendment,
											onChange: (e) => setSteerApplyAmendment(e.target.checked),
										}),
										'同步修订计划合同',
									),
								),
								h(
									'div',
									{ className: 'dsh-ap_steerActions' },
									h(
										'button',
										{
											type: 'button',
											className: 'dsh-ap_steerBtn',
											'data-tone': pendingSteer.verdict === 'HALT' ? 'danger' : 'primary',
											disabled: steerSubmitting || !effectiveSteerText.trim(),
											onClick: () => submitSteerAction('send'),
										},
										steerSubmitting ? '发送中...' : '✦ 一键发送纠偏给 DSH',
									),
									h(
										'button',
										{ type: 'button', className: 'dsh-ap_steerBtn', onClick: copySteerText },
										'复制指令',
									),
									h(
										'button',
										{
											type: 'button',
											className: 'dsh-ap_steerBtn',
											disabled: steerSubmitting,
											onClick: () => submitSteerAction('dismiss'),
										},
										'忽略并继续',
									),
								),
							),
						),

					// ── Unified Interactive War-Room SVG DAG Topology Stage (inline or fullscreen portal) ──
					fullscreen && createPortal && typeof document !== 'undefined' && document.body
						? [
								h('div', { key: 'fs-placeholder', style: { height: `${normalStageH}px` } }),
								createPortal(
									h(
										'div',
										{
											className: 'dsh-ap_fsBackdrop',
											onClick: (e) => {
												if (e.target === e.currentTarget) setFullscreen(false);
											},
										},
										graphStageEl,
									),
									document.body,
								),
							]
						: graphStageEl,

					// ── Optional Expanded Summary Box ──
					showSummaryBox &&
						run?.plan?.summary &&
						h(
							'div',
							{ className: 'dsh-ap_summaryBox' },
							h('strong', null, '架构总览摘要：'),
							run.plan.summary,
						),

					// ── Collapsible Drawer 1: Grill Intent Brief ──
					grill &&
						h(
							'div',
							{ className: 'dsh-ap_details' },
							h(
								'button',
								{ type: 'button', className: 'dsh-ap_detailsHead', onClick: () => setShowGrillDetails((v) => !v) },
								h('span', null, `📜 意图规格书与拷问记录（${grill.round}/${grill.maxRounds} 轮）`),
								h('span', null, showGrillDetails ? '收起 ▴' : '展开 ▾'),
							),
							showGrillDetails &&
								h(
									'div',
									{ className: 'dsh-ap_detailsBody' },
									grill.intentBrief?.goal && h('p', { style: { margin: '8px 0 4px' } }, h('strong', null, '目标：'), grill.intentBrief.goal),
									Array.isArray(grill.intentBrief?.decisions) &&
										grill.intentBrief.decisions.length > 0 &&
										h(
											'div',
											null,
											h('strong', null, '已确认决策：'),
											h('ul', { className: 'dsh-ap_list' }, grill.intentBrief.decisions.map((d, i) => h('li', { key: i }, d))),
										),
									Array.isArray(grill.qaHistory) &&
										grill.qaHistory.length > 0 &&
										h(
											'div',
											{ style: { marginTop: '8px' } },
											h('strong', null, '拷问问答：'),
											h(
												'ul',
												{ className: 'dsh-ap_list' },
												grill.qaHistory.map((qa, i) =>
													h('li', { key: i }, h('strong', null, `Q${i + 1}: `), qa.question, ' → ', h('em', null, qa.answer)),
												),
											),
										),
								),
						),

					// ── Collapsible Drawer 2: Wave Checkpoints, Mid-Flight Reviews & Amendments ──
					(waveCheckpoints.length > 0 || checkpointReviews.length > 0 || amendments.length > 0) &&
						h(
							'div',
							{ className: 'dsh-ap_details' },
							h(
								'button',
								{ type: 'button', className: 'dsh-ap_detailsHead', onClick: () => setShowCheckpointDetails((v) => !v) },
								h('span', null, `📌 波次检查点（${waveCheckpoints.length}）· 中段体检（${checkpointReviews.length}）· 修订（${amendments.length}）`),
								h('span', null, showCheckpointDetails ? '收起 ▴' : '展开 ▾'),
							),
							showCheckpointDetails &&
								h(
									'div',
									{ className: 'dsh-ap_detailsBody' },
									checkpointReviews.length > 0 &&
										h(
											'div',
											{ style: { marginTop: '8px' } },
											h('strong', null, 'AGY 中段体检历史：'),
											h(
												'ul',
												{ className: 'dsh-ap_list' },
												checkpointReviews.map((cr, i) => {
													const vcBase = Array.isArray(cr?.visualChecks?.baseline_regression) ? cr.visualChecks.baseline_regression : [];
													const vcAbs = Array.isArray(cr?.visualChecks?.absolute_ux_baseline) ? cr.visualChecks.absolute_ux_baseline : [];
													const vcAll = [...vcBase, ...vcAbs];
													const vcFails = vcAll.filter((r) => r?.status === 'FAIL').length;
													const vcTag = vcAll.length > 0 ? (vcFails > 0 ? ` · 视觉双表 FAIL ${vcFails}` : ` · 视觉双表 PASS`) : '';
													return h(
														'li',
														{ key: cr.id || `cr-${i}` },
														`Wave ${cr.wave} · ${cr.verdict || 'CONTINUE'} (${cr.confidence ?? '-'}%) · ${cr.trigger || 'manual'}${cr.autoTriggered ? ' [自动首波]' : ''}${vcTag}${cr.diagnosis ? ` — ${cr.diagnosis}` : ''}`,
														cr.shadowSessionId
															? h(
																	'button',
																	{
																		type: 'button',
																		className: 'dsh-ap_miniBtn',
																		style: { marginLeft: '6px' },
																		onClick: () => openSessionInWorkspace(hostCtx, cr.shadowSessionId),
																	},
																	'体检轨迹 ↗',
																  )
															: '',
													);
												}),
											),
										),
									waveCheckpoints.length > 0 &&
										h(
											'div',
											{ style: { marginTop: '8px' } },
											h('strong', null, '波次检查点：'),
											h(
												'ul',
												{ className: 'dsh-ap_list' },
												waveCheckpoints.map((cp, i) =>
													h(
														'li',
														{ key: `cp-${cp.wave}-${i}` },
														`Wave ${cp.wave} · ${cp.kind === 'git' ? (cp.commitSha ? `commit ${cp.commitSha.slice(0, 8)}` : `tree ${(cp.treeSha || '').slice(0, 8)}`) : `${cp.mode || 'snapshot'}/${cp.coverage || 'ok'}`} · 变更 ${(cp.changedFiles || []).length} 文件`,
														cp.skippedArtifactFiles?.length > 0 ? ` · 滤除临时工件 ${cp.skippedArtifactFiles.length}` : '',
														cp.boundaryCheck?.outOfBoundsFiles?.length > 0 ? ` · ⚠️ 越界 ${cp.boundaryCheck.outOfBoundsFiles.length}` : '',
														cp.summary ? ` — ${cp.summary}` : '',
													),
												),
											),
										),
									amendments.length > 0 &&
										h(
											'div',
											{ style: { marginTop: '8px' } },
											h('strong', null, '计划中途修订：'),
											h(
												'ul',
												{ className: 'dsh-ap_list' },
												amendments.map((am, i) =>
													h(
														'li',
														{ key: `am-${i}` },
														`v${am.revision || i + 1}：${am.reason || ''}`,
														Array.isArray(am.droppedTaskIds) && am.droppedTaskIds.length > 0 ? ` · 裁撤 ${am.droppedTaskIds.join(', ')}` : '',
														am.at ? ` · ${formatCstTime(am.at, true)}` : '',
													),
												),
											),
										),
								),
						),

					// ── Collapsible Drawer 3: Audit & Verification ──
					(audits.length > 0 || (run?.plan?.acceptance_criteria || []).length > 0) &&
						h(
							'div',
							{ className: 'dsh-ap_details' },
							h(
								'button',
								{ type: 'button', className: 'dsh-ap_detailsHead', onClick: () => setShowAuditDetails((v) => !v) },
								h('span', null, `🛡️ 终审历史（${audits.length} 轮）与验收标准`),
								h('span', null, showAuditDetails ? '收起 ▴' : '展开 ▾'),
							),
							showAuditDetails &&
								h(
									'div',
									{ className: 'dsh-ap_detailsBody' },
									audits.length > 0 &&
										h(
											'div',
											{ style: { marginTop: '8px' } },
											h('strong', null, '终审轮次：'),
											h(
												'ul',
												{ className: 'dsh-ap_list' },
												audits.map((a, i) =>
													h(
														'li',
														{ key: i },
														`第 ${a.round} 轮 · ${a.verdict}${Number.isFinite(a.score) ? ` (${a.score}/100)` : ''} · ${a.issuesCount || 0} 项问题`,
														Number.isFinite(a.wallDurationSeconds ?? a.durationSeconds)
															? ` · ${formatShortDuration(a.wallDurationSeconds ?? a.durationSeconds)}${!a.durationSource && Number(a.round) > 1 ? ' (历史累计)' : ''}`
															: '',
														Array.isArray(a.consistencyWarnings) && a.consistencyWarnings.length > 0 ? ' · ⚠️ 宿主一致性校准' : '',
														a.at ? ` · ${formatCstTime(a.at, true)}` : '',
														a.summary ? ` — ${a.summary}` : '',
													),
												),
											),
										),
									Array.isArray(run?.plan?.acceptance_criteria) &&
										run.plan.acceptance_criteria.length > 0 &&
										h(
											'div',
											{ style: { marginTop: '8px' } },
											h('strong', null, '验收标准：'),
											h('ul', { className: 'dsh-ap_list' }, run.plan.acceptance_criteria.map((c, i) => h('li', { key: i }, c))),
										),
									Array.isArray(run?.plan?.global_verify_cmds) &&
										run.plan.global_verify_cmds.length > 0 &&
										h(
											'div',
											{ style: { marginTop: '8px' } },
											h('strong', null, '全局验证命令：'),
											h('ul', { className: 'dsh-ap_list' }, run.plan.global_verify_cmds.map((c, i) => h('li', { key: i }, h('code', null, c)))),
										),
								),
						),
				),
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
							zh: { 'btn.label': 'AGY 领航', 'tab.command': '领航全景' },
							en: { 'btn.label': 'AGY Pilot', 'tab.command': 'Pilot Command' },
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
				ctx.slots.inject('conversation.view', () =>
					ctx.slots.register(
						{
							name: 'conversation.view',
							id: 'agy-pilot-command',
							order: 35,
							locale: NS,
							label: () => '领航全景',
						},
						(viewProps) => h(AgyPilotCommandView, { ...viewProps, hostCtx: ctx }),
					),
				);
			},
		};
	},
});
