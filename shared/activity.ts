// Aggregate running-agent counts, shared by the plugin panel and the web view.
import { z } from "zod";

const runningDetail = z.object({
  kind: z.enum(["fg", "bg"]),
  count: z.number(),
  model: z.string().optional(),
  thinking: z.string().optional(),
});
export const running = z.object({
  fg: z.number(),
  bg: z.number(),
  details: z.array(runningDetail),
});
export const activitySnapshot = z.object({
  // null: enabled, but no usable listing yet.
  sampledAt: z.number().nullable(),
  // A null entry: a running agent of this provider could not be classified.
  providers: z.record(z.string(), running.nullable()),
});

export type RunningDetail = z.infer<typeof runningDetail>;
export type Running = z.infer<typeof running>;
export type ActivitySnapshot = z.infer<typeof activitySnapshot>;
