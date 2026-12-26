// Synthetic host cache: verify the sidebar subscribes without gating its render.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { autoRefresh } from "../shared/display";

type State = { status: string; values?: any; revision?: string; saving?: boolean; save?: (...args: any[]) => void; reload?: () => void; error?: string };
const cache = new Map<string, State>();
const reads: string[] = [];
const saves: unknown[] = [];
let host = "a";
(globalThis as any).prefetchHost = {
  useSettings(def: { id: string }) {
    const key = `${host}/${def.id}`;
    if (!cache.has(key)) {
      reads.push(key);
      cache.set(key, { status: "loading", reload() {} });
    }
    return cache.get(key);
  },
};
const stubs: Record<string, string> = {
  react: `export const useEffect = () => {}, useLayoutEffect = () => {}, useRef = (v) => ({current:v}), useState = (v) => [v, () => {}];`,
  "react-native": `export const Pressable = "Pressable", Text = "Text", View = "View";`,
  "@getpaseo/plugin/client": `
    export const useSettings = (d) => globalThis.prefetchHost.useSettings(d);
    export const useRpc = () => () => { throw Error("unexpected RPC"); };
    export const defineTranslations = (d) => d;
    export const useTranslation = (d) => ({ t: (k) => d.resources.en[k] });`,
  "./web-settings": `export const WebViewSettings = "WebViewSettings";`,
  "@getpaseo/plugin/client/ui": ["Icon", "ProviderIcon", "SettingsAction", "SettingsCard", "SettingsRow", "SettingsSection", "SettingsSwitch"].map((n) => `export const ${n} = "${n}";`).join("\n"),
};
function find(node: any, type: string): any[] {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, type));
  if (!node || typeof node !== "object") return [];
  if (typeof node.type === "function") return find(node.type(node.props), type);
  return [...(node.type === type ? [node] : []), ...find(node.props?.children, type)];
}
function ready(key: string, values: object, revision: string) {
  cache.set(key, { status: "ready", values, revision, saving: false, save: (...args) => { saves.push(args); }, reload() {} });
}

test("sidebar warms host-scoped refresh settings without blocking or writing", async () => {
  await import("react/jsx-runtime");
  const hooks = registerHooks({
    resolve(specifier, context, next) { return specifier in stubs ? { url: "stub:" + specifier, shortCircuit: true } : next(specifier, context); },
    load(url, context, next) { return url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, context); },
  });
  try {
    const { SummaryBar } = await import("../client/summary-bar");
    const { DisplaySettings } = await import("../client/display");
    const renderBar = () => SummaryBar({ host: { id: host } as any, theme: { colors: {} } as any, selected: false, onPress() {} });
    const toggle = () => find(DisplaySettings(), "SettingsSwitch").find((e) => e.props.label === "Refresh after a limit resets");
    ready("a/poolside-display", { inline: false, displayAs: "remaining" }, "d1");
    assert.equal(renderBar().type, "Pressable");
    assert.equal(renderBar().type, "Pressable"); // two sidebar entries
    assert.equal(reads.filter((k) => k === "a/poolside-refresh").length, 1);
    assert.equal(toggle(), undefined); // cold loading
    ready("a/poolside-refresh", { afterReset: false }, "r1");
    assert.equal(toggle().props.value, false);
    toggle().props.onValueChange(true);
    assert.deepEqual(saves, [[{ afterReset: true }, "r1"]]);
    host = "b";
    ready("b/poolside-display", { inline: false, displayAs: "remaining" }, "d2");
    assert.equal(renderBar().type, "Pressable");
    assert.equal(toggle(), undefined);
    cache.set("b/poolside-refresh", { status: "error", error: "offline", reload() {} });
    assert.equal(renderBar().type, "Pressable");
    assert.equal(toggle(), undefined);
    ready("b/poolside-refresh", autoRefresh.schema.parse({}), "r2");
    assert.equal(toggle().props.value, true);
    host = "a";
    assert.equal(toggle().props.value, false);
    assert.equal(reads.filter((k) => k === "b/poolside-refresh").length, 1);
    assert.equal(saves.length, 1);
  } finally { hooks.deregister(); }
});
