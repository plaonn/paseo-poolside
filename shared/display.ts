import { defineSettings } from "@getpaseo/plugin";
import { cardKey } from "./report";
import { z } from "zod";

export const display = defineSettings({
  id: "poolside-display",
  scope: "host",
  version: 1,
  schema: z.object({ inline: z.boolean().default(false) }),
});

// Exceptions to the default selection (all windows, no balances).
export const pins = defineSettings({
  id: "poolside-pins",
  scope: "host",
  version: 1,
  schema: z.object({ overrides: z.array(cardKey).max(4096).default([]) }),
});
