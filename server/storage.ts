import { z } from "zod";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Store } from "./collect";

const point = z.object({
  time: z.number(),
  fr: z.number(),
  wr: z.number(),
  f: z.number().min(0).max(100),
  w: z.number().min(0).max(100),
});
const segment = z.object({
  a: point,
  b: point,
  peak: z.number(),
  drop: z.number().nonnegative(),
  bad: z.boolean().optional(),
  closed: z.boolean().optional(),
});
const schema = z.record(
  z.string().regex(/^[a-f0-9]{64}$/),
  z.object({
    last: z.number(),
    count: z.number().int().nonnegative(),
    segments: z.array(segment).max(80),
  }),
);
// Keep a damaged file for inspection. A failed write does not stop memory-only collection.
export function openHistory(dir: string) {
  const file = join(dir, "history-v1.json");
  let history: Store = {};
  let stored = "{}";
  let protectedFile = false;
  try {
    history = schema.parse(JSON.parse(readFileSync(file, "utf8")));
    stored = JSON.stringify(history);
  } catch (error) {
    protectedFile = (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  return {
    history,
    save() {
      if (protectedFile) return false;
      const data = JSON.stringify(history);
      if (data === stored) return true;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const tmp = file + "." + randomUUID();
        writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
        renameSync(tmp, file);
        stored = data;
        return true;
      } catch {
        return false;
      }
    },
  };
}
