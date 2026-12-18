import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHistory } from "../server/storage";
import { collect } from "../server/collect";
test("only new paired observations replace the private file; corruption is preserved", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = openHistory(dir);
  assert.ok(first.save());
  assert.deepEqual(readdirSync(dir), []);
  const now = Date.UTC(2033, 1, 1);
  const raw = [
    {
      id: "synthetic",
      sourceId: "sim",
      successfulAt: new Date(now).toISOString(),
      report: {
        status: "available",
        windows: [18000, 604800].map((seconds) => ({
          id: String(seconds),
          durationSeconds: seconds,
          usedPct: 1,
          resetsAt: new Date(now + seconds * 1000).toISOString(),
        })),
      },
    },
  ];
  collect(raw, first.history, now);
  assert.ok(first.save());
  const file = join(dir, "history-v1.json");
  const stat = statSync(file);
  if (process.platform !== "win32") assert.equal(stat.mode & 0o777, 0o600);
  const second = openHistory(dir);
  assert.deepEqual(second.history, first.history);
  collect(raw, second.history, now + 60000);
  assert.ok(second.save());
  assert.equal(statSync(file).ino, stat.ino);
  writeFileSync(file, '{"invalid":{}}');
  const damaged = openHistory(dir);
  collect(raw, damaged.history, now);
  assert.equal(damaged.save(), false);
  assert.equal(readFileSync(file, "utf8"), '{"invalid":{}}');
});
