export const styles = `.ad-profiler-scroll {
  flex: 1 1 0;
  min-height: 0;
  min-width: 0;
  overflow: auto;
}
.ad-profiler-scroll > .ad-root { overflow-wrap: anywhere; }
.ad-profiler-summary { border: 1px solid #536176; border-radius: 8px; padding: 12px 16px; }
.ad-profiler-summary h4 { margin: 0; }
.ad-profiler-summary ul { padding-left: 20px; margin-block: 8px 0; }
.ad-profiler-summary li { margin-block: 4px; }
.ad-profiler-summary strong { display: inline-block; margin-inline-start: 12px; white-space: nowrap; }
.ad-profiler-table-wrap { overflow-x: auto; margin-bottom: 8px; }
.ad-profiler-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.ad-profiler-table th, .ad-profiler-table td { padding: 5px 8px; border-bottom: 1px solid #53617666; text-align: right; white-space: nowrap; }
.ad-profiler-table th:first-child, .ad-profiler-table td:first-child { text-align: left; white-space: normal; width: 100%; }
.ad-memory-chart { margin: 12px 0; }
.ad-memory-chart svg { display: block; width: 100%; max-height: 150px; }
.ad-memory-chart figcaption { margin-top: 6px; }
.ad-profiler-stacks { margin-top: 12px; }
.ad-profiler-stacks details { margin-block: 8px; }
.ad-root {
  max-width: 1320px;
  margin: auto;
  padding: 24px;
  color: var(--foreground, #dce3ef);
  font: 14px/1.6 system-ui, sans-serif;
}
.ad-root * { box-sizing: border-box; }
.ad-root header, .ad-actions, .ad-row {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.ad-root header { justify-content: space-between; }
.ad-root h1 { font-size: 28px; margin: 0; }
.ad-root h2 { font-size: 17px; margin: 0 0 12px; }
.ad-eyebrow { font-size: 11px; letter-spacing: .12em; color: #9aaac0; margin: 0; }
.ad-badge { background: #233849; color: #a1d5ef; padding: 5px 12px; border-radius: 24px; }
.ad-start { border-color: #5789af; }
.ad-start blockquote { margin: 12px 0; padding: 10px 14px; border-left: 3px solid #5789af; background: rgba(124,144,170,.08); }
.ad-overview { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 14px; }
.ad-overview dt { color: #99a8bb; }
.ad-overview dd { margin: 0; overflow-wrap: anywhere; }
.ad-fold > summary { cursor: pointer; font-weight: 600; }
.ad-fold[open] > summary { margin-bottom: 10px; }
.ad-evidence { margin: 10px 0; }
.ad-card {
  min-width: 0;
  background: var(--background-secondary, rgba(124,144,170,.065));
  border: 1px solid rgba(140,160,190,.25);
  border-radius: 12px;
  padding: 20px;
  margin: 16px 0;
}
.ad-root label { display: flex; flex-direction: column; gap: 5px; margin: 12px 0; flex: 1; min-width: 0; }
.ad-root input, .ad-root select, .ad-root textarea {
  font: inherit;
  color: inherit;
  background: var(--background, #151d29);
  border: 1px solid #536176;
  border-radius: 6px;
  padding: 8px;
  width: 100%;
  min-width: 0;
}
.ad-root textarea { font-family: ui-monospace, monospace; resize: vertical; }
.ad-root button { font: inherit; background: var(--background, #202c3c); color: inherit; border: 1px solid #52617a; padding: 7px 12px; border-radius: 6px; cursor: pointer; }
.ad-root button:hover:not(:disabled) { border-color: #80c9f0; }
.ad-root :focus-visible { outline: 2px solid #8cc9ff; outline-offset: 3px; }
.ad-root button:disabled { opacity: .45; cursor: not-allowed; }
.ad-root .ad-primary { background: #285a7e; border-color: #5789af; }
.ad-root pre {
  font: 12px/1.7 ui-monospace, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: rgba(0,0,0,.16);
  padding: 12px;
  border-radius: 6px;
  max-height: 420px;
  overflow: auto;
}
.ad-hint { color: #99a8bb; font-size: 12px; overflow-wrap: anywhere; }
.ad-warning { padding: 12px; border-left: 3px solid #e9b868; background: rgba(233,184,104,.1); overflow-wrap: anywhere; }
.ad-preview { border-color: #628eb5; }
.ad-root .ad-check { flex-direction: row; align-items: flex-start; }
.ad-check input { width: auto; margin-top: 6px; }
.ad-stack li { padding: 6px; overflow-wrap: anywhere; }
.ad-stack span { display: block; color: #99a8bb; }
@media (max-width: 800px) {
  .ad-root { padding: 12px; }
  .ad-card { padding: 14px; }
}

.ad-root.ad-profiler-page {
  max-width: 1100px;
  padding: 16px clamp(10px, 3vw, 24px) 24px;
  color: var(--dsw-alias-label-primary, inherit);
  overflow-wrap: anywhere;
}
.ad-profiler-page .ad-profiler-steps { display: flex; flex-wrap: wrap; list-style: none; gap: 8px; margin: 10px 0; padding: 0; }
.ad-profiler-page .ad-profiler-steps li { padding: 4px 10px; border-radius: 6px; color: var(--dsw-alias-label-secondary, inherit); }
.ad-profiler-page .ad-profiler-steps [aria-current="step"] { font-weight: 600; color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-interactive-bg-active, transparent); }
.ad-profiler-page [hidden] { display: none; }
.ad-profiler-page h2, .ad-profiler-page h3, .ad-profiler-page h4 { margin: 0 0 6px; }
.ad-profiler-page p { margin: 6px 0; }
.ad-profiler-page .ad-profiler-header { align-items: flex-start; gap: 8px 16px; }
.ad-profiler-page .ad-profiler-header h2 { font-size: 20px; margin: 0; }
.ad-profiler-page > .ad-profiler-header { align-items: center; }
.ad-profiler-page .ad-profiler-header-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.ad-profiler-page .ad-profiler-header-actions > button { white-space: nowrap; }
.ad-profiler-page .ad-profiler-record-bar { padding: 10px 12px; margin-block: 10px; border: 1px solid var(--dsw-alias-border-l3, currentColor); border-radius: 10px; background: var(--dsw-alias-bg-layer-2, transparent); }
.ad-profiler-page .ad-profiler-record-controls { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
.ad-profiler-page .ad-profiler-record-controls > label { flex: 1 1 16rem; margin: 0; }
.ad-profiler-page .ad-profiler-record-controls :is(select, button) { min-block-size: 34px; }
.ad-profiler-page .ad-profiler-record-controls > button { white-space: nowrap; }
.ad-profiler-page .ad-profiler-record-controls .ad-profiler-new-capture { border-color: var(--dsw-alias-border-selected, currentColor); }
.ad-profiler-page .ad-profiler-import > summary { width: fit-content; color: var(--dsw-alias-label-secondary, inherit); }
.ad-profiler-page .ad-profiler-import:not([open]) { border: 0; margin-block: 6px 0; padding-block: 0; }
.ad-profiler-page .ad-profiler-import[open] > summary { margin-block-end: 10px; }
.ad-profiler-page [aria-label="分析结果"] > .ad-profiler-header { margin-block-end: 10px; }
.ad-profiler-page [aria-label="分析结果"] > div > fieldset.ad-profiler-options { border: 0; padding-inline: 0; background: transparent; }
@media (max-width: 520px) { .ad-profiler-page .ad-profiler-record-controls > label { flex-basis: 100%; } }
.ad-profiler-page .ad-profiler-header p, .ad-profiler-page .ad-hint,
.ad-profiler-page .ad-profiler-process-list > p[role="status"] {
  color: var(--dsw-alias-label-secondary, inherit);
}
.ad-profiler-page .ad-profiler-target {
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-interactive-bg-active, transparent);
}
.ad-profiler-page [role="alert"] { color: var(--dsw-alias-state-error-primary, inherit); }
.ad-profiler-page .ad-profiler-capture, .ad-profiler-page .ad-profiler-workspace,
.ad-profiler-page .ad-profiler-empty, .ad-profiler-page fieldset.ad-profiler-options {
  min-inline-size: 0;
  margin: 12px 0 0;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l3, currentColor);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, transparent);
}
.ad-profiler-page legend { font-weight: 600; padding-inline: 4px; }
.ad-profiler-page label { margin: 6px 0; }
.ad-profiler-page input:not([type="checkbox"]), .ad-profiler-page select,
.ad-profiler-page textarea, .ad-profiler-page button {
  padding: 5px 8px;
  border-color: var(--dsw-alias-border-l4, currentColor);
  background: var(--dsw-alias-bg-base, transparent);
}
.ad-profiler-page input[type="checkbox"] { accent-color: var(--dsw-alias-state-business-primary, auto); }
.ad-profiler-page button { max-inline-size: 100%; }
.ad-profiler-page button:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-selected, currentColor);
  background: var(--dsw-alias-interactive-bg-hover, transparent);
}
.ad-profiler-page button.ad-primary {
  background: var(--dsw-alias-button-primary-fill, transparent);
  border-color: var(--dsw-alias-button-primary-fill, currentColor);
  color: var(--dsw-alias-label-primary-foreground, inherit);
}
.ad-profiler-page button.ad-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill, transparent));
}
.ad-profiler-page :focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, currentColor); }
.ad-profiler-page .ad-profiler-form-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 10px; }
.ad-profiler-page .ad-profiler-form-row > label, .ad-profiler-page .ad-profiler-process-list > label { margin: 0; }
.ad-profiler-page .ad-profiler-form-row :is(button, input), .ad-profiler-page .ad-profiler-form-actions > button { min-block-size: 34px; }
.ad-profiler-page .ad-profiler-range { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; align-items: end; }
@media (max-width: 420px) { .ad-profiler-page .ad-profiler-range { grid-template-columns: minmax(0, 1fr); } }
.ad-profiler-page .ad-profiler-ai { margin-block: 10px 14px; border: 1px solid var(--dsw-alias-border-l3, currentColor); border-radius: 8px; background: var(--dsw-alias-bg-base, transparent); padding: 10px 12px; }
.ad-profiler-page .ad-profiler-ai-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.ad-profiler-page .ad-profiler-ai-controls > p { flex: 1 1 16rem; margin: 0; }
.ad-profiler-page .ad-profiler-ai-controls > button { white-space: nowrap; }
.ad-profiler-page .ad-profiler-form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-block: 12px 0; }
.ad-profiler-page[data-recording-settings] { max-width: 850px; }
.ad-profiler-page[data-recording-settings] > .ad-profiler-header { align-items: center; margin-block-end: 16px; }
.ad-profiler-page[data-recording-settings] > fieldset.ad-profiler-options { max-inline-size: 42rem; padding: 14px; }
.ad-profiler-page[data-recording-settings] .ad-profiler-duration { margin-block: 12px; }
@media (max-width: 480px) {
.ad-profiler-page .ad-profiler-form-row { grid-template-columns: minmax(0, 1fr); }
.ad-profiler-page .ad-profiler-form-row > button { justify-self: start; }
}
.ad-profiler-page .ad-profiler-target-tools label { flex: 1 1 12rem; margin: 0; }
.ad-profiler-page .ad-profiler-process-list select[size] { block-size: 7.5rem; }
.ad-profiler-page .ad-profiler-capture > label input[type="number"] { inline-size: 7rem; }
.ad-profiler-page .ad-profiler-recording-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-block: 10px; }
.ad-profiler-page details.ad-profiler-options {
  margin-block: 6px;
  padding-block: 6px;
  border-block-start: 1px solid var(--dsw-alias-border-l3, currentColor);
}
.ad-profiler-page summary { cursor: pointer; }
.ad-profiler-page .ad-profiler-options > summary { font-weight: 600; }
.ad-profiler-page .ad-profiler-history-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; margin-block: 8px; }
.ad-profiler-page .ad-profiler-history-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.ad-profiler-page button.ad-profiler-history-entry { display: grid; grid-template-columns: minmax(5rem, 1fr) minmax(0, 2fr) auto; gap: 6px 12px; align-items: center; text-align: start; width: 100%; padding: 8px 10px; background: transparent; }
.ad-profiler-page button.ad-profiler-history-entry[aria-pressed="true"] { background: var(--dsw-alias-interactive-bg-active, transparent); border-color: var(--dsw-alias-border-selected, currentColor); }
.ad-profiler-page .ad-profiler-history-range, .ad-profiler-page .ad-profiler-history-view { color: var(--dsw-alias-label-secondary, inherit); font-size: 12px; }
.ad-profiler-page .ad-profiler-history-range { font-variant-numeric: tabular-nums; }
.ad-profiler-page .ad-profiler-report-body { white-space: pre-wrap; line-height: 1.65; overflow-wrap: anywhere; }
.ad-profiler-page .ad-profiler-report-evidence, .ad-profiler-page .ad-profiler-report-event { margin-block: 10px 0; border: 1px solid var(--dsw-alias-border-l3, currentColor); border-radius: 8px; padding: 8px 10px; }
.ad-profiler-page .ad-profiler-report-evidence > summary { font-weight: 600; }
.ad-profiler-page .ad-profiler-report-event pre { margin-block: 8px 0; }
.ad-profiler-page .ad-profiler-history-report { border: 1px solid var(--dsw-alias-border-l3, currentColor); background: var(--dsw-alias-bg-base, transparent); border-radius: 8px; padding: 12px; margin-block-start: 10px; }
@media (max-width: 460px) { .ad-profiler-page button.ad-profiler-history-entry { grid-template-columns: minmax(0, 1fr) auto; } .ad-profiler-page .ad-profiler-history-range { grid-row: 2; } .ad-profiler-page .ad-profiler-history-view { grid-column: 2; grid-row: 1 / 3; } }
.ad-profiler-page .ad-profiler-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-block-end: 8px;
  border-block-end: 1px solid var(--dsw-alias-border-l3, currentColor);
}
.ad-profiler-page .ad-profiler-tabs button { background: transparent; border-color: transparent; }
.ad-profiler-page .ad-profiler-tabs button[aria-selected="true"] {
  background: var(--dsw-alias-interactive-bg-active, transparent);
  border-color: var(--dsw-alias-border-selected, currentColor);
  font-weight: 600;
}
.ad-profiler-page .ad-profiler-pane { min-inline-size: 0; margin-block-start: 10px; }
.ad-profiler-page .ad-profiler-pane[hidden] { display: none; }
.ad-profiler-page .ad-profiler-pane .ad-card { margin: 0; padding: 0; background: transparent; border: 0; }
.ad-profiler-page .ad-profiler-empty { color: var(--dsw-alias-label-secondary, inherit); }
.ad-profiler-page .ad-profiler-empty h3 { color: var(--dsw-alias-label-primary, inherit); }
.ad-profiler-page .ad-profiler-summary { border-color: var(--dsw-alias-border-l3, currentColor); padding: 8px 12px; }
.ad-profiler-page .ad-profiler-table-wrap { max-inline-size: 100%; }
.ad-profiler-page .ad-profiler-table :is(th, td) {
  border-color: var(--dsw-alias-border-l2, currentColor);
  padding: 4px 6px;
}
.ad-profiler-page .ad-profiler-table :is(th, td):first-child { min-inline-size: 7rem; }
@media (max-width: 520px) {
  .ad-profiler-page .ad-profiler-capture, .ad-profiler-page .ad-profiler-workspace,
  .ad-profiler-page .ad-profiler-empty { padding: 8px; }
  .ad-profiler-page .ad-profiler-tabs button { flex: 1 1 auto; }
}

`;
