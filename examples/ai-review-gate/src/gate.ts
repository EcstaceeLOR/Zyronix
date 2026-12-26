/** Decides whether an agent's synthetic review may be published in this application. */
import { createHash } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { reviewAction } from "../../../sdk/typescript/src/review.js";
import {
  evaluateCapability, isAccount, isDigest, isLedger, isScalar, permits, reviewTrust,
  type CapabilityRequest, type ConnectConfig, type Decision, type IndexerOptions, type Limits, type Mode,
} from "../../../packages/connect/src/index.js";
import { Store, type Row, type State } from "./store.js";

export interface ReviewSubmission {
  request_id: string;
  subject: string;
  passport: string;
  /** SHA-256 commitment to the review text. The text itself stays with the application. */
  content: string;
  /** Unix seconds. The request is abandoned after this time. */
  expires_at: number;
  inference: { nonce: string; input: string; expires_at: number };
  /** Ed25519 signature by `subject` over `submissionDigest`, 128 hex characters. */
  signature: string;
}
export type Unsigned = Omit<ReviewSubmission, "signature">;
export interface GateOptions {
  config: Readonly<ConnectConfig>; endpoint: URL; mode: Mode; indexer?: IndexerOptions; limits?: Readonly<Limits>;
  maxAttempts?: number; retryMs?: number; leaseMs?: number; now?: () => number;
}
export interface ReviewRecord {
  schema: "zyronix-review-gate-record-v1";
  request_id: string; subject: string; state: State; attempts: number; duplicate: boolean;
  published: boolean; scope: "application_only"; on_chain_acceptance: null; decision: Decision | null;
}
export class GateError extends Error {
  constructor(readonly code: "malformed" | "unauthenticated" | "expired" | "conflict") { super(code); }
}

const FIELDS = "content expires_at inference passport request_id subject";
const MAX_LIFETIME = 3_600;
/** What the agent signs. It names this application, so a signature for one gate is useless at another. */
export function submissionDigest(config: Readonly<ConnectConfig>, s: Unsigned): Buffer {
  const audience = config.application?.address ?? config.registry.address;
  const { nonce, input, expires_at } = s.inference;
  return createHash("sha256").update("zyronix-review-gate-v1\0" + JSON.stringify(["testnet", audience, s.request_id, s.subject, s.passport,
    s.content, s.expires_at, nonce, input, expires_at])).digest();
}
export const signSubmission = (config: Readonly<ConnectConfig>, s: Unsigned, key: Keypair): ReviewSubmission =>
  ({ ...s, signature: Buffer.from(key.sign(submissionDigest(config, s))).toString("hex") });

function parse(input: unknown): ReviewSubmission {
  const plain = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const bad = () => new GateError("malformed");
  if (!plain(input)) throw bad();
  const { signature, ...rest } = input;
  if (Object.keys(rest).sort().join(" ") !== FIELDS || typeof signature !== "string" || !/^[0-9a-f]{128}$/.test(signature)) throw bad();
  const i = rest.inference;
  if (!plain(i) || Object.keys(i).sort().join(" ") !== "expires_at input nonce" || !isDigest(i.nonce) || !isScalar(i.input) || !isLedger(i.expires_at)) throw bad();
  if (!isDigest(rest.request_id) || !isAccount(rest.subject) || !isDigest(rest.passport) || !isDigest(rest.content) || !Number.isSafeInteger(rest.expires_at)) throw bad();
  return input as unknown as ReviewSubmission;
}

export class ReviewGate {
  private readonly now: () => number;
  constructor(private readonly store: Store, private readonly options: GateOptions) {
    if (!reviewTrust(options.config)) throw new Error("The review gate needs delegation, inference and application pins");
    this.now = options.now ?? Date.now;
    store.recover(this.now());
  }

  /** Authenticate, record once, evaluate once. Repeating the same request returns the stored record. */
  async submit(input: unknown): Promise<ReviewRecord> {
    const s = parse(input), digest = submissionDigest(this.options.config, s), now = this.now();
    // Verified before anything is stored, so nobody can occupy another agent's request IDs.
    if (!Keypair.fromPublicKey(s.subject).verify(digest, Buffer.from(s.signature, "hex"))) throw new GateError("unauthenticated");
    const known = this.store.get(s.subject, s.request_id);
    if (!known && (s.expires_at * 1000 <= now || s.expires_at * 1000 > now + MAX_LIFETIME * 1000)) throw new GateError("expired");
    const { row, created } = this.store.register({ subject: s.subject, request_id: s.request_id, digest: digest.toString("hex"), body: JSON.stringify(s) }, now);
    if (row.digest !== digest.toString("hex")) throw new GateError("conflict");
    await this.process(row);
    return this.record(s.subject, s.request_id, !created)!;
  }

  private async process(row: Row): Promise<void> {
    const { config, maxAttempts = 5, retryMs = 5_000, leaseMs = 120_000 } = this.options;
    const attempt = this.store.claim(row.subject, row.request_id, this.now(), leaseMs);
    if (attempt === null) return; // Final, being evaluated elsewhere, or not due yet.
    const s = JSON.parse(row.body) as ReviewSubmission;
    const finish = (to: "accepted" | "denied" | "held" | "abandoned", decision: Decision | null, more = {}) =>
      this.store.finish(row.subject, row.request_id, attempt, to, { decision: decision && JSON.stringify(decision), ...more }, this.now());
    if (s.expires_at * 1000 <= this.now()) { finish("abandoned", null); return; }
    let decision: Decision | null = null, request: CapabilityRequest | null = null;
    try {
      // The application derives the action itself. The agent cannot choose what its inference is taken to approve.
      const action = await reviewAction(reviewTrust(config)!, { subject: s.subject, passport: s.passport, content: s.content, request_id: s.request_id, input: s.inference.input });
      request = { subject: s.subject, passport: s.passport,
        inference: { subject: s.subject, nonce: s.inference.nonce, action, input: s.inference.input, expiresAt: s.inference.expires_at } };
      decision = await evaluateCapability(request, { ...this.options, requireInference: true });
    } catch { /* No decision. Hold it. */ }
    if (decision && request && await permits(decision, request, this.options.mode, this.now)) {
      finish("accepted", decision, { publish: { content: s.content, decisionId: decision.decision_id } });
    } else if (decision?.outcome === "denied") finish("denied", decision);
    else if (attempt >= maxAttempts) finish("abandoned", decision);
    else finish("held", decision, { nextAttemptAt: this.now() + retryMs * 2 ** (attempt - 1) });
  }

  /** Evaluate held requests that are due. Attempts are bounded, with a doubling delay. */
  async retryDue(): Promise<number> {
    this.store.recover(this.now());
    const rows = this.store.due(this.now());
    for (const row of rows) await this.process(row);
    return rows.length;
  }

  record(subject: string, requestId: string, duplicate = false): ReviewRecord | null {
    const row = this.store.get(subject, requestId);
    return row && { schema: "zyronix-review-gate-record-v1", request_id: row.request_id, subject: row.subject, state: row.state, attempts: row.attempts,
      duplicate, published: row.state === "accepted", scope: "application_only", on_chain_acceptance: null, decision: row.decision ? JSON.parse(row.decision) : null };
  }
}
