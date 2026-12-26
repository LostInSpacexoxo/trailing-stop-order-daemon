import { randomUUID, createHash } from "node:crypto";
import { open, readFile, rename, unlink, lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { tryLock } from "fs-native-extensions";
import { z } from "zod";
import {
  check,
  configure,
  GuardError,
  type Config,
  type ExitOrder,
  type Tick,
} from "./math.js";

export interface HistoryEntry {
  at: string;
  status:
    "submitting" | "simulated" | "submitted" | "closed" | "cancel-requested";
  order: ExitOrder;
  asset?: number;
  id?: string;
}
export interface State {
  version: 1;
  config: Config;
  live: boolean;
  updatedAt: string;
  tick: Tick;
  history: HistoryEntry[];
}

function checksum(state: State) {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}
const numeric = z.string().regex(/^\d+(\.\d+)?$/);
const schema = z.strictObject({
  version: z.literal(1),
  config: z.record(z.string(), z.unknown()),
  live: z.boolean(),
  updatedAt: z.iso.datetime(),
  tick: z.strictObject({
    price: numeric,
    watermark: numeric.nullable(),
    stop: numeric.nullable(),
    trigger: z.enum(["stop-loss", "take-profit"]).nullable(),
  }),
  history: z
    .array(
      z.strictObject({
        at: z.iso.datetime(),
        status: z.enum([
          "submitting",
          "simulated",
          "submitted",
          "closed",
          "cancel-requested",
        ]),
        id: z
          .string()
          .regex(/^[\w-]{1,128}$/)
          .optional(),
        asset: z.number().int().nonnegative().optional(),
        order: z.strictObject({
          side: z.enum(["buy", "sell"]),
          type: z.enum(["limit", "market"]),
          quantity: numeric,
          price: numeric.optional(),
          notional: numeric,
        }),
      }),
    )
    .max(1),
});
export async function readState(path: string): Promise<State | undefined> {
  let text: string;
  try {
    const stat = await lstat(path);
    check(
      stat.isFile() && stat.nlink === 1,
      "Use a regular state file without symbolic or hard links",
    );
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  try {
    const { checksum: stored, ...state } = JSON.parse(text);
    if (checksum(state) !== stored) throw Error();
    const parsed = schema.parse(state);
    const entry = parsed.history[0];
    if (
      !!entry !== !!parsed.tick.trigger ||
      (entry &&
        (parsed.live === (entry.status === "simulated") ||
          !!entry.id !== !["submitting", "simulated"].includes(entry.status)))
    )
      throw Error();
    return { ...parsed, config: configure(parsed.config as Config) };
  } catch {
    throw new GuardError(
      "Invalid or damaged state. Reconcile before resuming.",
    );
  }
}
export async function status(path: string): Promise<State> {
  const state = await readState(path);
  check(state, "No state found");
  return state;
}

// The separate inode stays locked across snapshot renames. Process death releases it.
export async function exclusive<T>(
  path: string,
  fn: () => Promise<T>,
): Promise<T> {
  check(
    typeof path === "string" && path.length > 0,
    "A state path is required",
  );
  const lock = await open(path + ".lock", "a+", 0o600);
  try {
    check(tryLock(lock.fd), "State is locked by another writer");
    return await fn();
  } finally {
    await lock.close();
  }
}

export async function save(path: string, state: State) {
  const tmp = path + "." + randomUUID() + ".tmp";
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(
        JSON.stringify({ ...state, checksum: checksum(state) }) + "\n",
      );
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, path);
    if (process.platform !== "win32") {
      const dir = await open(dirname(path), "r");
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    }
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}
