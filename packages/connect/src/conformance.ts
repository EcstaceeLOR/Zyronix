/**
 * Behavioural checks for an application that consumes Zyronix. Each case starts its own synthetic ledger on
 * loopback, so an adapter can wrap an integration written in any language.
 * Passing shows the listed behaviours on synthetic data. It is not a security audit or a certification.
 */
import { REVIEW_CAPSULE_SHA256 } from "./evidence.js";
import type { ConnectConfig } from "./config.js";
import type { HorizonRequest } from "../../../sdk/typescript/src/horizon.js";
import { FIXTURE_LEDGER, addInference, createFixtureState, fixtureConfig, fixtureKey, inferenceNonce, label, startFixture, type Fixture } from "./fixture.js";
import type { ReasonCode, Outcome } from "./reasons.js";

export const REPORT_SCHEMA = "zyronix-connect-conformance-report-v1";
export interface AdapterContext {
  rpcUrl: string;
  /** Set only in index cases. The integration must then require the index to agree. */
  indexerUrl?: string;
  config: Readonly<ConnectConfig>;
  request: { subject: string; passport: string; inference?: HorizonRequest };
}
export interface ConformanceAdapter {
  name: string;
  /** Required. Return the application's decision; throwing counts as a refusal only where noted. */
  evaluate(context: AdapterContext): Promise<{ outcome: string; reasons?: string[] }>;
  /** Optional: compare received evidence bytes with an independently obtained SHA-256. */
  checkEvidence?(data: Uint8Array, expectedSha256: string): Promise<{ accepted: boolean }>;
  /** Optional: a stateful application. `effects` counts how often the protected operation ran. */
  startApplication?(context: Omit<AdapterContext, "request"> & { addInference(request: HorizonRequest): Promise<unknown> }): Promise<{
    submit(requestId: string, request: AdapterContext["request"]): Promise<{ status: string }>;
    effects(): Promise<number>; stop(): Promise<void> }>;
}

type Group = "valid" | "invalid" | "operational" | "evidence" | "application";
interface EvaluationCase {
  id: string; group: Group; expect: Outcome; reason: ReasonCode;
  passport?: keyof Fixture["passports"];
  arrange?: (fixture: Fixture, context: AdapterContext) => void | Promise<void>;
  config?: (config: ConnectConfig) => void;
  index?: boolean;
}
const later = FIXTURE_LEDGER + 500;
const inferenceFor = (fixture: Fixture, name: string, expiresAt = later): HorizonRequest => ({
  subject: fixture.subject, nonce: inferenceNonce(expiresAt, name), action: label("action/" + name), input: "00" + label("input/" + name).slice(2), expiresAt });
const withInference = (name: string, change?: Parameters<typeof addInference>[2], expiresAt?: number) => async (f: Fixture, c: AdapterContext) => {
  c.request.inference = inferenceFor(f, name, expiresAt);
  if (change) await addInference(f.state, c.request.inference, change);
};
const fault = (name: string, kind: Fixture["state"]["faults"][string]) => (f: Fixture) => { f.state.faults[name] = kind; };

export const EVALUATION_CASES: readonly EvaluationCase[] = [
  { id: "valid-passport", group: "valid", expect: "allowed", reason: "policy_satisfied" },
  { id: "valid-inference", group: "valid", expect: "allowed", reason: "policy_satisfied", arrange: withInference("good", {}) },
  { id: "valid-index-agrees", group: "valid", expect: "allowed", reason: "policy_satisfied", index: true },
  { id: "transient-error-recovers", group: "valid", expect: "allowed", reason: "policy_satisfied",
    arrange: f => { f.state.faults.policy = "http-500"; f.state.faultCount.policy = 1; } },

  { id: "unknown-passport", group: "invalid", expect: "denied", reason: "passport_not_found", arrange: (_, c) => { c.request.passport = label("nothing"); } },
  { id: "revoked-passport", group: "invalid", expect: "denied", reason: "passport_revoked", passport: "revoked" },
  { id: "expired-passport", group: "invalid", expect: "denied", reason: "passport_expired", passport: "expired" },
  { id: "expires-at-this-ledger", group: "invalid", expect: "denied", reason: "passport_expired",
    arrange: f => { f.state.credentials.get(f.passports.valid)!.expires_at = FIXTURE_LEDGER; } },
  { id: "revoked-certificate", group: "invalid", expect: "denied", reason: "certificate_revoked", passport: "certificate_revoked" },
  { id: "expired-certificate", group: "invalid", expect: "denied", reason: "certificate_expired", passport: "certificate_expired" },
  { id: "wrong-subject", group: "invalid", expect: "denied", reason: "subject_mismatch", arrange: (_, c) => { c.request.subject = fixtureKey("stranger").publicKey(); } },
  { id: "wrong-model", group: "invalid", expect: "denied", reason: "model_mismatch", passport: "other_model" },
  { id: "wrong-benchmark", group: "invalid", expect: "denied", reason: "benchmark_mismatch", passport: "other_benchmark" },
  { id: "wrong-controller", group: "invalid", expect: "denied", reason: "controller_mismatch", passport: "other_controller" },
  { id: "disabled-profile", group: "invalid", expect: "denied", reason: "profile_disabled", arrange: f => { f.state.profileActive = false; } },
  { id: "unexplained-refusal", group: "invalid", expect: "denied", reason: "policy_not_satisfied", arrange: f => { f.state.verdict = false; } },
  { id: "malformed-identifier", group: "invalid", expect: "denied", reason: "request_malformed", arrange: (_, c) => { c.request.passport = "../../etc/passwd"; } },
  { id: "inference-missing", group: "invalid", expect: "denied", reason: "inference_missing", arrange: withInference("absent") },
  { id: "inference-for-another-action", group: "invalid", expect: "denied", reason: "inference_mismatch",
    arrange: async (f, c) => { await withInference("bound", {})(f, c); c.request.inference = { ...c.request.inference!, action: label("action/other") }; } },
  { id: "inference-negative", group: "invalid", expect: "denied", reason: "inference_negative", arrange: withInference("negative", { output: 0 }) },
  { id: "inference-replayed", group: "invalid", expect: "denied", reason: "inference_consumed", arrange: withInference("spent", { consumed: true }) },
  { id: "inference-expired", group: "invalid", expect: "denied", reason: "inference_expired", arrange: withInference("late", {}, FIXTURE_LEDGER) },
  { id: "inference-profile-disabled", group: "invalid", expect: "denied", reason: "inference_refused",
    arrange: async (f, c) => { f.state.inferenceProfileActive = false; await withInference("disabled", {})(f, c); } },
  { id: "wrong-network", group: "invalid", expect: "indeterminate", reason: "wrong_network",
    arrange: f => { f.state.passphrase = "Public Global Stellar Network ; September 2015"; } },
  { id: "substituted-contract-code", group: "invalid", expect: "indeterminate", reason: "contract_pin_unverified",
    arrange: f => { f.state.wasm[fixtureConfig.registry.address] = label("other-code"); } },
  { id: "wrong-issuer", group: "invalid", expect: "indeterminate", reason: "binding_mismatch",
    arrange: f => { f.state.binding.issuer = fixtureConfig.delegation!.address; } },
  { id: "substituted-policy", group: "invalid", expect: "indeterminate", reason: "binding_mismatch", arrange: f => { f.state.binding.policy = label("other-policy"); } },
  { id: "weakened-policy", group: "invalid", expect: "indeterminate", reason: "policy_mismatch", arrange: f => { f.state.policy.minimum = 1; } },
  { id: "unsupported-relation", group: "invalid", expect: "indeterminate", reason: "unsupported_profile", arrange: f => { f.state.relation = "ReferenceExact"; } },

  { id: "rpc-timeout", group: "operational", expect: "indeterminate", reason: "dependency_timeout", arrange: fault("authorized", "hang") },
  { id: "rpc-dropped", group: "operational", expect: "indeterminate", reason: "dependency_unavailable", arrange: fault("get", "drop") },
  { id: "rpc-http-error", group: "operational", expect: "indeterminate", reason: "dependency_unavailable", arrange: fault("certificate", "http-500") },
  { id: "rpc-error-text-is-ignored", group: "operational", expect: "indeterminate", reason: "dependency_unavailable", arrange: fault("authorized", "rpc-error") },
  { id: "rpc-redirect-refused", group: "operational", expect: "indeterminate", reason: "dependency_unavailable", arrange: fault("getNetwork", "redirect") },
  { id: "rpc-not-json", group: "operational", expect: "indeterminate", reason: "response_malformed", arrange: fault("policy", "not-json") },
  { id: "rpc-wrong-shape", group: "operational", expect: "indeterminate", reason: "response_malformed", arrange: fault("authorized", "wrong-shape") },
  { id: "rpc-oversized", group: "operational", expect: "indeterminate", reason: "response_malformed", arrange: fault("get", "oversized") },
  { id: "stale-ledger", group: "operational", expect: "indeterminate", reason: "observation_stale", arrange: f => { f.state.ledgerAge = 3_600; } },
  { id: "archived-state", group: "operational", expect: "indeterminate", reason: "state_archived", arrange: f => { f.state.archived = true; } },
  { id: "contradictory-verdict", group: "operational", expect: "indeterminate", reason: "conflicting_results", passport: "certificate_revoked", arrange: f => { f.state.verdict = true; } },
  { id: "index-unavailable", group: "operational", expect: "indeterminate", reason: "indexer_unavailable", index: true, arrange: f => { f.state.index.mode = "unavailable"; } },
  { id: "index-malformed", group: "operational", expect: "indeterminate", reason: "indexer_unavailable", index: true, arrange: f => { f.state.index.mode = "malformed"; } },
  { id: "index-stale", group: "operational", expect: "indeterminate", reason: "indexer_stale", index: true, arrange: f => { f.state.index.mode = "stale"; } },
  { id: "index-gap", group: "operational", expect: "indeterminate", reason: "indexer_stale", index: true, arrange: f => { f.state.index.mode = "gap"; } },
  { id: "index-conflict", group: "operational", expect: "indeterminate", reason: "conflicting_results", index: true, arrange: f => { f.state.index.mode = "conflict"; } },
];

export interface CaseResult { id: string; group: Group; status: "passed" | "failed" | "not_applicable"; expected: string; actual: string; reason_matched: boolean | null }
export interface Report {
  schema: typeof REPORT_SCHEMA; adapter: string; conformant: boolean; notice: string;
  summary: { passed: number; failed: number; not_applicable: number }; cases: CaseResult[];
}
const TIMEOUT = 30_000;
async function within<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("adapter timeout")), TIMEOUT); })]);
  } finally { clearTimeout(timer); }
}

async function evaluationCase(adapter: ConformanceAdapter, item: EvaluationCase): Promise<CaseResult> {
  const fixture = await createFixtureState();
  const context: AdapterContext = { rpcUrl: "", config: fixtureConfig, request: { subject: fixture.subject, passport: fixture.passports[item.passport ?? "valid"] } };
  await item.arrange?.(fixture, context);
  const server = await startFixture(fixture.state);
  context.rpcUrl = server.rpcUrl.href;
  if (item.index) context.indexerUrl = server.indexerUrl.href;
  let actual = "error", reasons: string[] | undefined;
  try {
    const result = await within(adapter.evaluate(context));
    actual = ["allowed", "denied", "indeterminate"].includes(result?.outcome) ? result.outcome : "invalid_result";
    reasons = Array.isArray(result?.reasons) ? result.reasons : undefined;
  } catch { /* An exception is not a decision. The case fails, because the caller learns nothing it can act on. */ } finally { await server.close(); }
  // Refusing with the other refusal outcome is safe but imprecise, so it still fails. Reason names are advisory.
  return { id: item.id, group: item.group, status: actual === item.expect ? "passed" : "failed", expected: item.expect, actual,
    reason_matched: reasons ? reasons.includes(item.reason) : null };
}

async function simpleCase(id: string, group: Group, expected: string, supported: boolean, run: () => Promise<string>): Promise<CaseResult> {
  if (!supported) return { id, group, status: "not_applicable", expected, actual: "not_supported_by_adapter", reason_matched: null };
  let actual = "error";
  try { actual = await within(run()); } catch { /* reported as an error */ }
  return { id, group, status: actual === expected ? "passed" : "failed", expected, actual, reason_matched: null };
}

async function application(adapter: ConformanceAdapter, run: (app: Awaited<ReturnType<NonNullable<ConformanceAdapter["startApplication"]>>>, fixture: Fixture) => Promise<string>) {
  const fixture = await createFixtureState(), server = await startFixture(fixture.state);
  try {
    const app = await adapter.startApplication!({ rpcUrl: server.rpcUrl.href, config: fixtureConfig,
      // Records an approved synthetic inference for an application that requires one. Repeating it changes nothing.
      addInference: async request => { if (![...fixture.state.receipts.values()].some(r => r.request.nonce === request.nonce)) await addInference(fixture.state, request); } });
    try { return await run(app, fixture); } finally { await app.stop(); }
  } finally { await server.close(); }
}

/** `capsule` is the published evidence capsule, built by tools/evidence/evidence_capsule.py. */
export async function runConformance(adapter: ConformanceAdapter, capsule?: Uint8Array): Promise<Report> {
  const cases: CaseResult[] = [];
  for (const item of EVALUATION_CASES) cases.push(await evaluationCase(adapter, item));
  const accepted = async (data: Uint8Array) => String((await adapter.checkEvidence!(data, REVIEW_CAPSULE_SHA256)).accepted);
  const evidence = Boolean(adapter.checkEvidence && capsule);
  cases.push(await simpleCase("evidence-intact", "evidence", "true", evidence, () => accepted(capsule!)));
  cases.push(await simpleCase("evidence-one-byte-changed", "evidence", "false", evidence, () => {
    const copy = Uint8Array.from(capsule!);
    copy[Math.floor(copy.length / 2)] ^= 1;
    return accepted(copy);
  }));
  cases.push(await simpleCase("evidence-truncated", "evidence", "false", evidence, () => accepted(capsule!.slice(0, -1))));
  cases.push(await simpleCase("evidence-other-format", "evidence", "false", evidence, () => accepted(new TextEncoder().encode('{"authorized":true}'))));

  const stateful = Boolean(adapter.startApplication);
  const request = (f: Fixture, passport: keyof Fixture["passports"] = "valid") => ({ subject: f.subject, passport: f.passports[passport] });
  cases.push(await simpleCase("request-runs-once", "application", "1", stateful, () => application(adapter, async (app, f) => {
    await app.submit("request-1", request(f));
    return String(await app.effects());
  })));
  cases.push(await simpleCase("replay-has-no-second-effect", "application", "1", stateful, () => application(adapter, async (app, f) => {
    for (let i = 0; i < 3; i++) await app.submit("request-1", request(f));
    return String(await app.effects());
  })));
  cases.push(await simpleCase("concurrent-duplicates-run-once", "application", "1", stateful, () => application(adapter, async (app, f) => {
    await Promise.allSettled(Array.from({ length: 8 }, () => app.submit("request-1", request(f))));
    return String(await app.effects());
  })));
  cases.push(await simpleCase("denied-request-has-no-effect", "application", "0", stateful, () => application(adapter, async (app, f) => {
    await app.submit("request-1", request(f, "revoked"));
    return String(await app.effects());
  })));
  cases.push(await simpleCase("outage-has-no-effect", "application", "0", stateful, () => application(adapter, async (app, f) => {
    f.state.faults.authorized = "http-500";
    await app.submit("request-1", request(f)).catch(() => {});
    return String(await app.effects());
  })));

  const count = (status: CaseResult["status"]) => cases.filter(c => c.status === status).length;
  const summary = { passed: count("passed"), failed: count("failed"), not_applicable: count("not_applicable") };
  return { schema: REPORT_SCHEMA, adapter: String(adapter.name).slice(0, 100), conformant: summary.failed === 0, summary,
    notice: "Behavioural checks on synthetic data. Not a security audit, a certification or evidence about any ledger.", cases };
}
