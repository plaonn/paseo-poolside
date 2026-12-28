// The gear menu against stand-ins for the host's hooks and components.
import test from "node:test";
import assert from "node:assert/strict";
import { registerStubs } from "./helpers/register-stubs";

const saved: [unknown, string][] = [];
const settings: Record<string, any> = {};
(globalThis as any).poolsideMenu = { saved, settings };

test("the gear menu offers the forecast basis and keeps the other options", async () => {
  await import("react/jsx-runtime");
  await import("../shared/display");
  registerStubs({
    react: `export const useState = (value) => [value, () => {}];`,
    "@getpaseo/plugin/client": `
      export const defineTranslations = (d) => d;
      export const useTranslation = (d) => ({ t: (k) => d.resources.en[k] });
      export const useSettings = (d) => globalThis.poolsideMenu.settings[d.id];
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
  });
  const { OptionsPopover } = await import("../client/display");
  settings["poolside-display"] = {
    status: "ready",
    revision: "r1",
    values: { inline: true, displayAs: "used", estimateBasis: "cumulative" },
    saving: false,
    save: async (next: unknown, revision: string) =>
      void saved.push([next, revision]),
  };

  const radios = (node: any): any[] => {
    if (Array.isArray(node)) return node.flatMap(radios);
    if (!node || typeof node !== "object") return [];
    if (typeof node.type === "function") return radios(node.type(node.props));
    return [
      ...(node.props.accessibilityRole === "radio" ? [node] : []),
      ...radios(node.props.children),
    ];
  };
  const text = (node: any) => node.props.children.props.children;
  const options = radios(
    OptionsPopover({ theme: { colors: {} } as any, close() {}, openSettings() {} }),
  );
  assert.deepEqual(options.map(text), [
    "Remaining",
    "Used",
    "Cumulative",
    "Recent",
  ]);
  assert.equal(options[2].props.accessibilityState.selected, true);
  options[2].props.onPress(); // already chosen: nothing to save
  options[3].props.onPress();
  assert.deepEqual(saved, [
    [{ inline: true, displayAs: "used", estimateBasis: "recent" }, "r1"],
  ]);
});
