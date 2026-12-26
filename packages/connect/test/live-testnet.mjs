// Opt-in, read-only check of every reader against the published deployment on Stellar Testnet.
//   npm run build && node packages/connect/test/live-testnet.mjs
// Archival or a Testnet reset can make records unavailable. That is reported, not hidden.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ConnectReader, evaluateCapability, parseConfig } from "../../../dist/packages/connect/src/index.js";

const load = path => JSON.parse(readFileSync(new URL("../../../" + path, import.meta.url), "utf8"));
const config = parseConfig(load("packages/connect/config/testnet-verified-review.json")), endpoint = new URL("https://soroban-testnet.stellar.org");
const limits = { requestMs: 30_000, totalMs: 240_000, responseBytes: 1024 * 1024, attempts: 5, retryMs: 1_500 };
const receipt = load("docs/deployments/verified-review-testnet.json"), { accepted } = receipt.requests, { subject } = receipt.roles;
let failures = 0;
async function check(name, run) {
  const reader = new ConnectReader(config, endpoint, limits), started = Date.now();
  let line;
  try { line = "ok " + await run(reader); } catch (error) { failures++; line = `FAILED ${error.code ?? error.message}`; }
  console.log(name.padEnd(14), line, JSON.stringify(reader.session.observed()), `${Date.now() - started}ms`);
}
await check("deployment", async r => { await r.deployment(); return "five code hashes and all bindings match"; });
await check("passport", async r => { const p = await r.passport(receipt.passports.first.id); assert.equal(p.subject, subject); return `revoked=${p.revoked} expires_at=${p.expires_at}`; });
await check("certificate", async r => { const c = await r.certificate(receipt.passports.second.certificate); assert.equal(c.subject, subject); return `threshold=${c.metric} revoked=${c.revoked}`; });
await check("profile", async r => { const p = await r.profile(config.policy.profile); assert.equal(p.relation, config.policy.relation); return `active=${p.active}`; });
await check("policy", async r => { const p = await r.policy(config.policy.id); assert.deepEqual(p, { profile: config.policy.profile, minimum: 12, max_age_ledgers: 5000 }); return "matches the configuration"; });
await check("review", async r => { const { action, acceptance } = await r.review(accepted.request); assert.equal(action, accepted.action); assert.ok(acceptance);
  const grant = await r.delegation(acceptance.grant); return `accepted_at=${acceptance.accepted_at} grant_consumed=${grant.consumed}`; });
await check("proof", async r => `valid_under_supplied_key=${await r.verifyProof(load("tools/verify/fixtures/bls-atlas16/vector.json"))}`);
await check("transaction", async r => { const tx = await r.transaction(receipt.transactions.execute.hash); if (tx) assert.equal(tx.ledger, receipt.transactions.execute.ledger); return tx ? tx.status : "past RPC retention"; });
const decision = await evaluateCapability({ subject, passport: receipt.passports.first.id }, { mode: "testnet", endpoint, limits, config: { ...config, freshness: { max_age_seconds: 600, max_ledger_spread: 100 } } });
console.log("decision".padEnd(14), decision.outcome, decision.reasons.join(","), JSON.stringify(decision.observed));
assert.notEqual(decision.outcome, "allowed", "this deployment was revoked and disabled on purpose");
process.exitCode = failures ? 1 : 0;
