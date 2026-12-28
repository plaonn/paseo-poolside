import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// Registry checkouts do not have the development dependency tree. The host
// provides @getpaseo/plugin/*, not the transitive @getpaseo/client package.
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    return entry.isDirectory() ? sources(file) : /\.tsx?$/.test(file) ? [file] : [];
  });
}

test("plugin entry points never import the transitive client SDK directly", () => {
  const direct: string[] = [];
  for (const file of ["index.server.ts", "index.client.tsx", ...sources("server"), ...sources("client"), ...sources("shared")]) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node): void {
      if (ts.isStringLiteralLike(node) && /^@getpaseo\/client(?:\/|$)/.test(node.text)) direct.push(`${file}: ${node.text}`);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(direct, [], "Use the host-provided plugin SDK's context types instead");
});
