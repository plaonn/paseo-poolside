// Allowlists for the provider-supplied text and markup that the loopback web view
// may publish. Anything that does not match is dropped or replaced by a generic
// name, never passed through.

// Sources whose catalog names are known. Other sources publish meters only.
export const KNOWN_SOURCES = new Map<string, string>([
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
]);

// Window labels are " · " joined segments built by Paseo's usage sources.
const LABEL_SEGMENTS = [
  /^(?:Session|Weekly|Weekly Limit|5h|Five Hour Limit|Monthly spend)$/,
  /^\d{1,3}-(?:day|hour|minute)$/,
  /^(?:Code review|Primary limit|Secondary limit|Individual spend limit|Disabled)$/,
  /^(?:Gemini|Claude and GPT)$/,
  /^(?:Opus|Sonnet|Haiku|Fable|Mythos|Omelette)(?: \d{1,2}(?:\.\d{1,2})?)?$/,
  /^GPT-\d{1,2}(?:\.\d{1,2})?(?:-Codex)?(?:-(?:Spark|Mini|Max|Nano))?$/,
];

export function publicWindowLabel(raw: string): string | undefined {
  const parts = raw.split(" · ");
  return parts.length <= 4 &&
    parts.every((part) => LABEL_SEGMENTS.some((ok) => ok.test(part)))
    ? raw
    : undefined;
}

const PLAN =
  /^(?:Free|Go|Plus|Pro|Pro ?Lite|Max|Team|Business|Enterprise|Edu|Starter|Ultra)(?: \d{1,3}x)?$/i;

export function publicPlan(raw: string | undefined): string | undefined {
  return raw !== undefined && PLAN.test(raw) ? raw : undefined;
}

export const PUBLIC_BALANCES = new Set([
  "Credits",
  "Extra usage",
  "Spend credits",
  "Spend limit",
]);

const DETAILS = new Map<string, Set<string>>([
  ["Extra usage", new Set(["Enabled", "Disabled"])],
]);

export function publicDetail(label: string, value: string) {
  return DETAILS.get(label)?.has(value) ? { label, value } : undefined;
}

// Provider icons are plain shapes. Accept only shape elements and drawing
// attributes: no text nodes, scripts, links, styles or external references.
const SVG_NS = "http://www.w3.org/2000/svg";
const SVG_TAG =
  /<(\/?)(svg|g|path|circle|rect|ellipse|line|polyline|polygon)((?:\s+[A-Za-z][A-Za-z0-9-]*="[^"<>&]*")*)\s*(\/?)>/y;
const SVG_ATTRS = new Set(
  (
    "viewBox width height fill fill-rule clip-rule fill-opacity opacity stroke " +
    "stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity " +
    "d transform cx cy r rx ry x y x1 y1 x2 y2 points"
  ).split(" "),
);

export function publicIcon(raw: string | undefined): string | undefined {
  if (!raw || raw.length > 8192 || !raw.startsWith("<svg")) return;
  let at = 0;
  let depth = 0;
  while (at < raw.length) {
    const space = /\s*/y;
    space.lastIndex = at;
    space.exec(raw);
    at = space.lastIndex;
    if (at === raw.length) break;
    SVG_TAG.lastIndex = at;
    const tag = SVG_TAG.exec(raw);
    if (!tag) return;
    const [, closing, , attrs, selfClosing] = tag;
    if (closing && (attrs || selfClosing)) return;
    for (const [, key, value] of attrs.matchAll(/([A-Za-z0-9-]+)="([^"]*)"/g)) {
      if (key === "xmlns") {
        if (value !== SVG_NS) return;
      } else if (
        !SVG_ATTRS.has(key) ||
        !/^[A-Za-z0-9\s.,+\-()#%]*$/.test(value) ||
        /url/i.test(value)
      ) {
        return;
      }
    }
    if (closing) depth--;
    else if (!selfClosing) depth++;
    if (depth < 0) return;
    at = SVG_TAG.lastIndex;
  }
  return depth === 0 ? raw : undefined;
}

const MODEL =
  /^(?:claude|gpt|gemini|codex|opus|sonnet|haiku|fable|o\d)(?:[A-Za-z0-9 ._()\[\]-]{0,60})$/i;
const THINKING = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

export function publicModel(raw: string): string | undefined {
  return MODEL.test(raw) ? raw : undefined;
}
export function publicThinking(raw: unknown): string | undefined {
  return typeof raw === "string" && THINKING.test(raw) ? raw : undefined;
}
