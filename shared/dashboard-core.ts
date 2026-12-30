// Shared dashboard CSS and renderer core adapted from paseo-usage-dashboard
// server/index.html (MIT, see NOTICE). Used by both Paseo's HtmlFrame and the
// optional read-only loopback web page so rendering, pace, ruler and date
// calculations have a single source of truth.

const COMMON_CSS = String.raw`  :root {
    background: var(--bg);
    --bg: #141517;
    --card: #1b1c1f;
    --border: #2a2c30;
    --pill: #2c2e33;
    --track: #34373e;
    --fg: #eceef2;
    --dim: #8c919c;
    --ok: #6cb17b;
    --warning: #c09664;
    --danger: #d8847b;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 12px 20px 20px;
    background: var(--bg);
    color: var(--fg);
    font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif;
    max-width: 680px;
    margin-inline: auto;
  }
  .card-head, .card-title, .foot {
    display: flex; align-items: center; gap: 8px;
  }
  #meta { font-size: 12.5px; color: var(--dim); margin-bottom: 10px; }
  #meta:empty { display: none; }
  .card {
    background: var(--card); border: 1px solid var(--border);
    border-radius: 9px; padding: 14px 16px; margin-bottom: 12px;
    overflow-wrap: anywhere;
  }
  .card-head { margin-bottom: 12px; gap: 0; position: relative; }
  .card-title { min-width: 0; flex: 1; flex-wrap: wrap; }
  .icon { width: 15px; height: 15px; opacity: .85; }
  .name { font-size: 15px; font-weight: 500; }
  .plan {
    background: var(--pill); color: var(--dim); border-radius: 999px;
    font-size: 12.5px; padding: 1px 7px;
  }
  .foot { color: var(--dim); font-size: 12px; flex-wrap: wrap; margin-top: 12px; }
  .card-updated { margin-left: auto; }
  .row { margin: 13px 0; }
  .row:last-child { margin-bottom: 0; }
  .row-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    font-size: 13.5px;
    margin-bottom: 6px;
  }
  .row-left { display: inline-flex; align-items: baseline; gap: 6px; min-width: 0; flex-wrap: wrap; }
  .row-label { font-weight: 500; min-width: 0; }
  .row-slots { color: var(--dim); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .row-slots-group { display: inline-flex; align-items: center; gap: 2px; margin-left: 4px;
    padding: 1px 2px 1px 4px; background: var(--pill); border-radius: 999px; }
  .row-slots-unit { background: color-mix(in srgb, var(--fg) 13%, var(--pill)); border-radius: 999px; padding: 0 4px; font-size: 11px; }
  .row-right { display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; }
  .row-pct { font-variant-numeric: tabular-nums; font-weight: 500; white-space: nowrap; }
  span.bar { display: block; }
  .bar { height: 6px; background: var(--track); border-radius: 999px; overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 999px; background: var(--ok); }
  .bar i.warning { background: var(--warning); }
  .bar i.danger { background: var(--danger); }
  .with-usable .row-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .with-usable .row-pct { flex: none; }
  .usable { color: var(--dim); font-size: 12px; }
  .sub { word-break: keep-all; text-wrap: pretty; color: var(--dim); font-size: 12px; margin-top: 6px; }
  .kv {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    margin-top: 12px;
    font-size: 13px;
  }
  .kv span:nth-child(2) { text-align: right; }
  .kv span:first-child { color: var(--dim); }
  .kv span:nth-child(2) { color: var(--fg); font-weight: 500; }
  .note { color: var(--dim); font-size: 13px; margin-top: 6px; }
  .note.stale-note { color: var(--warning); }
  .stale-card .plan { opacity: 0.72; }
  .stale-body {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px dashed var(--border);
    opacity: 0.58;
  }
  .stale-body .row:first-child,
  .stale-body .kv:first-child { margin-top: 0; }
  .stale-body .bar i { background: var(--dim); }
  .row.reset-passed { opacity: 0.78; }
  .meter { position: relative; display: block; transform-origin: top left; padding-bottom: 6px; }
  .row.aged .bar > i:first-child { opacity: 0.55; }
  .meter .bar { position: relative; z-index: 1; }
  .bar.has-active-slot > i:first-child { opacity: 0.72; }
  .bar i.notch { position: absolute; top: 0; height: 2px; width: 2px; margin-left: -1px;
    border-radius: 0; background: var(--card); opacity: 0.85; pointer-events: none; z-index: 2; }
  .bar i.notch.prelim { opacity: 0.55; }
  .bar i.slot-rem { position: absolute; top: 0; bottom: 0; height: auto; border-radius: 0;
    background: #8ee09e; opacity: 1; pointer-events: none; z-index: 1; }
  .bar i.slot-rem.warning { background: #e3b77e; }
  .bar i.slot-rem.danger { background: #f29d94; }
  .cut { position: absolute; top: 6px; height: 4px; width: 2px; margin-left: -1px;
    background: var(--dim); opacity: 0.85; pointer-events: none; z-index: 2; }
  .cut.prelim { opacity: 0.55; }
  .pace { position: absolute; top: -4px; bottom: -4px; width: 2px; margin-left: -1px;
    background: var(--fg); border-radius: 1px; pointer-events: none; z-index: 3; }
  .slot { position: absolute; top: -3px; height: 12px; box-sizing: border-box;
    border: 1px solid #b6bfcb; border-radius: 3px;
    pointer-events: none; z-index: 2; }
  .slot-pace { position: absolute; top: -2px; height: 10px; width: 2px; margin-left: -1px;
    background: var(--fg); opacity: 0.92; border-radius: 1px; pointer-events: none; z-index: 3; }
  .bar i.stripe { position: absolute; top: 0; bottom: 0; height: auto; border-radius: 0;
    background: #4f5563; opacity: 1; z-index: 1; }
  .bar i.stripe.warning { background: #595552; }
  .bar i.stripe.danger { background: #5c5052; }
  .bar i.blocked { position: absolute; top: 0; bottom: 0; height: auto; border-radius: 0;
    background: repeating-linear-gradient(
      -45deg,
      color-mix(in srgb, var(--fg) 30%, var(--track)) 0 2px,
      transparent 2px 6px
    );
    border-left: 1px solid color-mix(in srgb, var(--fg) 42%, var(--track));
    pointer-events: none; z-index: 1; }
  .stale-body .bar i.slot-rem,
  .stale-body .bar i.slot-rem.warning,
  .stale-body .bar i.slot-rem.danger { background: #a8aeb9; }
  .stale-body .bar i.stripe,
  .stale-body .bar i.stripe.warning,
  .stale-body .bar i.stripe.danger { background: #5a5f6b; }
  .stale-body .slot { border-color: #9ba1ad; }
  .stale-body .pace,
  .stale-body .slot-pace { background: #c5cad4; }
  .stale-body .act-detail { color: var(--fg); }
  .row.has-pool-popup { position: relative; }
  .pool-hit { cursor: pointer; border-radius: 4px; }
  .pool-hit:focus-visible { outline: 2px solid currentColor; outline-offset: 4px; }
  .act-detail {
    position: absolute;
    inset-inline: 0;
    top: 100%;
    z-index: 3;
    margin-top: 4px;
    box-shadow: 0 6px 18px #0003;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--bg);
    border: 1px solid var(--border);
    color: var(--dim);
    font-size: 12px;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .act-detail[hidden] { display: none; }
  .act-detail-line + .act-detail-line { margin-top: 3px; }
  .kv span:first-child { flex: none; }
  .card-title { row-gap: 4px; }
  button.act-chip {
    display: inline-block; flex: none; width: auto; height: auto;
    font: inherit; font-size: 11.5px; font-variant-numeric: tabular-nums; cursor: pointer;
    background: var(--pill); color: var(--fg); border: 1px solid var(--border);
    border-radius: 999px; padding: 3px 9px; white-space: nowrap;
  }
  button.act-chip.na { color: var(--dim); }
  button.act-chip:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
  .card-head.has-pool-popup .act-detail { z-index: 4; }
  .act-run-row { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
  .act-run-model { color: var(--fg); font-weight: 500; }
  .act-run-counts { white-space: nowrap; }
  @media (forced-colors: active) {
    .bar i.stripe { forced-color-adjust: none; opacity: 1; background: repeating-linear-gradient(115deg, CanvasText 0 2px, Canvas 2px 4px); }
    .bar i.blocked { forced-color-adjust: none; opacity: 1; background: repeating-linear-gradient(-45deg, CanvasText 0 2px, Canvas 2px 6px); border-left-color: CanvasText; }
    .cut { background: CanvasText; }
    .pace, .slot-pace { background: CanvasText; }
    .slot { border-color: CanvasText; }
    .act-detail { border-color: CanvasText; }
    .stale-body { border-top-color: CanvasText; }
  }
  @media (max-width: 420px) {
    body { padding: 10px 12px 12px; }
    .card { padding: 12px; }
  }`;

const FRAME_CSS = String.raw`  button {
    display: grid; place-items: center; flex: none; cursor: pointer;
    width: 34px; height: 34px; border-radius: 6px; padding: 0;
    border: 0; color: var(--dim); background: transparent;
  }
  button:enabled:hover, button:focus-visible { color: var(--fg); background: var(--pill); }
  button:disabled { cursor: default; }
  .card-head .refresh { margin: -4px -6px -4px 4px; }
  .grip {
    touch-action: none; user-select: none; cursor: grab; opacity: .7;
    position: absolute; top: 50%; left: -20px; margin-top: -17px; width: 24px;
  }
  .grip:disabled { display: none; }
  @media (hover: hover) {
    .grip { opacity: 0; transition: opacity .15s ease; }
    .card:hover .grip, .grip:focus-visible, .dragging .grip { opacity: .7; }
  }
  .pinnable { position: relative; }
  .pinnable .row-top, .kv.pinnable { padding-right: 24px; }
  .pin { position: absolute; top: -6px; right: -7px; width: 30px; height: 31px; }
  .pin[aria-pressed=true] { color: var(--fg); }
  .pin[aria-pressed=true] path { fill: currentColor; }
  .refresh[aria-busy=true] svg { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .refresh[aria-busy=true] svg { animation: none; } }
  #app > .card { transition: transform .15s ease; }
  #app > .card.dragging { transition: none; position: relative; z-index: 10; opacity: .9; box-shadow: 0 6px 18px rgba(0,0,0,.35); }
  #app > .card.settling { transition: transform .18s cubic-bezier(.2, .8, .2, 1), opacity .18s ease, box-shadow .18s ease; position: relative; z-index: 10; }
  @media (prefers-reduced-motion: reduce) { #app > .card, #app > .card.settling { transition: none; } }
  .dragging .grip { cursor: grabbing; }
  body.reordering { user-select: none; }
  @media (max-width: 420px) {
    .grip { left: -17px; width: 22px; }
  }`;

const WEB_CSS = String.raw`  .web-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    margin: 4px 0 12px;
  }
  .web-head h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .web-head { flex-wrap: wrap; }
  .web-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .web-logo { display: block; flex: none; }
  .web-footer { margin-top: 20px; font-size: 12px; text-align: center; }
  .web-footer a { color: var(--dim); display: inline-flex; align-items: center; gap: 6px; }
  .web-footer a:hover, .web-footer a:focus-visible { color: var(--fg); }
  .web-footer .gh-mark { width: 16px; height: 16px; flex: none; fill: currentColor; }`;

export function dashboardCss(mode: "frame" | "web"): string {
  return COMMON_CSS + "\n" + (mode === "frame" ? FRAME_CSS : WEB_CSS);
}

const SCRIPT_HEAD = (readOnly: boolean) => String.raw`const READ_ONLY = ${readOnly};
const FIVE_HOUR_S = 18000;
const WEEK_S = 604800;
const MIN_CUT_PCT = 2;             // denser ruler cuts would be unreadable
const RESET_TOLERANCE_MS = 120000; // same jitter allowance as the collector
const READING_HALF_STEP = 0.5;     // weekly pp a reported reading may hide
// Pools are inferred from "<pool>-5h" / "<pool>-weekly" ids (keep in sync with shared/pools.ts).
const POOL_ID = /^([a-z0-9]{1,16})-(5h|weekly)$/;
const POOL_PRIORITY = ["gemini", "3p"];
const poolRank = (k) => { const i = POOL_PRIORITY.indexOf(k); return i < 0 ? POOL_PRIORITY.length : i; };
const poolKind = (id) => { const m = POOL_ID.exec(id || ""); return m ? m[2] : ""; };
const agyOrder = (w) => { const m = POOL_ID.exec(w.id); return poolRank(m[1]) * 2 + (m[2] === "weekly" ? 1 : 0); };
const IS_KO = (navigator.language || "").toLowerCase().startsWith("ko");
let lastDoc = null, displayAs = "remaining", estimateBasis = "cumulative";
const openPools = new Set();
function closePoolPopups() {
  openPools.clear();
  document.querySelectorAll('[aria-controls][aria-expanded="true"]').forEach(el => {
    el.setAttribute("aria-expanded", "false");
    const pop = document.getElementById(el.getAttribute("aria-controls"));
    if (pop) pop.hidden = true;
  });
}
document.addEventListener("click", ev => {
  if (!ev.target.closest(".has-pool-popup")) closePoolPopups();
});
document.addEventListener("keydown", ev => {
  if (ev.key !== "Escape" || ev.repeat) return;
  if (openPools.size) closePoolPopups();
  ${readOnly ? "" : 'else if (!dragging) window.parent.postMessage("close", "*");'}
});`;

const SCRIPT_CORE = String.raw`const T = IS_KO ? {
  lang: "ko",
  title: "Poolside",
  loading: "불러오는 중…",
  waitingFirst: "첫 사용량 수집 대기 중…",
  noUsage: "표시할 사용량 없음",
  loadErr: "데이터를 불러오지 못함",
  elapsed: e => "5시간 중 " + e + "% 경과",
  slotPrecise: (s, lo, hi) => "5시간 1회분 ≈ 주간 " + s + "%p (" + lo + "–" + hi + "%p)",
  slotPrelim: (s, lo, hi) => "초기 추정 · 5시간 1회분 ≈ 주간 " + s + "%p (" + lo + "–" + hi + "%p)",
  slotNow: (a, s) => "이번 5시간 " + a + "/" + s + "%p 사용",
  slotOver: (a, s) => "이번 5시간 주간 " + a + "%p 사용 (추정 " + s + "%p 초과)",
  slotSpent: a => "이번 5시간 소진 · 주간 " + a + "%p 사용",
  slotSpentUnknown: "이번 5시간 소진 · 주간 사용량 미측정",
  slotRounding: (lo, hi) => "0%에서 측정 · 반올림 오차 " + lo + "–" + hi + "%p",
  slotEstimateOnly: "테두리는 추정 범위이며 측정한 사용량이 아님",
  basisName: b => b === "recent" ? "최근" : "누적",
  slotWeak: (s, hi) => "불확실 추정 · 5시간 1회분 ≈ 주간 " + s + "%p (0–" + hi + "%p)",
  weakNoForecast: "하한이 0이라 활성 구간과 사용 가능량은 예측하지 않음",
  uncertain: b => b + " (불확실)",
  shownBasis: (b, n, at) => "표시 기준: " + b + (n ? " · 구간 " + n + "개" : "") + (at ? " · 마지막 구간 " + at : ""),
  otherBasis: (b, s, lo, hi, n, at) => "비교: " + b + " ≈ 주간 " + s + "%p (" + lo + "–" + hi + "%p)" + (n ? " · 구간 " + n + "개" : "") + (at ? " · 마지막 구간 " + at : ""),
  otherMissing: b => "비교: " + b + " 추정 없음 · 유효 표본 부족",
  basisDiff: (d) => "최근 − 누적: " + d + "%p",
  basisDiverged: "비교값이 표시 범위 밖 · 실제 값의 불확실성이 표시 범위보다 클 수 있음",
  varied: b => b + " 구간 간 비율 차이가 커 범위를 넓힘",
  basisMissing: b => b + " 추정 보류 · 유효 표본 부족",
  agedReading: age => "이전 측정 (" + age + ")",
  resetUnknown: "재설정 시각 미확인",
  limitedDetail: (early, range) => "주간 한도로 제한" + (range ? " (실사용 " + range + ")" : "") + (early ? " · 주간 리셋 전까지" : ""),
  rowSlots: (left, total, prelim) => (prelim ? "≈" : "") + left + "/" + total + "회",
  rowSlotsTip: (left, total, mode) => mode === "measured"
    ? "이번 5시간 소진 후 " + left + "회 남음 / 주간 총 " + total + "회분"
    : mode === "estimated"
      ? "이번 5시간 종료 후 추정 " + left + "회 남음 / 주간 총 " + total + "회분"
      : left + "회 남음 / 주간 총 " + total + "회분",
  rulerStatus: s => ({
    weak: "주간 눈금 보류 · 변화량 부족 (반올림 오차 범위 내)",
    insufficient: "주간 눈금 보류 · 관측 축적 중",
    inconsistent: "주간 눈금 보류 · 구간 비율 불일치",
    ambiguous: "주간 눈금 보류 · 창 구성 모호",
    unavailable: "주간 눈금 없음 · 현재 창 정보 없음",
    unpaired: "주간 눈금 없음 · 짝지을 5시간 창 없음",
  }[s] || "주간 눈금 없음 · 아직 측정되지 않음"),
  detailToggleLabel: (name, prelim) => name + " 활동 상세" + (prelim ? " (초기 추정)" : ""),
  measured: (at, age, hint) => "마지막 측정 " + at + " (" + age + ")" + (hint ? " · 갱신 버튼을 누르면 새로 측정함" : ""),
  notMeasured: "측정 시각 정보 없음",
  updated: x => "마지막 갱신 " + x,
  justNow: "방금",
  minsAgo: m => m + "분 전",
  hrsAgo: h => h + "시간 전",
  daysAgo: d => d + "일 전",
  pctLeft: p => p + "% 남음",
  pctUsed: p => p + "% 사용됨",
  usable: (p, early) => (early ? "주간 리셋 전까지 " : "") + "실사용 ≈" + p + "%",
  balLeft: v => v + " 남음",
  unavail: p => "사용량을 가져오지 못함" + (p ? " (" + p + ")" : ""),
  resetPassed: s => "재설정 시각 지남 · " + s,
  resetPassedNoTime: "재설정 시각 지남",
  limitReached: "한도에 도달함",
  mayHaveRunOut: "한도를 소진했을 수 있음",
  runsOutAt: s => s + "에 한도에 도달",
  resetIn: (d, h, m) => d > 0
    ? (h > 0 ? d + "일 " + h + "시간 후 재설정" : d + "일 후 재설정")
    : h > 0
      ? (m > 0 ? h + "시간 " + m + "분 후 재설정" : h + "시간 후 재설정")
      : m + "분 후 재설정",
  absTime: (t, days) => {
    const h = t.getHours(), m = String(t.getMinutes()).padStart(2, "0");
    const clock = (h < 12 ? "오전 " : "오후 ") + (h % 12 || 12) + ":" + m;
    const wk = ["일", "월", "화", "수", "목", "금", "토"][t.getDay()];
    if (days === 0) return clock;
    if (days < 6) return wk + " " + clock;
    return (t.getMonth() + 1) + "월 " + t.getDate() + "일 (" + wk + ") " + clock;
  },
} : {
  lang: "en",
  title: "Poolside",
  loading: "Loading…",
  waitingFirst: "Waiting for first reading…",
  noUsage: "No usage available",
  loadErr: "Failed to load usage data",
  elapsed: e => e + "% of 5h elapsed",
  slotPrecise: (s, lo, hi) => "1 full 5h ≈ " + s + "pp weekly (" + lo + "–" + hi + "pp)",
  slotPrelim: (s, lo, hi) => "Preliminary · 1 full 5h ≈ " + s + "pp weekly (" + lo + "–" + hi + "pp)",
  slotNow: (a, s) => "This 5h: " + a + " of " + s + "pp used",
  slotOver: (a, s) => "This 5h: " + a + "pp weekly used (above the " + s + "pp estimate)",
  slotSpent: a => "This 5h is used up: " + a + "pp weekly used",
  slotSpentUnknown: "This 5h is used up: weekly usage not measured",
  slotRounding: (lo, hi) => "Measured from a 0% opening; rounding allows " + lo + "–" + hi + "pp",
  slotEstimateOnly: "The outline is an estimate, not measured use",
  basisName: b => b === "recent" ? "Recent" : "Cumulative",
  slotWeak: (s, hi) => "Uncertain · 1 full 5h ≈ " + s + "pp weekly (0–" + hi + "pp)",
  weakNoForecast: "The floor is zero, so no active window or usable share is predicted",
  uncertain: b => b + " (uncertain)",
  shownBasis: (b, n, at) => "Shown: " + b + (n ? " · " + n + (n === 1 ? " window" : " windows") : "") + (at ? " · last " + at : ""),
  otherBasis: (b, s, lo, hi, n, at) => "Compare: " + b + " ≈ " + s + "pp weekly (" + lo + "–" + hi + "pp)" + (n ? " · " + n + (n === 1 ? " window" : " windows") : "") + (at ? " · last " + at : ""),
  otherMissing: b => "Compare: no " + b + " estimate · not enough valid windows",
  basisDiff: (d) => "Recent − Cumulative: " + d + "pp",
  basisDiverged: "The other estimate is outside the shown range; real uncertainty may be wider",
  varied: b => b + " windows disagree, so the range is wider",
  basisMissing: b => b + " estimate withheld · not enough valid windows",
  agedReading: age => "Earlier reading (" + age + ")",
  resetUnknown: "Reset time unknown",
  limitedDetail: (early, range) => "Capped by weekly quota" + (early ? " until weekly reset" : "") + (range ? " (" + range + " usable)" : ""),
  rowSlots: (left, total, prelim) => (prelim ? "≈" : "") + left + "/" + total + " ×5h",
  rowSlotsTip: (left, total, mode) => mode === "measured"
    ? left + " left after this 5h / " + total + " per week"
    : mode === "estimated"
      ? "Estimated " + left + " left after this 5h / " + total + " per week"
      : left + " left / " + total + " per week",
  rulerStatus: s => ({
    weak: "Weekly ruler withheld · change within rounding error",
    insufficient: "Weekly ruler: gathering evidence",
    inconsistent: "Weekly ruler: inconsistent segments",
    ambiguous: "Weekly ruler: ambiguous window layout",
    unavailable: "Weekly ruler: unavailable for current window",
    unpaired: "Weekly ruler: no paired 5h window",
  }[s] || "Weekly ruler: not yet measured"),
  detailToggleLabel: (name, prelim) => name + " activity details" + (prelim ? " (preliminary estimate)" : ""),
  measured: (at, age, hint) => "Last measured " + at + " (" + age + ")" + (hint ? " · Use the refresh button for a new reading" : ""),
  notMeasured: "Measurement time unavailable",
  updated: x => "Updated " + x,
  justNow: "just now",
  minsAgo: m => m + "m ago",
  hrsAgo: h => h + "h ago",
  daysAgo: d => d + "d ago",
  pctLeft: p => p + "% left",
  pctUsed: p => p + "% used",
  usable: (p, early) => "≈" + p + "% usable" + (early ? " until weekly reset" : ""),
  balLeft: v => v + " left",
  unavail: p => "Usage unavailable" + (p ? " (" + p + ")" : ""),
  resetPassed: s => "Reset passed · " + s,
  resetPassedNoTime: "Reset passed",
  limitReached: "Limit reached",
  mayHaveRunOut: "May have run out",
  runsOutAt: s => "runs out " + s,
  resetIn: (d, h, m) => d > 0
    ? (h > 0 ? "Resets in " + d + "d " + h + "h" : "Resets in " + d + "d")
    : h > 0
      ? (m > 0 ? "Resets in " + h + "h " + m + "m" : "Resets in " + h + "h")
      : "Resets in " + m + "m",
  absTime: (t, days) => {
    const clock = t.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    if (days === 0) return clock;
    if (days < 6) return t.toLocaleDateString("en-US", { weekday: "short" }) + " " + clock;
    return t.toLocaleDateString("en-US", { month: "short", day: "numeric", weekday: "short" }) + ", " + clock;
  },
};

document.documentElement.lang = T.lang;
document.title = T.title;
document.getElementById("meta").textContent = T.loading;
const num = v => typeof v === "number" && Number.isFinite(v);
const r1 = v => String(Math.round(v * 10) / 10);
const clamp = v => Math.max(0, Math.min(100, v));
const pos = (node, left, width) => {
  const l = clamp(left);
  node.style.left = l + "%";
  if (node.setAttribute) node.setAttribute("data-pct", String(l));
  if (width != null) {
    const w = Math.max(0, clamp(left + width) - l);
    node.style.width = w + "%";
    if (node.setAttribute) node.setAttribute("data-w", String(w));
  }
  return node;
};

function snapMeters() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  const tickDev = Math.max(1, Math.round(1.5 * dpr));
  const halfDev = Math.floor(tickDev / 2);
  const tickCss = (tickDev / dpr) + "px";
  // Measure unshifted layout in one pass so repeated resizes never accumulate offsets.
  const meters = Array.from(document.querySelectorAll(".meter")).filter(m => m.getBoundingClientRect);
  for (const m of meters) {
    m.style.top = "";
    m.style.transform = "";
  }
  const boxes = meters.map(m => m.getBoundingClientRect());
  const barHeight = meters[0]?.querySelector(".bar")?.offsetHeight;
  if (!barHeight) return;
  const barPx = Math.max(1, Math.round(barHeight * dpr));
  const scale = barPx / (barHeight * dpr);
  // The 12px outline is centered on the 6px bar. Keep equal whole-device-pixel
  // margins on both sides, including the border, even for odd bar heights.
  const outlineHeight = document.querySelector(".meter .slot")?.offsetHeight ?? barHeight;
  const outlinePx = barPx + 2 * Math.round((outlineHeight - barHeight) * dpr / 2);
  meters.forEach((m, i) => {
    const { width: mw, top } = boxes[i];
    if (!(mw > 0)) return;
    // Layout may round before painting. Start on a whole CSS pixel, then
    // translate the entire meter to the nearest physical pixel at paint time.
    const y = Math.round(top);
    m.style.top = (y - top) + "px";
    const dy = Math.round(top * dpr) / dpr - y;
    m.style.transform = "translateY(" + dy + "px) scaleY(" + scale + ")";
    const slot = m.querySelector(".slot");
    if (slot) slot.style.transform = "scaleY(" + outlinePx / (outlineHeight * dpr * scale) + ")";
    m.querySelectorAll("[data-pct]").forEach(el => {
      const l = parseFloat(el.getAttribute("data-pct"));
      if (!Number.isFinite(l)) return;
      const x0Dev = Math.round((l / 100) * mw * dpr);
      const ws = el.getAttribute("data-w");
      if (ws != null) {
        const w = parseFloat(ws);
        if (Number.isFinite(w)) {
          const x1Dev = Math.round(((l + w) / 100) * mw * dpr);
          el.style.left = (x0Dev / dpr) + "px";
          el.style.width = (Math.max(0, x1Dev - x0Dev) / dpr) + "px";
        }
      } else {
        el.style.left = ((x0Dev - halfDev) / dpr) + "px";
        el.style.marginLeft = "0";
        el.style.width = tickCss;
      }
    });
  });
}

// Fraction of a verified, started 5h window that has elapsed (time only, not usage).
function fiveHourElapsed(w, nowMs) {
  if (w.durationSeconds !== FIVE_HOUR_S) return null;
  const reset = Date.parse(w.resetsAt || "");
  if (!Number.isFinite(reset) || reset <= nowMs) return null;
  const elapsed = nowMs - (reset - FIVE_HOUR_S * 1000);
  if (elapsed < 0) return null;
  return Math.min(1, elapsed / (FIVE_HOUR_S * 1000));
}

function accountSource(a) {
  return (a && (a.source || String(a.key || "").split("#")[0])) || "";
}

// Normalize only verified AGY pairs (Gemini 5h->wk, then 3p 5h->wk); preserve unknown
// windows in their original positions and leave non-AGY providers untouched.
function displayWindows(a) {
  const list = (a && a.windows) || [];
  if (accountSource(a) !== "antigravity") return list;
  const seen = new Set();
  const slots = [];
  const known = [];
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const id = w && w.id;
    if (id && POOL_ID.test(id)) {
      if (seen.has(id)) return list;   // duplicate known ID: do not reorder
      seen.add(id);
      slots.push(i);
      known.push(w);
    }
  }
  if (!known.length) return list;
  known.sort((x, y) => agyOrder(x) - agyOrder(y));
  const out = list.slice();
  for (let i = 0; i < slots.length; i++) out[slots[i]] = known[i];
  return out;
}

function accountRulers(a) {
  const act = a && a.activity;
  if (!act || typeof act !== "object") return [];
  if (Array.isArray(act.rulers)) return act.rulers;
  return act.ruler ? [act.ruler] : [];
}

// The ruler holding the chosen estimate. Never falls back to the other one.
function onBasis(r, basis) {
  if (!r || basis !== "recent") return r;
  const { weeklyId, fiveHourId, recent } = r;
  const ids = { weeklyId, ...(fiveHourId !== undefined && { fiveHourId }) };
  if (recent) return { ...ids, ...recent };
  if (r.status === "ok" || r.status === "weak") return { ...ids, status: "insufficient", missing: true };
  return r;
}

function rulerForWeekly(a, w, basis = estimateBasis) {
  if (!w || w.durationSeconds !== WEEK_S || !w.id) return null;
  if ((a.windows || []).filter(x => x && x.id === w.id).length !== 1) return null;
  const list = accountRulers(a);
  const byId = list.filter(r => r && r.weeklyId === w.id);
  if (byId.length === 1) return onBasis(byId[0], basis);
  if (byId.length > 1) return null;
  // Single account-level status object (e.g. {status: "insufficient"}) without weeklyId
  if (list.length === 1 && list[0] && !list[0].weeklyId && list[0].status && list[0].status !== "ok") {
    return list[0];
  }
  return null;
}

function validRuler(a, w, nowMs, allowWeak = false) {
  const r = rulerForWeekly(a, w);
  if (!r || (r.status !== "ok" && !(allowWeak && r.status === "weak")) || r.weeklyId !== w.id || typeof r.fiveHourId !== "string" || !r.fiveHourId) return null;
  if (!(Date.parse(w.resetsAt || "") > nowMs)) return null;
  if (![r.slotPct, r.slotLow, r.slotHigh].every(num) ||
      !((r.status === "weak" ? r.slotLow === 0 && r.slotPct > 0 : r.slotLow > 0) && r.slotLow <= r.slotPct && r.slotPct <= r.slotHigh && r.slotHigh <= 100)) return null;
  return r;
}

// A zero floor still has a central estimate: it is drawn as uncertain, but it
// places no active window and predicts no usable share.
function weeklyEstimate(a, w, st) {
  return validRuler(a, w, st.nowMs, true);
}

function isPreliminary(r) {
  return Boolean(r && (r.confidence === "preliminary" || r.status === "weak"));
}

// The ruler's own 5h window, only while this reading belongs to its current clock.
function currentFive(a, r, nowMs) {
  const fives = (a.windows || []).filter(x => x && x.id === r.fiveHourId);
  if (fives.length !== 1 || fives[0].expired || fiveHourElapsed(fives[0], nowMs) == null) return null;
  const w = fives[0];
  const left = w.remainingPct ?? (num(w.usedPct) ? 100 - w.usedPct : null);
  const seen = Date.parse(a.observedAt || a.successfulAt || "");
  const start = Date.parse(w.resetsAt) - FIVE_HOUR_S * 1000;
  if (!num(left) || left < 0 || left > 100 || !(seen >= start - RESET_TOLERANCE_MS)) return null;
  return { window: w, left, spent: left <= 0 };
}

// Measured weekly usage of the current 5h window. Only a tight opening sampled at
// 0% 5h use qualifies; an estimated ("derived") opening is never shown as measured.
// The historical ratio does not cap the measured amount.
function currentSlot(a, r, weeklyUsed, nowMs) {
  const s = r.slot;
  if (!s || s.basis !== "measured" || ![s.openedPct, s.openedLow, s.openedHigh, weeklyUsed].every(num)) return null;
  const five = currentFive(a, r, nowMs);
  if (!five) return null;
  if (!(0 <= s.openedLow && s.openedLow <= s.openedPct && s.openedPct <= s.openedHigh && s.openedPct <= 100)) return null;
  if (s.openedHigh - s.openedLow > 0.5 * r.slotPct) return null;   // weak opening
  // Usage below the opening beyond rounding contradicts it.
  if (weeklyUsed + READING_HALF_STEP < s.openedLow || weeklyUsed - s.openedPct < -1) return null;
  return { opened: s.openedPct, openedLow: s.openedLow, openedHigh: s.openedHigh,
           actual: Math.max(0, weeklyUsed - s.openedPct), spent: five.spent };
}

// Active 5h window's range on the weekly bar, in used-percent coordinates.
// Prefers a measured 0% opening (including spent windows and overruns). Without
// one, places a fresh running window around the current weekly balance from its
// remaining 5h share f = left / 100: [used - S*(1-f), used + S*f], mirroring to
// [R - S*f, R + S*(1-f)] in Remaining coordinates.
function activeRange(a, r, weeklyUsed, nowMs) {
  if (!a.canEstimate || r.status !== "ok" || !num(weeklyUsed)) return null;
  const slot = currentSlot(a, r, weeklyUsed, nowMs);
  if (slot) {
    const start = slot.opened;
    const end = Math.max(slot.spent ? start : start + r.slotPct, weeklyUsed);
    const clipStart = clamp(start), clipEnd = clamp(end);
    return {
      measured: true,
      slot,
      spent: slot.spent,
      start,
      end,
      clipStart,
      clipEnd,
      drawn: clipEnd - clipStart > 1e-6,
    };
  }
  const five = currentFive(a, r, nowMs);
  if (!five || five.spent) return null;
  const frac = five.left / 100;
  const start = weeklyUsed - r.slotPct * (1 - frac);
  const end = weeklyUsed + r.slotPct * frac;
  const clipStart = clamp(start), clipEnd = clamp(end);
  return {
    measured: false,
    slot: null,
    spent: false,
    start,
    end,
    clipStart,
    clipEnd,
    drawn: clipEnd - clipStart > 1e-6,
  };
}

function fmtBound(v, prelim) {
  return prelim ? String(Math.round(v)) : r1(v);
}

function fmtRowSlots(a, w, rem, st, tr) {
  if (!num(rem)) return null;
  const r = weeklyEstimate(a, w, st);
  if (!r || !(r.slotPct > 0)) return null;
  const total = 100 / r.slotPct;
  const used = 100 - rem;
  const range = activeRange(a, r, used, st.nowMs);
  const five = a.canEstimate ? currentFive(a, r, st.nowMs) : null;
  const spent = Boolean(five && five.spent);
  // Reserve only the active window's unspent headroom within [0, 100]. A used-up
  // window has none, and usage already in the weekly balance is never subtracted again.
  const reserved = range && !range.spent && (range.measured || range.drawn)
    ? Math.max(0, Math.min(100, range.end) - used)
    : 0;
  const tipMode = spent || (range && range.measured)
    ? "measured"
    : range && range.drawn
      ? "estimated"
      : "none";
  const remAfter = Math.max(0, rem - reserved);
  const left = remAfter / r.slotPct;
  const prelim = isPreliminary(r);
  const lStr = r1(left), tStr = r1(total);
  return { text: tr.rowSlots(lStr, tStr, prelim), tip: tr.rowSlotsTip(lStr, tStr, tipMode) };
}

// Group windows into logical pools (one disclosure per pool) using verified IDs only.
function accountPools(a, windows) {
  const pools = [];
  const used = new Set();
  if (accountSource(a) === "antigravity") {
    const ids = [];
    for (const w of windows) { const m = w && POOL_ID.exec(w.id || ""); if (m && !ids.includes(m[1])) ids.push(m[1]); }
    ids.sort((x, y) => poolRank(x) - poolRank(y));
    for (const id of ids) {
      const five = windows.find(w => w && w.id === id + "-5h") || null;
      const week = windows.find(w => w && w.id === id + "-weekly") || null;
      if (five || week) {
        if (five) used.add(five);
        if (week) used.add(week);
        const last = week || five;
        pools.push({ id, label: (week || five).label || id, five, week, anchor: last });
      }
    }
  } else {
    const fives = windows.filter(w => w && w.durationSeconds === FIVE_HOUR_S);
    const weeks = windows.filter(w => w && w.durationSeconds === WEEK_S);
    if (fives.length === 1 && weeks.length === 1) {
      used.add(fives[0]);
      used.add(weeks[0]);
      const idxF = windows.indexOf(fives[0]), idxW = windows.indexOf(weeks[0]);
      pools.push({ id: "main", label: a.name || "Pool", five: fives[0], week: weeks[0],
                   anchor: idxW >= idxF ? weeks[0] : fives[0] });
    }
  }
  for (const w of windows) {
    if (!w || used.has(w)) continue;
    if (w.durationSeconds === FIVE_HOUR_S) {
      pools.push({ id: w.id || "5h", label: w.label || w.id || "5h", five: w, week: null, anchor: w });
    } else if (w.durationSeconds === WEEK_S) {
      pools.push({ id: w.id || "wk", label: w.label || w.id || "Weekly", five: null, week: w, anchor: w });
    }
  }
  return pools;
}

// Activity-only bar overlays (marks only; details live inside the per-pool disclosure).
function activityMeter(bar, a, w, remaining, st, tone = "", limit = null, usedMode = false, usedPct = null) {
  const e = a.canEstimate ? fiveHourElapsed(w, st.nowMs) : null;
  const r = num(remaining) ? weeklyEstimate(a, w, st) : null;
  // Every bar gets the same box, so pixel snapping and spacing do not depend on
  // whether there is anything to overlay.
  const meter = el("div", "meter");
  meter.append(bar);
  const used = num(usedPct) ? usedPct : (num(remaining) ? 100 - remaining : null);
  if (e != null) {
    const mark = pos(el("span", "pace"), usedMode ? e * 100 : 100 - e * 100);
    mark.setAttribute("aria-hidden", "true");
    meter.append(mark);
  }
  if (r) {
    const prelim = isPreliminary(r);
    // The weekly scale is independent of the short clock. Only a measured
    // opening claims a consumed portion; without one, a fresh running 5h window
    // is positioned around the current weekly balance from its remaining share.
    // Positions below are in used-percent coordinates and mirrored for Remaining.
    const range = activeRange(a, r, used, st.nowMs);
    const five = a.canEstimate ? currentFive(a, r, st.nowMs) : null;
    const x = u => usedMode ? u : 100 - u;
    const drawSlot = Boolean(range && range.drawn);
    const start = range ? range.start : used;
    const end = range ? range.end : used;
    const lo = drawSlot ? Math.min(x(range.clipStart), x(range.clipEnd)) : 0;
    const hi = drawSlot ? Math.max(x(range.clipStart), x(range.clipEnd)) : 0;
    let hasRulerMarks = false;
    if (r.slotPct >= MIN_CUT_PCT) {
      // Earlier cuts count back from the opening. Later ones count on from where
      // this window ends. Without an active range, cuts step away from the balance.
      const marks = [];
      const first = drawSlot ? 0 : 1;
      for (let n = first; start - n * r.slotPct > 0; n++) marks.push(x(start - n * r.slotPct));
      for (let n = first; end + n * r.slotPct < 100; n++) {
        const at = x(end + n * r.slotPct);
        if (!marks.some(m => Math.abs(m - at) < 1e-6)) marks.push(at);
      }
      for (const at of marks.sort((p, q) => p - q)) {
        if (at <= 0.5 || at >= 99.5) continue;
        if (drawSlot && at > lo + 1e-6 && at < hi - 1e-6) continue;
        bar.append(pos(el("i", prelim ? "notch prelim" : "notch"), at));
        if (!(drawSlot && at >= lo - 1e-6 && at <= hi + 1e-6)) {
          const tick = pos(el("span", prelim ? "cut prelim" : "cut"), at);
          tick.setAttribute("aria-hidden", "true");
          meter.append(tick);
          hasRulerMarks = true;
        }
      }
    }
    if (drawSlot) {
      const remCls = tone === "danger" || tone === "warning" ? "slot-rem " + tone : "slot-rem";
      const stripeCls = tone === "danger" || tone === "warning" ? "stripe " + tone : "stripe";
      const slotE = five ? fiveHourElapsed(five.window, st.nowMs) : null;
      const span = (cls, from, to) => {
        const a0 = clamp(from), a1 = clamp(to);
        const width = a1 - a0;
        if (width > 1e-6) bar.append(pos(el("i", cls), usedMode ? a0 : 100 - a1, width));
        return width > 1e-6;
      };
      // The fill holds what is used in Used mode and what is left in Remaining,
      // so consumed and headroom swap their styles between the two.
      // Estimated ranges never draw a measured consumption stripe.
      const consumed = () => range.measured && span(usedMode ? remCls : stripeCls, start, used);
      const headroom = () => !range.spent && span(usedMode ? stripeCls : remCls, Math.max(start, used), end);
      if (usedMode) {
        if (consumed()) bar.className = "bar has-active-slot";
        headroom();
      } else {
        bar.className = "bar has-active-slot";
        headroom();
        consumed();
      }
      const rail = pos(el("span", prelim ? "slot prelim" : "slot"), lo, hi - lo);
      rail.setAttribute("aria-hidden", "true");
      meter.append(rail);
      hasRulerMarks = true;
      if (slotE != null && !range.spent) {
        const paceX = x(start + slotE * r.slotPct);
        if (paceX >= 0 && paceX <= 100) {
          const sp = pos(el("span", "slot-pace"), paceX);
          sp.setAttribute("aria-hidden", "true");
          meter.append(sp);
        }
      }
    }
    if (hasRulerMarks) meter.className = "meter has-ruler";
  }
  return meter;
}

// Both balances already include current use. Do not subtract the active slot again.
function weeklyLimit(a, five, week, rem, r, st, tr) {
  if (!five || five.durationSeconds !== FIVE_HOUR_S || r.status !== "ok" ||
      r.fiveHourId !== five.id || a.windows.filter(w => w && w.id === five.id).length !== 1) return null;
  const left = five.remainingPct ?? (num(five.usedPct) ? 100 - five.usedPct : null);
  if (!num(left) || left <= 0 || left > 100 || !num(rem)) return null;
  const idle = left === 100 && !five.resetsAt;
  if (!idle && fiveHourElapsed(five, st.nowMs) == null) return null;
  const usable = 100 * rem / r.slotPct;
  if (usable >= left) return null;
  const end = idle ? st.nowMs + FIVE_HOUR_S * 1000 : Date.parse(five.resetsAt);
  const early = Date.parse(week.resetsAt) < end;
  const bound = rate => r1(Math.min(left, 100 * rem / rate));
  const range = isPreliminary(r) && rem > 0 ? bound(r.slotHigh) + "–" + bound(r.slotLow) + "%" : "";
  return { usable, label: tr.usable(r1(usable), early), early, range };
}

function measuredLine(a, st, tr) {
  const iso = a.observedAt || a.successfulAt;
  const at = fmtUpdatedTooltip(iso, st.nowMs, tr);
  return at ? tr.measured(at, ago(st.nowMs - Date.parse(iso), tr), !READ_ONLY && !a.canEstimate && Boolean(a.orderId)) : tr.notMeasured;
}

// Both estimates side by side. The bar only ever draws the chosen one.
function basisLines(a, week, st, tr) {
  const usable = x => x && (x.status === "ok" || x.status === "weak") && [x.slotPct, x.slotLow, x.slotHigh].every(num);
  const other = estimateBasis === "recent" ? "cumulative" : "recent";
  const shown = rulerForWeekly(a, week);
  const compared = rulerForWeekly(a, week, other);
  if (!usable(shown) && !usable(compared)) return [];
  const at = x => x.through ? fmtUpdatedTooltip(x.through, st.nowMs, tr) : null;
  const name = tr.basisName(estimateBasis), otherName = tr.basisName(other);
  const lines = [];
  if (usable(shown)) lines.push(tr.shownBasis(name, shown.intervals, at(shown)));
  if (usable(compared)) {
    const prelim = isPreliminary(compared);
    lines.push(tr.otherBasis(compared.status === "weak" ? tr.uncertain(otherName) : otherName, r1(compared.slotPct), fmtBound(compared.slotLow, prelim), fmtBound(compared.slotHigh, prelim), compared.intervals, at(compared)));
  } else {
    lines.push(tr.otherMissing(otherName));
  }
  if (usable(shown) && usable(compared)) {
    const [recent, total] = estimateBasis === "recent" ? [shown, compared] : [compared, shown];
    const diff = Math.round((recent.slotPct - total.slotPct) * 10) / 10;
    lines.push(tr.basisDiff(diff > 0 ? "+" + diff : diff < 0 ? "−" + -diff : "0"));
    if (compared.slotPct < shown.slotLow || compared.slotPct > shown.slotHigh) lines.push(tr.basisDiverged);
  }
  if (usable(shown) && shown.varied) lines.push(tr.varied(name));
  if (usable(compared) && compared.varied) lines.push(tr.varied(otherName));
  return lines;
}

// Build per-row disclosure content so each bar shows only its own hidden details.
function poolDetails(a, pool, st, tr) {
  const fresh = a.canEstimate;
  const estimate = pool.week && weeklyEstimate(a, pool.week, st);
  const fiveLines = [];
  const weekLines = [];
  let prelim = false;
  let limit = null;
  if (fresh && pool.five) {
    const e = fiveHourElapsed(pool.five, st.nowMs);
    if (e != null) fiveLines.push(tr.elapsed(Math.round(e * 100)));
  }
  if (pool.week) {
    const wRem = pool.week.remainingPct ?? (pool.week.usedPct == null ? null : 100 - pool.week.usedPct);
    const rem = wRem == null ? null : clamp(wRem);
    const wUsed = rem == null ? null : 100 - rem;
    const r = rem != null ? estimate : null;
    if (r) {
      if (r.status === "weak") {
        prelim = true;
        weekLines.push(tr.slotWeak(r1(r.slotPct), r1(r.slotHigh)), tr.weakNoForecast);
      } else {
        prelim = isPreliminary(r);
        // The balance uses the same snapshot as the weekly ruler, even while idle.
        if (fresh && num(wRem) && wRem === rem) {
          limit = weeklyLimit(a, pool.five, pool.week, rem, r, st, tr);
          if (limit) fiveLines.push(tr.limitedDetail(limit.early, limit.range));
        }
        const lo = fmtBound(r.slotLow, prelim), hi = fmtBound(r.slotHigh, prelim);
        weekLines.push(prelim ? tr.slotPrelim(r1(r.slotPct), lo, hi) : tr.slotPrecise(r1(r.slotPct), lo, hi));
        const range = fresh ? activeRange(a, r, wUsed, st.nowMs) : null;
        const five = fresh ? currentFive(a, r, st.nowMs) : null;
        if (range && range.measured) {
          const slot = range.slot;
          const used = r1(slot.actual), estimate = r1(r.slotPct);
          weekLines.push(slot.spent ? tr.slotSpent(used)
            : slot.actual > r.slotPct ? tr.slotOver(used, estimate) : tr.slotNow(used, estimate));
          weekLines.push(tr.slotRounding(r1(clamp(wUsed - slot.openedHigh)), r1(clamp(wUsed - slot.openedLow))));
        } else if (five && five.spent) {
          weekLines.push(tr.slotSpentUnknown);
        } else if (range && range.drawn) {
          weekLines.push(tr.slotEstimateOnly);
        }
      }
    } else if (!pool.week.expired) {
      const rawRuler = rulerForWeekly(a, pool.week);
      if (rawRuler && rawRuler.missing) weekLines.push(tr.basisMissing(tr.basisName(estimateBasis)));
      else if (rawRuler && rawRuler.status) weekLines.push(tr.rulerStatus(rawRuler.status));
    }
    if (rem != null && !pool.week.expired) {
      const compare = basisLines(a, pool.week, st, tr);
      if (compare.length) weekLines.push(...compare, measuredLine(a, st, tr));
    }
  }
  return {
    five: fiveLines.length ? { lines: fiveLines, prelim: Boolean(limit && prelim), limit } : null,
    week: weekLines.length ? { lines: weekLines, prelim, limit: null } : null,
  };
}

const el = (t, c, x) => {
  const e = document.createElement(t);
  if (c) e.className = c;
  if (x != null) e.textContent = x;
  return e;
};

const ago = (ms, tr = T) => {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return tr.justNow;
  if (m < 60) return tr.minsAgo(m);
  const h = Math.round(m / 60);
  if (h < 24) return tr.hrsAgo(h);
  return tr.daysAgo(Math.round(h / 24));
};

function accountUpdatedAt(a) {
  if (!a) return null;
  return a.successfulAt || a.observedAt || null;
}

function fmtUpdatedTooltip(iso, nowMs, tr) {
  const ts = Date.parse(iso || "");
  if (!Number.isFinite(ts)) return null;
  const t = new Date(ts);
  const sameDay = t.toDateString() === new Date(nowMs).toDateString();
  const days = sameDay ? 0 : Math.max(1, Math.floor(Math.abs(nowMs - ts) / 86400000));
  return tr.absTime(t, days);
}

function fmtPace(pace, nowMs, tr) {
  if (!pace) return null;
  if (pace.kind === "reached") return tr.limitReached;
  if (pace.kind === "runsOut") {
    const atMs = Date.parse(pace.at || "");
    if (!Number.isFinite(atMs)) return null;
    if (atMs <= nowMs) return tr.mayHaveRunOut;
    const t = new Date(atMs);
    const days = Math.floor(Math.round((atMs - nowMs) / 60000) / 1440);
    return tr.runsOutAt(tr.absTime(t, days));
  }
  return null;
}

function fmtReset(iso, reached, pace, nowMs = Date.now()) {
  const parts = [];
  let resetPassed = false;
  if (iso) {
    const t = new Date(iso);
    const ms = t - nowMs;
    if (!isNaN(ms)) {
      if (ms <= 0) {
        resetPassed = true;
        const abs = fmtUpdatedTooltip(iso, nowMs, T);
        parts.push(abs ? T.resetPassed(abs) : T.resetPassedNoTime);
      } else {
        const mins = Math.round(ms / 60000);
        const days = Math.floor(mins / 1440);
        const hrs = Math.floor((mins % 1440) / 60);
        const rem = mins % 60;
        parts.push(T.resetIn(days, hrs, rem));
        parts.push(T.absTime(t, days));
      }
    }
  }
  if (!resetPassed) {
    const paceLabel = fmtPace(pace, nowMs, T);
    if (paceLabel) {
      parts.push(paceLabel);
    } else if (reached) {
      parts.push(T.limitReached);
    }
  }
  return parts.join(" · ");
}

function usedPercent(w) {
  if (w.usedPct != null) return w.usedPct;
  if (w.remainingPct != null) return 100 - w.remainingPct;
  return null;
}

function usagePace(w, forecastAt, nowMs) {
  if (forecastAt == null) return { kind: "unknown" };
  const resetMs = Date.parse(w.resetsAt || "");
  if (resetMs <= nowMs) return { kind: "unknown" };
  const used = usedPercent(w);
  if (used != null && used >= 100) return { kind: "reached" };
  if (w.runsOutAt) {
    const runsOutMs = Date.parse(w.runsOutAt);
    if (Number.isFinite(runsOutMs) && (!Number.isFinite(resetMs) || runsOutMs < resetMs)) {
      return { kind: "runsOut", at: w.runsOutAt };
    }
  }
  const durMs = 1000 * (w.durationSeconds || 0);
  const refMs = Date.parse(forecastAt);
  const elapsedMs = refMs - (resetMs - durMs);
  const minElapsedMs = Math.max(60000, Math.min(0.01 * durMs, 3600000));
  if (
    used == null ||
    !Number.isFinite(used) ||
    used < 0 ||
    !Number.isFinite(elapsedMs) ||
    refMs >= resetMs ||
    elapsedMs < minElapsedMs
  ) {
    return { kind: "unknown" };
  }
  const projected = (used / elapsedMs) * durMs;
  if (projected > 100) {
    return { kind: "runsOut", at: new Date(refMs + ((100 - used) / used) * elapsedMs).toISOString() };
  }
  return { kind: projected >= 90 ? "tight" : "onTrack" };
}

function windowTone(w) {
  if (w.tone) return w.tone;
  const used = usedPercent(w);
  if (used == null) return "default";
  if (used > 90) return "danger";
  if (used >= 70) return "warning";
  return "default";
}

function resolveTone(w, forecastAt, nowMs, pace) {
  const p = pace || usagePace(w, forecastAt, nowMs);
  if (p.kind === "reached" || p.kind === "runsOut") return "danger";
  if (p.kind === "tight") return "warning";
  if (p.kind === "onTrack") return "default";
  return windowTone(w);
}`;

const RUNNING_CHIP = String.raw`// Running agents of one account. Absent when the host does not collect them.
function runningChip(a, doc, nowMs) {
  if (a.running === undefined) return null;
  // Counts change on lifecycle events, so an old count is not by itself wrong.
  const sampledMs = Date.parse((doc.activity && doc.activity.sampledAt) || "");
  const run = Number.isFinite(sampledMs) ? a.running : null;
  const text = run ? "FG " + run.fg + " · BG " + run.bg : "FG/BG —";
  const chip = el("button", run ? "act-chip" : "act-chip na", text);
  chip.type = "button";
  const popup = el("div", "act-detail");
  popup.id = "act-run-detail-" + a.key;
  chip.setAttribute("aria-controls", popup.id);
  chip.setAttribute("aria-label", a.name + (IS_KO ? " 실행 중 상세 (" : " running details (") + text + ")");
  const rows = new Map();
  for (const item of run ? run.details : []) {
    const model = item.model || (IS_KO ? "모델 미상" : "unknown model");
    const key = model + "\n" + (item.thinking || "");
    const row = rows.get(key) || { model, thinking: item.thinking || "", counts: [] };
    row.counts.push(item.kind.toUpperCase() + " " + item.count);
    rows.set(key, row);
  }
  for (const row of rows.values()) {
    const line = el("div", "act-detail-line act-run-row");
    line.append(
      el("span", "act-run-model", row.thinking ? row.model + " · " + row.thinking : row.model),
      el("span", "act-run-counts", row.counts.join(" · ")),
    );
    popup.append(line);
  }
  if (!rows.size) {
    popup.append(el("div", "act-detail-line", run
      ? (IS_KO ? "실행 중인 에이전트 없음" : "No running agents")
      : (IS_KO ? "실행 중인 FG/BG 수를 확인할 수 없음" : "Running FG/BG count unavailable")));
  }
  if (run) popup.append(el("div", "act-detail-line", (IS_KO ? "집계: " : "Counted ") + ago(nowMs - sampledMs)));
  function reveal(open) {
    chip.setAttribute("aria-expanded", open ? "true" : "false");
    popup.hidden = !open;
  }
  reveal(openPools.has(popup.id));
  chip.onclick = () => {
    const wasOpen = !popup.hidden;
    closePoolPopups();
    if (!wasOpen) { openPools.add(popup.id); reveal(true); }
  };
  return { chip, popup };
}`;

// The web view is read-only; card order and display options are the host's.
const WEB_CONTROLS = String.raw`function iconSrc(svg) {
  if (!svg || !svg.startsWith("<svg")) return null;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.replace(/currentColor/g, "#d4d7de"));
}`;

const FRAME_CONTROLS = String.raw`function iconSrc(svg) {
  if (!svg || !svg.startsWith("<svg")) return null;
  const colored = svg.replace(/currentColor/g, getComputedStyle(document.body).color);
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(colored);
}

let dragging = false, queuedDoc = null, refreshing = null, refreshBusy = false, pinPending = false, pinsReady = false;
function action(kind,label) {
  const button = el("button",kind);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label",label);
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  const size = kind === "pin" ? 14 : 18;
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("width",size);
  svg.setAttribute("height",size);
  svg.setAttribute("aria-hidden","true");
  const path = document.createElementNS(svg.namespaceURI,"path");
  const paths = {
    grip:"M9 6h.01 M15 6h.01 M9 12h.01 M15 12h.01 M9 18h.01 M15 18h.01",
    refresh:"M21 4v6h-6 M21 10a9 9 0 1 0 0 5",
    pin:"M7 3h10v3l-2 1v5l4 3v2H5v-2l4-3V7L7 6Z M12 17v5",
  };
  path.setAttribute("d", paths[kind]);
  path.setAttribute("stroke","currentColor");
  path.setAttribute("stroke-width",kind === "grip" ? 3.3 : 1.9);
  path.setAttribute("stroke-linecap","round");
  path.setAttribute("stroke-linejoin","round");
  path.setAttribute("fill","none");
  svg.append(path);
  button.append(svg);
  return button;
}
function syncButtons() {
  document.querySelectorAll(".refresh").forEach(b=>{
    b.disabled = !!refreshing || refreshBusy;
    b.setAttribute("aria-busy",String(refreshing === b.dataset.target));
  });
  document.querySelectorAll(".pin").forEach(b=>b.disabled = pinPending || !pinsReady);
}
function refreshButton(target,label) {
  const b = action("refresh",label + (IS_KO ? " 갱신" : " refresh"));
  b.dataset.target = target;
  b.onclick = () => {
    if (refreshing || refreshBusy) return;
    refreshing = target;
    syncButtons();
    window.parent.postMessage({refresh:target},"*");
  };
  return b;
}
function addPin(row,item) {
  if (!item.pinKey) return;
  row.classList.add("pinnable");
  const b = action("pin",item.label + (IS_KO ? " 사이드바 고정" : " in sidebar"));
  b.setAttribute("aria-pressed",String(item.pinned));
  b.onclick = () => {
    if (pinPending || !pinsReady) return;
    pinPending = true;
    syncButtons();
    window.parent.postMessage({pin:item.pinKey},"*");
  };
  row.append(b);
}

// A just-dropped order wins over docs still in flight with the previous order.
let localOrder = null, localOrderAt = 0;
function keepLocalOrder(doc) {
  if (!localOrder) return doc;
  const ids = (doc.accounts || []).map(a => a.orderId);
  const same = ids.length === localOrder.length && ids.every((id, i) => id === localOrder[i]);
  if (same || Date.now() - localOrderAt > 5000) { localOrder = null; return doc; }
  const rank = new Map(localOrder.map((id, i) => [id, i]));
  if (!ids.every(id => rank.has(id))) { localOrder = null; return doc; }
  return { ...doc, accounts: doc.accounts.slice().sort((a, b) => rank.get(a.orderId) - rank.get(b.orderId)) };
}

function relocate(from, to) {
  const list = lastDoc.accounts;
  if (from === to || to < 0 || to >= list.length) return;
  closePoolPopups();
  list.splice(to, 0, list.splice(from, 1)[0]);
  localOrder = list.map(a => a.orderId);
  localOrderAt = Date.now();
  window.parent.postMessage({ order: localOrder }, "*");
  render(lastDoc);
  syncButtons();
}

function handle(index, name, enabled) {
  const grip = action("grip", (IS_KO ? "순서 변경 " : "Reorder ") + name);
  grip.disabled = !enabled;
  grip.onkeydown = ev => {
    if (dragging || !["ArrowUp", "ArrowDown"].includes(ev.key)) return;
    ev.preventDefault();
    const to = index + (ev.key === "ArrowUp" ? -1 : 1);
    relocate(index, to);
    document.querySelectorAll(".grip")[to]?.focus();
  };
  grip.onpointerdown = start => {
    if (dragging || start.button !== 0 || !start.isPrimary) return;
    try { grip.setPointerCapture(start.pointerId); } catch {}
    dragging = true;
    const cards = Array.from(document.querySelectorAll("#app > .card"));
    let y = start.clientY, to = index, frame, active = false, lastOffset = 0;
    const scrollStart = window.scrollY;
    const rects = cards.map(card => card.getBoundingClientRect());
    const tops = rects.map(r => r.top + scrollStart);
    const heights = cards.map((card, i) => rects[i].height || card.offsetHeight);
    const mids = heights.map((h, i) => tops[i] + h / 2);
    const hysts = heights.map(h => Math.min(24, Math.floor(h / 4)));
    const gap = cards.length > 1 ? tops[1] - tops[0] - heights[0] : 0;
    const shift = heights[index] + gap;
    function locate() {
      const pageY = y + window.scrollY;
      const last = cards.length - 1;
      const minOffset = tops[0] - tops[index];
      const maxOffset = tops[last] + heights[last] - tops[index] - heights[index];
      const offset = Math.max(minOffset, Math.min(maxOffset, pageY - (start.clientY + scrollStart)));
      lastOffset = offset;
      const top = tops[index] + offset, bottom = top + heights[index];
      const down = mids.filter((mid, i) => {
        if (i <= index) return false;
        const shifted = to > index && i <= to;
        return bottom > mid - (shifted ? hysts[i] : 0);
      }).length;
      const up = mids.filter((mid, i) => {
        if (i >= index) return false;
        const shifted = to < index && i >= to;
        return top < mid + (shifted ? hysts[i] : 0);
      }).length;
      to = index + down - up;
      cards[index].style.transform = "translateY(" + offset + "px)";
      cards.forEach((card, i) => {
        if (i === index) return;
        const moved = to > index ? i > index && i <= to : to < index && i >= to && i < index;
        card.style.transform = moved ? "translateY(" + (to > index ? -shift : shift) + "px)" : "";
      });
    }
    function scroll() {
      const direction = y < 44 ? -1 : y > window.innerHeight - 44 ? 1 : 0;
      if (direction) {
        window.scrollBy(0, 8 * direction);
        locate();
      }
      frame = requestAnimationFrame(scroll);
    }
    let ended = false;
    function finish(commit) {
      if (ended || !dragging) return;
      ended = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      grip.onpointercancel = null;
      document.body.classList?.remove("reordering");
      const targetOffset = !commit || to === index
        ? 0
        : to < index
          ? tops[to] - tops[index]
          : tops[to] + heights[to] - tops[index] - heights[index];
      const reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      const card = cards[index];
      let settled = false;
      function done() {
        if (settled) return;
        settled = true;
        dragging = false;
        cards.forEach(c => { c.classList.remove("dragging", "settling"); c.style.transform = ""; });
        if (commit && to !== index) {
          queuedDoc = null;
          relocate(index, to);
        } else if (queuedDoc) {
          const doc = queuedDoc;
          queuedDoc = null;
          render(keepLocalOrder(doc));
          syncButtons();
        }
      }
      if (!active || reduced || Math.abs(lastOffset - targetOffset) < 1 || typeof card.addEventListener !== "function") {
        done();
        return;
      }
      if (!commit) {
        cards.forEach((c, i) => { if (i !== index) c.style.transform = ""; });
      }
      void card.offsetHeight;
      card.classList.remove("dragging");
      card.classList.add("settling");
      card.style.transform = "translateY(" + targetOffset + "px)";
      const timer = setTimeout(done, 240);
      function onEnd(ev) {
        if (ev.target !== card || ev.propertyName !== "transform") return;
        card.removeEventListener("transitionend", onEnd);
        clearTimeout(timer);
        done();
      }
      card.addEventListener("transitionend", onEnd);
    }
    function onMove(ev) {
      if (ev.pointerId !== start.pointerId) return;
      if (ev.pointerType === "mouse" && (ev.buttons & 1) === 0) { finish(true); return; }
      y = ev.clientY;
      if (!active) {
        if (Math.abs(y - start.clientY) < 5) return;
        active = true;
        document.body.classList?.add("reordering");
        cards[index].classList.add("dragging");
        frame = requestAnimationFrame(scroll);
      }
      locate();
    }
    function onUp(ev) {
      if (ev.pointerId !== start.pointerId) return;
      finish(true);
    }
    function onCancel(ev) {
      if (ev.pointerId !== start.pointerId) return;
      finish(false);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    grip.onpointercancel = onCancel;
  };
  return grip;
}`;

const RENDER_BODY = (readOnly: boolean) => String.raw`function render(doc) {
  lastDoc = doc;
  const now = Date.now();
  document.getElementById("meta").textContent = doc.failed ? T.loadErr : "";
  const app = document.getElementById("app");
  app.replaceChildren();
  const list = doc.accounts || [];
  if (!list.length) {
    const emptyText = ${
      readOnly
        ? 'doc.updatedAt == null && !doc.failed ? T.waitingFirst : T.noUsage'
        : "T.noUsage"
    };
    app.append(el("div", "note", emptyText));
  }
  ${readOnly ? "" : "const movable = list.length > 1 && list.every(a => a.orderId);"}
  app.classList.add("meter-view");
  const actSt = { nowMs: now };
  const usedMode = displayAs === "used";

  list.forEach((a, idx) => {
    const staleCard = a.status !== "available" || a.retained;
    const windows = displayWindows(a);
    const balances = a.balances || [];
    const details = a.details || [];
    const hasBody = windows.length > 0 || balances.length > 0 || details.length > 0;
    const card = el("div", staleCard && hasBody ? "card stale-card" : "card");
    const head = el("div", "card-head");
    const title = el("div", "card-title");
    const src = iconSrc(a.icon);
    if (src) {
      const img = el("img", "icon");
      img.src = src;
      img.alt = "";
      title.append(img);
    }
    title.append(el("span", "name", a.name));
    if (a.plan) title.append(el("span", "plan", a.plan));
    const running = runningChip(a, doc, now);
    if (running) title.append(running.chip);
    ${readOnly ? "" : "head.append(handle(idx, a.name, movable));\n    "}head.append(title);
    ${readOnly ? "" : "if (a.orderId) head.append(refreshButton(a.orderId, a.name));"}
    if (running) {
      head.classList.add("has-pool-popup");
      head.append(running.popup);
    }
    card.append(head);
    if (a.status !== "available") {
      const message = a.status === "pending" ? (IS_KO ? "아직 갱신하지 않음" : "Not fetched yet")
        : a.problem === "deferred" ? (IS_KO ? "갱신 보류 · 마지막 성공 기록" : "Refresh deferred · Last successful reading")
        : T.unavail(${readOnly ? "undefined" : "a.problem"}) + (a.cached ? (IS_KO ? " · 마지막 성공 기록" : " · Last successful reading") : "");
      card.append(el("div", hasBody ? "note stale-note" : "note", message));
    }

    const body = staleCard && hasBody ? el("div", "stale-body") : card;
    const forecastAt = a.canEstimate ? a.forecastAt : null;
    const rowDetails = new Map();
    for (const pool of accountPools(a, windows)) {
      const details = poolDetails(a, pool, actSt, T);
      if (pool.five && details.five) rowDetails.set(pool.five, details.five);
      if (pool.week && details.week) rowDetails.set(pool.week, details.week);
    }
    for (const w of windows) {
      const remaining = w.remainingPct ?? (w.usedPct == null ? null : 100 - w.usedPct);
      const rem = remaining == null ? null : clamp(remaining);
      const usedRaw = w.usedPct ?? (w.remainingPct == null ? null : 100 - w.remainingPct);
      const used = usedRaw == null ? null : clamp(usedRaw);
      const shown = usedMode ? used : rem;
      const resetPassed = w.expired;
      // Every bar opens a popup. Aged or otherwise empty ones say when they were measured.
      const detail = rowDetails.get(w) || { lines: [], prelim: false, limit: null };
      const measured = measuredLine(a, actSt, T);
      if ((!a.canEstimate || !detail.lines.length) && !detail.lines.includes(measured)) detail.lines.push(measured);
      const limit = detail.limit;
      // An available reading that is too old to be current: its values are the
      // last measurement, not a running window.
      const measuredMs = Date.parse(a.observedAt || a.successfulAt || "");
      const aged = !staleCard && !a.canEstimate && !resetPassed && Number.isFinite(measuredMs);
      const row = el("div", resetPassed ? "row reset-passed" : aged ? "row aged" : "row");
      if (w.id && row.setAttribute) row.setAttribute("data-window-id", w.id);
      const top = el("div", "row-top");
      const left = el("span", "row-left");
      left.append(el("span", "row-label", w.label || w.id));
      const slotSummary = !resetPassed ? fmtRowSlots(a, w, rem, actSt, T) : null;
      if (slotSummary) {
        const rs = el("span", "row-slots", slotSummary.text.replace(/(?:회|\s*×5h)$/, ""));
        const unit = el("span", "row-slots-group");
        unit.append(el("span", "row-slots-times", "×"), el("span", "row-slots-unit", "5h"));
        rs.append(unit);
        rs.title = slotSummary.tip;
        rs.setAttribute("role", "group");
        rs.setAttribute("aria-label", slotSummary.tip);
        left.append(rs);
      }
      top.append(left);
      const content = el("div", "pool-hit");
      const reported = shown == null ? "—" : (usedMode ? T.pctUsed(Math.round(shown)) : T.pctLeft(Math.round(shown)));
      const pct = el("span", "row-pct", limit ? null : reported);
      if (limit) {
        top.classList.add("with-usable");
        pct.append(el("span", "reported", reported), el("span", "usable", " (≈" + r1(limit.usable) + "%)"));
      }
      top.append(pct);
      content.append(top);

      const bar = el("div", "bar");
      const pace = usagePace(w, forecastAt, now);
      let tone = "";
      if (shown != null) {
        tone = staleCard ? "" : resolveTone(w, forecastAt, now, pace);
        const fill = el("i", tone === "danger" || tone === "warning" ? tone : "");
        fill.style.width = shown + "%";
        bar.append(fill);
        if (limit) {
          if (usedMode) {
            bar.className = "bar limited";
            const cap = clamp(used + Math.max(0, limit.usable));
            if (cap < 100) bar.append(pos(el("i", "blocked"), cap, 100 - cap));
          } else {
            // The right edge retreats as usage grows, just like the weekly slot.
            bar.className = "bar limited has-active-slot";
            if (limit.usable > 0) {
              const active = el("i", fill.className ? "slot-rem " + fill.className : "slot-rem");
              bar.append(pos(active, rem - limit.usable, limit.usable));
            }
          }
        }
      }

      content.append(activityMeter(bar, a, w, resetPassed ? null : rem, actSt, tone, resetPassed ? null : limit, usedMode, used));
      const subText = [
        aged ? T.agedReading(ago(now - measuredMs)) : "",
        !resetPassed && !w.resetsAt && w.durationSeconds === FIVE_HOUR_S ? T.resetUnknown : "",
        fmtReset(w.resetsAt, rem === 0, pace, now),
      ].filter(Boolean).join(" · ");
      if (subText) content.append(el("div", "sub", subText));
      row.classList.add("has-pool-popup");
      const detailId = "act-detail-" + (${readOnly ? "a.key || idx" : "a.orderId || idx"}) + "-" + windows.indexOf(w);
      content.setAttribute("role", "button");
      content.tabIndex = 0;
      content.setAttribute("aria-controls", detailId);
      content.setAttribute("aria-label", T.detailToggleLabel(w.label || w.id || a.name, detail.prelim) +
        (limit ? ", " + reported + ", " + limit.label : ""));
      const popup = el("div", "act-detail");
      popup.id = detailId;
      for (const line of detail.lines) popup.append(el("div", "act-detail-line", line));
      function reveal(open) {
        content.setAttribute("aria-expanded", open ? "true" : "false");
        popup.hidden = !open;
      }
      function toggle() {
        const wasOpen = !popup.hidden;
        closePoolPopups();
        if (!wasOpen) { openPools.add(detailId); reveal(true); }
      }
      reveal(openPools.has(detailId));
      content.onclick = toggle;
      content.onkeydown = (ev) => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); }
      };
      row.append(content, popup);
      ${readOnly ? "" : "addPin(row,w);"}
      body.append(row);
    }
    ${""}
    for (const b of balances) {
      const kv = el("div", "kv");
      kv.append(el("span", "", b.label));
      const amount = n => b.unit === "usd" ? "$" + n : n + (b.unit && b.unit !== b.label.toLowerCase() ? " " + b.unit : "");
      const info = [];
      if (num(b.remaining)) info.push(T.balLeft(amount(b.remaining)));
      if (num(b.used)) info.push(amount(b.used) + (IS_KO ? " 사용" : " used"));
      if (num(b.limit)) info.push((IS_KO ? "한도 " : "Limit ") + amount(b.limit));
      kv.append(el("span", "", info.join(" · ") || "—"));
      ${readOnly ? "" : "if (b.canPin) addPin(kv,b);\n      "}body.append(kv);
      if (b.resetsAt) body.append(el("div","sub",fmtReset(b.resetsAt,false,null,now)));
    }

    for (const d of details) {
      const kv = el("div", "kv");
      kv.append(el("span", "", d.label));
      kv.append(el("span", "", d.value));
      body.append(kv);
    }

    if (body !== card) card.append(body);
    const foot = el("div","foot");
    ${readOnly ? "" : 'if (a.accountLabel) foot.append(el("span","account",a.accountLabel));'}
    const updatedAt = accountUpdatedAt(a);
    const updatedMs = Date.parse(updatedAt || "");
    if (Number.isFinite(updatedMs)) {
      const relative = ago(now - updatedMs);
      const updated = el("span", "card-updated", IS_KO ? relative + (relative === T.justNow ? " 업데이트됨" : "에 업데이트됨") : "Updated " + relative);
      updated.title = T.updated(fmtUpdatedTooltip(updatedAt,now,T));
      foot.append(updated);
    }
    if (foot.childElementCount) card.append(foot);
    app.append(card);
  });
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(snapMeters);
}`;

const FRAME_BRIDGE = String.raw`window.addEventListener("message", ({data}) => {
  if (data?.type !== "poolside") return;
  if (data.colors) {
    const c = data.colors;
    const colors = {bg:c.surface0,card:c.surface1,border:c.border,pill:c.surface2,track:"color-mix(in srgb, " + c.foreground + " 16%, " + c.surface1 + ")",fg:c.foreground,dim:c.foregroundMuted};
    for (const [k,v] of Object.entries(colors)) document.documentElement.style.setProperty("--"+k,v);
  }
  if (data.displayAs === "used" || data.displayAs === "remaining") displayAs = data.displayAs;
  if (data.estimateBasis === "cumulative" || data.estimateBasis === "recent") estimateBasis = data.estimateBasis;
  if ("pinsReady" in data) pinsReady = data.pinsReady;
  if ("pinSaved" in data) pinPending = false;
  if ("refreshBusy" in data) refreshBusy = !!data.refreshBusy;
  if ("refreshed" in data) refreshing = null;
  if (data.doc) {
    if (dragging) queuedDoc = data.doc;
    else render(keepLocalOrder(data.doc));
  }
  syncButtons();
  const meta = document.getElementById("meta");
  if (data.failed) meta.textContent = T.loadErr;
  if (data.orderError) meta.textContent = IS_KO ? "순서를 저장하지 못함" : "Could not save order";
  if (data.pinError || data.pinSaved === false) meta.textContent = IS_KO ? "핀 설정 오류" : "Pin settings unavailable";
  if (data.refreshed === false) meta.textContent = IS_KO ? "사용량을 갱신하지 못함" : "Could not refresh usage";
});
window.parent.postMessage("ready", "*");`;

const WEB_BRIDGE = String.raw`const POLL_MS = 15000;
let pollTimer = null;
let inFlight = false;

function markRetained(doc, nowMs = Date.now()) {
  return {
    ...doc,
    failed: true,
    accounts: (doc.accounts || []).map(a => {
      const expiredIds = new Set();
      const windows = (a.windows || []).map(w => {
        const resetMs = Date.parse(w.resetsAt || "");
        const passed = Boolean(w.expired) || (Number.isFinite(resetMs) && resetMs <= nowMs);
        if (passed && w.id) expiredIds.add(w.id);
        return passed
          ? { ...w, expired: true, usedPct: null, remainingPct: null }
          : w;
      });
      const rulers = accountRulers(a).map(r => {
        if (!r || typeof r !== "object") return r;
        if (r.weeklyId && expiredIds.has(r.weeklyId)) {
          return {
            weeklyId: r.weeklyId,
            ...(r.fiveHourId ? { fiveHourId: r.fiveHourId } : {}),
            status: r.fiveHourId ? "unavailable" : "unpaired",
          };
        }
        const unslot = x => "slot" in x ? { ...x, slot: null } : x;
        return r.recent ? { ...unslot(r), recent: unslot(r.recent) } : unslot(r);
      });
      const balances = (a.balances || []).map(b =>
        Date.parse(b.resetsAt || "") <= nowMs ? { ...b, remaining: null, used: null, limit: null } : b);
      return {
        ...a,
        ...(a.balances ? { balances } : {}),
        ...(a.running === undefined ? {} : { running: null }),
        retained: true,
        canEstimate: false,
        forecastAt: null,
        windows,
        ...(a.activity ? { activity: { ...a.activity, rulers } } : {}),
      };
    }),
  };
}

async function poll() {
  if (inFlight) return;
  inFlight = true;
  try {
    const res = await fetch("./usage.json", { cache: "no-store" });
    if (!res.ok) throw new Error("http_" + res.status);
    const data = await res.json();
    if (!data || typeof data !== "object" || !Array.isArray(data.accounts)) {
      throw new Error("invalid_payload");
    }
    if (data.displayAs === "used" || data.displayAs === "remaining") {
      displayAs = data.displayAs;
    }
    if (data.estimateBasis === "cumulative" || data.estimateBasis === "recent") {
      estimateBasis = data.estimateBasis;
    }
    render(data);
  } catch {
    if (lastDoc && Array.isArray(lastDoc.accounts) && lastDoc.accounts.length) {
      render(markRetained(lastDoc));
    } else {
      document.getElementById("meta").textContent = T.loadErr;
    }
  } finally {
    inFlight = false;
    schedule();
  }
}

function schedule() {
  if (pollTimer != null) clearTimeout(pollTimer);
  pollTimer = null;
  if (typeof document !== "undefined" && document.hidden) return;
  pollTimer = setTimeout(() => { void poll(); }, POLL_MS);
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (pollTimer != null) { clearTimeout(pollTimer); pollTimer = null; }
    } else {
      void poll();
    }
  });
}
void poll();`;

const DENSITY_TAIL = String.raw`if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("resize", snapMeters);
if (typeof window !== "undefined" && window.matchMedia) {
  function watchDensity() {
    const query = window.matchMedia("(resolution: " + window.devicePixelRatio + "dppx)");
    query.addEventListener("change", () => {
      snapMeters();
      watchDensity();
    }, { once: true });
  }
  watchDensity();
}`;

export function dashboardScript(mode: "frame" | "web"): string {
  const readOnly = mode === "web";
  return [
    SCRIPT_HEAD(readOnly),
    SCRIPT_CORE,
    RUNNING_CHIP,
    readOnly ? WEB_CONTROLS : FRAME_CONTROLS,
    RENDER_BODY(readOnly),
    readOnly ? WEB_BRIDGE : FRAME_BRIDGE,
    DENSITY_TAIL,
  ].join("\n\n");
}
