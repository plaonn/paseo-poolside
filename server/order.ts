import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { cardKey, orderSchema, type ViewData } from "../shared/report";
import { sourceRank } from "./collect";

const sourceMapSchema = z.record(cardKey, cardKey);
const sourceHash = (source: string) =>
  createHash("sha256").update(JSON.stringify(["source", source])).digest("hex");

function writeAtomic(dir: string, file: string, data: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
}

// Presentation only. Never rewrite the sampler's history to store a preference.
export function openOrder(dir: string) {
  const file = join(dir, "card-order.json");
  const sourcesFile = join(dir, "order-sources-v1.json");
  let keys: string[] = [];
  try {
    keys = orderSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    /* Default dashboard order until a drag is saved. */
  }
  const sourceOfKey = new Map<string, string>();
  let storedSources = "";
  if (keys.length) {
    try {
      const parsed = sourceMapSchema.parse(
        JSON.parse(readFileSync(sourcesFile, "utf8")),
      );
      const savedSet = new Set(keys);
      for (const [k, v] of Object.entries(parsed)) {
        if (savedSet.has(k)) sourceOfKey.set(k, v);
      }
      storedSources = JSON.stringify(
        Object.fromEntries(
          keys.flatMap((k) => {
            const s = sourceOfKey.get(k);
            return s ? [[k, s] as const] : [];
          }),
        ),
      );
    } catch {
      /* Learned automatically as reports arrive. */
    }
  }
  // Last non-degraded orderIds per source (used to resolve transient fallback
  // report IDs unambiguously without guessing across multiple active accounts).
  const lastCleanBySource = new Map<string, string[]>();
  // Last non-degraded sampler order per default source rank group.
  const baselineByRank = new Map<number, string[]>();

  function persistSources() {
    if (!keys.length) return;
    const persisted = Object.fromEntries(
      keys.flatMap((k) => {
        const s = sourceOfKey.get(k);
        return s ? [[k, s] as const] : [];
      }),
    );
    if (!Object.keys(persisted).length) return;
    const data = JSON.stringify(persisted);
    if (data === storedSources) return;
    try {
      writeAtomic(dir, sourcesFile, data);
      storedSources = data;
    } catch {
      /* Best-effort auxiliary metadata; in-memory tracking remains active. */
    }
  }

  function findUnmatched(cards: ViewData["cards"]) {
    const savedSet = new Set(keys);
    const unmatchedBySource = new Map<string, number[]>();
    const unmatchedIndices = new Set<number>();
    cards.forEach((card, index) => {
      if (card.status === "available" || !card.source) return;
      const sh = sourceHash(card.source);
      const known =
        card.orderId !== undefined &&
        (savedSet.has(card.orderId) ||
          Boolean(lastCleanBySource.get(sh)?.includes(card.orderId)));
      if (known) return;
      const list = unmatchedBySource.get(sh);
      if (list) list.push(index);
      else unmatchedBySource.set(sh, [index]);
      unmatchedIndices.add(index);
    });
    return { unmatchedBySource, unmatchedIndices };
  }

  function absentCandidates(sh: string, presentIds: Set<string>) {
    const candidates = new Set<string>();
    for (const k of lastCleanBySource.get(sh) ?? []) {
      if (!presentIds.has(k)) candidates.add(k);
    }
    for (const k of keys) {
      if (sourceOfKey.get(k) === sh && !presentIds.has(k)) candidates.add(k);
    }
    return candidates;
  }

  function resolveAliases(cards: ViewData["cards"]) {
    const { unmatchedBySource, unmatchedIndices } = findUnmatched(cards);
    const aliases = new Map<number, string>();
    if (!unmatchedBySource.size) return { aliases, unmatchedIndices };
    const presentIds = new Set(
      cards.flatMap((c) => (c.orderId ? [c.orderId] : [])),
    );
    for (const [sh, indices] of unmatchedBySource) {
      // Multiple unmatched unavailable cards for one source are ambiguous.
      if (indices.length !== 1) continue;
      const candidates = absentCandidates(sh, presentIds);
      if (candidates.size !== 1) continue;
      aliases.set(indices[0], candidates.values().next().value!);
    }
    return { aliases, unmatchedIndices };
  }

  function stabilizeCards(
    cards: ViewData["cards"],
    aliases: Map<number, string>,
  ): ViewData["cards"] {
    if (!aliases.size) return cards;
    const savedSet = new Set(keys);
    const items = cards.map((card, index) => {
      const target = aliases.get(index);
      const next =
        target && savedSet.has(target) ? { ...card, orderSlot: target } : card;
      return {
        card: next,
        rank: sourceRank(card.source),
        baseKey: target ?? card.orderId,
        aliased: target !== undefined,
      };
    });
    const out = items.map((item) => item.card);
    const groupIndices = new Map<number, number[]>();
    items.forEach((item, index) => {
      const list = groupIndices.get(item.rank);
      if (list) list.push(index);
      else groupIndices.set(item.rank, [index]);
    });
    for (const [rank, indices] of groupIndices) {
      const baseline = baselineByRank.get(rank);
      if (!baseline || !indices.some((i) => items[i].aliased)) continue;
      const pos = new Map(baseline.map((k, i) => [k, i]));
      const knownSlots = indices.filter((i) => {
        const k = items[i].baseKey;
        return k !== undefined && pos.has(k);
      });
      if (knownSlots.length < 2) continue;
      const sorted = [...knownSlots].sort(
        (a, b) => pos.get(items[a].baseKey!)! - pos.get(items[b].baseKey!)!,
      );
      for (let i = 0; i < knownSlots.length; i++) {
        out[knownSlots[i]] = items[sorted[i]].card;
      }
    }
    return out;
  }

  function pruneMemorySources() {
    if (sourceOfKey.size <= 1536) return;
    const keep = new Set(keys);
    for (const list of lastCleanBySource.values()) {
      for (const k of list) keep.add(k);
    }
    for (const k of sourceOfKey.keys()) {
      if (!keep.has(k)) sourceOfKey.delete(k);
    }
  }

  return {
    get: () => keys,
    observe(cards: ViewData["cards"]) {
      for (const card of cards) {
        if (card.orderId && card.source) {
          sourceOfKey.set(card.orderId, sourceHash(card.source));
        }
      }
      const { unmatchedBySource, unmatchedIndices } = findUnmatched(cards);
      const bySource = new Map<string, ViewData["cards"]>();
      const byRank = new Map<number, { card: ViewData["cards"][number]; index: number }[]>();
      cards.forEach((card, index) => {
        if (card.source) {
          const sh = sourceHash(card.source);
          const list = bySource.get(sh);
          if (list) list.push(card);
          else bySource.set(sh, [card]);
        }
        const r = sourceRank(card.source);
        const list = byRank.get(r);
        if (list) list.push({ card, index });
        else byRank.set(r, [{ card, index }]);
      });
      for (const [sh, group] of bySource) {
        if (unmatchedBySource.has(sh)) continue;
        lastCleanBySource.set(
          sh,
          group.flatMap((c) => (c.orderId ? [c.orderId] : [])),
        );
      }
      for (const [r, group] of byRank) {
        if (group.some((item) => unmatchedIndices.has(item.index))) continue;
        baselineByRank.set(
          r,
          group.flatMap((item) => (item.card.orderId ? [item.card.orderId] : [])),
        );
      }
      pruneMemorySources();
      persistSources();
    },
    apply(data: ViewData): ViewData {
      const { aliases } = resolveAliases(data.cards);
      return {
        ...data,
        cards: stabilizeCards(data.cards, aliases),
        order: keys,
      };
    },
    save(next: string[], cards: ViewData["cards"]) {
      const visible = cards.flatMap((c) => (c.orderId ? [c.orderId] : []));
      const ids = new Set(next);
      if (
        !orderSchema.safeParse(next).success ||
        next.length < 2 ||
        visible.length !== next.length ||
        !visible.every((k) => ids.has(k))
      )
        return false;
      const { aliases, unmatchedIndices } = resolveAliases(cards);
      if (unmatchedIndices.size) {
        const presentIds = new Set(visible);
        const hasAbsentUnknownSaved = keys.some(
          (k) => !presentIds.has(k) && !sourceOfKey.has(k),
        );
        for (const index of unmatchedIndices) {
          if (aliases.has(index)) continue;
          const sh = sourceHash(cards[index].source!);
          if (
            hasAbsentUnknownSaved ||
            absentCandidates(sh, presentIds).size > 0
          )
            return false;
        }
      }
      const idAlias = new Map<string, string>();
      for (const [index, target] of aliases) {
        const currentId = cards[index]?.orderId;
        if (currentId) idAlias.set(currentId, target);
      }
      const canonicalNext = next.map((id) => idAlias.get(id) ?? id);
      if (new Set(canonicalNext).size !== canonicalNext.length) return false;
      const canonicalIds = new Set(canonicalNext);
      // Retain the positions of temporarily absent reports.
      let cursor = 0;
      const merged = keys
        .map((id) => (canonicalIds.has(id) ? canonicalNext[cursor++] : id))
        .concat(canonicalNext.slice(cursor));
      const order = merged.length > 1024 ? canonicalNext : merged;
      try {
        writeAtomic(dir, file, JSON.stringify(order));
        keys = order;
        for (const card of cards) {
          if (card.orderId && card.source) {
            const canonical = idAlias.get(card.orderId) ?? card.orderId;
            sourceOfKey.set(canonical, sourceHash(card.source));
          }
        }
        pruneMemorySources();
        persistSources();
        return true;
      } catch {
        return false;
      }
    },
  };
}
