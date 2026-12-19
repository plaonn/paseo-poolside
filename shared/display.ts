import { defineSettings } from "@getpaseo/plugin";
import { cardKey } from "./report";
import { z } from "zod";

export const displayAsSchema = z.enum(["remaining", "used"]);
export type DisplayAs = z.infer<typeof displayAsSchema>;

export const display = defineSettings({
  id: "poolside-display",
  scope: "host",
  version: 1,
  schema: z.object({
    inline: z.boolean().default(false),
    displayAs: displayAsSchema.default("remaining"),
  }),
});

// Exceptions to the default selection (all windows, no balances).
export const pins = defineSettings({
  id: "poolside-pins",
  scope: "host",
  version: 1,
  schema: z.object({ overrides: z.array(cardKey).max(4096).default([]) }),
});
