import { defineSettings } from "@getpaseo/plugin";
import { cardKey } from "./report";
import { z } from "zod";

export const displayAsSchema = z.enum(["remaining", "used"]);
export type DisplayAs = z.infer<typeof displayAsSchema>;

// Which 5h-to-weekly estimate the bars use. Never switched automatically.
export const estimateBasisSchema = z.enum(["cumulative", "recent"]);
export type EstimateBasis = z.infer<typeof estimateBasisSchema>;

export const display = defineSettings({
  id: "poolside-display",
  scope: "host",
  version: 1,
  schema: z.object({
    inline: z.boolean().default(false),
    displayAs: displayAsSchema.default("remaining"),
    estimateBasis: estimateBasisSchema.default("cumulative"),
  }),
});

// Separate from display options, so saving those can never drop this choice.
export const autoRefresh = defineSettings({
  id: "poolside-refresh",
  scope: "host",
  version: 1,
  schema: z.object({ afterReset: z.boolean().default(true) }),
});

// Running FG/BG counts in the panel and the web view. Off: no SDK listings or
// lifecycle hooks at all.
export const activity = defineSettings({
  id: "poolside-activity",
  scope: "host",
  version: 1,
  schema: z.object({ enabled: z.boolean().default(true) }),
});

// Exceptions to the default selection (all windows, no balances).
export const pins = defineSettings({
  id: "poolside-pins",
  scope: "host",
  version: 1,
  schema: z.object({ overrides: z.array(cardKey).max(4096).default([]) }),
});
