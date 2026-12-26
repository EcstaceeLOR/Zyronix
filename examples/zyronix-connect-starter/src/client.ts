/** Copy this file into your application. It is the whole integration: configuration in, a decision out. */
import { readFileSync } from "node:fs";
import {
  ConnectError, ConnectReader, evaluateCapability, explainReason, inspectCapsule, parseConfig, parseEndpoint, permits,
  type CapabilityRequest, type ConnectConfig, type Decision, type Mode,
} from "../../../packages/connect/src/index.js";

export interface Settings { mode: Mode; config: Readonly<ConnectConfig>; endpoint: URL }
export type ReadResult<T> = { status: "found"; value: T; ledgers: { from: number; to: number } | null } | { status: "not_found" } | { status: "unsupported" | "unavailable"; reason: string };

/** Live settings come only from the environment. A missing choice is an error, never a silent default to fixtures. */
export function testnetSettings(env: NodeJS.ProcessEnv): Settings {
  if (env.ZYRONIX_NETWORK !== "testnet") throw new Error("Set ZYRONIX_NETWORK=testnet to choose the network explicitly");
  const file = env.ZYRONIX_CONNECT_CONFIG ?? new URL("../../../../packages/connect/config/testnet-verified-review.json", import.meta.url);
  return { mode: "testnet", config: parseConfig(JSON.parse(readFileSync(file, "utf8"))),
    endpoint: parseEndpoint(env.ZYRONIX_RPC_URL ?? "https://soroban-testnet.stellar.org", "ZYRONIX_RPC_URL") };
}

export class ZyronixGate {
  constructor(readonly settings: Settings) {}

  private async read<T>(run: (reader: ConnectReader) => Promise<T | null>): Promise<ReadResult<T>> {
    const reader = new ConnectReader(this.settings.config, this.settings.endpoint);
    try {
      const value = await run(reader);
      return value === null ? { status: "not_found" } : { status: "found", value, ledgers: reader.session.observed() };
    } catch (error) {
      const reason = error instanceof ConnectError ? error.code : "internal_error";
      return { status: reason === "unsupported_configuration" ? "unsupported" : "unavailable", reason };
    }
  }
  /** Inspection only. A record that exists is not permission. */
  certificate = (id: string) => this.read(reader => reader.certificate(id));
  passport = (id: string) => this.read(reader => reader.passport(id));
  delegation = (id: string) => this.read(async reader => reader.delegation(id));

  evaluate = (request: CapabilityRequest): Promise<Decision> => evaluateCapability(request, this.settings);

  /** Runs `operation` only for a fresh `allowed` decision about this exact request. */
  async guard<T>(request: CapabilityRequest, operation: () => Promise<T>): Promise<{ decision: Decision; performed: false } | { decision: Decision; performed: true; result: T }> {
    const decision = await this.evaluate(request);
    if (!await permits(decision, request, this.settings.mode)) return { decision, performed: false };
    return { decision, performed: true, result: await operation() };
  }
}
export const describe = (decision: Decision) => ({ outcome: decision.outcome, reasons: decision.reasons.map(explainReason) });
export { inspectCapsule };
