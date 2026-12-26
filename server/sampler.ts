import { collect, reportKey, type Store } from "./collect";
import { type ViewData } from "../shared/report";
import { z } from "zod";

const identity = z.object({
  sourceId: z.string().min(1),
  id: z.string().min(1),
});
export function sampler(
  history: Store,
  save: () => boolean,
  run: (args: string[]) => Promise<unknown>,
  signal: AbortSignal,
  sampled: () => void = () => {},
) {
  let view: ViewData = {
    checked: null,
    failed: false,
    storageError: false,
    cards: [],
  };
  let ids = new Map<string, string>();
  let polling: Promise<boolean> | undefined;
  let manual: Promise<boolean> | undefined;
  let automatic: { target: string; result: Promise<boolean> } | undefined;
  async function sample(target?: string) {
    try {
      const single = target !== undefined && target !== "all";
      const id = single ? ids.get(target) : undefined;
      if (single && (!id || id.startsWith("-") || id.includes("\0")))
        return false;
      const raw = await run(
        id
          ? ["inspect", id, "--refresh", "--json"]
          : ["ls", ...(target ? ["--refresh"] : []), "--json"],
      );
      if (signal.aborted) return false;
      const now = Date.now();
      if (single) {
        const item = identity.parse(raw);
        if (reportKey(item.sourceId, item.id) !== target) return false;
        const [card] = collect([raw], history, now).cards;
        if (card?.orderId !== target) return false;
        view = {
          ...view,
          cards: view.cards.map((c) => (c.orderId === target ? card : c)),
        };
      } else {
        const known = new Map<string, string>();
        const next = collect(raw, history, now, known);
        ids = known;
        view = next;
      }
      view.storageError = !save();
      return true;
    } catch {
      if (!target || target === "all") view = { ...view, failed: true };
      else
        view = {
          ...view,
          cards: view.cards.map((card) =>
            card.orderId === target && card.status === "available"
              ? { ...card, status: "unavailable", cached: true }
              : card,
          ),
        };
      return false;
    }
  }
  async function measure(target?: string) {
    const ok = await sample(target);
    sampled();
    return ok;
  }
  async function forced(target: string) {
    const running = automatic;
    if (polling) await polling;
    if (running) {
      const ok = await running.result;
      // The same card was just read for its reset: that answers this request.
      if (running.target === target) return ok;
    }
    return !signal.aborted && (await measure(target));
  }
  return {
    read(detail = false): ViewData {
      return detail
        ? view
        : {
            ...view,
            cards: view.cards.map(({ accountLabel, details, ...card }) => card),
          };
    },
    poll() {
      if (!manual && !polling && !signal.aborted) {
        // Queue behind a reset read rather than losing this tick.
        polling = (
          automatic
            ? automatic.result.then(() => !signal.aborted && measure())
            : measure()
        ).finally(() => {
          polling = undefined;
        });
      }
      return polling;
    },
    async refresh(target: string) {
      if (manual || signal.aborted) return false;
      manual = forced(target).finally(() => {
        manual = undefined;
      });
      return manual;
    },
    busy(): Promise<boolean> | undefined {
      return manual ?? polling ?? automatic?.result;
    },
    // Reads one card after its reset. `claim` runs only once the sampler is idle
    // and the read starts in the same turn, so no other read can slip between.
    reset(claim: () => string | undefined) {
      if (manual || polling || automatic || signal.aborted) return;
      const target = claim();
      if (!target) return;
      const result = measure(target).finally(() => {
        automatic = undefined;
      });
      automatic = { target, result };
      return result;
    },
  };
}
