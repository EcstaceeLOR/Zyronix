/** A bounded, observed and read-only view of one Stellar RPC server. */
import { Networks, rpc } from "@stellar/stellar-sdk";
import { ConnectError } from "./reasons.js";

export interface Limits { requestMs: number; totalMs: number; responseBytes: number; attempts: number; retryMs: number }
export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  requestMs: 10_000, totalMs: 60_000, responseBytes: 1024 * 1024, attempts: 3, retryMs: 400 });

/** The only RPC methods this package can reach. No submission method is present. */
const READS = new Set(["getNetwork", "getLedgerEntries", "simulateTransaction", "getTransaction"]);
const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** Network failures become a code. Their text can contain attacker-controlled data. */
export function transportCode(error: unknown): "dependency_timeout" | "dependency_unavailable" | "response_malformed" {
  const e = error as { name?: unknown; message?: unknown } | null;
  const text = `${String(e?.name)} ${String(e?.message)}`;
  if (/timeout|timed out|TimeoutError|AbortError/i.test(text)) return "dependency_timeout";
  if (/maxContentLength|JSON|Unexpected token|XDR|Cannot read|not iterable|is not a function/i.test(text)) return "response_malformed";
  return "dependency_unavailable";
}

/** One evaluation or one tool call. Nothing is cached beyond it. */
export class ReadSession {
  readonly server: rpc.Server;
  private readonly ledgers: number[] = [];
  private readonly memo = new Map<string, Promise<unknown>>();
  private readonly deadline: number;

  constructor(endpoint: URL, private readonly limits: Readonly<Limits> = DEFAULT_LIMITS) {
    this.deadline = Date.now() + limits.totalMs;
    const server = new rpc.Server(endpoint.toString(), { allowHttp: endpoint.protocol === "http:", timeout: limits.requestMs });
    // Refuse redirects, so a configured host cannot send reads elsewhere, and stop oversized bodies early.
    Object.assign(server.httpClient.defaults, { maxRedirects: 0, maxContentLength: limits.responseBytes });
    this.server = new Proxy(server, {
      get: (target, name) => {
        const value = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        if (!READS.has(String(name))) return () => { throw new ConnectError("internal_error"); };
        return (...args: unknown[]) => this.call(String(name), args, () => value.apply(target, args));
      },
    });
  }

  private async call(name: string, args: unknown[], run: () => Promise<unknown>): Promise<unknown> {
    // Network identity and contract instances are read once per session. These contracts cannot upgrade
    // their code. Credentials, policies and verdicts are read every time.
    if (name === "getNetwork" || name === "getLedgerEntries") {
      const key = name + args.map(arg => (arg as { toXDR(format: string): string }).toXDR("base64")).join();
      const known = this.memo.get(key) ?? this.attempt(name, run);
      this.memo.set(key, known);
      return known;
    }
    return this.attempt(name, run);
  }

  private async attempt(name: string, run: () => Promise<unknown>): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      const left = this.deadline - Date.now();
      if (left <= 0) throw new ConnectError("dependency_timeout");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([run(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ConnectError("dependency_timeout")), Math.min(left, this.limits.requestMs + 500));
        })]);
        this.observe(name, result);
        return result;
      } catch (error) {
        if (error instanceof ConnectError && error.code !== "dependency_timeout") throw error;
        const code = error instanceof ConnectError ? error.code : transportCode(error);
        if (code === "response_malformed" || attempt >= this.limits.attempts) throw new ConnectError(code, { cause: error });
        await wait(this.limits.retryMs * attempt);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  private observe(name: string, result: unknown) {
    if (!result || typeof result !== "object") throw new ConnectError("response_malformed");
    const r = result as { latestLedger?: unknown; passphrase?: unknown };
    if (name === "getNetwork") {
      if (r.passphrase !== Networks.TESTNET) throw new ConnectError("wrong_network");
      return;
    }
    const ledger = r.latestLedger;
    if (!Number.isInteger(ledger) || (ledger as number) <= 0 || (ledger as number) > 0xffffffff) throw new ConnectError("response_malformed");
    this.ledgers.push(ledger as number);
  }

  /** The range of ledgers that answered. Separate reads are not one atomic snapshot. */
  observed(): { from: number; to: number } | null {
    return this.ledgers.length ? { from: Math.min(...this.ledgers), to: Math.max(...this.ledgers) } : null;
  }
}
