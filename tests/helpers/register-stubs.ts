import * as moduleApi from "node:module";

// register() is available on the minimum supported Node 22.13; synchronous
// registerHooks() was added later. Node's test runner isolates each test file.
const loader = `
let stubs;
export function initialize(data) { stubs = data; }
export async function resolve(specifier, context, next) {
  return Object.hasOwn(stubs, specifier)
    ? { url: "stub:" + specifier, shortCircuit: true }
    : next(specifier, context);
}
export async function load(url, context, next) {
  return url.startsWith("stub:")
    ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true }
    : next(url, context);
}
`;

export function registerStubs(stubs: Record<string, string>) {
  // Keep the Node 22 path on the async loader, including newer 22.x in local
  // tests, so the minimum-version compatibility path is exercised routinely.
  if (Number(process.versions.node.split(".")[0]) >= 24 && typeof moduleApi.registerHooks === "function") {
    return moduleApi.registerHooks({
      resolve(specifier, context, next) {
        return Object.hasOwn(stubs, specifier)
          ? { url: "stub:" + specifier, shortCircuit: true }
          : next(specifier, context);
      },
      load(url, context, next) {
        return url.startsWith("stub:")
          ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true }
          : next(url, context);
      },
    });
  }
  moduleApi.register("data:text/javascript," + encodeURIComponent(loader), {
    parentURL: import.meta.url,
    data: stubs,
  });
}
