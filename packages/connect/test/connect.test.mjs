import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CONFIG_SCHEMA, ConfigError, REASON_CODES, REVIEW_CAPSULE_SHA256, ConnectReader, checkIntegrity, evaluateCapability, explainReason, historicalDecision,
  inspectCapsule, outcomeOf, parseConfig, parseDecision, parseEndpoint, permits, recordedTransactions,
} from "../../../dist/packages/connect/src/index.js";
import { EVALUATION_CASES, runConformance } from "../../../dist/packages/connect/src/conformance.js";
import { libraryAdapter } from "../../../dist/packages/connect/src/conformance-cli.js";
import { createFixtureState, fixtureConfig, startFixture } from "../../../dist/packages/connect/src/fixture.js";
import { ReadSession } from "../../../dist/packages/connect/src/transport.js";

const root = new URL("../../../", import.meta.url), load = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const limits = { requestMs: 1_000, totalMs: 10_000, responseBytes: 1024 * 1024, attempts: 2, retryMs: 20 };
const capsule = () => execFileSync("python3", ["tools/evidence/evidence_capsule.py", "build"], { cwd: root, maxBuffer: 20 * 1024 * 1024 });
async function live(run) {
  const fixture = await createFixtureState(), server = await startFixture(fixture.state);
  const options = { config: fixtureConfig, endpoint: server.rpcUrl, mode: "fixture", limits };
  try { return await run({ ...fixture, server, options, request: { subject: fixture.subject, passport: fixture.passports.valid } }); } finally { await server.close(); }
}

test("the library conforms to its own suite, with the expected reason in every case", async () => {
  const report = await runConformance(libraryAdapter, capsule());
  assert.deepEqual(report.cases.filter(c => c.status === "failed" || c.reason_matched === false), []);
  assert.equal(report.summary.passed, EVALUATION_CASES.length + 4);
  assert.equal(report.conformant, true);
  assert.match(report.notice, /Not a security audit/);
});

test("the suite detects integrations that fail open, always refuse or accept altered evidence", async () => {
  const failed = async adapter => (await runConformance(adapter, capsule())).cases.filter(c => c.status === "failed").map(c => c.id);
  const open = await failed({ name: "open", evaluate: async () => ({ outcome: "allowed" }), checkEvidence: async () => ({ accepted: true }) });
  for (const id of ["revoked-passport", "rpc-http-error", "wrong-network", "index-conflict", "evidence-one-byte-changed"]) assert.ok(open.includes(id), id);
  assert.ok((await failed({ name: "closed", evaluate: async () => ({ outcome: "indeterminate" }) })).includes("valid-passport"));
  assert.ok((await failed({ name: "throws", evaluate: async () => { throw new Error("x"); } })).includes("rpc-dropped"));
});

test("reason codes are stable and each explains itself", () => {
  assert.equal(REASON_CODES.filter(code => outcomeOf(code) === "allowed").length, 1);
  for (const code of REASON_CODES) {
    assert.match(code, /^[a-z_]+$/);
    const { meaning, next_step } = explainReason(code);
    assert.ok(meaning.length > 20 && next_step.length > 10, code);
  }
  assert.throws(() => { REASON_CODES.push("x"); });
});

test("only an intact, fresh, matching decision permits an operation", () => live(async ({ options, request, passports }) => {
  const decision = await evaluateCapability(request, options);
  assert.equal(await permits(decision, request, "fixture"), true);
  const round = JSON.parse(JSON.stringify(decision));
  assert.equal(await permits(round, request, "fixture"), true, "survives serialization");
  assert.equal(await permits(decision, request, "testnet"), false, "fixture data never permits a Testnet operation");
  assert.equal(await permits(decision, { ...request, passport: passports.revoked }, "fixture"), false);
  assert.equal(await permits(decision, request, "fixture", () => Date.now() + 120_000), false, "a cached decision expires");
  assert.equal(await permits(decision, request, "fixture", () => Date.now() - 120_000), false);
  for (const change of [d => { d.freshness.expires_at += 1; }, d => { d.extra = 1; }, d => { d.schema = "zyronix-connect-decision-v2"; }, d => { d.reasons = []; },
    d => { d.request.subject = fixtureConfig.source; }, d => { delete d.policy; }]) {
    const altered = structuredClone(decision);
    change(altered);
    assert.equal(await permits(altered, request, "fixture"), false, String(change));
    await assert.rejects(parseDecision(altered));
  }
  const denied = await evaluateCapability({ ...request, passport: passports.revoked }, options);
  const upgraded = { ...denied, outcome: "allowed" };
  assert.equal(await permits(upgraded, { ...request, passport: passports.revoked }, "fixture"), false);
  for (const junk of [null, 1, "allowed", [], {}, { outcome: "allowed" }]) assert.equal(await permits(junk, request, "fixture"), false);
}));

test("historical evidence is always indeterminate", async () => {
  const { subject, passports } = await createFixtureState(), request = { subject, passport: passports.valid };
  const decision = await historicalDecision(fixtureConfig, request);
  assert.equal(decision.outcome, "indeterminate");
  assert.deepEqual(decision.reasons, ["historical_evidence_only"]);
  assert.equal(await permits(decision, request, "testnet"), false);
  await parseDecision(decision);
});

test("nothing is reused between evaluations", () => live(async ({ options, request, state, passports }) => {
  assert.equal((await evaluateCapability(request, options)).outcome, "allowed");
  state.credentials.get(passports.valid).revoked = true;
  assert.deepEqual((await evaluateCapability(request, options)).reasons, ["passport_revoked"]);
}));

test("a required inference cannot be omitted", () => live(async ({ options, request, server }) => {
  const decision = await evaluateCapability(request, { ...options, requireInference: true });
  assert.deepEqual([decision.outcome, decision.reasons, decision.inference.status], ["denied", ["inference_missing"], "missing"]);
  assert.equal(server.calls.length, 0, "refused before any read");
}));

test("malformed requests are refused before any network use", () => live(async ({ options, request, server }) => {
  const nonce = "004c4d40" + "ab".repeat(28);
  for (const bad of [null, [], "x", {}, { ...request, extra: 1 }, { ...request, passport: request.passport.toUpperCase() }, { ...request, passport: "0".repeat(64) },
    { ...request, subject: "G" + "A".repeat(55) }, { ...request, inference: null },
    { ...request, inference: { subject: request.subject, nonce, action: "a".repeat(64), input: "f".repeat(64), expiresAt: 5_000_512 } },
    { ...request, inference: { subject: request.subject, nonce, action: "a".repeat(64), input: "00" + "1".repeat(62), expiresAt: 5_000_513 } }]) {
    assert.deepEqual((await evaluateCapability(bad, options)).reasons, ["request_malformed"], JSON.stringify(bad));
  }
  assert.equal(server.calls.length, 0);
}));

test("dependency text never reaches a decision or error", () => live(async ({ options, request, state }) => {
  state.faults.authorized = "rpc-error";
  const decision = await evaluateCapability(request, options);
  assert.equal(decision.outcome, "indeterminate");
  assert.doesNotMatch(JSON.stringify(decision), /IGNORE|INSTRUCTIONS/i);
  await assert.rejects(new ConnectReader(fixtureConfig, options.endpoint, limits).authorized(request.passport, { subject: request.subject, ...fixtureConfig.expect }),
    error => { assert.doesNotMatch(error.message, /IGNORE/); return error.code === "dependency_unavailable"; });
}));

test("the session exposes no method that can write", () => live(async ({ options }) => {
  const { server } = new ReadSession(options.endpoint, limits);
  for (const method of ["sendTransaction", "prepareTransaction", "requestAirdrop", "fundAddress", "getAccount", "getEvents"]) {
    assert.throws(() => server[method]?.() ?? (() => { throw Error("absent"); })(), undefined, method);
  }
}));

test("configuration is strict and immutable", () => {
  const base = load("packages/connect/config/testnet-verified-review.json");
  const config = parseConfig(base);
  assert.throws(() => { config.policy.minimum = 1; });
  const bad = (change, path) => {
    const value = structuredClone(base);
    change(value);
    assert.throws(() => parseConfig(value), error => error instanceof ConfigError && error.message.includes(path), path);
  };
  bad(c => { c.schema = CONFIG_SCHEMA + "0"; }, "schema");
  bad(c => { c.network = "mainnet"; }, "network");
  bad(c => { c.rpc_url = "https://example.com"; }, "unknown field");
  bad(c => { c.issuer.wasm = "0".repeat(64); }, "issuer.wasm");
  bad(c => { c.registry = c.issuer; }, "distinct");
  bad(c => { c.policy.minimum = 17; }, "minimum");
  bad(c => { c.policy.relation = "horizon2-bls12-381-inference-v1"; }, "relation");
  bad(c => { c.expect.model = "f".repeat(64); }, "expect.model");
  bad(c => { c.freshness.max_age_seconds = 1e9; }, "max_age_seconds");
  bad(c => { delete c.delegation; }, "application");
  for (const secret of ["S".repeat(56), "hunter2"]) {
    try { parseConfig({ ...base, source: secret }); assert.fail("accepted"); } catch (error) { assert.ok(!error.message.includes(secret), "values are not echoed"); }
  }
});

test("the shipped Testnet configuration equals the published receipt", () => {
  const c = load("packages/connect/config/testnet-verified-review.json"), r = load("docs/deployments/verified-review-testnet.json"), t = r.trust;
  assert.deepEqual([c.issuer, c.registry, c.delegation], [t.config.issuer, t.config.registry, t.config.delegation]);
  assert.deepEqual(c.application, { address: t.application, wasm: t.applicationWasm });
  assert.deepEqual(c.policy, { id: t.config.policy, profile: r.evaluation.profile, relation: "atlas16-bls12-381-threshold-v1", minimum: r.evaluation.minimum, max_age_ledgers: r.evaluation.maxAge });
  assert.deepEqual(c.expect, { controller: t.config.controller, model: t.config.evaluation_model, benchmark: t.config.benchmark });
  assert.deepEqual(c.inference, { ...t.config.verifier, profile: t.config.profile, key_digest: r.inference.keyDigest, model: t.config.inference_model });
});

test("endpoints are operator-only HTTPS or loopback", () => {
  for (const ok of ["https://rpc.example.org/x", "http://127.0.0.1:8000/rpc", "http://localhost:1", "http://[::1]:9/"]) parseEndpoint(ok, "E");
  for (const bad of ["http://example.org", "http://169.254.169.254/latest", "file:///etc/passwd", "https://u:p@example.org", "ftp://127.0.0.1", "nonsense", "http://127.0.0.1.example.org", "https://a.example/#x"]) {
    assert.throws(() => parseEndpoint(bad, "E"), ConfigError, bad);
  }
});

test("evidence integrity is reported as integrity only", async () => {
  const data = capsule(), report = await inspectCapsule(data, REVIEW_CAPSULE_SHA256);
  assert.deepEqual([report.status, report.classification, report.authorization, report.proofs_verified, report.ledger_verified], ["match", "integrity_only", "unknown", false, false]);
  assert.equal(report.artifacts.length, 3);
  const changed = Uint8Array.from(data);
  changed[100] ^= 1;
  const altered = await inspectCapsule(changed, REVIEW_CAPSULE_SHA256);
  assert.deepEqual([altered.status, altered.artifacts], ["mismatch", []]);
  await assert.rejects(checkIntegrity(data, "nope"));
  await assert.rejects(checkIntegrity(new Uint8Array(17 * 1024 * 1024 + 1), REVIEW_CAPSULE_SHA256), /size/);
  const recorded = recordedTransactions(load("docs/deployments/verified-review-testnet.json"));
  assert.equal(recorded.length, 40);
  assert.equal(recorded.find(tx => tx.name === "execute_rolled_back").status, "FAILED");
  assert.throws(() => recordedTransactions({ version: "other" }), /Unsupported/);
});

test("the conformance command reports failure through its exit code", () => {
  const run = (...args) => spawnSync(process.execPath, ["dist/packages/connect/src/conformance-cli.js", ...args], { cwd: root, encoding: "utf8" });
  assert.equal(run("--adapter", "missing.mjs").status, 2);
  assert.equal(run("--unknown", "x").status, 2);
});
