/** Application-level decisions. The pinned contracts decide policy; this module only explains, holds or refuses. */
import type { HorizonRequest, HorizonReceipt } from "../../../sdk/typescript/src/horizon.js";
import type { PassportRecord } from "../../../sdk/typescript/src/passport.js";
import { isAccount, isDigest, isIdentity, isLedger, isScalar, type ConnectConfig } from "./config.js";
import { indexedPassport, type IndexedCredential, type IndexerOptions } from "./indexer.js";
import { ConnectReader, type Mode } from "./reader.js";
import { ConnectError, REASON_CODES, outcomeOf, type Outcome, type ReasonCode } from "./reasons.js";
import type { Limits } from "./transport.js";

export const DECISION_SCHEMA = "zyronix-connect-decision-v1";
export interface CapabilityRequest {
  subject: string;
  passport: string;
  /** A Horizon request whose action the relying application derived itself. */
  inference?: HorizonRequest;
}
export interface Decision {
  schema: typeof DECISION_SCHEMA;
  decision_id: string;
  outcome: Outcome;
  reasons: ReasonCode[];
  network: "testnet";
  source: { mode: Mode; evidence: "current_ledger_read" | "historical_evidence" | "unavailable"; index: "not_used" | "agrees" | "failed" };
  contracts: { registry: string; issuer: string; verifier: string | null };
  policy: { id: string; profile: string; minimum: number; max_age_ledgers: number };
  request: { subject: string | null; passport: string | null; inference_action: string | null };
  credential: { status: "active" | "revoked" | "expired" | "not_found" | "unknown"; certificate: string | null;
    issued_at: number | null; expires_at: number | null };
  inference: { required: boolean; status: "not_required" | "spendable" | "consumed" | "expired" | "negative" | "missing" | "mismatched" | "refused" | "unknown" };
  observed: { from_ledger: number | null; to_ledger: number | null; ledger_closed_at: number | null; evaluated_at: number };
  freshness: { max_age_seconds: number; expires_at: number };
  limitations: string[];
}
export interface EvaluateOptions {
  config: Readonly<ConnectConfig>;
  endpoint: URL;
  mode: Mode;
  /** Refuse operations that arrive without a request-bound inference. */
  requireInference?: boolean;
  indexer?: IndexerOptions;
  limits?: Readonly<Limits>;
  /** Milliseconds. For tests. */
  now?: () => number;
}

const LIMITATIONS = [
  "Separate ledger reads are not one atomic snapshot. State can change after the observed ledger.",
  "An application decision is not an on-chain acceptance and consumes no credential.",
  "A passport covers a benchmark evaluation. It does not show which model the agent is running.",
  "Development setup on Stellar Testnet. Circuits, contracts and this layer have had no independent review.",
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
async function decisionId(body: Omit<Decision, "decision_id">): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${DECISION_SCHEMA}\0${canonical(body)}`));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export function validRequest(r: unknown): r is CapabilityRequest {
  if (!r || typeof r !== "object" || Array.isArray(r)) return false;
  const { subject, passport, inference, ...rest } = r as Record<string, unknown>;
  if (Object.keys(rest).length || !isIdentity(subject) || !isDigest(passport)) return false;
  if (inference === undefined) return true;
  if (!inference || typeof inference !== "object" || Array.isArray(inference)) return false;
  const { subject: actor, nonce, action, input, expiresAt, ...other } = inference as Record<string, unknown>;
  // Horizon binds the deadline into the nonce, so a mismatch can never be a valid request.
  return !Object.keys(other).length && isAccount(actor) && actor === subject && isDigest(nonce) && isDigest(action) && isScalar(input) &&
    isLedger(expiresAt) && Number.parseInt((nonce as string).slice(0, 8), 16) === expiresAt && !/^0+$/.test((nonce as string).slice(8));
}

interface Facts {
  tip?: { ledger: number; closed_at: number };
  passport?: PassportRecord | null;
  certificateRevoked?: boolean;
  certificateExpired?: boolean;
  verdict?: boolean;
  receipt?: HorizonReceipt | null;
  spendable?: boolean;
  index?: IndexedCredential;
}

async function collect(reader: ConnectReader, request: CapabilityRequest, options: EvaluateOptions, facts: Facts, reasons: Set<ReasonCode>, now: () => number) {
  const { config } = options, { expect, freshness, policy } = config;
  const add = (condition: boolean, code: ReasonCode) => { if (condition) reasons.add(code); };
  facts.tip = await reader.tip();
  const age = now() / 1000 - facts.tip.closed_at;
  if (age > freshness.max_age_seconds || age < -30) throw new ConnectError("observation_stale");

  // The first registry read also proves the network, both code hashes and the registry's binding.
  const passport = facts.passport = await reader.passport(request.passport);
  if (!passport) { reasons.add("passport_not_found"); return; }
  add(passport.subject !== request.subject, "subject_mismatch");
  add(passport.controller !== expect.controller, "controller_mismatch");
  add(passport.model !== expect.model, "model_mismatch");
  add(passport.benchmark !== expect.benchmark, "benchmark_mismatch");
  add(passport.revoked, "passport_revoked");
  add(facts.tip.ledger >= passport.expires_at, "passport_expired");

  const stored = await reader.policy(policy.id);
  if (!stored || stored.profile !== policy.profile || stored.minimum !== policy.minimum ||
      stored.max_age_ledgers !== policy.max_age_ledgers) throw new ConnectError("policy_mismatch");
  const profile = await reader.profile(policy.profile);
  if (!profile || profile.relation !== policy.relation) throw new ConnectError("unsupported_profile");
  add(!profile.active, "profile_disabled");
  const certificate = await reader.certificate(passport.certificate);
  if (!certificate || certificate.subject !== passport.subject || certificate.profile !== passport.profile) throw new ConnectError("conflicting_results");
  facts.certificateRevoked = certificate.revoked;
  facts.certificateExpired = facts.tip.ledger - certificate.issued_at > policy.max_age_ledgers;
  add(certificate.revoked, "certificate_revoked");
  add(facts.certificateExpired, "certificate_expired");

  if (request.inference) {
    const { receipt } = await reader.inference(request.inference);
    facts.receipt = receipt;
    add(!receipt, "inference_missing");
    if (receipt) {
      add(receipt.output !== 1, "inference_negative");
      add(receipt.consumed, "inference_consumed");
      add(facts.tip.ledger >= receipt.expiresAt, "inference_expired");
      const spendable = facts.spendable = await reader.inferenceSpendable(request.inference);
      if (!spendable && receipt.output === 1 && !receipt.consumed && facts.tip.ledger < receipt.expiresAt) reasons.add("inference_refused");
      if (spendable && (receipt.output !== 1 || receipt.consumed)) throw new ConnectError("conflicting_results");
    }
  }
  if (options.indexer) {
    const index = facts.index = await indexedPassport(options.indexer, config.registry.address, request.passport, facts.tip.ledger);
    // The ledger is authoritative, but an index that saw a revocation the RPC denies means one of them is wrong.
    if (!index.issued || (index.revoked && !passport.revoked)) throw new ConnectError("conflicting_results");
  }

  // The live verdict is read last, so it is the newest fact.
  const verdict = facts.verdict = await reader.authorized(request.passport, { subject: request.subject, ...expect });
  if (!verdict) { if (![...reasons].some(code => outcomeOf(code) === "denied")) reasons.add("policy_not_satisfied"); }
  else if (passport.revoked || !profile.active || certificate.revoked) throw new ConnectError("conflicting_results");
  const range = reader.session.observed();
  if (!range || range.to - range.from > freshness.max_ledger_spread) throw new ConnectError("observation_stale");
}

function credentialStatus(facts: Facts): Decision["credential"]["status"] {
  const { passport, tip } = facts;
  if (passport === undefined || !tip) return "unknown";
  if (passport === null) return "not_found";
  if (passport.revoked || facts.certificateRevoked) return "revoked";
  if (tip.ledger >= passport.expires_at || facts.certificateExpired) return "expired";
  return facts.certificateRevoked === undefined ? "unknown" : "active";
}
function inferenceStatus(required: boolean, request: CapabilityRequest | null, facts: Facts, reasons: Set<ReasonCode>): Decision["inference"]["status"] {
  if (!request?.inference) return required ? "missing" : "not_required";
  if (reasons.has("inference_mismatch")) return "mismatched";
  const { receipt, tip } = facts;
  if (receipt === undefined || !tip) return "unknown";
  if (receipt === null) return "missing";
  if (receipt.output !== 1) return "negative";
  if (receipt.consumed) return "consumed";
  if (tip.ledger >= receipt.expiresAt) return "expired";
  return facts.spendable === undefined ? "unknown" : facts.spendable ? "spendable" : "refused";
}

/**
 * Evaluate one request against live, pinned state. It never throws for a trust problem: anything that
 * cannot be established is `indeterminate`. Only `allowed` permits the operation.
 */
export async function evaluateCapability(input: unknown, options: EvaluateOptions): Promise<Decision> {
  const { config, mode } = options, now = options.now ?? Date.now;
  const request = validRequest(input) ? structuredClone(input) : null;
  const facts: Facts = {}, reasons = new Set<ReasonCode>();
  const required = options.requireInference === true || request?.inference !== undefined;
  let reader: ConnectReader | undefined;
  if (!request) reasons.add("request_malformed");
  else if (options.requireInference && !request.inference) reasons.add("inference_missing");
  else if (request.inference && !config.inference) reasons.add("unsupported_configuration");
  else {
    try {
      reader = new ConnectReader(config, options.endpoint, options.limits);
      await collect(reader, request, options, facts, reasons, now);
    } catch (error) {
      reasons.add(error instanceof ConnectError ? error.code : "internal_error");
    }
  }
  if (!reasons.size) reasons.add(facts.verdict === true ? "policy_satisfied" : "internal_error");
  const codes = REASON_CODES.filter(code => reasons.has(code));
  // A trust failure outranks a denial: a refusal read from an unverified source is not a verdict either.
  const outcome: Outcome = codes.some(code => outcomeOf(code) === "indeterminate") ? "indeterminate"
    : codes.some(code => outcomeOf(code) === "denied") ? "denied" : "allowed";
  const observed = reader?.session.observed() ?? null, evaluated_at = Math.floor(now() / 1000);
  const { passport } = facts;
  const body: Omit<Decision, "decision_id"> = {
    schema: DECISION_SCHEMA, outcome, reasons: codes, network: "testnet",
    source: { mode, evidence: observed ? "current_ledger_read" : "unavailable",
      index: !options.indexer ? "not_used" : facts.index && !codes.includes("conflicting_results") ? "agrees" : "failed" },
    contracts: { registry: config.registry.address, issuer: config.issuer.address, verifier: config.inference?.address ?? null },
    policy: { id: config.policy.id, profile: config.policy.profile, minimum: config.policy.minimum, max_age_ledgers: config.policy.max_age_ledgers },
    request: { subject: request?.subject ?? null, passport: request?.passport ?? null, inference_action: request?.inference?.action ?? null },
    credential: { status: credentialStatus(facts), certificate: passport?.certificate ?? null,
      issued_at: passport?.issued_at ?? null, expires_at: passport?.expires_at ?? null },
    inference: { required, status: inferenceStatus(required, request, facts, reasons) },
    observed: { from_ledger: observed?.from ?? null, to_ledger: observed?.to ?? null, ledger_closed_at: facts.tip?.closed_at ?? null, evaluated_at },
    freshness: { max_age_seconds: config.freshness.max_age_seconds,
      expires_at: (facts.tip?.closed_at ?? evaluated_at) + config.freshness.max_age_seconds },
    limitations: mode === "fixture" ? ["Synthetic fixture data. No ledger was read.", ...LIMITATIONS] : [...LIMITATIONS],
  };
  return { ...body, decision_id: await decisionId(body) };
}

/** Records that historical evidence was considered. It can never allow an operation. */
export async function historicalDecision(config: Readonly<ConnectConfig>, request: CapabilityRequest, now = Date.now): Promise<Decision> {
  const evaluated_at = Math.floor(now() / 1000);
  const body: Omit<Decision, "decision_id"> = {
    schema: DECISION_SCHEMA, outcome: "indeterminate", reasons: ["historical_evidence_only"], network: "testnet",
    source: { mode: "testnet", evidence: "historical_evidence", index: "not_used" },
    contracts: { registry: config.registry.address, issuer: config.issuer.address, verifier: config.inference?.address ?? null },
    policy: { id: config.policy.id, profile: config.policy.profile, minimum: config.policy.minimum, max_age_ledgers: config.policy.max_age_ledgers },
    request: { subject: request.subject, passport: request.passport, inference_action: request.inference?.action ?? null },
    credential: { status: "unknown", certificate: null, issued_at: null, expires_at: null },
    inference: { required: request.inference !== undefined, status: request.inference ? "unknown" : "not_required" },
    observed: { from_ledger: null, to_ledger: null, ledger_closed_at: null, evaluated_at },
    freshness: { max_age_seconds: config.freshness.max_age_seconds, expires_at: evaluated_at },
    limitations: [...LIMITATIONS],
  };
  return { ...body, decision_id: await decisionId(body) };
}

const FIELDS = "contracts credential decision_id freshness inference limitations network observed outcome policy reasons request schema source";
/** Strict check for a decision that crossed a process boundary. It detects damage, not forgery: there is no signature. */
export async function parseDecision(value: unknown): Promise<Decision> {
  const fail = () => new Error("Unsupported or altered decision");
  if (!value || typeof value !== "object" || Object.keys(value).sort().join(" ") !== FIELDS) throw fail();
  const { decision_id, ...body } = value as Decision;
  if (body.schema !== DECISION_SCHEMA || body.network !== "testnet" || !Array.isArray(body.reasons) || !body.reasons.length ||
      !body.reasons.every(code => REASON_CODES.includes(code)) || await decisionId(body) !== decision_id) throw fail();
  const kinds = body.reasons.map(outcomeOf);
  const outcome = kinds.includes("indeterminate") ? "indeterminate" : kinds.includes("denied") ? "denied" : "allowed";
  if (body.outcome !== outcome || (outcome === "allowed" && body.source?.evidence !== "current_ledger_read")) throw fail();
  return value as Decision;
}

/** The only check an application should gate on: intact, allowed, still fresh, from the expected mode and for this request. */
export async function permits(value: unknown, request: CapabilityRequest, mode: Mode, now = Date.now): Promise<boolean> {
  try {
    const d = await parseDecision(value), at = now() / 1000;
    return d.outcome === "allowed" && d.source.mode === mode && at <= d.freshness.expires_at && at >= d.observed.evaluated_at - 30 &&
      d.request.subject === request.subject && d.request.passport === request.passport &&
      d.request.inference_action === (request.inference?.action ?? null) && (!request.inference || d.inference.status === "spendable") &&
      d.reasons.length === 1 && d.reasons[0] === "policy_satisfied";
  } catch { return false; }
}
