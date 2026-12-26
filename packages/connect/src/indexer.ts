/** Optional corroboration from the Zyronix event index. It can hold a decision back but never allow one. */
import { Networks } from "@stellar/stellar-sdk";
import { ConnectError } from "./reasons.js";

export interface IndexerOptions { url: URL; maxLagLedgers: number; timeoutMs?: number; maxBytes?: number }
export interface IndexedCredential { indexed_through: number; revoked: boolean; issued: boolean }
const EVENTS = 100;

async function getJson(options: IndexerOptions, path: string): Promise<Record<string, unknown>> {
  const limit = options.maxBytes ?? 256 * 1024;
  let text = "";
  try {
    const response = await fetch(new URL(path, options.url), { redirect: "error", credentials: "omit",
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(options.timeoutMs ?? 5_000) });
    if (!response.ok || !response.body) throw Error("status");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > limit) throw Error("size");
      text += decoder.decode(chunk, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("shape");
    return value as Record<string, unknown>;
  } catch (cause) {
    throw new ConnectError("indexer_unavailable", { cause });
  }
}

/** Reads passport events from a `passport-v1` index of the pinned registry. */
export async function indexedPassport(options: IndexerOptions, registry: string, passport: string, ledger: number): Promise<IndexedCredential> {
  if (!/^[0-9a-f]{64}$/.test(passport)) throw new ConnectError("internal_error");
  const page = await getJson(options, `/v1/events?key=${passport}&limit=${EVENTS}`);
  const status = page.status as Record<string, unknown> | undefined;
  if (!status || status.contract !== registry || status.network !== Networks.TESTNET || status.events !== "passport-v1" ||
      !Array.isArray(page.events) || page.events.length > EVENTS || page.next_cursor !== null) throw new ConnectError("indexer_unavailable");
  const through = status.indexed_through;
  // The index's own idea of the latest ledger may be old, so lag is measured against the live read.
  if (status.gap !== null || !Number.isInteger(through) || ledger - (through as number) > options.maxLagLedgers) {
    throw new ConnectError("indexer_stale");
  }
  const kinds = page.events.map((event: { kind?: unknown; key?: unknown }) => {
    if (event?.key !== passport || (event.kind !== "passport_issued" && event.kind !== "passport_revoked")) throw new ConnectError("indexer_unavailable");
    return event.kind;
  });
  return { indexed_through: through as number, issued: kinds.includes("passport_issued"), revoked: kinds.includes("passport_revoked") };
}
