window.__ModuleLoader__.load({
  id: 'dsh-cr-tree',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PACKAGE = 'dsh-cr-tree'
    const KIND = 'cr-tree'
    const API = '/cr-tree'

    /** Pointer travel (px) before a press becomes a pan instead of a click. */
    const DRAG_THRESHOLD = 4
    /** Bottom breathing room so the docked third-party overlay never covers a button. */
    const SCROLL_SAFE_PAD = 120

    const TRIGGERS = {
      init: { label: 'init', token: '--dsw-alias-brand-primary' },
      manual: { label: 'manual', token: '--dsw-alias-state-success-primary' },
      timer: { label: 'timer', token: '--dsw-alias-state-idle-primary' },
      auto_backup: { label: 'auto', token: '--dsw-alias-state-warn-primary' },
      pre_turn_temp: { label: 'temp', token: '--dsw-alias-label-secondary' },
      // Parallel trials are a first-class trigger: without these two entries the
      // tree fell back to `manual` and every node read as a manual checkpoint.
      parallel_trial: { label: 'trial', token: '--dsw-alias-brand-primary' },
      pre_parallel: { label: 'pre-parallel', token: '--dsw-alias-state-warn-primary' },
      pinned: { label: 'pinned', token: '--dsw-alias-state-success-primary' },
    }

    const STYLE = `.cr-root{height:100%;display:flex;flex-direction:column;min-width:0;min-height:0;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:1.5;background:var(--dsw-alias-bg-base)}
.cr-titlebar{flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:8px 12px 6px}
.cr-title{font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary)}
.cr-grow{flex:1 1 auto;min-width:0}
.cr-tool{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;min-width:26px;height:26px;border-radius:7px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.cr-tool:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.cr-tool:disabled{opacity:.4;cursor:not-allowed}
.cr-tool-label{font-size:12px;padding:0 9px;min-width:0}
.cr-canvas{flex:0 0 auto;height:30vh;min-height:170px;max-height:34%;position:relative;overflow:hidden;cursor:grab;touch-action:none;background-color:var(--dsw-alias-bg-layer-1);background-image:radial-gradient(color-mix(in srgb, var(--dsw-alias-label-secondary) 26%, transparent) 1px, transparent 1px);background-size:16px 16px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.cr-canvas[data-panning="true"]{cursor:grabbing}
.cr-canvas svg{display:block;width:100%;height:100%;position:relative}
.cr-hint{position:absolute;left:10px;bottom:5px;font-size:10.5px;color:var(--dsw-alias-label-secondary);pointer-events:none;opacity:.6}
.cr-overlay{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12px;background:var(--dsw-alias-bg-base)}
.cr-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;padding-bottom:${SCROLL_SAFE_PAD}px}
.cr-block{padding:12px;display:flex;flex-direction:column;gap:10px}
.cr-divider{height:1px;background:var(--dsw-alias-border-l1);flex:0 0 auto}
.cr-node{display:flex;flex-direction:column;gap:4px}
.cr-node-row{display:flex;align-items:center;gap:6px;min-width:0}
.cr-name{font-size:15px;font-weight:700;line-height:1.35;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cr-name-input{flex:1 1 auto;font:inherit;font-size:15px;font-weight:700;padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);min-width:0}
.cr-name-input:focus{outline:none}
.cr-icon-btn{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);width:26px;height:26px;min-width:26px;padding:0;border-radius:7px;cursor:pointer;font:inherit;font-size:13px;display:inline-flex;align-items:center;justify-content:center}
.cr-icon-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.cr-badges{display:flex;align-items:center;gap:5px;flex-wrap:nowrap;overflow:hidden}
.cr-meta{font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cr-cards{display:flex;flex-direction:column;gap:8px;margin-top:2px}
.cr-card[data-blocked="true"] .cr-card-hint{color:var(--dsw-alias-state-warn-primary)}
.cr-spinner{width:11px;height:11px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;display:inline-block;animation:cr-spin .7s linear infinite}
@keyframes cr-spin{to{transform:rotate(360deg)}}
.cr-danger-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px}
.cr-ghost{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:5px 10px;border-radius:8px;cursor:pointer;white-space:nowrap}
.cr-ghost:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.cr-status{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);min-width:0}
.cr-dot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-state-success-primary)}
.cr-dot[data-idle="true"]{background:var(--dsw-alias-state-idle-primary)}
.cr-history{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;padding:1px 8px;border-radius:999px;cursor:pointer;white-space:nowrap}
.cr-history:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.cr-chips{display:flex;flex-wrap:wrap;gap:5px}
.cr-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:1px 8px;font-size:11.5px;cursor:pointer;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit}
.cr-row{display:flex;align-items:center;gap:8px}
.cr-field{flex:1 1 auto;min-width:0;height:38px;box-sizing:border-box;font:inherit;font-size:13px;padding:0 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.cr-field:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.cr-cta:disabled{opacity:.45;cursor:not-allowed}
.cr-error{font-size:12px;color:var(--dsw-alias-state-error-primary);padding:0 12px 8px}
.cr-summary{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary)}
.cr-summary-strong{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.cr-store-row{display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1)}
.cr-store-row[data-current="true"]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}
.cr-store-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.cr-store-title{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cr-store-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cr-store-actions{display:flex;align-items:center;gap:5px;flex:0 0 auto}
.cr-badge-current{font-size:10.5px;padding:0 6px;border-radius:4px;border:1px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.cr-empty-note{font-size:12px;color:var(--dsw-alias-label-secondary)}
.cr-star{appearance:none;border:1px solid transparent;background:transparent;cursor:pointer;font-size:14px;line-height:1;padding:2px 4px;border-radius:6px;color:var(--dsw-alias-label-secondary)}
.cr-star:hover{background:var(--dsw-alias-bg-layer-2)}
.cr-diff-head{display:flex;align-items:center;gap:6px;padding:7px 10px;cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);user-select:none}
.cr-diff-counts{display:flex;gap:7px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.cr-badge{font-size:10.5px;font-weight:700;padding:0 4px;border-radius:3px;font-variant-numeric:tabular-nums}
.cr-badge[data-kind="A"]{color:var(--dsw-alias-state-success-primary)}
.cr-badge[data-kind="M"]{color:var(--dsw-alias-state-warn-primary)}
.cr-badge[data-kind="D"]{color:var(--dsw-alias-state-error-primary)}
.cr-files{max-height:190px;overflow:auto;border-top:1px solid var(--dsw-alias-border-l1)}
.cr-file{display:flex;align-items:center;gap:7px;width:100%;padding:4px 10px;background:transparent;border:none;color:inherit;font:inherit;font-size:12px;cursor:pointer;text-align:left}
.cr-file-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
.cr-diffcode{margin:0;max-height:240px;overflow:auto;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.5}
.cr-dl{display:block;padding:0 10px;white-space:pre}
.cr-dl[data-kind="add"]{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent)}
.cr-dl[data-kind="del"]{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)}
.cr-dl[data-kind="hunk"]{color:var(--dsw-alias-label-secondary);opacity:.85}
.cr-dl[data-kind="meta"]{color:var(--dsw-alias-label-secondary);opacity:.6}
.cr-ghost-edge{fill:none;stroke:var(--dsw-alias-brand-primary);stroke-width:1.5;stroke-dasharray:5 4;opacity:.7}
.cr-ghost-text{fill:var(--dsw-alias-brand-primary);font-size:12px;font-weight:600}
.cr-ghost-sub{fill:var(--dsw-alias-label-secondary);font-size:11px}
.cr-hdr-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.cr-hdr-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}
.cr-root,.cr-foot,.cr-par{--cr-ink:var(--dsw-alias-label-primary);--cr-ink-55:color-mix(in srgb, var(--cr-ink) 55%, transparent);--cr-ink-65:color-mix(in srgb, var(--cr-ink) 65%, transparent);--cr-ink-70:color-mix(in srgb, var(--cr-ink) 70%, transparent);--cr-line-soft:color-mix(in srgb, var(--cr-ink) 26%, transparent);--cr-line:color-mix(in srgb, var(--cr-ink) 32%, transparent);--cr-line-hover:color-mix(in srgb, var(--cr-ink) 70%, transparent);--cr-fill:color-mix(in srgb, var(--cr-ink) 8%, transparent);--cr-fill-strong:color-mix(in srgb, var(--cr-ink) 14%, transparent);--cr-recess:color-mix(in srgb, var(--cr-ink) 5%, var(--dsw-alias-bg-base));--cr-focus:var(--dsw-alias-brand-primary);--cr-danger:var(--dsw-alias-state-error-primary)}
.cr-field,.cr-name-input{background:var(--cr-recess);border:1.5px solid var(--cr-line);box-shadow:inset 0 1px 2px rgb(0 0 0 / 18%);color:var(--cr-ink)}
.cr-field::placeholder{color:var(--cr-ink-55)}
.cr-field:hover{border-color:var(--cr-line-hover)}
.cr-field:focus,.cr-name-input:focus{outline:2px solid var(--cr-focus);outline-offset:1px;border-color:var(--cr-focus)}
.cr-card{appearance:none;display:flex;flex-direction:row;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;text-align:left;border:1.5px solid var(--cr-line);background:var(--cr-fill);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer;transition:background .12s ease,border-color .12s ease,transform .06s ease}
.cr-card:hover:not(:disabled){background:var(--cr-fill-strong);border-color:var(--cr-line-hover)}
.cr-card:active:not(:disabled){transform:translateY(1px)}
.cr-card:disabled{opacity:.42;cursor:not-allowed;border-style:dashed}
.cr-card[data-emphasis="true"]{border-color:var(--cr-line)}
.cr-card[data-blocked="true"]{border-style:dashed}
.cr-card-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.cr-card-title{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px;color:var(--cr-ink)}
.cr-card-hint{font-size:12px;color:var(--cr-ink-70);line-height:1.45}
.cr-card-arrow{flex:0 0 auto;font-size:15px;line-height:1;color:var(--cr-ink-70);transition:transform .12s ease,color .12s ease}
.cr-card:hover:not(:disabled) .cr-card-arrow{transform:translateX(3px);color:var(--cr-ink)}
.cr-card:disabled .cr-card-arrow{display:none}
.cr-tool,.cr-icon-btn,.cr-star,.cr-history,.cr-ghost,.cr-chip{background:var(--cr-fill);border:1px solid var(--cr-line-soft);color:var(--cr-ink-70)}
.cr-tool:hover:not(:disabled),.cr-icon-btn:hover:not(:disabled),.cr-star:hover,.cr-history:hover,.cr-ghost:hover,.cr-chip:hover{background:var(--cr-fill-strong);border-color:var(--cr-line);color:var(--cr-ink)}
.cr-tool[data-active="true"]{background:var(--cr-ink);color:var(--dsw-alias-bg-base);border-color:transparent;font-weight:600}
.cr-tool[data-active="true"]:hover{background:var(--cr-ink);color:var(--dsw-alias-bg-base)}
.cr-star[data-on="true"]{color:var(--dsw-alias-bg-base);background:var(--dsw-alias-state-warn-primary);border-color:transparent}
.cr-star[data-on="true"]:hover{background:var(--dsw-alias-state-warn-primary)}
.cr-chip[data-head="true"]{border-color:var(--cr-line-hover);color:var(--cr-ink)}
.cr-card:focus-visible,.cr-cta:focus-visible,.cr-tool:focus-visible,.cr-icon-btn:focus-visible,.cr-danger:focus-visible,.cr-chip:focus-visible,.cr-star:focus-visible,.cr-history:focus-visible,.cr-ghost:focus-visible{outline:2px solid var(--cr-focus);outline-offset:2px}
.cr-cta{appearance:none;height:38px;padding:0 16px;border-radius:9px;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1.5px solid var(--cr-line);background:var(--cr-fill);color:var(--dsw-alias-label-primary)}
.cr-cta:hover:not(:disabled){background:var(--cr-fill-strong);border-color:var(--cr-line-hover)}
.cr-cta-secondary{border-color:color-mix(in srgb, var(--cr-ink) 65%, transparent);background:color-mix(in srgb, var(--cr-ink) 10%, transparent);color:var(--cr-ink)}
.cr-cta-secondary:hover:not(:disabled){background:color-mix(in srgb, var(--cr-ink) 18%, transparent);border-color:var(--cr-ink)}
.cr-cta-primary{border-color:transparent;background:var(--cr-ink);color:var(--dsw-alias-bg-base);font-weight:700}
.cr-cta-primary:hover:not(:disabled){opacity:.9;background:var(--cr-ink)}
.cr-cta:active:not(:disabled){transform:translateY(1px)}
.cr-cta:disabled,.cr-tool:disabled,.cr-icon-btn:disabled{opacity:.42;cursor:not-allowed}
.cr-danger{appearance:none;border:1.5px solid color-mix(in srgb, var(--cr-danger) 55%, transparent);background:color-mix(in srgb, var(--cr-danger) 12%, transparent);color:var(--cr-danger);font:inherit;font-size:12px;padding:5px 10px;border-radius:8px;cursor:pointer;white-space:nowrap;font-weight:600}
.cr-danger:hover:not(:disabled){background:color-mix(in srgb, var(--cr-danger) 20%, transparent);border-color:var(--cr-danger)}
.cr-danger:disabled{opacity:.42;cursor:not-allowed;border-style:dashed}
.cr-danger-solid{background:var(--cr-danger);color:#fff;border-color:transparent;font-weight:600}
.cr-tag{font-size:11px;padding:0;border-radius:4px;border:none;white-space:nowrap;color:var(--cr-ink-70);background:none}
.cr-meta,.cr-note{color:var(--cr-ink-70)}
.cr-warn{margin-top:4px;padding:6px 9px;border-radius:8px;font-size:11.5px;line-height:1.45;color:var(--cr-danger);background:color-mix(in srgb, var(--cr-danger) 12%, transparent);border:1.5px solid color-mix(in srgb, var(--cr-danger) 45%, transparent)}
.cr-status,.cr-diff-head{color:var(--cr-ink-70)}
.cr-preview{font-size:12px;color:var(--cr-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-left:3px solid var(--cr-line-hover);background:color-mix(in srgb, var(--cr-ink) 5%, transparent);padding:6px 10px;border-radius:0 8px 8px 0}
.cr-preview[data-empty="true"]{opacity:.65;font-style:italic;color:var(--cr-ink-65);background:none;border-left-color:var(--cr-line-soft)}
.cr-diff{border:1px solid var(--cr-line-soft);border-radius:10px;overflow:hidden}
.cr-diff-head:hover{background:var(--cr-fill)}
.cr-file:hover{background:var(--cr-fill)}
.cr-file[data-open="true"]{background:var(--cr-fill-strong)}
.cr-node-box{fill:var(--dsw-alias-bg-base);stroke:color-mix(in srgb, var(--cr-ink) 55%, transparent);stroke-width:1.5;transition:stroke .12s ease,fill .12s ease}
.cr-node-box[data-selected="true"]{fill:var(--dsw-alias-bg-layer-2);stroke:var(--dsw-alias-brand-primary);stroke-width:2}
.cr-node-ring{fill:none;stroke:var(--dsw-alias-brand-primary);stroke-width:2.5}
.cr-ghost-box{fill:var(--dsw-alias-bg-base);stroke:var(--dsw-alias-brand-primary);stroke-width:1.5;stroke-dasharray:6 4;opacity:.9}
.cr-foot{position:relative;display:inline-flex;align-items:center}
.cr-foot-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--cr-ink-65);cursor:pointer;transition:background .12s ease,color .12s ease}
.cr-foot-btn:hover:not(:disabled),.cr-foot-btn[data-open="true"]{background:var(--cr-fill);color:var(--cr-ink)}
.cr-foot-btn:focus-visible{outline:2px solid var(--cr-focus);outline-offset:2px}
.cr-foot-btn:disabled{opacity:.5;cursor:progress}
.cr-pop{position:fixed;z-index:60;display:flex;flex-direction:row;align-items:center;gap:6px;width:288px;box-sizing:border-box;padding:6px 8px;border-radius:10px;background:var(--dsw-alias-bg-base);border:1.5px solid var(--cr-line);box-shadow:0 10px 26px rgb(0 0 0 / 32%)}
.cr-pop-input{flex:1 1 auto;min-width:0;height:30px;font-size:12.5px;padding:0 8px}
.cr-pop-go{flex:0 0 auto;height:30px;padding:0 10px;font-size:12px;white-space:nowrap}
.cr-par{margin:6px 0 0}
.cr-par-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;border:1.5px solid var(--cr-line);border-radius:10px;background:var(--cr-fill)}
.cr-par-title{font-size:12px;font-weight:700;color:var(--cr-ink);white-space:nowrap}
.cr-par-input{flex:1 1 220px;min-width:150px;height:30px;font-size:12px}
.cr-par-chips{display:flex;flex-wrap:wrap;gap:5px;width:100%}
.cr-par-chip{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:11px;border:1px solid var(--cr-line);color:var(--cr-ink-70);font-variant-numeric:tabular-nums;white-space:nowrap}
.cr-par-chip[data-state="running"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.cr-par-chip[data-state="succeeded"]{border-color:color-mix(in srgb,var(--cr-ink) 45%,transparent);color:var(--cr-ink)}
.cr-par-chip[data-state="failed"],.cr-par-chip[data-state="cancelled"]{border-style:dashed;opacity:.7}
.cr-par-chip[data-winner="true"]{background:var(--cr-ink);color:var(--dsw-alias-bg-base);border-color:transparent;font-weight:700}
.cr-par-err{width:100%;font-size:11.5px;color:var(--cr-danger);font-weight:600}
.cr-par-compare{width:100%;max-height:300px;overflow-y:auto;padding:2px 2px 10px;border-top:1px solid var(--cr-line-soft);margin-top:2px}
.cr-par-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px;align-items:start;padding-bottom:4px}
.cr-par-card{display:flex;flex-direction:column;gap:6px;padding:8px;border:1.5px solid var(--cr-line);border-radius:10px;background:var(--cr-fill);min-height:0;overflow:visible}
.cr-par-card-head{display:flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:12px;color:var(--cr-ink)}
.cr-par-card-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.cr-par-scroll{max-height:140px;overflow-y:auto}
.cr-trial-quote.cr-par-scroll{padding:6px 10px}
.cr-par-rec{display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--cr-ink-70);white-space:nowrap;cursor:pointer}
.cr-par-rec input{accent-color:var(--dsw-alias-brand-primary);margin:0}
.cr-trial{display:flex;flex-direction:column;gap:7px;padding:10px;border:1.5px solid var(--cr-line);border-radius:10px;background:var(--cr-fill)}
.cr-trial-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;color:var(--cr-ink)}
.cr-trial-reason{font-size:12px;color:var(--cr-ink-70);line-height:1.45;white-space:pre-wrap}
.cr-trial-quote{border-left:3px solid var(--cr-line-hover);background:color-mix(in srgb, var(--cr-ink) 5%, transparent);padding:6px 10px;border-radius:0 8px 8px 0;color:var(--cr-ink);font-size:12px;line-height:1.5;white-space:pre-wrap}
.cr-trial-tag{font-size:10.5px;font-weight:700;padding:0 6px;border-radius:999px;border:1px solid currentColor;white-space:nowrap}
.cr-trial-tag[data-ok="true"]{color:var(--dsw-alias-state-success-primary)}
.cr-trial-tag[data-bad="true"]{color:var(--cr-danger)}
.cr-trial-tag[data-winner="true"]{color:var(--dsw-alias-state-warn-primary)}
.cr-node-badge{font-size:10px;font-weight:700;fill:var(--dsw-alias-bg-base)}
.cr-node-badge-bg{fill:var(--dsw-alias-label-primary)}
.cr-node-badge-winner{fill:var(--dsw-alias-state-warn-primary)}
.cr-node-box[data-trial="true"]{stroke-dasharray:none}
.cr-node-box[data-trial="failed"]{stroke-dasharray:5 4;opacity:.75}
.cr-cfg-root{display:flex;flex-direction:column;gap:10px;padding:10px 12px 120px;overflow-y:auto;flex:1 1 auto;min-height:0}
.cr-tabs{display:flex;gap:4px;border-bottom:1px solid var(--cr-line-soft);padding-bottom:6px}
.cr-tab{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:4px 10px;border-radius:8px;cursor:pointer}
.cr-tab:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.cr-tab[data-active="true"]{background:color-mix(in srgb, currentColor 10%, transparent);border-color:var(--cr-line);color:var(--dsw-alias-label-primary)}
.cr-cfg{display:flex;flex-direction:column;gap:8px;min-width:0}
.cr-cfg-label{font-size:12px;color:var(--cr-ink-65)}
.cr-cfg-value{font-size:12px;word-break:break-all;padding:6px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--cr-line-soft)}
.cr-ok{font-size:12px;color:var(--cr-ink-65);border-left:2px solid var(--cr-line);padding-left:8px}
.cr-seg{display:inline-flex;gap:2px;padding:2px;border-radius:9px;border:1px solid var(--cr-line);background:var(--cr-fill);align-self:flex-start}
.cr-seg-btn{appearance:none;border:0;background:transparent;color:var(--cr-ink-65);font:inherit;font-size:12px;padding:4px 10px;border-radius:7px;cursor:pointer}
.cr-seg-btn[data-active="true"]{background:color-mix(in srgb, currentColor 12%, transparent);color:var(--dsw-alias-label-primary)}
.cr-seg-btn:hover:not([data-active="true"]){color:var(--dsw-alias-label-primary)}`

    const STYLE_ID = 'dsh-cr-tree-styles'

    /**
     * Inject the stylesheet exactly once, into `document.head`.
     *
     * It used to live inside the panel body, so the header button, the footer
     * Redo entry and the composer controls were unstyled until the panel was
     * opened. Rendering into `head` also makes hot reload an in-place update.
     * @returns {HTMLStyleElement | null}
     */
    function ensureStyles() {
      if (typeof document === 'undefined' || document.head === undefined || document.head === null) return null
      let tag = document.getElementById(STYLE_ID)
      if (tag === null) {
        tag = document.createElement('style')
        tag.id = STYLE_ID
        document.head.appendChild(tag)
      }
      if (tag.textContent !== STYLE) tag.textContent = STYLE
      return tag
    }

    function shortTime(timestamp) {
      const date = new Date(timestamp)
      const pad = (value) => String(value).padStart(2, '0')
      const diff = Math.max(0, Date.now() - timestamp)
      if (diff < 60_000) return t(L, 'just now')
      if (diff < 3_600_000) return t(L, '{n}m ago', { n: Math.floor(diff / 60_000) })
      if (diff < 86_400_000) return t(L, '{n}h ago', { n: Math.floor(diff / 3_600_000) })
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value <= 0) return '0 KB'
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`
      return `${(value / (1024 * 1024)).toFixed(1)} MB`
    }

    function truncate(text, limit) {
      const value = String(text ?? '')
      return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
    }

    /**
     * Fetch JSON and fail with something a human can act on.
     *
     * A bare `response.json()` on a 404 (or any empty body) throws
     * "Unexpected end of JSON input", which hides the real status. This checks the
     * status and the body first, so the panel can say `HTTP 404 · /cr-tree/state`
     * instead.
     */
    async function requestJson(url) {
      const response = await fetch(url, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      })
      const body = await response.text()
      if (response.ok !== true) {
        const detail = response.statusText === '' ? '' : ` ${response.statusText}`
        throw new Error(t(L, 'HTTP {status}{detail} · {url}', { status: response.status, detail, url }))
      }
      if (body.trim().length === 0) {
        throw new Error(t(L, 'HTTP {status} answered with an empty body · {url}', { status: response.status, url }))
      }
      try {
        return JSON.parse(body)
      } catch {
        throw new Error(t(L, 'HTTP {status} returned non-JSON · {url}: {body}', { status: response.status, url, body: body.slice(0, 120) }))
      }
    }

    /**
     * Trial + verdict details for one `parallel_trial` node.
     *
     * Read-only facts stay read-only (a quote block, never a button), and the one
     * action — adopt — is the only inverted control in the block.
     */
    function TrialBlock({ node, onAdopt }) {
      const trial = node.trial
      const verdict = node.verdict ?? null
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const summary = String(trial.assistantSummary ?? '')
      const tag = verdict === null
        ? { label: t(L, 'not verified'), ok: false, bad: false, winner: false }
        : verdict.degraded === true
          // Degraded means "no judgement was produced", not "failed".
          ? { label: t(L, 'not verified (degraded)'), ok: false, bad: false, winner: false }
          : {
            label: t(L, '{state} · {score}/100', { state: verdict.passed === true ? t(L, 'passed') : t(L, 'failed judge'), score: verdict.score }),
            ok: verdict.passed === true,
            bad: verdict.passed !== true,
            winner: verdict.winner === true,
          }
      return h('div', { className: 'cr-trial' },
        h('div', { className: 'cr-trial-head' },
          h('span', null, `#${(trial.index ?? 0) + 1} / ${trial.total ?? '?'}`),
          h('span', { className: 'cr-tag' }, `${Math.round((trial.durationMs ?? 0) / 1000)}s`),
          h('span', { className: 'cr-tag' }, t(L, '{n} files', { n: (trial.changedFiles ?? []).length })),
          h('span', {
            className: 'cr-trial-tag',
            'data-ok': String(tag.ok),
            'data-bad': String(tag.bad),
          }, tag.label),
          tag.winner === true ? h('span', { className: 'cr-trial-tag', 'data-winner': 'true' }, t(L, '★ recommended')) : null,
          trial.adopted === true ? h('span', { className: 'cr-trial-tag', 'data-ok': 'true' }, t(L, '✓ adopted')) : null),
        trial.prompt === undefined || trial.prompt === ''
          ? null
          : h('div', { className: 'cr-trial-reason' }, t(L, 'Task: {prompt}', { prompt: trial.prompt })),
        verdict === null || verdict.reason === undefined || verdict.reason === ''
          ? null
          : h('div', { className: 'cr-trial-reason' }, t(L, 'Verdict: {reason}', { reason: verdict.reason })),
        verdict === null || verdict.criteria === undefined || verdict.criteria === ''
          ? null
          : h('div', { className: 'cr-trial-reason' }, t(L, 'Criteria: {criteria}', { criteria: verdict.criteria })),
        summary.length === 0
          ? null
          : h('div', { className: 'cr-trial-quote cr-par-scroll' },
            h('div', null, summary)),
        (trial.changedFiles ?? []).length === 0
          ? null
          : h('div', { className: 'cr-trial-reason' },
            t(L, 'Changed files: {files}', { files: trial.changedFiles.join(t(L, ', ')) })),
        error === null
          ? null
          : h('div', { className: 'cr-par-err' }, [
            h('div', { key: 'msg', title: error },
              error.length > 300 ? `${error.slice(0, 300)}…` : error),
          ]),
        h('button', {
          className: 'cr-cta cr-cta-primary',
          type: 'button',
          disabled: busy === true || trial.adopted === true,
          onClick: async () => {
            if (busy === true) return
            setBusy(true)
            setError(null)
            try {
              await onAdopt(node.node_id)
              // The panel reload updates `node.trial.adopted`, which flips this
              // button to its disabled "already adopted" state.
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause))
            } finally {
              setBusy(false)
            }
          },
        }, busy === true
          ? t(L, 'Adopting…')
          : trial.adopted === true ? t(L, '✓ adopted (current)') : t(L, '✓ Adopt this branch and write the context back')))
    }

    function GraphNode({ box, node, head, selected, nodeW, nodeH, onSelect }) {
      const trigger = TRIGGERS[node.pinned ? 'pinned' : node.trigger] ?? TRIGGERS.manual
      const rawLabel = node.label ?? (node.trigger === 'init' ? t(L, 'workspace + context') : 'checkpoint')
      // Nodes written before the 1-based fix carry `trial #0`; normalize on read so
      // old trees agree with the banner without rewriting their data.
      const label = node.trial !== undefined && node.trial !== null && /^trial #\d+$/iu.test(rawLabel)
        ? t(L, 'Trial #{n}', { n: node.trial.index + 1 })
        : rawLabel
      const accent = `var(${trigger.token})`
      return h('g', {
        transform: `translate(${box.x} ${box.y})`,
        'data-node-id': node.node_id,
        role: 'button',
        tabIndex: 0,
        'aria-label': `${label}, ${t(L, 'trigger ' + trigger.label)}`,
        'aria-pressed': selected,
        style: { cursor: 'pointer' },
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect(node.node_id)
          }
        },
      },
      head
        ? h('rect', {
          className: 'cr-node-ring',
          x: -3, y: -3, width: nodeW + 6, height: nodeH + 6, rx: 11,
        })
        : null,
      h('rect', {
        className: 'cr-node-box',
        'data-selected': String(selected === true),
        'data-head': String(head === true),
        'data-trial': node.trigger !== 'parallel_trial'
          ? 'false'
          : (node.trial?.status === 'failed' || node.trial?.status === 'cancelled' ? 'failed' : 'true'),
        x: 0, y: 0, width: nodeW, height: nodeH, rx: 9,
      }),
      h('rect', { x: 0, y: 10, width: 3, height: nodeH - 20, rx: 2, fill: accent }),
      h('circle', { cx: 16, cy: 14, r: 4, fill: accent }),
      h('text', {
        x: 28, y: 18, fontSize: 13, fontWeight: head ? 700 : 500,
        fill: 'var(--dsw-alias-label-primary)', style: { fontFamily: 'inherit' },
      }, truncate(label, 21)),
      h('text', {
        x: 16, y: 32, fontSize: 11, fill: 'var(--dsw-alias-label-secondary)',
        style: { fontFamily: 'inherit' },
      }, `${t(L, 'trigger ' + trigger.label)} · ${shortTime(node.timestamp)} · seq ${node.context_seq}`),
      node.trigger === 'parallel_trial'
        ? h('g', null,
          h('rect', {
            className: node.verdict?.winner === true ? 'cr-node-badge-winner' : 'cr-node-badge-bg',
            x: nodeW - 44, y: 4, width: 38, height: 14, rx: 7,
          }),
          h('text', {
            className: 'cr-node-badge', x: nodeW - 25, y: 14, textAnchor: 'middle',
            style: { fontFamily: 'inherit' },
          }, `${node.verdict?.winner === true ? '★ ' : ''}#${(node.trial?.index ?? 0) + 1}`))
        : null,
      node.starred === true
        ? h('text', {
          x: nodeW - 10, y: 19, fontSize: 13, textAnchor: 'end',
          fill: 'var(--dsw-alias-state-warn-primary)', style: { fontFamily: 'inherit' },
        }, '★')
        : null,
      node.has_pending
        ? h('circle', { cx: nodeW - 26, cy: 14, r: 3.5, fill: 'var(--dsw-alias-state-success-primary)' })
        : null)
    }

    function RestoreCard({ title, hint, emphasis, blocked, busy, busyText, onClick }) {
      return h('button', {
        className: 'cr-card',
        type: 'button',
        'data-emphasis': String(emphasis === true),
        'data-blocked': String(blocked === true),
        disabled: busy === true || blocked === true,
        title: blocked === true ? hint : title,
        onClick,
      },
        h('span', { className: 'cr-card-body' },
          h('span', { className: 'cr-card-title' },
            busy === true ? h('span', { className: 'cr-spinner' }) : null,
            busy === true ? busyText ?? title : title),
          h('span', { className: 'cr-card-hint' }, hint)),
        h('span', { className: 'cr-card-arrow', 'aria-hidden': true }, '→'))
    }

    /** Danger action with an inline second step. */
    function DangerAction({ armed, label, confirmLabel, disabled, title, onArm, onConfirm, onCancel }) {
      if (armed) {
        return h(React.Fragment, null,
          h('button', { className: 'cr-danger cr-danger-solid', type: 'button', onClick: onConfirm },
            confirmLabel ?? t(L, 'Confirm delete')),
          h('button', { className: 'cr-ghost', type: 'button', onClick: onCancel }, t(L, 'Cancel')))
      }
      return h('button', {
        className: 'cr-danger',
        type: 'button',
        disabled: disabled === true,
        title,
        onClick: onArm,
      }, label)
    }

    /** Compact change summary with an optional per-file unified diff. */
    function DiffBar({ diff, mode, onMode, open, onToggle, openFile, fileDiff, onOpenFile, onCloseFile }) {
      if (diff === null || diff === undefined) return null
      if (typeof diff.error === 'string') {
        return h('div', { className: 'cr-diff' },
          h('div', { className: 'cr-diff-head' }, diff.error))
      }
      const counts = diff.counts ?? { A: 0, M: 0, D: 0, total: 0 }
      const changes = diff.changes ?? []
      const toggleKey = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onToggle()
        }
      }
      return h('div', { className: 'cr-diff' },
        h('div', {
          className: 'cr-diff-head',
          role: 'button',
          tabIndex: 0,
          onClick: onToggle,
          onKeyDown: toggleKey,
        },
        h('span', null, mode === 'vs_parent' ? t(L, 'Compare parent') : t(L, 'Compare current')),
        h('span', { className: 'cr-diff-counts' },
          h('span', { className: 'cr-badge', 'data-kind': 'M' }, `M ${counts.M}`),
          h('span', { className: 'cr-badge', 'data-kind': 'A' }, `A ${counts.A}`),
          h('span', { className: 'cr-badge', 'data-kind': 'D' }, `D ${counts.D}`)),
        h('span', { className: 'cr-grow' }),
        h('button', {
          className: 'cr-history',
          type: 'button',
          title: t(L, 'Switch the comparison base'),
          onClick: (event) => {
            event.stopPropagation()
            onMode(mode === 'vs_parent' ? 'vs_workspace' : 'vs_parent')
          },
        }, mode === 'vs_parent' ? t(L, 'View current workspace') : t(L, 'View parent node')),
        h('span', null, open ? '▴' : '▾')),
        open
          ? h('div', { className: 'cr-files' },
            changes.length === 0
              ? h('div', { className: 'cr-empty-note', style: { padding: '6px 10px' } }, t(L, 'No file changes.'))
              : changes.map(change => h('button', {
                key: change.path,
                className: 'cr-file',
                type: 'button',
                'data-open': String(openFile === change.path),
                title: change.path,
                onClick: () => onOpenFile(change.path),
              },
              h('span', { className: 'cr-badge', 'data-kind': change.status }, change.status),
              h('span', { className: 'cr-file-path' }, change.path))))
          : null,
        open && openFile !== null && fileDiff !== null
          ? h('div', null,
            h('div', { className: 'cr-diff-head', style: { borderTop: '1px solid var(--dsw-alias-border-l1)' } },
              h('span', { className: 'cr-file-path', title: openFile }, openFile),
              h('span', { className: 'cr-grow' }),
              fileDiff.truncated === true
                ? h('span', { className: 'cr-note' }, t(L, 'Truncated at {n} lines', { n: fileDiff.lines }))
                : null,
              h('button', {
                className: 'cr-history',
                type: 'button',
                onClick: onCloseFile,
              }, t(L, 'Collapse diff'))),
            h('pre', { className: 'cr-diffcode' },
              (fileDiff.rows ?? []).map((row, index) => h('span', {
                key: index,
                className: 'cr-dl',
                'data-kind': row.kind,
              }, row.text.length === 0 ? ' ' : row.text))))
          : null)
    }

    function Inspector({
      node, availability, pending, confirmDelete, onDeleteArm, onDeleteCancel, onDeleteConfirm,
      onRestore, onBranchRestore, canBranchRestore, onRename, onBackToHead, onToggleStar,
      diff, diffMode, onDiffMode, diffOpen, onDiffToggle, openFile, fileDiff,
      onOpenFile, onCloseFile, distillNote, onDistillNote, onAdoptTrial,
    }) {
      const [renaming, setRenaming] = React.useState(false)
      const [draft, setDraft] = React.useState('')
      const [branchBusy, setBranchBusy] = React.useState(false)
      const [branchError, setBranchError] = React.useState(null)

      React.useEffect(() => {
        setRenaming(false)
        setDraft('')
        setBranchError(null)
      }, [node?.node_id])

      if (node === null) {
        return h('div', { className: 'cr-block' },
          h('div', { className: 'cr-meta' }, t(L, 'Select a checkpoint in the tree above.')))
      }

      const verdict = availability[node.node_id] ?? { hard: true, fs_only: true, distilled: true }
      const trigger = TRIGGERS[node.pinned ? 'pinned' : node.trigger] ?? TRIGGERS.manual
      const hardViaFork = verdict.hardViaFork === true && canBranchRestore === true
      const forkUnavailable = verdict.hardViaFork === true && canBranchRestore !== true
      const hardBlocked = hardViaFork !== true && verdict.hard === false
      const distilledBlocked = verdict.distilled === false
      const isRoot = node.parent_id === null
      const submoduleWarning = submoduleWarningText(t, L, node.submodules)

      const runBranchRestore = async () => {
        if (branchBusy) return
        setBranchBusy(true)
        setBranchError(null)
        try {
          const result = await onBranchRestore(node.node_id, verdict.forkAtSeq ?? null)
          if (result === null || result === undefined || result.ok !== true) {
            setBranchError(result?.message ?? t(L, 'Branch restore failed: {detail}', { detail: t(L, 'no fork boundary recorded') }))
          }
        } catch (cause) {
          setBranchError(t(L, 'Branch restore failed: {detail}', { detail: cause instanceof Error ? cause.message : String(cause) }))
        } finally {
          setBranchBusy(false)
        }
      }

      const commitRename = () => {
        const label = draft.trim()
        setRenaming(false)
        if (label.length === 0 || label === (node.label ?? '')) return
        onRename(node.node_id, label)
      }

      return h('div', { className: 'cr-block' },
        h('div', { className: 'cr-node' },
          h('div', { className: 'cr-node-row' },
            renaming
              ? h('input', {
                className: 'cr-name-input',
                autoFocus: true,
                value: draft,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitRename()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setRenaming(false)
                  }
                },
                onBlur: commitRename,
              })
              : h('span', { className: 'cr-name', title: node.label ?? node.node_id },
                node.label ?? node.node_id),
            renaming
              ? null
              : h('button', {
                className: 'cr-icon-btn',
                type: 'button',
                title: t(L, 'Rename this checkpoint'),
                onClick: () => {
                  setDraft(node.label ?? '')
                  setRenaming(true)
                },
              }, '✎'),
            h('button', {
              className: 'cr-star',
              type: 'button',
              'data-on': String(node.starred === true),
              title: node.starred === true ? t(L, 'Remove the milestone star') : t(L, 'Star this checkpoint'),
              onClick: () => onToggleStar(node.node_id),
            }, node.starred === true ? '★' : '☆'),
            h('span', { className: 'cr-grow' }),
            h('div', { className: 'cr-badges' },
              h('span', { className: 'cr-tag', style: { color: `var(${trigger.token})` } }, trigger.label),
              h('span', { className: 'cr-tag' }, shortTime(node.timestamp)),
              h('span', { className: 'cr-tag' }, t(L, 'seq {seq}', { seq: node.context_seq }))),
            h('button', {
              className: 'cr-icon-btn',
              type: 'button',
              title: t(L, 'Select the current HEAD'),
              onClick: onBackToHead,
            }, '⤓')),
          h('div', { className: 'cr-meta', title: node.node_id },
            node.summary === null ? node.node_id : `${node.summary} · ${node.node_id}`)),

        // Nested git roots are recorded as a gitlink only: their working trees
        // do not roll back with this node, and staying silent about that is how
        // one ends up believing the submodule code was restored.
        submoduleWarning === null
          ? null
          : h('div', { className: 'cr-warn' }, submoduleWarning),

        node.trigger === 'parallel_trial' && node.trial !== undefined && node.trial !== null
          ? h(TrialBlock, { node, onAdopt: onAdoptTrial })
          : null,

        h(DiffBar, {
          diff,
          mode: diffMode,
          onMode: onDiffMode,
          open: diffOpen,
          onToggle: onDiffToggle,
          openFile,
          fileDiff,
          onOpenFile,
          onCloseFile,
        }),

        h('div', { className: 'cr-cards' },
          h(RestoreCard, {
            title: t(L, 'Restore all (hard)'),
            hint: hardViaFork
              ? t(L, 'Restored from before a compaction — opens a new branch.')
              : forkUnavailable
                ? t(L, 'This checkpoint predates a compaction — only Files only is available on this host.')
                : hardBlocked ? verdict.reason
                  : t(L, 'Files and conversation context both roll back to this checkpoint.'),
            emphasis: true,
            blocked: hardBlocked,
            busy: pending === 'hard' || branchBusy,
            busyText: hardViaFork ? t(L, 'Opening a new branch…') : t(L, 'Restoring…'),
            onClick: () => {
              if (hardViaFork) void runBranchRestore()
              else onRestore(node.node_id, 'hard')
            },
          }),
          h(RestoreCard, {
            title: t(L, 'Files only'),
            hint: t(L, 'Rolls the workspace back; exports the context as a read-only file.'),
            blocked: false,
            busy: pending === 'fs_only',
            busyText: t(L, 'Exporting…'),
            onClick: () => onRestore(node.node_id, 'fs_only'),
          }),
          h(RestoreCard, {
            title: t(L, 'Distilled (hindsight)'),
            hint: distilledBlocked ? verdict.reason ?? t(L, 'No shared fork point with the current branch.')
              : t(L, 'Rolls back and injects the lessons from the abandoned branch.'),
            blocked: distilledBlocked,
            busy: pending === 'distilled',
            busyText: t(L, 'Summarizing…'),
            onClick: () => onRestore(node.node_id, 'distilled'),
          })),
        branchError === null ? null : h('div', { className: 'cr-error' }, branchError),

        h('input', {
          className: 'cr-field',
          value: distillNote,
          placeholder: t(L, 'Note for the distilled restore'),
          disabled: pending !== null,
          onChange: (event) => onDistillNote(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && distilledBlocked !== true) {
              event.preventDefault()
              onRestore(node.node_id, 'distilled')
            }
          },
        }),

        h('div', { className: 'cr-danger-row' },
          h(DangerAction, {
            armed: confirmDelete === node.node_id,
            label: t(L, 'Delete node'),
            confirmLabel: t(L, 'Confirm delete'),
            disabled: isRoot || pending !== null,
            title: isRoot
              ? t(L, 'The root checkpoint cannot be deleted — delete this session tree in Config → Storage')
              : t(L, 'Delete this node; its children stay on the branch'),
            onArm: () => onDeleteArm(node.node_id),
            onConfirm: () => onDeleteConfirm(node.node_id),
            onCancel: onDeleteCancel,
          }),
          isRoot ? h('span', { className: 'cr-meta' }, t(L, 'root is protected')) : null))
    }

    /** The Config hub: language, git dependency and storage, in three tabs. */
    function ConfigView(props) {
      usePluginLocale()
      const { storage } = props
      const [tab, setTab] = React.useState('language')
      const [config, setConfig] = React.useState(null)
      const [loading, setLoading] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [input, setInput] = React.useState('')
      const [feedback, setFeedback] = React.useState(null)
      const preference = langPreference()

      const load = React.useCallback(async () => {
        setLoading(true)
        try {
          const next = await requestJson(`${API}/config`)
          setConfig(next)
          setInput(next.gitBinary ?? '')
        } catch (cause) {
          setConfig({
            gitBinary: null,
            resolvedGit: null,
            gitVersion: null,
            gitError: cause instanceof Error ? cause.message : String(cause),
          })
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        if (tab === 'dependencies' && config === null) void load()
      }, [config, load, tab])

      const save = async (value) => {
        setSaving(true)
        setFeedback(null)
        try {
          const next = await postJson(`${API}/config`, { gitBinary: value })
          setConfig(next)
          setInput(next.gitBinary ?? '')
          setFeedback({ ok: true, text: t(L, 'Saved. Git: {version}', { version: next.gitVersion ?? '?' }) })
        } catch (cause) {
          setFeedback({
            ok: false,
            text: t(L, 'Verification failed: {detail}', {
              detail: cause instanceof Error ? cause.message : String(cause),
            }),
          })
        } finally {
          setSaving(false)
        }
      }

      const tabButton = (id, label) => h('button', {
        key: id,
        className: 'cr-tab',
        type: 'button',
        'data-active': String(tab === id),
        onClick: () => setTab(id),
      }, label)

      const languagePanel = h('div', { className: 'cr-cfg' },
        h('div', { className: 'cr-cfg-label' }, t(L, 'Language preference')),
        h('div', { className: 'cr-seg' },
          [['auto', t(L, 'Follow host (Auto)')], ['en', t(L, 'English')], ['zh', t(L, 'Simplified Chinese')]]
            .map(([id, label]) => h('button', {
              key: id,
              className: 'cr-seg-btn',
              type: 'button',
              'data-active': String(preference === id),
              onClick: () => setLangPreference(id),
            }, label))))

      const dependenciesPanel = h('div', { className: 'cr-cfg' },
        h('div', { className: 'cr-cfg-label' }, t(L, 'Effective git')),
        h('div', { className: 'cr-cfg-value' },
          loading
            ? t(L, t(L, 'Loading checkpoints…'))
            : config?.resolvedGit
              ? `${config.resolvedGit}${config.gitVersion ? ` · ${config.gitVersion}` : ''}`
              : (config?.gitError ?? t(L, 'Not detected'))),
        h('div', { className: 'cr-cfg-label' }, t(L, 'Git executable path')),
        h('input', {
          className: 'cr-field',
          value: input,
          placeholder: t(L, 'Leave empty to auto-detect git'),
          disabled: saving,
          onChange: event => setInput(event.target.value),
        }),
        h('div', { className: 'cr-row' },
          h('button', {
            className: 'cr-cta cr-cta-primary',
            type: 'button',
            disabled: saving,
            onClick: () => void save(input.trim()),
          }, saving ? h('span', { className: 'cr-spinner' }) : null, t(L, 'Save and verify')),
          h('button', {
            className: 'cr-cta cr-cta-secondary',
            type: 'button',
            disabled: saving,
            onClick: () => {
              setInput('')
              void save('')
            },
          }, t(L, 'Restore default'))),
        feedback === null ? null : h('div', { className: feedback.ok === true ? 'cr-ok' : 'cr-error' }, feedback.text))

      return h('div', { className: 'cr-cfg-root' },
        h('div', { className: 'cr-tabs' },
          tabButton('language', t(L, 'Language')),
          tabButton('dependencies', t(L, 'Dependencies')),
          tabButton('storage', t(L, 'Storage'))),
        tab === 'language' ? languagePanel : tab === 'dependencies' ? dependenciesPanel : h(StorageView, props))
    }

    function StorageView({
      storage, pending, confirmKey, onConfirmArm, onConfirmCancel, onPurgeCurrent, onPurgeOthers, onPurgeSession,
    }) {
      const sessions = storage?.sessions ?? []
      const others = sessions.filter(entry => entry.is_current !== true)
      const current = sessions.find(entry => entry.is_current === true) ?? null

      const row = (entry) => {
        const key = `purge:${entry.session_id}`
        return h('div', {
          key: entry.session_id,
          className: 'cr-store-row',
          'data-current': String(entry.is_current === true),
        },
        h('div', { className: 'cr-store-main' },
          h('div', { className: 'cr-store-title', title: entry.workspace ?? '' },
            entry.workspace === null ? t(L, '(unreadable tree)') : entry.workspace.split(/[\\/]/u).filter(Boolean).at(-1) ?? entry.workspace),
          h('div', { className: 'cr-store-sub', title: entry.session_id }, entry.session_id),
          h('div', { className: 'cr-store-sub' },
            t(L, '{nodes} nodes · {temps} temps · {size} · {time}', { nodes: entry.node_count, temps: entry.temp_count, size: formatBytes(entry.size_bytes), time: entry.updated_at === 0 ? t(L, 'unknown') : shortTime(entry.updated_at) }))),
        h('div', { className: 'cr-store-actions' },
          entry.is_current ? h('span', { className: 'cr-badge-current' }, t(L, 'Current')) : null,
          h(DangerAction, {
            armed: confirmKey === key,
            label: t(L, 'Delete'),
            disabled: pending !== null,
            title: t(L, 'Delete this checkpoint tree (workspace and chat are untouched)'),
            onArm: () => onConfirmArm(key),
            onConfirm: () => onPurgeSession(entry.session_id),
            onCancel: onConfirmCancel,
          })))
      }

      return h('div', { className: 'cr-scroll' },
        h('div', { className: 'cr-block' },
          h('div', { className: 'cr-summary' },
            h('span', { className: 'cr-summary-strong' },
              t(L, '{n} sessions', { n: sessions.length })),
            h('span', null, '·'),
            h('span', null, t(L, 'Total {size}', { size: formatBytes(storage?.total_bytes ?? 0) })),
            h('span', { className: 'cr-grow' }),
            h(DangerAction, {
              armed: confirmKey === 'purge:others',
              label: t(L, 'Purge every other session'),
              confirmLabel: t(L, 'Confirm delete {n}', { n: others.length }),
              disabled: pending !== null || others.length === 0,
              title: others.length === 0 ? t(L, 'No other sessions') : t(L, 'Delete all other checkpoint trees'),
              onArm: () => onConfirmArm('purge:others'),
              onConfirm: onPurgeOthers,
              onCancel: onConfirmCancel,
            })),

          current === null
            ? h('div', { className: 'cr-empty-note' }, t(L, 'This session is not initialized.'))
            : h('div', { className: 'cr-store-row', 'data-current': 'true' },
              h('div', { className: 'cr-store-main' },
                h('div', { className: 'cr-store-title' }, t(L, 'Current session')),
                h('div', { className: 'cr-store-sub' },
                  t(L, '{nodes} nodes · {temps} temps · {size}', { nodes: current.node_count, temps: current.temp_count, size: formatBytes(current.size_bytes) }))),
              h('div', { className: 'cr-store-actions' },
                h(DangerAction, {
                  armed: confirmKey === 'purge:current',
                  label: t(L, 'Delete the current checkpoint tree'),
                  disabled: pending !== null,
                  title: t(L, 'Delete this checkpoint tree and its shadow repository'),
                  onArm: () => onConfirmArm('purge:current'),
                  onConfirm: onPurgeCurrent,
                  onCancel: onConfirmCancel,
                }))),

          h('div', { className: 'cr-divider' }),

          sessions.length === 0
            ? h('div', { className: 'cr-empty-note' }, t(L, 'No checkpoint data for any session.'))
            : sessions.map(row),

          storage?.root === undefined ? null : h('div', { className: 'cr-store-sub', style: { marginTop: 4 } },
            t(L, 'Storage location: {path}', { path: storage.root })),
          storage?.error === undefined ? null : h('div', { className: 'cr-error', style: { padding: 0 } }, storage.error)))
    }

    function CrTreeBody(props) {
      usePluginLocale()
      const sessionId = props.sessionId
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [selected, setSelected] = React.useState(null)
      const [pending, setPending] = React.useState(null)
      const [mode, setMode] = React.useState('tree')
      const [storage, setStorage] = React.useState(null)
      const [confirmKey, setConfirmKey] = React.useState(null)
      const [showHistory, setShowHistory] = React.useState(false)
      const [saveLabel, setSaveLabel] = React.useState('')
      const [steering, setSteering] = React.useState('')
      const [distillNote, setDistillNote] = React.useState('')
      const [keyOnly, setKeyOnly] = React.useState(false)
      const [diff, setDiff] = React.useState(null)
      const [diffMode, setDiffMode] = React.useState('vs_workspace')
      const [diffOpen, setDiffOpen] = React.useState(false)
      const [openFile, setOpenFile] = React.useState(null)
      const [fileDiff, setFileDiff] = React.useState(null)
      const [view, setView] = React.useState({ k: 1, tx: 0, ty: 0 })
      const [panning, setPanning] = React.useState(false)

      const canvasRef = React.useRef(null)
      const saveInputRef = React.useRef(null)
      const viewRef = React.useRef(view)
      viewRef.current = view
      const gestureRef = React.useRef(null)
      const manualRef = React.useRef(false)

      const reload = React.useCallback(async () => {
        const next = await sessionStore.refresh(sessionId, { force: true })
        if (next !== null && next !== undefined) {
          setState(next)
          setError(next.error ?? null)
        }
      }, [sessionId])

      const loadStorage = React.useCallback(async () => {
        try {
          setStorage(await requestJson(`${API}/storage?session=${encodeURIComponent(sessionId)}`))
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }, [sessionId])

      React.useEffect(() => {
        const release = sessionStore.acquire(sessionId)
        const off = sessionStore.subscribe(sessionId, (next) => {
          if (next === null || next === undefined) return
          setState(next)
          setError(next.error ?? null)
        })
        return () => {
          off()
          release()
        }
      }, [sessionId])

      const nodes = state?.nodes ?? []
      const initialised = state?.initialized === true
      const graph = state?.graph
        ?? { boxes: [], edges: [], width: 240, height: 120, nodeWidth: 186, nodeHeight: 38 }
      // "Key nodes" is a pure view filter; the Host ships both layouts.
      const activeGraph = keyOnly ? (state?.graphKey ?? graph) : graph
      const nodeById = React.useMemo(() => new Map(nodes.map((node) => [node.node_id, node])), [state])
      const temps = nodes.filter((node) => node.temp)
      const latestTemp = temps.length === 0 ? null : temps[temps.length - 1]
      const olderTemps = temps.slice(0, Math.max(0, temps.length - 1)).reverse()

      const activeNode = nodeById.get(selected)
        ?? (state?.head === null || state?.head === undefined ? undefined : nodeById.get(state.head))
        ?? null

      const loadDiff = React.useCallback(async (nodeId, compareMode) => {
        if (nodeId === null || nodeId === undefined) {
          setDiff(null)
          return
        }
        try {
          setDiff(await requestJson(
            `${API}/diff?session=${encodeURIComponent(sessionId)}&node=${encodeURIComponent(nodeId)}&mode=${compareMode}`,
          ))
        } catch (cause) {
          setDiff({ error: cause instanceof Error ? cause.message : String(cause) })
        }
      }, [sessionId])

      // Refresh the summary when the node, the comparison base, or the tree changes.
      React.useEffect(() => {
        setOpenFile(null)
        setFileDiff(null)
        setDiffOpen(false)
        void loadDiff(activeNode?.node_id ?? null, diffMode)
      }, [activeNode?.node_id, diffMode, loadDiff, state?.head, state?.nodes?.length])

      const openFileDiff = React.useCallback(async (path) => {
        if (activeNode === null) return
        if (openFile === path) {
          setOpenFile(null)
          setFileDiff(null)
          return
        }
        setOpenFile(path)
        setFileDiff(null)
        try {
          setFileDiff(await requestJson(
            `${API}/diff?session=${encodeURIComponent(sessionId)}&node=${encodeURIComponent(activeNode.node_id)}`
            + `&mode=${diffMode}&file=${encodeURIComponent(path)}`,
          ))
        } catch (cause) {
          setFileDiff({ rows: [], truncated: false, lines: 0, error: cause instanceof Error ? cause.message : String(cause) })
        }
      }, [activeNode, diffMode, openFile, sessionId])

      const focusSave = React.useCallback(() => {
        const element = saveInputRef.current
        if (element === null) return
        element.scrollIntoView({ block: 'center', behavior: 'smooth' })
        element.focus({ preventScroll: true })
      }, [])

      const fit = React.useCallback(() => {
        const element = canvasRef.current
        if (element === null) return
        const rect = element.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) return
        const k = Math.min(rect.width / activeGraph.width, rect.height / activeGraph.height, 1.6)
        const scale = Number.isFinite(k) && k > 0 ? k : 1
        setView({
          k: scale,
          tx: (rect.width - activeGraph.width * scale) / 2,
          ty: (rect.height - activeGraph.height * scale) / 2,
        })
      }, [activeGraph.height, activeGraph.width])

      const framedKey = React.useRef(null)
      React.useEffect(() => {
        const key = `${keyOnly ? 'key' : 'all'}:${activeGraph.boxes.length}:${Math.round(activeGraph.width)}x${Math.round(activeGraph.height)}`
        if (framedKey.current === key) return
        framedKey.current = key
        manualRef.current = false
        fit()
      }, [fit, activeGraph, keyOnly])

      const zoomBy = React.useCallback((factor, anchorX, anchorY) => {
        manualRef.current = true
        setView((current) => {
          const next = Math.min(2.6, Math.max(0.25, current.k * factor))
          const element = canvasRef.current
          const rect = element === null ? null : element.getBoundingClientRect()
          if (rect === null) return { ...current, k: next }
          const x = anchorX ?? rect.width / 2
          const y = anchorY ?? rect.height / 2
          const graphX = (x - current.tx) / current.k
          const graphY = (y - current.ty) / current.k
          return { k: next, tx: x - graphX * next, ty: y - graphY * next }
        })
      }, [])

      React.useEffect(() => {
        const element = canvasRef.current
        if (element === null) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          event.stopPropagation()
          const rect = element.getBoundingClientRect()
          if (event.ctrlKey || event.metaKey) {
            zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX - rect.left, event.clientY - rect.top)
            return
          }
          manualRef.current = true
          setView((current) => ({
            ...current,
            tx: current.tx - event.deltaX,
            ty: current.ty - event.deltaY,
          }))
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => element.removeEventListener('wheel', onWheel)
      }, [zoomBy])

      React.useEffect(() => {
        const element = canvasRef.current
        if (element === null || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver(() => {
          if (manualRef.current) return
          fit()
        })
        observer.observe(element)
        return () => observer.disconnect()
      }, [fit])

      const onPointerDown = (event) => {
        if (event.button !== 0) return
        const nodeElement = event.target?.closest?.('[data-node-id]')
        gestureRef.current = {
          startX: event.clientX,
          startY: event.clientY,
          tx: viewRef.current.tx,
          ty: viewRef.current.ty,
          moved: false,
          candidate: nodeElement?.getAttribute('data-node-id') ?? null,
        }
      }

      const onPointerMove = (event) => {
        const gesture = gestureRef.current
        if (gesture === null) return
        const dx = event.clientX - gesture.startX
        const dy = event.clientY - gesture.startY
        if (!gesture.moved) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
          gesture.moved = true
          manualRef.current = true
          event.currentTarget.setPointerCapture?.(event.pointerId)
          setPanning(true)
        }
        setView((current) => ({ ...current, tx: gesture.tx + dx, ty: gesture.ty + dy }))
      }

      const onPointerUp = (event) => {
        const gesture = gestureRef.current
        gestureRef.current = null
        setPanning(false)
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
        if (gesture !== null && !gesture.moved && gesture.candidate !== null) {
          setSelected(gesture.candidate)
        }
      }

      const runCommand = React.useCallback(async (line, kind) => {
        setPending(kind)
        try {
          const result = await props.ctx.remote.commands.execute(
            sessionId,
            line,
            [],
            new AbortController().signal,
          )
          await reload()
          // A command may have initialized (or purged) the tree; the composer
          // controls have to follow without a reload.
          void parallelStore.refresh(sessionId)
          if (result.ok !== true) {
            setError(result.error?.message ?? t(L, 'command failed'))
          } else {
            const outcome = result.value?.result
            setError(outcome?.kind === 'error' ? outcome.text : null)
          }
          return result
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
          return null
        } finally {
          setPending(null)
          setConfirmKey(null)
        }
      }, [props.ctx, reload, sessionId])

      const busy = pending !== null

      const submitSave = () => {
        const label = saveLabel.trim()
        void runCommand(label.length === 0 ? '/cr save' : `/cr save ${label}`, 'save')
        setSaveLabel('')
      }

      const openStorage = () => {
        setMode('storage')
        setConfirmKey(null)
        void loadStorage()
      }

      const titlebar = h('div', { className: 'cr-titlebar' },
        h('span', { className: 'cr-title' }, mode === 'storage' ? t(L, 'Config') : t(L, 'Checkpoints')),
        h('span', { className: 'cr-grow' }),
        mode === 'storage'
          ? h('button', {
            className: 'cr-tool cr-tool-label',
            type: 'button',
            title: t(L, 'Back to the tree'),
            onClick: () => {
              setMode('tree')
              setConfirmKey(null)
            },
          }, t(L, 'Back to the tree'))
          : h(React.Fragment, null,
            initialised
              ? h(React.Fragment, null,
                h('button', {
                  className: 'cr-tool cr-tool-label',
                  type: 'button',
                  'data-active': String(keyOnly),
                  title: t(L, 'Hide auto and timer checkpoints'),
                  onClick: () => setKeyOnly((value) => !value),
                }, t(L, 'Key nodes only')),
                h('button', { className: 'cr-tool', type: 'button', title: t(L, 'Zoom out'), onClick: () => zoomBy(1 / 1.15) }, '−'),
                h('button', { className: 'cr-tool', type: 'button', title: t(L, 'Zoom in'), onClick: () => zoomBy(1.15) }, '+'),
                h('button', {
                  className: 'cr-tool',
                  type: 'button',
                  title: t(L, 'Fit the tree'),
                  onClick: () => {
                    manualRef.current = false
                    fit()
                  },
                }, t(L, 'Fit the tree')))
              : null,
            h('button', {
              className: 'cr-tool',
              type: 'button',
              title: t(L, 'Refresh'),
              disabled: busy,
              onClick: () => void reload(),
            }, '↻')),
        h('button', {
          className: 'cr-tool cr-tool-label',
          type: 'button',
          'data-active': String(mode === 'storage'),
          title: t(L, 'Manage settings and storage'),
          onClick: () => (mode === 'storage' ? setMode('tree') : openStorage()),
        }, t(L, 'Config')))

      if (mode === 'storage') {
        return h('div', { className: 'cr-root' },
          titlebar,
          h(ConfigView, {
            storage,
            pending,
            confirmKey,
            onConfirmArm: setConfirmKey,
            onConfirmCancel: () => setConfirmKey(null),
            onPurgeCurrent: async () => {
              await runCommand('/cr purge current', 'purge')
              await loadStorage()
              setMode('tree')
            },
            onPurgeOthers: async () => {
              await runCommand('/cr purge others', 'purge')
              await loadStorage()
            },
            onPurgeSession: async (id) => {
              await runCommand(`/cr purge ${id}`, 'purge')
              await loadStorage()
            },
          }),
          error === null ? null : h('div', { className: 'cr-error' }, error))
      }

      // The unsaved node is laid out by the Host as a real child of HEAD; the
      // canvas only supplies its caption.
      const ghostHint = state?.dirty?.isDirty !== true
        ? null
        : (
          state.dirty.changedFilesCount > 0
            ? t(L, '+{n} files', { n: state.dirty.changedFilesCount })
            : state.dirty.contextDirty ? t(L, 'new conversation') : t(L, t(L, 'Unsaved'))
        ) + (Array.isArray(state.headSubmodules) && state.headSubmodules.length > 0
          ? t(L, ' · {n} submodules outside the snapshot', { n: state.headSubmodules.length })
          : '')

      const canvas = h('div', {
        className: 'cr-canvas',
        'data-panning': String(panning),
        ref: canvasRef,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel: onPointerUp,
      },
      initialised
        ? h(React.Fragment, null,
          h('svg', { role: 'tree', 'aria-label': t(L, 'Checkpoint tree') },
            h('g', { transform: `translate(${view.tx} ${view.ty}) scale(${view.k})` },
              activeGraph.edges.map((edge) => h('path', {
                key: `edge-${edge.to}-${edge.from}`,
                className: edge.ghost === true ? 'cr-ghost-edge' : undefined,
                d: edge.path,
                fill: 'none',
                stroke: 'var(--dsw-alias-border-l2)',
                strokeWidth: 1.5,
                strokeLinecap: 'round',
                ...(edge.spansHidden === true
                  ? { strokeDasharray: '5 4', opacity: 0.65 }
                  : {}),
              })),
              activeGraph.boxes.map((box) => {
                if (box.node_id === activeGraph.ghostId) {
                  return h('g', {
                    key: box.node_id,
                    transform: `translate(${box.x} ${box.y})`,
                    role: 'button',
                    tabIndex: 0,
                    'aria-label': t(L, 'Unsaved progress, {hint}', { hint: ghostHint ?? '' }),
                    style: { cursor: 'pointer' },
                    onClick: () => focusSave(),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        focusSave()
                      }
                    },
                  },
                  h('rect', {
                    className: 'cr-ghost-box',
                    x: 0,
                    y: 0,
                    width: activeGraph.nodeWidth,
                    height: activeGraph.nodeHeight,
                    rx: 9,
                  }),
                  h('text', { className: 'cr-ghost-text', x: 14, y: 17 }, t(L, 'Unsaved')),
                  h('text', { className: 'cr-ghost-sub', x: 14, y: 31 }, ghostHint ?? ''))
                }
                const node = nodeById.get(box.node_id)
                if (node === undefined) return null
                return h(GraphNode, {
                  key: box.node_id,
                  box,
                  node,
                  head: box.node_id === state.head,
                  selected: box.node_id === activeNode?.node_id,
                  nodeW: activeGraph.nodeWidth,
                  nodeH: activeGraph.nodeHeight,
                  onSelect: setSelected,
                })
              }))),
          h('div', { className: 'cr-hint' }, t(L, 'drag · wheel · ctrl+wheel')))
        : h('div', { className: 'cr-overlay' },
          state === null ? t(L, 'Loading checkpoints…') : t(L, 'No checkpoint tree for this session yet.')))

      const initialiseCta = !initialised && state !== null
        ? h('div', { className: 'cr-block' },
          h('div', { className: 'cr-meta' },
            t(L, 'Initialization is explicit: nothing is recorded until you ask for it.')),
          h('button', {
            className: 'cr-cta cr-cta-secondary',
            type: 'button',
            disabled: busy,
            onClick: () => void runCommand('/cr init', 'init'),
          }, pending === 'init' ? h('span', { className: 'cr-spinner' }) : null, t(L, 'Initialize tree')))
        : null

      const lastTurn = initialised
        ? h(React.Fragment, null,
          h('div', { className: 'cr-divider' }),
          h('div', { className: 'cr-block' },
            h('div', { className: 'cr-status' },
              h('span', { className: 'cr-dot', 'data-idle': String(latestTemp === null) }),
              h('span', null, t(L, 'Last Turn')),
              latestTemp === null
                ? h('span', null, t(L, '· none yet'))
                : h('span', null, t(L, '· {time} · seq {seq}', { time: shortTime(latestTemp.timestamp), seq: latestTemp.context_seq })),
              h('span', { className: 'cr-grow' }),
              olderTemps.length === 0
                ? null
                : h('button', {
                  className: 'cr-history',
                  type: 'button',
                  onClick: () => setShowHistory((value) => !value),
                }, t(L, 'History ({n}) {arrow}', { n: olderTemps.length, arrow: showHistory ? '▴' : '▾' }))),

            showHistory && olderTemps.length > 0
              ? h('div', { className: 'cr-chips' }, olderTemps.map((node) => h('button', {
                key: node.node_id,
                className: 'cr-chip',
                type: 'button',
                title: node.prompt_preview ?? node.node_id,
                onClick: () => setSelected(node.node_id),
              }, h('span', { style: { color: `var(${TRIGGERS.pinned.token})` } }, '●'), shortTime(node.timestamp))))
              : null,

            h('div', {
              className: 'cr-preview',
              'data-empty': String(latestTemp === null || latestTemp.prompt_preview === null),
              title: latestTemp?.prompt_preview ?? '',
            }, latestTemp === null
              ? t(L, 'No turn recorded yet — send a message to capture one.')
              : latestTemp.prompt_preview ?? t(L, 'The last turn carried no plain-text instruction.')),

            h('div', { className: 'cr-row' },
              h('input', {
                className: 'cr-field',
                value: steering,
                placeholder: t(L, 'Optional steering for the redo'),
                disabled: busy,
                onChange: (event) => setSteering(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && latestTemp !== null) {
                    void runCommand(`/cr redo ${steering}`.trim(), 'redo')
                  }
                },
              }),
              h('button', {
                className: 'cr-cta cr-cta-secondary',
                type: 'button',
                disabled: busy || latestTemp === null,
                title: latestTemp === null ? t(L, 'No pre-turn snapshot yet') : t(L, 'Re-run the last turn'),
                onClick: () => void runCommand(`/cr redo ${steering}`.trim(), 'redo'),
              }, pending === 'redo' ? h('span', { className: 'cr-spinner' }) : '↻', t(L, 'Redo')))))
        : null

      const saveBlock = initialised
        ? h(React.Fragment, null,
          h('div', { className: 'cr-divider' }),
          h('div', { className: 'cr-block' },
            h('div', { className: 'cr-row' },
              h('input', {
                className: 'cr-field',
                ref: saveInputRef,
                value: saveLabel,
                placeholder: t(L, 'Checkpoint note (optional)'),
                disabled: busy,
                onChange: (event) => setSaveLabel(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    submitSave()
                  }
                },
              }),
              h('button', {
                className: 'cr-cta cr-cta-primary',
                type: 'button',
                disabled: busy,
                title: t(L, 'Save a checkpoint (Enter)'),
                onClick: submitSave,
              }, pending === 'save' ? h('span', { className: 'cr-spinner' }) : '+', t(L, 'Save')))))
        : null

      return h('div', { className: 'cr-root' },
        titlebar,
        canvas,
        h('section', { className: 'cr-scroll' },
          initialised
            ? h(Inspector, {
              node: activeNode,
              // Adopt used to be dropped here: the Inspector destructured
              // `onAdoptTrial` but the call site never passed it, so the
              // TrialBlock button called `undefined` and died silently.
              onAdoptTrial: async (nodeId) => {
                await parallelStore.adoptNode(sessionId, nodeId)
                await reload()
              },
              // Alternate path for a checkpoint whose context boundary was folded
              // away by compaction: fork the session at the recorded boundary, clone
              // the tree into the child, then switch to it.
              onBranchRestore: async (nodeId, forkAtSeq) => {
                const ui = workspaceUi(props.ctx)
                if (ui === null) {
                  return { ok: false, message: t(L, 'This checkpoint predates a compaction — only Files only is available on this host.') }
                }
                if (typeof forkAtSeq !== 'number' || !Number.isInteger(forkAtSeq) || forkAtSeq < 0) {
                  return { ok: false, message: t(L, 'Branch restore failed: {detail}', { detail: t(L, 'no fork boundary recorded') }) }
                }
                let childId = null
                try {
                  childId = await ui.forkSession(sessionId, undefined, { atSeq: forkAtSeq, allowMigration: false })
                } catch (cause) {
                  const code = cause?.rpcError?.code ?? cause?.code ?? null
                  const detail = cause instanceof Error ? cause.message : String(cause)
                  if (code === 'session/migration-required' || /migration-required/u.test(detail)) {
                    return { ok: false, message: t(L, 'Open the source session once to finish migrating it, then retry.') }
                  }
                  return { ok: false, message: t(L, 'Branch restore failed: {detail}', { detail }) }
                }
                try {
                  await postJson(`${API}/branch-restore`, {
                    sourceSessionId: sessionId,
                    targetSessionId: childId,
                    nodeId,
                  })
                } catch (cause) {
                  return { ok: false, message: t(L, 'Branch restore failed: {detail}', { detail: cause instanceof Error ? cause.message : String(cause) }) }
                }
                ui.openSession(childId)
                return { ok: true }
              },
              canBranchRestore: workspaceUi(props.ctx) !== null,
              availability: state?.availability ?? {},
              pending,
              confirmDelete: confirmKey?.startsWith('node:') === true ? confirmKey.slice(5) : null,
              onDeleteArm: (id) => setConfirmKey(`node:${id}`),
              onDeleteCancel: () => setConfirmKey(null),
              onDeleteConfirm: (id) => void runCommand(`/cr delete ${id}`, 'delete'),
              onRestore: (nodeId, restoreMode) => {
                if (restoreMode !== 'distilled') {
                  void runCommand(`/cr restore ${nodeId} ${restoreMode}`, restoreMode)
                  return
                }
                const note = distillNote.trim()
                const line = note.length === 0
                  ? `/cr restore ${nodeId} distilled`
                  : `/cr restore ${nodeId} distilled ${note}`
                void runCommand(line, 'distilled')
              },
              onToggleStar: (id) => void runCommand(`/cr star ${id}`, 'star'),
              onRename: (nodeId, label) => void runCommand(`/cr rename ${nodeId} ${label}`, 'rename'),
              onBackToHead: () => setSelected(null),
              diff,
              diffMode,
              onDiffMode: setDiffMode,
              diffOpen,
              onDiffToggle: () => setDiffOpen((value) => !value),
              openFile,
              fileDiff,
              onOpenFile: (path) => void openFileDiff(path),
              onCloseFile: () => {
                setOpenFile(null)
                setFileDiff(null)
              },
              distillNote,
              onDistillNote: setDistillNote,
            })
            : null,
          initialiseCta,
          lastTurn,
          saveBlock,
          error === null ? null : h('div', { className: 'cr-error' }, error)))
    }

    /**
     * Open (and focus) the Checkpoints tab of the native right sidebar.
     *
     * `ctx.sidebarRight.openTab` is the navigation controller; it expands the
     * column and focuses an existing tab, so this is idempotent.
     */
    /**
     * The workspace navigation API (DSH 0.3+): fork a session and open one.
     * The client plugin does not inject it, so the optional `ctx.get` probe is
     * the only safe read; older hosts simply do not provide it.
     */
    function workspaceUi(ctx) {
      try {
        const ui = ctx?.get?.('uiWorkspace')
        return ui !== undefined && ui !== null
          && typeof ui.forkSession === 'function'
          && typeof ui.openSession === 'function'
          ? ui
          : null
      } catch {
        return null
      }
    }

    function openPanel(ctx) {
      const controller = ctx.get('sidebarRight')
      if (controller === undefined || controller === null || typeof controller.openTab !== 'function') return false
      try {
        controller.openTab(KIND)
        return true
      } catch {
        return false
      }
    }

    /**
     * Session-header entry.
     *
     * Always mounted while a session is shown, so it doubles as the listener for
     * the Host's `open` event — the panel body cannot do that job, because it only
     * exists once the tab is open.
     */
    function HeaderButton(props) {
      usePluginLocale()
      ensureStyles()
      const ctx = props.ctx
      const sessionId = props.sessionId

      React.useEffect(() => {
        // The shared store owns the only connection; this slot just listens for
        // the Host's `open` frame.
        return sessionStore.subscribeOpen(sessionId, () => openPanel(ctx))
      }, [ctx, sessionId])

      return h('button', {
        className: 'cr-hdr-btn',
        type: 'button',
        title: t(L, 'Checkpoints — open the checkpoint tree'),
        'aria-label': t(L, 'Checkpoints'),
        onClick: () => openPanel(ctx),
      }, h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('path', {
          d: 'M4 2v9 M4 7h5 M9 7v4 M4 11h5',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
        h('circle', { cx: 4, cy: 2.5, r: 1.7, fill: 'currentColor' }),
        h('circle', { cx: 4, cy: 12.5, r: 1.7, fill: 'currentColor' }),
        h('circle', { cx: 9, cy: 12.5, r: 1.7, fill: 'currentColor' })))
    }

    // #region pure-predicates (extracted by test/chat-actions.test.js)
    /**
     * Where the compact Redo card goes: just right of the icon, vertically
     * centred, pushed back inside the viewport when it would overflow.
     * Pure so the clamping is testable without a DOM.
     */
    function popoverPlacement(rect, size, viewport, margin = 8) {
      let left = rect.right + 8
      if (left + size.width > viewport.width - margin) {
        left = Math.max(margin, viewport.width - size.width - margin)
      }
      let top = rect.top + rect.height / 2 - size.height / 2
      if (top < margin) top = margin
      if (top + size.height > viewport.height - margin) {
        top = Math.max(margin, viewport.height - size.height - margin)
      }
      return { left, top }
    }

    /**
     * The message id of the last turn's closing assistant message.
     *
     * `conversation.chat.assistant-actions` only receives `messageId`, so the
     * snapshot is the only way to tell the newest turn's footer from a historical
     * one — and a historical footer must not offer Redo.
     */
    function latestAssistantMessageId(snapshot) {
      try {
        const turn = snapshot?.timeline?.turnOrder?.at(-1)
        if (turn === undefined) return undefined
        const keys = snapshot.locations.getTurn(turn)
        for (let index = keys.length - 1; index >= 0; index -= 1) {
          const node = snapshot.nodes.get(keys[index])
          if (node?.kind !== 'turn-tail') continue
          return node.data?.closing?.finalNode?.messageId
        }
        return undefined
      } catch {
        return undefined
      }
    }

    /** Newest pre-turn snapshot that can still be restored. */
    function redoTempOf(state) {
      if (state?.initialized !== true) return null
      // `state.temps` is a list of node IDS; the node objects live in `state.nodes`.
      const temps = Array.isArray(state.temps) ? state.temps : []
      const byId = new Map((Array.isArray(state.nodes) ? state.nodes : []).map(node => [node.node_id, node]))
      let newest = null
      for (const entry of temps) {
        const temp = typeof entry === 'string' ? byId.get(entry) : entry
        if (temp === undefined || temp === null) continue
        if (newest === null || (temp.timestamp ?? 0) > (newest.timestamp ?? 0)) newest = temp
      }
      if (newest === null) return null
      const verdict = state.availability?.[newest.node_id]
      if (verdict !== undefined && verdict.fs_only === false) return null
      return newest
    }

    /**
     * The nested-git-root warning for one node, or `null` when there is no
     * nested root. Kept pure and translated through the passed `t` so the
     * shipped wording (separator punctuation and repository-root tip) is
     * testable without React.
     * @param {(lang: any, key: string, vars?: Record<string, unknown>) => string} t
     * @param {any} lang
     * @param {unknown} submodules
     * @returns {string | null}
     */
    function submoduleWarningText(t, lang, submodules) {
      if (!Array.isArray(submodules) || submodules.length === 0) return null
      const paths = submodules
        .map(item => (item !== null && typeof item === 'object' && typeof item.path === 'string' ? item.path : ''))
        .filter(path => path.length > 0)
      if (paths.length === 0) return null
      return t(lang, '⚠ {n} submodules outside the snapshot: {paths}', {
        n: paths.length,
        paths: paths.join(t(lang, ', ')),
      }) + t(lang, ' — internal changes are not rolled back with this node. Tip: open the workspace directly at the repository root to track and roll back its files.')
    }
    // #endregion pure-predicates

    /**
     * Redo entry in one assistant message's footer.
     *
     * Rendered only for the newest turn, and only once the session has a CR tree
     * with a restorable pre-turn snapshot. The click opens a small anchored card
     * instead of running straight away, because Redo rewinds the workspace.
     */
    function RedoAction(props) {
      usePluginLocale()
      ensureStyles()
      const { messageId, sessionId, ctx, useChat } = props
      const isLatest = useChat((snapshot) => latestAssistantMessageId(snapshot) === messageId)
      const [state, setState] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [note, setNote] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const boxRef = React.useRef(null)
      const inputRef = React.useRef(null)
      const buttonRef = React.useRef(null)
      const popRef = React.useRef(null)
      const [anchor, setAnchor] = React.useState(null)

      /**
       * Place the card to the RIGHT of the icon, vertically centred, clamped to
       * the viewport. It is `position: fixed`, so a scrolling or
       * `overflow:hidden` message container cannot clip it.
       */
      const place = React.useCallback(() => {
        const button = buttonRef.current
        if (button === null) return
        const rect = button.getBoundingClientRect()
        const size = {
          width: popRef.current?.offsetWidth ?? 288,
          height: popRef.current?.offsetHeight ?? 42,
        }
        const next = popoverPlacement(
          { right: rect.right, top: rect.top, height: rect.height },
          size,
          { width: window.innerWidth, height: window.innerHeight },
        )
        setAnchor(next)
        if (rect.bottom < 0 || rect.top > window.innerHeight) setOpen(false)
      }, [])

      // Only the newest footer talks to the Host, so history stays quiet.
      // Only the newest footer needs state, and it shares the session's single
      // connection with the panel instead of opening its own.
      React.useEffect(() => {
        if (isLatest !== true) return undefined
        const release = sessionStore.acquire(sessionId)
        const off = sessionStore.subscribe(sessionId, (next) => setState(next ?? null))
        return () => {
          off()
          release()
        }
      }, [isLatest, sessionId])

      React.useEffect(() => {
        if (open !== true) return undefined
        place()
        const onDown = (event) => {
          const box = boxRef.current
          if (box !== null && box.contains(event.target) === true) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        const onMove = () => place()
        document.addEventListener('pointerdown', onDown, true)
        document.addEventListener('keydown', onKey, true)
        window.addEventListener('scroll', onMove, true)
        window.addEventListener('resize', onMove)
        return () => {
          document.removeEventListener('pointerdown', onDown, true)
          document.removeEventListener('keydown', onKey, true)
          window.removeEventListener('scroll', onMove, true)
          window.removeEventListener('resize', onMove)
        }
      }, [open, place])

      React.useEffect(() => {
        if (open === true && inputRef.current !== null) inputRef.current.focus()
      }, [open])

      const temp = redoTempOf(state)
      if (isLatest !== true || temp === null) return null

      const submit = async () => {
        if (busy === true) return
        setBusy(true)
        try {
          const trimmed = note.trim()
          const line = trimmed.length === 0 ? '/cr redo' : `/cr redo ${trimmed}`
          await ctx.remote.commands.execute(sessionId, line, [], new AbortController().signal)
          setNote('')
          setOpen(false)
        } catch {
          // The panel and the command result both report failures; keep the card.
        } finally {
          setBusy(false)
        }
      }

      return h('span', { className: 'cr-foot', ref: boxRef },
        h('button', {
          className: 'cr-foot-btn',
          ref: buttonRef,
          type: 'button',
          title: t(L, 'Redo this turn (CR-Tree)'),
          'aria-label': t(L, 'Redo this turn (CR-Tree)'),
          'aria-expanded': open,
          'data-open': String(open),
          disabled: busy,
          onClick: () => setOpen(value => !value),
        },
        busy === true
          ? h('span', { className: 'cr-spinner' })
          : h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true },
            h('path', {
              d: 'M13 8a5 5 0 1 1-1.6-3.7M13 2.6V5.4h-2.8',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.5,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            }))),
        open !== true
          ? null
          : h('div', {
            className: 'cr-pop',
            ref: popRef,
            role: 'dialog',
            'aria-label': t(L, 'Redo this turn'),
            style: anchor === null
              ? { left: 0, top: 0, visibility: 'hidden' }
              : { left: `${anchor.left}px`, top: `${anchor.top}px` },
          },
          h('input', {
            className: 'cr-field cr-pop-input',
            ref: inputRef,
            value: note,
            placeholder: t(L, 'Optional steering...'),
            'aria-label': t(L, 'Optional steering'),
            disabled: busy,
            onChange: (event) => setNote(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void submit()
              }
            },
          }),
          h('button', {
            className: 'cr-cta cr-cta-secondary cr-pop-go',
            type: 'button',
            title: t(L, 'Run redo'),
            disabled: busy,
            onClick: () => void submit(),
          }, busy === true ? h('span', { className: 'cr-spinner' }) : null, `↻ ${t(L, 'Redo')}`)))
    }

    /** POST JSON with the same failure discipline as {@link requestJson}. */
    async function postJson(url, body) {
      let response
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            // Both headers are required by the Host: the custom one forces a CORS
            // preflight, which is what blocks cross-site form posts.
            'x-cr-tree-client': '1',
          },
          cache: 'no-store',
          body: JSON.stringify(body ?? {}),
        })
      } catch (cause) {
        throw new Error(t(L, 'Network request failed · {url}: {detail}', { url, detail: cause instanceof Error ? cause.message : String(cause) }))
      }
      const text = await response.text()
      let parsed = null
      if (text.trim().length > 0) {
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = null
        }
      }
      if (response.ok !== true) {
        const detail = parsed !== null && typeof parsed.error === 'string'
          ? parsed.error
          : text.trim().slice(0, 160) || url
        throw new Error(t(L, 'HTTP {status} · {detail}', { status: response.status, detail }))
      }
      if (parsed === null) throw new Error(t(L, 'HTTP {status} did not return JSON · {url}', { status: response.status, url }))
      return parsed
    }

    /* ------------------------------------------------------------------ *
     * Parallel trials: shared store (config + per-session run), shared by
     * the three composer slots so a closed sidebar still shows progress.
     * ------------------------------------------------------------------ */

    const PARALLEL_CONFIG_KEY = 'dsh-cr-tree:parallel-config'
    const PARALLEL_DEFAULTS = Object.freeze({
      enabled: false,
      count: 2,
      autoVerify: true,
      criteria: '',
      autoAdopt: false,
    })

    /** @returns {typeof PARALLEL_DEFAULTS} */
    function loadParallelConfig() {
      try {
        const raw = window.localStorage.getItem(PARALLEL_CONFIG_KEY)
        if (raw === null) return { ...PARALLEL_DEFAULTS }
        const parsed = JSON.parse(raw)
        return {
          enabled: parsed?.enabled === true,
          count: [2, 3, 4].includes(parsed?.count) ? parsed.count : 2,
          autoVerify: parsed?.autoVerify !== false,
          criteria: typeof parsed?.criteria === 'string' ? parsed.criteria : '',
          autoAdopt: parsed?.autoAdopt === true,
        }
      } catch {
        return { ...PARALLEL_DEFAULTS }
      }
    }

    /** The live phases a run goes through before it settles. */
    function isActiveRun(run) {
      if (run === null || run === undefined) return false
      return run.status === 'preparing' || run.status === 'running' || run.status === 'verifying'
    }

    // #region parallel-store (extracted by test/parallel-store.test.js)
    /**
     * The shared parallel-trial store.
     *
     * `deps` exists so the send path can be exercised outside a browser: the
     * defaults are the real network, storage and EventSource.
     */

    // #region i18n (extracted by test/i18n.test.js)
    /** Chinese texts; the English dictionary is the key itself. */
    const ZH = {
      '↻ Redo': '↻ 重做',
      'English': 'English',
      ', ': '、',
      'Rolls the workspace back; exports the context as a read-only file.': '仅回滚工作区；把该检查点的上下文导出为只读文件。',
      'The root checkpoint cannot be deleted — delete this session tree in Config → Storage': '根检查点不可删除 —— 请在「设置 → 存储」中删除本会话的检查点树',
      'Delete this checkpoint tree (workspace and chat are untouched)': '删除本会话的检查点树（工作区与聊天不受影响）',
      'Delete this checkpoint tree and its shadow repository': '删除本会话的检查点树及其影子仓库',
      '· {time} · seq {seq}': '· {time} · 序号 {seq}',
      'seq {seq}': '序号 {seq}',
      '{state} · {score}/100': '{state} · {score}/100',
      'just now': '刚刚',
      'Confirm delete': '确认删除',
      'Cancel': '取消',
      'Switch the comparison base': '切换对比基准',
      'Select a checkpoint in the tree above.': '请在上方树中选择一个检查点。',
      'Rename this checkpoint': '重命名此检查点',
      'Remove the milestone star': '取消里程碑星标',
      'Star this checkpoint': '标记为里程碑',
      'Select the current HEAD': '选择当前 HEAD',
      'Restore all (hard)': '全部恢复（Hard）',
      'Restored from before a compaction — opens a new branch.': '该检查点早于一次压缩，将通过新建分支还原。',
      'This checkpoint predates a compaction — only Files only is available on this host.': '该检查点早于一次压缩 —— 当前宿主仅支持「仅文件」。',
      'Opening a new branch…': '正在新建分支…',
      'Open the source session once to finish migrating it, then retry.': '请先打开源会话完成迁移后重试。',
      'Branch restore failed: {detail}': '分支还原失败：{detail}',
      'no fork boundary recorded': '未记录分叉边界',
      'Files and conversation context both roll back to this checkpoint.': '文件与会话上下文都回滚到该检查点。',
      'Restoring…': '恢复中…',
      'Files only': '仅文件',
      "Rolls the workspace back; exports this checkpoint's context as a read-only file.": '仅回滚工作区；把该检查点的上下文导出为只读文件。',
      'Exporting…': '导出中…',
      'Distilled (hindsight)': '蒸馏恢复（事后视角）',
      'No shared fork point with the current branch.': '与当前分支没有共同分叉点。',
      'Rolls back and injects the lessons from the abandoned branch.': '回滚文件并注入被放弃分支的经验教训。',
      'Summarizing…': '总结中…',
      'Delete node': '删除节点',
      "The root checkpoint cannot be deleted — use Storage → delete this session's tree": '根检查点不可删除 —— 请在「设置 → 存储」中删除本会话的检查点树',
      'Delete this node; its children stay on the branch': '删除此节点；其子节点会保留在分支上',
      'root is protected': '根节点受保护',
      '(unreadable tree)': '（树不可读）',
      'Delete': '删除',
      "Delete this session's checkpoint tree (workspace and chat are untouched)": '删除本会话的检查点树（工作区与聊天不受影响）',
      "Delete this session's tree and its shadow repository": '删除本会话的检查点树及其影子仓库',
      'command failed': '命令执行失败',
      'Checkpoint tree': '检查点树',
      'Unsaved': '未保存',
      'Redo this turn (CR-Tree)': '重做本轮（CR-Tree）',
      'Redo this turn': '重做本轮',
      'Optional steering...': '可选补充约束…',
      'Optional steering': '可选补充约束',
      'Run redo': '执行重做',
      'Branch tree of workspace and context snapshots': '工作区与上下文快照的分支树',
      'workspace + context': '工作区 + 上下文',
      'no judgement was produced': '未产生判断',
      '{n}m ago': '{n} 分钟前',
      '{n}h ago': '{n} 小时前',
      '{n}m': '{n} 分钟前',
      'Trial #{n}': '试错 #{n}',
      'trial #{n}': '试错 #{n}',
      'HTTP {status}{detail} · {url}': 'HTTP {status}{detail} · {url}',
      'HTTP {status} answered with an empty body · {url}': 'HTTP {status} 返回空响应体 · {url}',
      'HTTP {status} returned non-JSON · {url}: {body}': 'HTTP {status} 未返回 JSON · {url}：{body}',
      'HTTP {status} · {detail}': 'HTTP {status} · {detail}',
      '{nodes} nodes · {temps} temps · {size} · {time}': '{nodes} 个节点 · {temps} 个临时 · {size} · {time}',
      '{nodes} nodes · {temps} temps · {size}': '{nodes} 个节点 · {temps} 个临时 · {size}',
      '{n} sessions': '{n} 个会话',
      '+{n} files': '+{n} 个文件',
      'Unsaved progress, {hint}': '未保存的进度：{hint}',
      'unknown': '未知',
      'trigger init': '初始化',
      'trigger manual': '手动',
      'trigger auto': '自动',
      'trigger pre_turn_temp': '轮前快照',
      'trigger pre_parallel': '并行前基线',
      'trigger parallel_trial': '并行试错',
      'Checkpoints': '检查点',
      'Storage': '存储',
      'Config': '设置',
      'Manage settings and storage': '管理设置与存储',
      'Language': '语言',
      'Dependencies': '依赖',
      'Follow host (Auto)': '跟随宿主 (Auto)',
      'Simplified Chinese': '简体中文',
      'Language preference': '语言偏好',
      'Git executable path': 'Git 可执行文件路径',
      'Leave empty to auto-detect git': '留空则自动检测默认路径',
      'Save and verify': '保存并验证',
      'Restore default': '恢复默认',
      'Verifying…': '验证中…',
      'Saved. Git: {version}': '已保存。当前 Git：{version}',
      'Verification failed: {detail}': '验证失败：{detail}',
      'Not detected': '未检测到',
      'Effective git': '当前生效的 Git',
      'Storage used': '磁盘占用',
      'Back to the tree': '← 返回树图',
      'Key nodes only': '关键节点',
      'Hide auto and timer checkpoints': '隐藏自动与定时检查点',
      'Zoom out': '缩小',
      'Zoom in': '放大',
      'Fit the tree': '适配视图',
      'Refresh': '刷新',
      'Manage checkpoint storage': '管理检查点存储',
      'Loading checkpoints…': '正在加载检查点…',
      'No checkpoint tree for this session yet.': '本会话还没有检查点树。',
      'Initialization is explicit: nothing is recorded until you ask for it.': '初始化是显式操作：在你要求之前不会记录任何内容。',
      'Initialize tree': '初始化检查点树',
      'Last Turn': '最近一轮',
      '· none yet': '· 暂无',
      'History': '历史',
      'No turn recorded yet — send a message to capture one.': '还没有记录任何一轮：发送一条消息即可捕获。',
      'The last turn carried no plain-text instruction.': '最近一轮没有纯文本指令。',
      'Optional steering for the redo': '可选：为这次重做补充约束',
      'No pre-turn snapshot yet': '还没有轮前快照',
      'Re-run the last turn': '重新执行最近一轮',
      'Redo': '重做',
      'Checkpoint note (optional)': '检查点备注（选填）',
      'Save a checkpoint (Enter)': '保存检查点（回车）',
      'Save': '保存',
      'Unsaved': '未保存',
      'new conversation': '新对话',
      'submodules outside the snapshot': '子模块未纳入快照',
      '⚠ {n} submodules outside the snapshot: {paths}': '⚠ {n} 个子模块未纳入快照：{paths}',
      ' — internal changes are not rolled back with this node. Tip: open the workspace directly at the repository root to track and roll back its files.': '；其内部改动不会随本节点回滚。建议直接在目标 Git 仓库根目录打开工作区，以便正常快照与回滚。',
      'drag · wheel · ctrl+wheel': '拖拽 · 滚轮 · Ctrl+滚轮',
      'Diff': '差异',
      'Compare current': '对比当前',
      'Compare parent': '相对父节点',
      'View current workspace': '看当前工作区',
      'View parent node': '看父节点',
      'No file changes.': '没有文件变动。',
      'Collapse diff': '收起 diff',
      'Truncated at {n} lines': '截断至 {n} 行',
      'Root is protected': '根节点受保护',
      'Rename': '重命名',
      'Star': '星标',
      'Delete': '删除',
      'Confirm': '确认',
      'Cancel': '取消',
      'Distilled note': '蒸馏备注',
      'Note for the distilled restore': '可选：补充你的踩坑结论或下一步约束（随 Distilled 一起注入）',
      'Current': '当前',
      'Total {size}': '累计 {size}',
      'Purge every other session': '清空其他全部会话',
      'Delete all other checkpoint trees': '删除除当前会话外的全部 CR-Tree',
      'No other sessions': '没有其他会话',
      'This session is not initialized.': '本会话尚未初始化。',
      'Current session': '当前会话',
      'Delete the current checkpoint tree': '删除当前 CR-Tree',
      'No checkpoint data for any session.': '没有任何会话的检查点数据。',
      'Storage location: {path}': '存储位置：{path}',
      'Confirm delete {n}': '确认删除 {n} 个',
      'Network request failed · {url}: {detail}': '网络请求失败 · {url}: {detail}',
      'HTTP {status} did not return JSON · {url}': 'HTTP {status} 未返回 JSON · {url}',
      'Parallel': '并行',
      'Parallel running…': '⑂ 运行中…',
      'Parallel ×{n}': '⑂ ×{n}',
      '{count} verified': '{count} 项已验收',
      'A parallel trial is already running': '当前会话已有并行试错在运行',
      'Start a parallel trial': '开启一键并行试错',
      'Split the draft into parallel trials': '把草稿拆成多路并行试错',
      'Send ×{n}': '⑂ 发 ×{n}',
      'succeeded': '完成',
      'failed': '失败',
      'cancelled': '已取消',
      'running': '运行中',
      'not verified': '未验收',
      'not verified (degraded)': '未验收 (降级)',
      'passed': '通过',
      'failed judge': '未通过',
      '{n} files': '{n} 文件',
      '★ recommended': '★ 推荐',
      '✓ adopted': '✓ 已采纳',
      'Adopting…': '采纳中…',
      '✓ adopted (current)': '✓ 当前已采纳',
      '✓ Adopt this branch and write the context back': '✓ 采纳此分支并回填上下文',
      'Adopt #{n}': '✓ 采纳 #{n}',
      'Task: {prompt}': '任务：{prompt}',
      'Verdict: {reason}': '验收理由：{reason}',
      'Criteria: {criteria}': '验收标准：{criteria}',
      'Changed files: {files}': '变更文件：{files}',
      'No text reply for this branch': '（该路没有文本回复）',
      'Review: {reason}': '评审：{reason}',
      'Preparing parallel trials…': '并行试错准备中…',
      'Parallel trials running ({done}/{total} done)': '并行试错中 ({done}/{total} 完成)',
      'LLM verification in progress…': 'LLM 验收对比中…',
      'Parallel trial failed': '并行试错失败',
      'Parallel trial finished': '并行试错完成',
      'Parallel trial finished · recommended #{n}': '并行试错完成 · 推荐 #{n}',
      'Adopt recommendation': '✓ 采纳推荐',
      'View in tree': '在树中查看',
      'Close': '关闭',
      'Collapse': '收起',
      'Show comparison': '查看对比',
      'No successful branch to compare': '没有成功的分支可供对比',
      'Parallelism': '并行度',
      'Auto-verify': '自动验收',
      'Verification criteria (optional)': '验收标准（选填，如：需通过单测且不改动公共接口）',
      'Auto-adopt the winner': '自动采纳胜出',
      'Checkpoints — open the checkpoint tree': '检查点 — 打开检查点树',
      'Parallel trial': '并行试错',
      'Parallel trial progress': '并行试错进度',
      'Send as parallel trials': '并行发送',
    }

    /** Bilingual dictionary. English values are the keys, Chinese comes from ZH. */
    const I18N = {
      en: Object.fromEntries(Object.keys(ZH).map(key => [key, key])),
      zh: ZH,
    }

    /** Collapse a BCP-47 tag to the two ids this bundle ships. */
    function normalizeLang(raw) {
      const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
      if (value.startsWith('zh')) return 'zh'
      return 'en'
    }

    /**
     * Translate one key with `{name}` interpolation.
     * @param {'en' | 'zh'} lang
     * @param {string} key English source text
     * @param {Record<string, unknown>} [vars]
     */
    function t(lang, key, vars) {
      const id = typeof lang === 'string' ? lang : lang?.current
      const dict = I18N[normalizeLang(id)] ?? I18N.en
      const template = dict[key] ?? I18N.en[key] ?? key
      if (vars === undefined || vars === null) return template
      return template.replace(/\{(\w+)\}/gu, (match, name) => (
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
      ))
    }

    /** Module-level language state: `t(L, key)` works from any scope. */
    let localeRuntime = null
    let activeLang = 'en'
    const localeSubs = new Set()
    /** Stable language handle so call sites never capture a stale string. */
    const L = { get current() { return activeLang } }

    /** Subscribe to language changes (returns an unsubscriber). */
    function subscribeLocale(listener) {
      localeSubs.add(listener)
      return () => localeSubs.delete(listener)
    }

    /** Notify every subscriber, whatever changed. */
    function notifyLocale() {
      for (const listener of [...localeSubs]) listener(activeLang)
    }

    function setActiveLang(next, options = {}) {
      const lang = normalizeLang(next)
      const changed = lang !== activeLang
      activeLang = lang
      // An unchanged resolved language is still worth a repaint when the
      // preference itself moved (auto ↔ zh under a Chinese Host, for example).
      if (!changed && options.force !== true) return
      notifyLocale()
    }

    /** The Host locale runtime, when this build exposes it. */
    function hostLocale(ctx) {
      try {
        const runtime = ctx?.get?.('locale')
        return runtime === undefined || runtime === null ? null : runtime
      } catch {
        return null
      }
    }

    /** localStorage key for the manual language choice. */
    const LANG_KEY = 'dsh-cr-tree:lang'
    /** The context `installLocale` saw, reused when the preference is `auto`. */
    let localeCtx = null

    /** @returns {'auto' | 'en' | 'zh'} */
    function langPreference() {
      try {
        const stored = globalThis.localStorage?.getItem(LANG_KEY)
        return stored === 'en' || stored === 'zh' ? stored : 'auto'
      } catch {
        return 'auto'
      }
    }

    /** Re-apply the current preference to the module language. */
    function applyLangPreference() {
      const preference = langPreference()
      setActiveLang(preference === 'auto' ? currentLang(localeCtx) : preference)
    }

    /**
     * Persist a manual language override and repaint every mounted slot.
     * @param {'auto' | 'en' | 'zh'} value
     */
    function setLangPreference(value) {
      const next = value === 'en' || value === 'zh' ? value : 'auto'
      try {
        globalThis.localStorage?.setItem(LANG_KEY, next)
      } catch {
        // a disabled localStorage still changes the live language
      }
      const before = activeLang
      applyLangPreference()
      // The preference may resolve to the language already on screen (auto ↔ zh
      // on a Chinese Host); the switcher still has to repaint. When the language
      // did change, `setActiveLang` already notified, so this avoids a double one.
      if (activeLang === before) notifyLocale()
      return next
    }

    /**
     * Read the Host language once and follow it for the rest of the session.
     * A manual override always wins over the Host preference.
     * @param {any} ctx
     */
    function installLocale(ctx) {
      localeCtx = ctx
      localeRuntime = hostLocale(ctx)
      applyLangPreference()
      if (localeRuntime !== null && typeof localeRuntime.subscribe === 'function') {
        localeRuntime.subscribe(() => {
          if (langPreference() === 'auto') setActiveLang(currentLang(localeCtx))
        })
      }
      try {
        if (typeof ctx?.on === 'function') {
          ctx.on('locale/change', snapshot => {
            if (langPreference() === 'auto') setActiveLang(snapshot?.active)
          })
        }
      } catch {
        // an older Host without the event still gets the document language
      }
    }

    /** Current language, following the Host and the browser. */
    function currentLang(ctx) {
      const runtime = hostLocale(ctx)
      try {
        const active = runtime?.getLocale?.()?.active ?? runtime?.getSnapshot?.()?.active
        if (typeof active === 'string' && active.length > 0) return normalizeLang(active)
      } catch {
        // fall through to the document
      }
      if (typeof document !== 'undefined' && typeof document.documentElement?.lang === 'string') {
        const lang = document.documentElement.lang
        if (lang.length > 0) return normalizeLang(lang)
      }
      if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
        return normalizeLang(navigator.language)
      }
      return 'en'
    }

    /**
     * Reactive language: re-renders on the Host's `locale/change`.
     * @returns {'en' | 'zh'} the active language; the component re-renders on change
     */
    function usePluginLocale() {
      const [lang, setLang] = React.useState(activeLang)
      const [, bump] = React.useReducer(count => count + 1, 0)
      React.useEffect(() => {
        setLang(activeLang)
        return subscribeLocale((next) => {
          setLang(next)
          // `setLang` bails out when the language is unchanged, which used to
          // leave the preference switcher stale; the counter forces the render.
          bump()
        })
      }, [])
      return lang
    }
    // #endregion i18n

    // #region session-store (extracted by test/parallel-store.test.js)
    /**
     * One shared state layer per session.
     *
     * Every slot used to open its own `EventSource` and fetch the same state:
     * four long-lived connections per session, which is enough to exhaust the
     * browser's per-origin connection budget. This store keeps exactly one
     * connection per session, coalesces the state reads, and broadcasts the
     * result to every subscriber.
     *
     * There is deliberately no `error` listener: a dropped stream is the
     * browser's to retry, and re-fetching on every error event produced a storm.
     */
    function createSessionStore(deps = {}) {
      const get = deps.get ?? requestJson
      const api = deps.api ?? API
      const now = deps.now ?? (() => Date.now())
      const openThrottleMs = deps.openThrottleMs ?? 1500
      const openStream = deps.openStream
        ?? (sessionId => new EventSource(`${api}/events?session=${encodeURIComponent(sessionId)}`))
      const sessions = new Map()

      /** @param {string} sessionId */
      function record(sessionId) {
        let entry = sessions.get(sessionId)
        if (entry === undefined) {
          entry = {
            refs: 0,
            state: null,
            error: null,
            inflight: null,
            source: null,
            lastOpenSync: -Infinity,
            listeners: new Set(),
            openListeners: new Set(),
          }
          sessions.set(sessionId, entry)
        }
        return entry
      }

      /** @param {string} sessionId */
      function publish(sessionId) {
        const entry = record(sessionId)
        const snapshot = entry.state
        for (const listener of [...entry.listeners]) listener(snapshot)
      }

      /**
       * @param {string} sessionId
       * @param {{ force?: boolean }} [options]
       */
      function refresh(sessionId, options = {}) {
        const entry = record(sessionId)
        // In-flight dedupe: every caller in the same burst shares one request.
        if (entry.inflight !== null) return entry.inflight
        entry.inflight = (async () => {
          try {
            const state = await get(`${api}/state?session=${encodeURIComponent(sessionId)}`)
            entry.state = state
            entry.error = null
            publish(sessionId)
            return state
          } catch (cause) {
            // Keep the last good snapshot rather than blanking the panel, but
            // remember why the read failed so a caller can surface it.
            entry.error = cause instanceof Error ? cause.message : String(cause)
            return entry.state
          } finally {
            entry.inflight = null
          }
        })()
        return entry.inflight
      }

      /**
       * @param {string} sessionId
       * @returns {() => void} release
       */
      function acquire(sessionId) {
        const entry = record(sessionId)
        entry.refs += 1
        if (entry.refs === 1) {
          void refresh(sessionId)
          if (entry.source === null && deps.enableStream !== false) {
            try {
              const source = openStream(sessionId)
              source.addEventListener('change', () => { void refresh(sessionId) })
              source.addEventListener('open', (event) => {
                if (typeof event?.data === 'string' && event.data.length > 0) {
                  // A Host-issued `open` frame: open the panel, no state read.
                  for (const listener of [...entry.openListeners]) listener()
                  return
                }
                // A native reconnect: one throttled sync, never an unconditional
                // reload on every reconnect attempt.
                const at = now()
                if (at - entry.lastOpenSync < openThrottleMs) return
                entry.lastOpenSync = at
                void refresh(sessionId)
              })
              entry.source = source
            } catch {
              entry.source = null
            }
          }
        }
        return () => {
          entry.refs = Math.max(0, entry.refs - 1)
          if (entry.refs === 0) {
            entry.source?.close?.()
            entry.source = null
            entry.listeners.clear()
            entry.openListeners.clear()
          }
        }
      }

      /**
       * @param {string} sessionId
       * @param {(state: any) => void} listener
       */
      function subscribe(sessionId, listener) {
        const entry = record(sessionId)
        entry.listeners.add(listener)
        if (entry.state !== null) listener(entry.state)
        return () => entry.listeners.delete(listener)
      }

      /**
       * @param {string} sessionId
       * @param {() => void} listener
       */
      function subscribeOpen(sessionId, listener) {
        const release = acquire(sessionId)
        const entry = record(sessionId)
        entry.openListeners.add(listener)
        return () => {
          entry.openListeners.delete(listener)
          release()
        }
      }

      return {
        sessions,
        stateOf: sessionId => record(sessionId).state,
        errorOf: sessionId => record(sessionId).error,
        refCount: sessionId => record(sessionId).refs,
        refresh,
        acquire,
        subscribe,
        subscribeOpen,
      }
    }
    // #endregion session-store

    function createParallelStore(deps = {}) {
      const post = deps.post ?? postJson
      const api = deps.api ?? API
      const storage = deps.storage ?? (typeof window === 'undefined' ? null : window.localStorage)
      const configKey = deps.configKey ?? PARALLEL_CONFIG_KEY
      // The parallel view is a projection over the shared session state; tests
      // that inject a `get`/`openStream` get a private store with those seams.
      const shared = deps.sessions ?? createSessionStore(deps)
      let config = (deps.loadConfig ?? loadParallelConfig)()
      const configSubs = new Set()
      const sessions = new Map()

      /** @param {string} sessionId */
      function record(sessionId) {
        let entry = sessions.get(sessionId)
        if (entry === undefined) {
          entry = {
            run: null,
            error: null,
            initialized: false,
            refs: 0,
            source: null,
            dismissed: new Set(),
            listeners: new Set(),
          }
          sessions.set(sessionId, entry)
        }
        return entry
      }

      /** @param {string} sessionId */
      function snapshot(sessionId) {
        const entry = record(sessionId)
        const run = entry.run
        return {
          run,
          initialized: entry.initialized === true,
          error: entry.error,
          dismissed: run === null ? false : entry.dismissed.has(run.runId) === true,
        }
      }

      /** @param {string} sessionId */
      function emit(sessionId) {
        const entry = record(sessionId)
        const next = snapshot(sessionId)
        for (const listener of entry.listeners) listener(next)
      }

      /** Project the shared state onto this store's snapshot. */
      function mirror(entry, state) {
        if (state === undefined || state === null) return false
        const nextRun = state.parallelRun ?? null
        const nextInitialized = state.initialized === true
        if (entry.run === nextRun && entry.initialized === nextInitialized) return false
        entry.run = nextRun
        entry.initialized = nextInitialized
        return true
      }

      /** @param {string} sessionId */
      async function refresh(sessionId) {
        const entry = record(sessionId)
        try {
          const state = await shared.refresh(sessionId)
          mirror(entry, state)
          entry.error = shared.errorOf === undefined ? entry.error : shared.errorOf(sessionId)
        } catch (cause) {
          entry.error = cause instanceof Error ? cause.message : String(cause)
        }
        emit(sessionId)
      }

      /**
       * Reference counting lives in the shared store: any number of slots for the
       * same session still holds ONE EventSource and one cache.
       * @param {string} sessionId
       * @returns {() => void} release
       */
      function acquire(sessionId) {
        const entry = record(sessionId)
        const off = shared.subscribe(sessionId, (state) => {
          if (mirror(entry, state)) emit(sessionId)
        })
        const release = shared.acquire(sessionId)
        return () => {
          off()
          release()
        }
      }

      /**
       * @param {string} sessionId
       * @param {object} params
       */
      async function startParallel(sessionId, params) {
        const entry = record(sessionId)
        entry.error = null
        emit(sessionId)
        // Declared outside the try: the value is returned after the catch block,
        // and a block-scoped `const` there was a ReferenceError on the send path.
        let result = null
        try {
          result = await post(`${api}/parallel`, { sessionId, ...params })
          if (result?.parallelRun !== undefined) entry.run = result.parallelRun
        } catch (cause) {
          entry.error = cause instanceof Error ? cause.message : String(cause)
          emit(sessionId)
          throw cause
        }
        emit(sessionId)
        void refresh(sessionId)
        return result
      }

      /** @param {string} sessionId */
      async function cancelParallel(sessionId) {
        try {
          await post(`${api}/parallel/cancel`, { sessionId })
        } catch (cause) {
          record(sessionId).error = cause instanceof Error ? cause.message : String(cause)
          emit(sessionId)
          return
        }
        void refresh(sessionId)
      }

      /**
       * @param {string} sessionId
       * @param {string} nodeId
       */
      async function adoptNode(sessionId, nodeId) {
        const entry = record(sessionId)
        try {
          await post(`${api}/parallel/adopt`, { sessionId, nodeId })
          entry.error = null
        } catch (cause) {
          entry.error = cause instanceof Error ? cause.message : String(cause)
          emit(sessionId)
          throw cause
        }
        emit(sessionId)
      }

      /** @param {string} sessionId @param {string} message */
      function setError(sessionId, message) {
        record(sessionId).error = message
        emit(sessionId)
      }

      /** @param {string} sessionId @param {string} runId */
      function dismiss(sessionId, runId) {
        const entry = record(sessionId)
        entry.dismissed.add(runId)
        emit(sessionId)
      }

      return {
        getConfig: () => config,
        setConfig(patch) {
          config = { ...config, ...patch }
          try {
            storage?.setItem(configKey, JSON.stringify(config))
          } catch {
            // a disabled localStorage must not break the toggle
          }
          for (const listener of configSubs) listener(config)
        },
        subscribeConfig(listener) {
          configSubs.add(listener)
          return () => configSubs.delete(listener)
        },
        snapshot,
        acquire,
        refresh,
        startParallel,
        cancelParallel,
        adoptNode,
        setError,
        dismiss,
        subscribeRun(sessionId, listener) {
          const entry = record(sessionId)
          entry.listeners.add(listener)
          return () => entry.listeners.delete(listener)
        },
      }
    }
    // #endregion parallel-store

    /** The one shared store every slot uses (instantiated outside the regions). */
    const sessionStore = createSessionStore()
    const parallelStore = createParallelStore({ sessions: sessionStore })

    function useParallelConfig() {
      const [value, setValue] = React.useState(() => parallelStore.getConfig())
      React.useEffect(() => parallelStore.subscribeConfig(setValue), [])
      return value
    }

    /** @param {string} sessionId */
    function useParallelRun(sessionId) {
      const [value, setValue] = React.useState(() => parallelStore.snapshot(sessionId))
      React.useEffect(() => {
        const release = parallelStore.acquire(sessionId)
        const off = parallelStore.subscribeRun(sessionId, setValue)
        setValue(parallelStore.snapshot(sessionId))
        return () => {
          off()
          release()
        }
      }, [sessionId])
      return value
    }

    /** `conversation.input.left`: the compact master switch. */
    function ParallelToggle(props) {
      usePluginLocale()
      ensureStyles()
      const config = useParallelConfig()
      const snap = useParallelRun(props.sessionId)
      // No tree, no switch: the feature is a derived view over checkpoints.
      if (snap.initialized !== true) return null
      const running = isActiveRun(snap.run)
      const on = config.enabled === true || running
      const label = running
        ? t(L, 'Parallel running…')
        : on
          ? `⑂ ×${config.count}${config.autoVerify ? t(L, '{count} verified') : ''}`
          : t(L, 'Parallel')
      return h('span', { className: 'cr-par' },
        h('button', {
          className: 'cr-tool',
          type: 'button',
          'data-active': String(on),
          title: running ? t(L, 'Parallel trial in progress') : t(L, 'Start a parallel trial'),
          onClick: () => parallelStore.setConfig({ enabled: config.enabled !== true }),
        }, label))
    }

    /** `conversation.input.right`: send the draft as N parallel trials. */
    function ParallelSend(props) {
      usePluginLocale()
      ensureStyles()
      const { sessionId, useInput, inputActions } = props
      const config = useParallelConfig()
      const snap = useParallelRun(sessionId)
      const draft = useInput(state => state.draft)
      if (snap.initialized !== true) return null
      if (config.enabled !== true) return null
      const busy = isActiveRun(snap.run)
      const prompt = String(draft ?? '').trim()
      const disabled = busy || prompt.length === 0
      const send = async () => {
        if (disabled) return
        // Clear first so a double click cannot start two runs, then restore on
        // failure — losing the user's prompt would be the worse bug.
        inputActions.setDraft('')
        try {
          await parallelStore.startParallel(sessionId, {
            prompt,
            count: config.count,
            autoVerify: config.autoVerify,
            ...(config.criteria.trim().length === 0 ? {} : { criteria: config.criteria.trim() }),
            autoAdopt: config.autoAdopt,
          })
        } catch (error) {
          inputActions.setDraft(prompt)
          parallelStore.setError(sessionId, error instanceof Error ? error.message : String(error))
        }
      }
      return h('span', { className: 'cr-par' },
        h('button', {
          className: 'cr-tool',
          type: 'button',
          'data-active': String(disabled !== true),
          disabled,
          title: busy ? t(L, 'A parallel trial is already running') : t(L, 'Split the draft into parallel trials'),
          onClick: () => void send(),
        }, t(L, 'Send ×{n}', { n: config.count })))
    }

    /**
     * Every failure the run can explain, deduplicated and truncated.
     *
     * The earlier banner swallowed `trial.error` entirely, so a run where both
     * branches died still read t(L, 'succeeded'). Nothing may be silent any more.
     */
    function FailureLines({ run, error }) {
      const lines = []
      const push = (text) => {
        const value = String(text ?? '').trim()
        if (value.length === 0 || lines.includes(value) === true) return
        lines.push(value)
      }
      push(error)
      push(run?.error)
      for (const trial of run?.trials ?? []) {
        if (trial.status !== 'failed' && trial.status !== 'cancelled') continue
        push(trial.error === undefined || trial.error === null ? undefined : `#${trial.index + 1}: ${trial.error}`)
      }
      if (lines.length === 0) return null
      return h('div', { className: 'cr-par-err' },
        lines.map((line, index) => h('div', { key: index, title: line },
          line.length > 220 ? `${line.slice(0, 220)}…` : line)))
    }

    /** Chips for one run's trials. */
    function TrialChips({ run, onSelect }) {
      return h('div', { className: 'cr-par-chips' },
        (run.trials ?? []).map((trial) => {
          const verdict = trial.verdict
          const state = trial.status === 'succeeded' ? 'succeeded' : trial.status
          const parts = [`#${trial.index + 1}`]
          if (trial.status === 'succeeded') parts.push(t(L, '{n} files', { n: trial.changedFilesCount ?? 0 }))
          else if (trial.status === 'failed') parts.push(t(L, 'failed'))
          else if (trial.status === 'cancelled') parts.push(t(L, 'cancelled'))
          else parts.push(t(L, 'running'))
          if (verdict !== undefined && verdict !== null) {
            // A degraded verification judged nothing: never render "a failed verdict must never render as 0 points".
            if (verdict.degraded === true) parts.push(t(L, 'not verified'))
            else parts.push(t(L, '{score} pts', { score: `${verdict.winner === true ? '★ ' : ''}${verdict.score}` }))
          }
          const label = parts.join(' · ')
          const props = {
            key: trial.index,
            className: 'cr-par-chip',
            'data-state': state,
            'data-winner': String(verdict?.winner === true),
            title: trial.error ?? trial.assistantPreview ?? '',
          }
          return onSelect === undefined
            ? h('span', props, label)
            : h('button', { ...props, type: 'button', onClick: () => onSelect(trial) }, label)
        }))
    }

    /** One line status headline for a run. */
    function runHeadline(run) {
      const done = (run.trials ?? []).filter(trial => trial.status === 'succeeded').length
      if (run.status === 'preparing') return t(L, 'Preparing parallel trials…')
      if (run.status === 'running') return t(L, 'Parallel trials running ({done}/{total} done)', { done, total: run.count })
      if (run.status === 'verifying') return t(L, 'LLM verification in progress…')
      if (run.status === 'cancelled') return t(L, 'cancelled')
      if (run.status === 'failed') return t(L, 'Parallel trial failed')
      const winner = (run.trials ?? []).find(trial => trial.nodeId !== undefined && trial.nodeId === run.winnerNodeId)
      return winner === undefined
        ? t(L, 'Parallel trial finished')
        : t(L, 'Parallel trial finished · recommended #{n}', { n: winner.index + 1 })
    }

    /** One branch's audit card inside the compare panel. */
    function TrialAudit({ trial, run, onAdopt, onOpenTree }) {
      const verdict = trial.verdict ?? null
      const reply = String(trial.assistantSummary ?? '')
      const adopted = run.adoptedNodeId !== undefined && run.adoptedNodeId === trial.nodeId
      const elapsed = Math.max(0, Math.round(((trial.finishedAt ?? run.finishedAt ?? Date.now()) - (trial.startedAt ?? run.startedAt ?? Date.now())) / 1000))
      return h('div', { className: 'cr-par-card' },
        h('div', { className: 'cr-par-card-head' },
          h('span', { className: 'cr-par-title' }, `#${trial.index + 1}`),
          verdict === null
            ? h('span', { className: 'cr-trial-tag' }, t(L, 'not verified'))
            : verdict.degraded === true
              ? h('span', { className: 'cr-trial-tag' }, t(L, 'not verified'))
              : h('span', {
                className: 'cr-trial-tag',
                'data-ok': String(verdict.passed === true),
                'data-bad': String(verdict.passed !== true),
              }, t(L, '{state} · {score} pts', { state: verdict.passed === true ? t(L, 'passed') : t(L, 'failed judge'), score: verdict.score })),
          verdict?.winner === true ? h('span', { className: 'cr-trial-tag', 'data-winner': 'true' }, t(L, '★ recommended')) : null,
          adopted === true ? h('span', { className: 'cr-trial-tag', 'data-ok': 'true' }, t(L, '✓ adopted')) : null,
          h('span', { className: 'cr-grow' }),
          h('span', { className: 'cr-tag' }, t(L, '{n} files', { n: (trial.changedFiles ?? []).length })),
          h('span', { className: 'cr-tag' }, `${elapsed}s`)),
        verdict === null || verdict.reason === undefined || verdict.reason === ''
          ? null
          : h('div', { className: 'cr-trial-reason' }, t(L, 'Review: {reason}', { reason: verdict.reason })),
        reply.length === 0
          ? h('div', { className: 'cr-trial-reason' }, t(L, 'No text reply for this branch'))
          : h('div', { className: 'cr-trial-quote cr-par-scroll' }, h('div', null, reply)),
        (trial.changedFiles ?? []).length === 0
          ? null
          : h('div', { className: 'cr-trial-reason' }, t(L, 'Changed files: {files}', { files: trial.changedFiles.join(t(L, ', ')) })),
        h('div', { className: 'cr-par-card-actions' },
          h('button', {
            className: 'cr-cta cr-cta-primary',
            type: 'button',
            disabled: adopted === true || trial.nodeId === undefined,
            onClick: () => onAdopt(trial.nodeId),
          }, adopted === true ? t(L, '✓ adopted') : t(L, 'Adopt #{n}', { n: trial.index + 1 })),
          h('button', { className: 'cr-tool', type: 'button', onClick: onOpenTree }, t(L, 'View in tree'))))
    }

    /** `conversation.input.dock`: config bar, live progress and the result banner. */
    function ParallelDock(props) {
      usePluginLocale()
      ensureStyles()
      const { sessionId, ctx } = props
      const config = useParallelConfig()
      const snap = useParallelRun(sessionId)
      const [compareOverride, setCompareOverride] = React.useState(null)
      const run = snap.run
      // A new run must not inherit the previous run's expand/collapse choice.
      React.useEffect(() => {
        setCompareOverride(null)
      }, [run?.runId])
      if (snap.initialized !== true) return null
      const showResult = run !== null && run !== undefined && snap.dismissed !== true

      if (config.enabled !== true && showResult !== true) return null

      if (showResult === true) {
        const running = isActiveRun(run)
        const adopted = run.adoptedNodeId !== undefined && run.adoptedNodeId !== null
        const canAdopt = running !== true && adopted !== true
          && run.winnerNodeId !== undefined && run.winnerNodeId !== null
        const successful = (run.trials ?? []).filter(trial => trial.status === 'succeeded')
        const autoOpen = running !== true && successful.length > 0
        const compare = compareOverride === null ? autoOpen : compareOverride === true
        return h('div', { className: 'cr-par' },
          h('div', { className: 'cr-par-bar' },
            h('span', { className: 'cr-par-title' }, runHeadline(run)),
            h('span', { className: 'cr-grow' }),
            running === true
              ? h('button', {
                className: 'cr-danger',
                type: 'button',
                onClick: () => void parallelStore.cancelParallel(sessionId),
              }, t(L, t(L, 'Cancel')))
              : canAdopt === true
                ? h('button', {
                  className: 'cr-cta cr-cta-primary',
                  type: 'button',
                  onClick: () => {
                    void parallelStore.adoptNode(sessionId, run.winnerNodeId).catch(() => undefined)
                  },
                }, t(L, 'Adopt recommendation'))
                : null,
            h('button', {
              className: 'cr-tool',
              type: 'button',
              onClick: () => openPanel(ctx),
            }, t(L, 'View in tree')),
            h('button', {
              className: 'cr-tool',
              type: 'button',
              title: t(L, 'Close'),
              onClick: () => parallelStore.dismiss(sessionId, run.runId),
            }, '×'),
            h('button', {
              className: 'cr-tool',
              type: 'button',
              'data-active': String(compare === true),
              onClick: () => setCompareOverride(compare !== true),
            }, compare === true ? t(L, 'Collapse') : t(L, 'Show comparison')),
            h(TrialChips, { run, onSelect: () => setCompareOverride(true) }),
            compare !== true
              ? null
              : h('div', { className: 'cr-par-compare' },
                successful.length === 0
                  ? h('div', { className: 'cr-par-err' }, t(L, 'No successful branch to compare'))
                  : h('div', { className: 'cr-par-grid' },
                    successful.map(trial => h(TrialAudit, {
                      key: trial.index,
                      trial,
                      run,
                      onAdopt: nodeId => {
                        if (nodeId === undefined) return
                        void parallelStore.adoptNode(sessionId, nodeId)
                          .catch(cause => parallelStore.setError(
                            sessionId,
                            cause instanceof Error ? cause.message : String(cause),
                          ))
                      },
                      onOpenTree: () => openPanel(ctx),
                    })))),
            h(FailureLines, { run, error: snap.error })))
      }

      const criteriaVisible = config.autoVerify === true
      return h('div', { className: 'cr-par' },
        h('div', { className: 'cr-par-bar' },
          h('span', { className: 'cr-par-title' }, t(L, 'Parallelism')),
          [2, 3, 4].map(count => h('button', {
            key: count,
            className: 'cr-tool',
            type: 'button',
            'data-active': String(config.count === count),
            onClick: () => parallelStore.setConfig({ count }),
          }, String(count))),
          h('button', {
            className: 'cr-tool',
            type: 'button',
            'data-active': String(config.autoVerify === true),
            onClick: () => parallelStore.setConfig({ autoVerify: config.autoVerify !== true }),
          }, t(L, 'Auto-verify')),
          criteriaVisible
            ? h('input', {
              className: 'cr-field cr-par-input',
              value: config.criteria,
              placeholder: t(L, 'Verification criteria (optional)'),
              onChange: event => parallelStore.setConfig({ criteria: event.target.value }),
            })
            : null,
          h('label', { className: 'cr-par-rec' },
            h('input', {
              type: 'checkbox',
              checked: config.autoAdopt === true,
              onChange: event => parallelStore.setConfig({ autoAdopt: event.target.checked }),
            }),
            t(L, 'Auto-adopt the winner')),
          h('button', {
            className: 'cr-tool',
            type: 'button',
            title: t(L, 'Collapse'),
            onClick: () => parallelStore.setConfig({ enabled: false }),
          }, '×'),
          h(FailureLines, { run: null, error: snap.error })))
    }

    return {
      inject: ['slots', 'remote', 'remote.commands'],
      apply(ctx) {
        // One global stylesheet for every slot; the panel body no longer renders
        // its own `<style>` (that left the other slots unstyled).
        ensureStyles()
        installLocale(ctx)
        // The tab TYPE must be re-registered whenever the right-sidebar registry
        // (re)appears. Toggling any profile plugin rebuilds the client roster,
        // which re-provides `sidebarRightTabs`; a registration made once through
        // `ctx.effect` stays on the dead instance, so `kind: 'cr-tree'` loses its
        // type, the guide card disappears and `openTab` throws "no tab type".
        ctx.inject(['sidebarRightTabs'], (injected) => {
          const tabs = injected.get('sidebarRightTabs')
          if (tabs === undefined || tabs === null) return undefined
          return tabs.register({
            id: PACKAGE,
            kind: KIND,
            priority: 'extension',
            keepMounted: true,
            title: () => t(L, 'Checkpoints'),
            guide: [{
              id: PACKAGE,
              order: 60,
              title: () => t(L, 'Checkpoints'),
              description: () => t(L, 'Branch tree of workspace and context snapshots'),
            }],
          })
        })

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: PACKAGE,
        }, (props) => h(CrTreeBody, { ...props, ctx }))), 'cr-tree: tab body')

        // DSH 0.3 captures the registry's `title(address)` text when a tab opens,
        // so a localized chip needs a live title occupant read on each render.
        // Older hosts do not declare this slot; their chip keeps the captured title.
        try {
          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab.title',
            key: PACKAGE,
          }, () => {
            usePluginLocale()
            return t(L, 'Checkpoints')
          })), 'cr-tree: tab title')
        } catch {
          // no live-title slot on this host
        }

        // An entry that does not depend on the right sidebar at all.
        ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'cr-tree-open',
          order: 40,
          label: () => t(L, 'Checkpoints'),
        }, (props) => h(HeaderButton, { ...props, ctx }))), 'cr-tree: header action')

        // Redo sits in the assistant message footer, next to copy/feedback.
        ctx.effect(() => ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'cr-tree-redo',
          order: 40,
          label: () => t(L, 'Redo this turn'),
        }, (props) => h(RedoAction, { ...props, ctx }))), 'cr-tree: assistant action')
        // Parallel trials in the composer: a switch, a dock bar and a send button.
        ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'cr-tree-parallel-toggle',
          order: 60,
          label: () => t(L, 'Parallel trial'),
        }, props => h(ParallelToggle, { ...props }))), 'cr-tree: parallel toggle')

        ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'cr-tree-parallel-dock',
          order: 30,
          label: () => t(L, 'Parallel trial progress'),
        }, props => h(ParallelDock, { ...props, ctx }))), 'cr-tree: parallel dock')

        ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'cr-tree-parallel-send',
          order: 60,
          label: () => t(L, 'Send as parallel trials'),
        }, props => h(ParallelSend, { ...props }))), 'cr-tree: parallel send')
      },
    }
  },
})
