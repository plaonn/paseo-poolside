// Opt-in framing of the read-only page: headers, runtime switching, settings UI.
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import {
  ASSET_CSP,
  EMBED_HTML_CSP,
  HTML_CSP,
  createWebController,
} from "../server/web";
import { webSettings } from "../shared/web";
import { registerStubs } from "./helpers/register-stubs";

function get(port: number, path: string, method = "GET", headers = {}) {
  return new Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
  }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method, headers },
      (res) => {
        res.resume();
        res.on("end", () =>
          resolve({ status: res.statusCode!, headers: res.headers }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}
const doc = () => ({
  version: 1 as const,
  updatedAt: null,
  failed: false,
  displayAs: "remaining" as const,
  accounts: [],
});
const stable = (headers: object) => {
  const { date, connection, "keep-alive": alive, ...rest } = headers as any;
  return rest;
};

test("the embed policy drops only frame-ancestors", () => {
  assert.equal(
    EMBED_HTML_CSP,
    HTML_CSP.split("; ")
      .filter((d) => d !== "frame-ancestors 'none'")
      .join("; "),
  );
  assert.notEqual(EMBED_HTML_CSP, HTML_CSP);
  assert.match(ASSET_CSP, /frame-ancestors 'none'/);
  assert.equal(webSettings.schema.parse({ enabled: true }).allowEmbed, false);
  assert.equal(
    webSettings.schema.safeParse({ allowEmbed: "true" }).success,
    false,
  );
});

test("framing is refused by default and opt-in applies to the page only", async (t) => {
  const controller = createWebController(doc, { allowEphemeralPort: true });
  t.after(() => controller.close());
  const off = { enabled: true, port: 0 };
  const { port } = await controller.apply(off);
  assert.ok(port);

  const cases: [string, string, Record<string, string>?][] = [
    ["/", "GET"],
    ["/", "HEAD"],
    ["/?v=1", "GET"],
    ["/style.css", "GET"],
    ["/app.js", "GET"],
    ["/usage.json", "GET"],
    ["/usage.json", "HEAD"],
    ["/favicon.ico", "GET"],
    ["/missing", "GET"],
    ["/..", "GET"],
    ["/", "POST"],
    ["/", "OPTIONS"],
    ["/", "GET", { host: "evil.example" }],
    ["/", "GET", { origin: "chrome-extension://abc" }],
  ];
  const all = () =>
    Promise.all(
      cases.map(async ([path, method, headers]) => {
        const res = await get(port, path, method, headers);
        return { status: res.status, headers: stable(res.headers) };
      }),
    );
  const before = await all();
  for (const res of before)
    assert.equal(res.headers["x-frame-options"] ?? "DENY", "DENY");
  assert.equal(before[0].headers["x-frame-options"], "DENY");
  assert.equal(before[0].headers["content-security-policy"], HTML_CSP);

  // Same server, same port: no rebind.
  assert.equal(
    (await controller.apply({ ...off, allowEmbed: true })).port,
    port,
  );
  const after = await all();
  after.forEach((res, i) => {
    const [path, method, headers] = cases[i];
    const page =
      path.split("?")[0] === "/" &&
      (method === "GET" || method === "HEAD") &&
      !headers;
    if (!page) return assert.deepEqual(res, before[i], method + " " + path);
    const expected = { ...before[i].headers };
    delete expected["x-frame-options"];
    expected["content-security-policy"] = EMBED_HTML_CSP;
    assert.deepEqual(res, { status: 200, headers: expected });
    assert.equal(res.headers["cross-origin-resource-policy"], "same-origin");
    assert.equal(res.headers["access-control-allow-origin"], undefined);
  });

  // Off again, a missing value and an invalid configuration all refuse.
  for (const config of [{ ...off, allowEmbed: false }, off]) {
    await controller.apply({ ...off, allowEmbed: true });
    await controller.apply(config);
    assert.deepEqual(await all(), before);
  }
  await controller.apply({ ...off, allowEmbed: true });
  assert.equal((await controller.apply(null)).listening, false);
  const again = await controller.apply(off);
  assert.equal(
    (await get(again.port!, "/")).headers["x-frame-options"],
    "DENY",
  );
});

test("opting in does not start a disabled server", async () => {
  const controller = createWebController(doc, { allowEphemeralPort: true });
  const status = await controller.apply({
    enabled: false,
    port: 0,
    allowEmbed: true,
  });
  assert.deepEqual(status, {
    enabled: false,
    listening: false,
    port: null,
    error: null,
  });
  await controller.close();
});

test("the settings switch shows off by default and keeps the other values", async () => {
  const saved: unknown[] = [];
  const host: any = { saved };
  (globalThis as any).poolsideEmbed = host;
  await import("react/jsx-runtime");
  await import("../shared/web");
  registerStubs({
    react: `
      export const useState = (value) => [value, () => {}];
      export const useRef = (current) => ({ current });
      export const useEffect = () => {};
    `,
    "@getpaseo/plugin/client": `
      export const defineTranslations = (d) => d;
      export const useTranslation = (d) => ({ t: (k) => d.resources.en[k] });
      export const useSettings = () => globalThis.poolsideEmbed.settings;
      export const useRpc = () => async () => ({});
    `,
    "@getpaseo/plugin/client/ui": [
      "SettingsAction",
      "SettingsCard",
      "SettingsInput",
      "SettingsRow",
      "SettingsSection",
      "SettingsSwitch",
    ]
      .map((n) => `export const ${n} = "${n}";`)
      .join("\n"),
  });
  const { WebViewSettings } = await import("../client/web-settings");
  host.settings = {
    status: "ready",
    revision: "r1",
    values: webSettings.schema.parse({}),
    saving: false,
    save: async (next: unknown, revision: string) =>
      void saved.push([next, revision]),
  };
  const switches = (node: any): any[] => {
    if (Array.isArray(node)) return node.flatMap(switches);
    if (!node || typeof node !== "object") return [];
    if (typeof node.type === "function") return switches(node.type(node.props));
    return [
      ...(node.type === "SettingsSwitch" ? [node] : []),
      ...switches(node.props.children),
    ];
  };
  const embed = switches(WebViewSettings()).find(
    (s) => s.props.label === "Allow embedding in other pages",
  );
  assert.equal(embed.props.value, false);
  assert.match(embed.props.hint, /Off by default/);
  embed.props.onValueChange(true);
  assert.deepEqual(saved, [
    [{ enabled: false, port: 4787, allowEmbed: true }, "r1"],
  ]);
});
