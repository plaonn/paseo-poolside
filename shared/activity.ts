// Aggregate running-agent counts published by the loopback web view.
export const ACTIVITY_FRESH_MS = 180000;

export type RunningDetail = {
  kind: "fg" | "bg";
  count: number;
  model?: string;
  thinking?: string;
};
export type Running = { fg: number; bg: number; details: RunningDetail[] };
export type ActivitySnapshot = {
  sampledAt: number;
  // null: a running agent of this provider could not be classified.
  providers: Map<string, Running | null>;
};
