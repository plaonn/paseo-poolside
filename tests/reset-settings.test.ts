// The settings screen against stand-ins for the host's hooks and components.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

type Element = { type: unknown; props: Record<string, any> };
const saved: [unknown, string][] = [];
const settings: Record<string, any> = {};
(globalThis as any).poolsideHost = { saved, settings };

const stubs: Record<string, string> = {
  "@getpaseo/plugin/client": `
    export const defineTranslations = (d) => d;
    export const useTranslation = (d) => ({ t: (k) => d.resources.en[k] });
    export const useSettings = (d) => globalThis.poolsideHost.settings[d.id];
  `,
  "@getpaseo/plugin/client/ui": [
    "Icon",
    "SettingsAction",
    "SettingsCard",
    "SettingsRow",
    "SettingsSection",
    "SettingsSwitch",
  ]
    .map((n) => `export const ${n} = "${n}";`)
    .join("\n"),
  "react-native": `export const Pressable = "Pressable", Text = "Text", View = "View";`,
  "./web-settings": `export const WebViewSettings = "WebViewSettings";`,
};
async function loadScreen() {
  // Load real dependencies first: Node 22 sync hooks cannot pass CommonJS on.
  await import("react");
  await import("react/jsx-runtime");
  await import("../shared/display");
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return specifier in stubs
        ? { url: "stub:" + specifier, shortCircuit: true }
        : next(specifier, context);
    },
    load(url, context, next) {
      return url.startsWith("stub:")
        ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true }
        : next(url, context);
    },
  });
  try {
    return await import("../client/display");
  } finally {
    hooks.deregister();
  }
}

function find(node: any, type: string): Element[] {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, type));
  if (!node || typeof node !== "object") return [];
  if (typeof node.type === "function") return find(node.type(node.props), type);
  return [
    ...(node.type === type ? [node as Element] : []),
    ...find(node.props.children, type),
  ];
}
function ready(id: string, values: object) {
  settings[id] = {
    status: "ready",
    revision: id + "-1",
    values,
    saving: false,
    save: async (next: unknown, revision: string) =>
      void saved.push([next, revision]),
    reload: async () => {},
  };
}

test("the reset switch shows the stored choice and saves only itself", async () => {
  const { DisplaySettings } = await loadScreen();
  ready("poolside-display", { inline: false, displayAs: "used" });
  ready("poolside-refresh", { afterReset: true });
  ready("poolside-activity", { enabled: false });
  const toggle = () =>
    find(DisplaySettings(), "SettingsSwitch").find(
      (e) => e.props.label === "Refresh after a limit resets",
    )!;
  assert.equal(toggle().props.value, true);
  assert.match(toggle().props.hint, /only on request/);
  toggle().props.onValueChange(false);
  assert.deepEqual(saved, [[{ afterReset: false }, "poolside-refresh-1"]]);
  ready("poolside-refresh", { afterReset: false });
  assert.equal(toggle().props.value, false);
  settings["poolside-refresh"].saving = true;
  assert.equal(toggle().props.disabled, true);

  // No switch to flip while the value is loading, unreadable or unsaved.
  for (const state of [
    { status: "loading" },
    { status: "invalid", error: "bad", reload: async () => {} },
    { ...settings["poolside-refresh"], saveError: "conflict" },
  ]) {
    settings["poolside-refresh"] = state;
    assert.equal(toggle(), undefined);
    // Only the sidebar and activity switches remain.
    assert.equal(find(DisplaySettings(), "SettingsSwitch").length, 2);
  }
});

test("the activity switch honors an explicitly off setting and saves only itself", async () => {
  const { DisplaySettings } = await loadScreen();
  ready("poolside-display", { inline: false, displayAs: "used" });
  ready("poolside-refresh", { afterReset: true });
  ready("poolside-activity", { enabled: false });
  saved.length = 0;
  const toggle = find(DisplaySettings(), "SettingsSwitch").find(
    (e) => e.props.label === "Running agent counts",
  )!;
  assert.equal(toggle.props.value, false);
  toggle.props.onValueChange(true);
  assert.deepEqual(saved, [[{ enabled: true }, "poolside-activity-1"]]);
});
