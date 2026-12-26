import { setTimeout as delay } from "node:timers/promises";
import {
  advance,
  check,
  configure,
  GuardError,
  preview,
  type Strategy,
  type Tick,
} from "./math.js";
import { market } from "./market.js";
import { broker } from "./orders.js";
import {
  exclusive,
  readState,
  save,
  status,
  type State,
  type HistoryEntry,
} from "./state.js";

export async function plan(input: Strategy) {
  const config = configure(input);
  const { price, rules } = await market(config);
  const tick = advance(config, price);
  return {
    config,
    rules,
    tick,
    initialStop: tick.stop ?? advance(config, config.activationPrice!).stop,
    order: preview(config, price, rules),
  };
}
export type Event =
  | { event: "tick"; tick: Tick; at: string; live: boolean }
  | { event: "exit"; entry: HistoryEntry }
  | { event: "already-triggered"; entry: HistoryEntry };
export interface WatchOptions {
  state: string;
  live?: boolean;
  maxTicks?: number;
  intervalMs?: number;
  durationSec?: number;
  signal?: AbortSignal;
  onEvent?: (event: Event) => void;
}

export async function watch(
  input: Strategy,
  options: WatchOptions,
): Promise<State | undefined> {
  const config = configure(input);
  const {
    state: path,
    live = false,
    maxTicks,
    intervalMs = 2000,
    durationSec,
    signal,
    onEvent,
  } = options;
  check(typeof live === "boolean", "Invalid live flag");
  check(
    maxTicks === undefined || (Number.isSafeInteger(maxTicks) && maxTicks > 0),
    "Invalid max ticks",
  );
  check(
    Number.isSafeInteger(intervalMs) &&
      intervalMs > 0 &&
      intervalMs <= 2147483647,
    "Invalid interval",
  );
  check(
    durationSec === undefined ||
      (Number.isFinite(durationSec) && durationSec > 0),
    "Invalid duration",
  );
  return exclusive(path, async () => {
    let state = await readState(path);
    if (state) {
      check(
        state.live === live &&
          JSON.stringify(state.config) === JSON.stringify(config),
        "State belongs to a different strategy or execution mode",
      );
      const entry = state.history[0];
      if (entry) {
        check(
          entry.status !== "submitting",
          "Unconfirmed submission. Reconcile with exchange before taking action.",
        );
        onEvent?.({ event: "already-triggered", entry });
        return state;
      }
    }
    const client = live ? broker(config) : undefined;
    const deadline =
      durationSec === undefined
        ? Infinity
        : performance.now() + durationSec * 1000;
    for (
      let count = 0;
      !signal?.aborted && performance.now() < deadline;
      count++
    ) {
      const { price, rules } = await market(config);
      if (signal?.aborted || performance.now() >= deadline) break;
      const tick = advance(config, price, state?.tick);
      const at = new Date().toISOString();
      const history: HistoryEntry[] = state?.history ?? [];
      if (tick.trigger) {
        check(history.length < config.maxOrders, "Order cap reached");
        history.push({
          at,
          status: live ? "submitting" : "simulated",
          order: preview(config, price, rules),
          asset: rules.asset,
        });
      }
      state = { version: 1, config, live, tick, updatedAt: at, history };
      await save(path, state);
      const entry = history[0];
      if (entry && client) {
        // Treat every ambiguous response as terminal. Never replay a submission.
        try {
          const result = await client.submit(entry.order, entry.asset);
          entry.id = result.id;
          entry.status = result.closed ? "closed" : "submitted";
        } catch {
          throw new GuardError(
            "Exit unconfirmed. Reconcile with exchange. Automatic retry blocked.",
          );
        }
        state.updatedAt = new Date().toISOString();
        await save(path, state);
      }
      onEvent?.({ event: "tick", at, live, tick: structuredClone(tick) });
      if (entry) {
        onEvent?.({ event: "exit", entry });
        return state;
      }
      if (count + 1 === maxTicks || signal?.aborted) break;
      try {
        await delay(
          Math.min(intervalMs, deadline - performance.now()),
          undefined,
          { signal },
        );
      } catch (e) {
        if (!signal?.aborted) throw e;
      }
    }
    return state;
  });
}

export async function cancel(path: string, live = false) {
  check(typeof live === "boolean", "Invalid live flag");
  return exclusive(path, async () => {
    const state = await status(path);
    const entry = state.history[0];
    if (!state.live || entry?.status !== "submitted" || !entry.id)
      return { result: "no-candidate" } as const;
    const id = entry.id;
    if (!live) return { result: "would-check-and-cancel", id } as const;
    const client = broker(state.config);
    try {
      entry.status = await client.cancelOpen(id, entry.asset);
    } catch {
      throw new GuardError(
        "Cancellation unconfirmed. Check the venue and state.",
      );
    }
    state.updatedAt = new Date().toISOString();
    await save(path, state);
    return { result: entry.status, id };
  });
}
