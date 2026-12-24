/**
 * dsh-agy-pilot — Browser half v0.3.0.
 *
 * - Compact rounded-rectangle text button (`AGY 领航` / `AGY 领航⚡`) in
 *   `conversation.input.right` (next to `prompt-enhance`).
 * - Hovering opens a portalled Antigravity-style control & quota card:
 *   1. Quick mode switch (`关` / `确认` / `全自动⚡`)
 *   2. AGY Model Cards + Reasoning Effort segmented pills (`Low | Medium | High | XHigh`)
 *      with `规划+审计同模` / `仅规划` / `仅审计` selector, persisted immediately via
 *      `POST /api/agy-pilot/models` (takes effect on next agy_plan / agy_audit with no restart)
 *   3. 5-hour & weekly remaining quota bars with countdown + CST reset times,
 *      automatically highlighting whichever quota group matches the selected model.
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
			'.dsh-ap_dot{width:6px;height:6px;border-radius:999px;flex:0 0 auto;background:currentColor;opacity:.45}',
			'.dsh-ap_btn[data-mode="confirm"] .dsh-ap_dot,.dsh-ap_btn[data-mode="auto"] .dsh-ap_dot{opacity:1}',
			'.dsh-ap_btn[data-busy="true"] .dsh-ap_dot{animation:dsh-ap-pulse 1.2s ease-in-out infinite}',
			'.dsh-ap_bolt{font-size:10px;margin-inline-start:-2px;line-height:1}',
			'@keyframes dsh-ap-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.28;transform:scale(.75)}}',
			'@media (prefers-reduced-motion:reduce){.dsh-ap_btn[data-busy="true"] .dsh-ap_dot{animation:none}}',

			/* Hover Popover (AGY-style Model Cards + Effort + Quota) */
			'.dsh-ap_pop{position:fixed;z-index:9999;width:332px;max-width:calc(100vw - 24px);max-height:78vh;overflow-y:auto;box-sizing:border-box;',
			'padding:11px 12px;border-radius:11px;',
			'border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.28));',
			'background:var(--dsw-alias-bg-layer-1,#1b1f27);color:var(--dsw-alias-label-primary,#eef2f7);',
			'box-shadow:0 12px 32px rgba(0,0,0,.32),0 2px 10px rgba(0,0,0,.18);',
			'font-family:var(--dsw-font-family,system-ui,-apple-system,sans-serif);font-size:12px;line-height:1.4}',
			'.dsh-ap_popHead{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:9px;',
			'padding-bottom:7px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.18))}',
			'.dsh-ap_popTitle{display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px;white-space:nowrap}',
			'.dsh-ap_modeSeg{display:inline-flex;align-items:center;padding:1px;border-radius:7px;',
			'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.16));gap:1px}',
			'.dsh-ap_modeOpt{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);',
			'font:inherit;font-size:10px;padding:2px 6px;border-radius:5px;cursor:pointer;white-space:nowrap}',
			'.dsh-ap_modeOpt:hover{color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_modeOpt[data-active="true"]{background:var(--dsw-alias-bg-layer-1,#272d38);color:var(--dsw-alias-label-primary,#fff);font-weight:600}',
			'.dsh-ap_modeOpt[data-active="true"][data-val="confirm"]{color:#6092ff}',
			'.dsh-ap_modeOpt[data-active="true"][data-val="auto"]{color:#f59e0b}',
			'.dsh-ap_refreshBtn{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;',
			'padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);',
			'cursor:pointer;font-size:13px;line-height:1;flex:0 0 auto}',
			'.dsh-ap_refreshBtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,currentColor)}',
			'.dsh-ap_refreshBtn:disabled{opacity:.45;cursor:progress}',

			/* Model cards + effort selector */
			'.dsh-ap_sec{margin-bottom:10px;padding-bottom:9px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.16))}',
			'.dsh-ap_secHead{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px}',
			'.dsh-ap_secTitle{font-size:11px;font-weight:600;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_scopeSeg{display:inline-flex;align-items:center;padding:1px;border-radius:6px;',
			'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14));gap:1px}',
			'.dsh-ap_scopeBtn{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);',
			'font:inherit;font-size:10px;padding:1px 6px;border-radius:5px;cursor:pointer;white-space:nowrap}',
			'.dsh-ap_scopeBtn[data-active="true"]{background:var(--dsw-alias-bg-layer-1,#272d38);color:var(--dsw-alias-label-primary,#fff);font-weight:600}',
			'.dsh-ap_modelGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin-bottom:7px}',
			'.dsh-ap_modelCard{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:2px;',
			'padding:5px 7px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.22));',
			'background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,inherit);',
			'cursor:pointer;text-align:left;font:inherit;transition:border-color 120ms ease,background-color 120ms ease}',
			'.dsh-ap_modelCard:hover{border-color:rgba(96,146,255,.5);background:rgba(65,118,230,.08)}',
			'.dsh-ap_modelCard[data-active="true"]{border-color:#4176e6;background:rgba(65,118,230,.16)}',
			'.dsh-ap_modelName{font-size:11px;font-weight:600;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}',
			'.dsh-ap_modelMeta{font-size:9px;color:var(--dsw-alias-label-secondary,#8a94a6);display:flex;align-items:center;gap:4px}',
			'.dsh-ap_effortRow{display:flex;align-items:center;justify-content:space-between;gap:8px}',
			'.dsh-ap_effortLabel{font-size:11px;color:var(--dsw-alias-label-secondary,#9aa4b2);white-space:nowrap}',
			'.dsh-ap_effortPills{display:inline-flex;align-items:center;gap:3px;flex-wrap:wrap;justify-content:flex-end}',
			'.dsh-ap_effortBtn{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.26));border-radius:5px;',
			'background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);font:inherit;font-size:10px;',
			'font-weight:500;padding:2px 7px;cursor:pointer;line-height:1.2;transition:all 120ms ease}',
			'.dsh-ap_effortBtn:hover{border-color:rgba(96,146,255,.55);color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_effortBtn[data-active="true"]{border-color:#4176e6;background:#4176e6;color:#fff;font-weight:600}',
			'.dsh-ap_intentRow{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:7px;padding-top:7px;',
			'border-top:1px dashed var(--dsw-alias-border-l1,rgba(128,128,128,.18))}',
			'.dsh-ap_engineRow{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:5px}',
			'.dsh-ap_intentBtn{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.26));border-radius:5px;',
			'background:transparent;color:var(--dsw-alias-label-secondary,#9aa4b2);font:inherit;font-size:10px;',
			'font-weight:500;padding:2px 6px;cursor:pointer;line-height:1.2;transition:all 120ms ease}',
			'.dsh-ap_intentBtn:hover{border-color:rgba(96,146,255,.55);color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_intentBtn[data-active="true"]{border-color:#10b981;background:rgba(16,185,129,.18);color:#34d399;font-weight:600}',
			'.dsh-ap_intentBtn[data-active="true"][data-intent="boost"]{border-color:#a855f7;background:rgba(168,85,247,.18);color:#c084fc}',
			'.dsh-ap_intentBtn[data-active="true"][data-intent="direct"]{border-color:#64748b;background:rgba(100,116,139,.2);color:var(--dsw-alias-label-primary,#fff)}',

			/* Quota bars */
			'.dsh-ap_group{margin-bottom:8px}',
			'.dsh-ap_group:last-of-type{margin-bottom:0}',
			'.dsh-ap_groupName{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#9aa4b2);margin-bottom:4px;',
			'display:flex;align-items:center;justify-content:space-between}',
			'.dsh-ap_group[data-primary="true"] .dsh-ap_groupName{color:var(--dsw-alias-label-primary,#eef2f7)}',
			'.dsh-ap_groupTag{font-size:9px;font-weight:500;padding:1px 5px;border-radius:4px;background:rgba(65,118,230,.18);color:#6092ff}',
			'.dsh-ap_bucket{margin-bottom:5px}',
			'.dsh-ap_bucket:last-child{margin-bottom:0}',
			'.dsh-ap_bRow{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:2px}',
			'.dsh-ap_bLabel{font-size:11px;color:var(--dsw-alias-label-primary,inherit)}',
			'.dsh-ap_bPct{font-size:11px;font-weight:600;font-variant-numeric:tabular-nums}',
			'.dsh-ap_bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.22));overflow:hidden;margin-bottom:2px}',
			'.dsh-ap_barFill{height:100%;border-radius:999px;transition:width 240ms ease}',
			'.dsh-ap_reset{font-size:10px;color:var(--dsw-alias-label-secondary,#8a94a6);font-variant-numeric:tabular-nums}',
			'.dsh-ap_muted{font-size:11px;color:var(--dsw-alias-label-secondary,#8a94a6);padding:4px 0}',
			'.dsh-ap_err{font-size:11px;color:var(--dsw-alias-state-error-primary,#ef4444);padding:4px 0;word-break:break-word}',
			'.dsh-ap_foot{margin-top:8px;padding-top:7px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.18));',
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

		function formatUpdatedClock(iso) {
			if (!iso) return '';
			const ms = Date.parse(iso);
			if (!Number.isFinite(ms)) return '';
			const d = new Date(ms + 8 * 3600 * 1000);
			const hh = String(d.getUTCHours()).padStart(2, '0');
			const mi = String(d.getUTCMinutes()).padStart(2, '0');
			const ss = String(d.getUTCSeconds()).padStart(2, '0');
			return `${hh}:${mi}:${ss} CST`;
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
			// Prefer highest available reasoning effort (xhigh -> high -> medium -> last)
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

		function PilotPopover(props) {
			const {
				anchorRect,
				mode,
				activeRun,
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
			const left = anchorRect
				? Math.max(12, Math.min(vw - popWidth - 12, anchorRect.left + anchorRect.width / 2 - popWidth / 2))
				: 12;
			const bottom = anchorRect && typeof window !== 'undefined'
				? Math.max(12, window.innerHeight - anchorRect.top + 8)
				: 56;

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

			// Highlight the quota group(s) actually used by planModel / auditModel
			const usedGroups = new Set();
			for (const mid of [planModel, auditModel]) {
				if (/^claude|gpt|openai/i.test(mid || '')) usedGroups.add('claude');
				else if (mid) usedGroups.add('gemini');
			}

			const groups = Array.isArray(usage?.groups) ? usage.groups : [];
			const loadingAny = usageLoading || modelsLoading;

			const card = h(
				'div',
				{
					className: 'dsh-ap_pop',
					role: 'dialog',
					'aria-label': 'AGY 领航模型与额度设置',
					style: { left: `${Math.round(left)}px`, bottom: `${Math.round(bottom)}px` },
					onMouseEnter,
					onMouseLeave,
				},
				// 1. Header + quick mode switcher + refresh
				h(
					'div',
					{ className: 'dsh-ap_popHead' },
					h('div', { className: 'dsh-ap_popTitle' }, h('span', null, 'AGY 领航')),
					h(
						'div',
						{ className: 'dsh-ap_modeSeg', role: 'group', 'aria-label': '领航模式' },
						[
							{ val: 'off', label: '关' },
							{ val: 'confirm', label: '确认' },
							{ val: 'auto', label: '全自动⚡' },
						].map((opt) =>
							h(
								'button',
								{
									key: opt.val,
									type: 'button',
									className: 'dsh-ap_modeOpt',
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

				// 2. AGY Model Cards + Reasoning Effort Picker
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
								{ id: 'both', label: '同模' },
								{ id: 'plan', label: '规划' },
								{ id: 'audit', label: '审计' },
							].map((sc) =>
								h(
									'button',
									{
										key: sc.id,
										type: 'button',
										className: 'dsh-ap_scopeBtn',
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
							? h('div', { className: 'dsh-ap_err' }, `模型列表读取失败：${modelsData?.error || '请确认 agy 已登录'}`)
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
					// Intent preprocessing selector: Grill (/grill-me) | Boost (/boost) | Direct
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

				// 3. AGY 5h & Weekly Quota section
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

				activeRun &&
					h(
						'div',
						{ className: 'dsh-ap_runNote' },
						`当前任务：${activeRun.runId} [${activeRun.phase}]${activeRun.lastProgress ? ` · ${activeRun.lastProgress}` : ''}`,
					),

				// 4. Footer summary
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
					h('span', null, usage?.fetchedAt ? `更新 ${formatUpdatedClock(usage.fetchedAt)}` : ''),
				),
			);

			if (createPortal && typeof document !== 'undefined' && document.body) {
				return createPortal(card, document.body);
			}
			return card;
		}

		function AgyPilotControl(props) {
			const { sessionId } = props;
			const [mode, setMode] = useState('off');
			const [activeRun, setActiveRun] = useState(null);
			const [saving, setSaving] = useState(false);
			const [hoverOpen, setHoverOpen] = useState(false);
			const [anchorRect, setAnchorRect] = useState(null);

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

			const refreshState = useCallback(async (signal) => {
				if (!sessionId) return;
				try {
					const res = await fetch(`${STATE_PATH}?sessionId=${encodeURIComponent(sessionId)}`, {
						method: 'GET',
						credentials: 'same-origin',
						cache: 'no-store',
						signal,
					});
					if (!res.ok) return;
					const data = await res.json();
					if (!mountedRef.current || data?.ok !== true) return;
					if (data.mode === 'off' || data.mode === 'confirm' || data.mode === 'auto') {
						setMode(data.mode);
					}
					setActiveRun(data.activeRun ?? null);
					if (data.config?.planModel) setPlanModel(data.config.planModel);
					if (data.config?.auditModel) setAuditModel(data.config.auditModel);
					if (typeof data.config?.syncModels === 'boolean') setSyncModels(data.config.syncModels);
					if (data.config?.intentMode) setIntentMode(data.config.intentMode);
					if (data.config?.grillEngine) setGrillEngine(data.config.grillEngine);
				} catch {
					// Keep previous state on transient network error
				}
			}, [sessionId]);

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
				const ctrl = new AbortController();
				refreshState(ctrl.signal);
				// Silently warm browser state from host caches so first hover pops up in 0ms
				fetchUsage(false);
				fetchModels(false);
				return () => {
					mountedRef.current = false;
					clearHoverTimers();
					ctrl.abort();
				};
			}, [refreshState, fetchUsage, fetchModels, clearHoverTimers]);

			// Poll run state only when enabled or active
			useEffect(() => {
				if (!sessionId) return undefined;
				const busy = activeRun && (activeRun.phase === 'planning' || activeRun.phase === 'auditing');
				if (mode === 'off' && !activeRun) return undefined;
				const intervalMs = busy ? 2500 : 12000;
				const timer = setInterval(() => {
					refreshState();
				}, intervalMs);
				return () => clearInterval(timer);
			}, [sessionId, mode, activeRun, refreshState]);

			const updateMode = useCallback(async (nextMode) => {
				if (!sessionId || saving) return;
				setSaving(true);
				const prev = mode;
				setMode(nextMode);
				try {
					const res = await fetch(MODE_PATH, {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ sessionId, mode: nextMode }),
					});
					if (!res.ok) {
						if (mountedRef.current) setMode(prev);
						return;
					}
					const data = await res.json();
					if (mountedRef.current && data?.ok === true && data.mode) {
						setMode(data.mode);
					}
				} catch {
					if (mountedRef.current) setMode(prev);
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

			// Left-click cycles: off -> confirm -> auto -> off
			const onPrimaryClick = useCallback((event) => {
				event.preventDefault();
				event.stopPropagation();
				const next = mode === 'off' ? 'confirm' : mode === 'confirm' ? 'auto' : 'off';
				updateMode(next);
			}, [mode, updateMode]);

			// Right-click directly toggles confirm <-> auto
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
			}, [fetchUsage, fetchModels]);

			const busy = Boolean(activeRun && (activeRun.phase === 'planning' || activeRun.phase === 'auditing'));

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
						'aria-label': mode === 'auto' ? 'AGY 领航（全自动）' : mode === 'confirm' ? 'AGY 领航（规划后确认）' : 'AGY 领航（关闭）',
						'aria-pressed': mode !== 'off',
						onClick: onPrimaryClick,
						onContextMenu,
					},
					h('span', { className: 'dsh-ap_dot', 'aria-hidden': 'true' }),
					h('span', null, 'AGY 领航'),
					mode === 'auto' && h('span', { className: 'dsh-ap_bolt', 'aria-hidden': 'true' }, '⚡'),
				),
				hoverOpen &&
					h(PilotPopover, {
						anchorRect,
						mode,
						activeRun,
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
			},
		};
	},
});
