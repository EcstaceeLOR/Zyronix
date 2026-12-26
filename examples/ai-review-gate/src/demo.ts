/** Offline walkthrough over HTTP. Every identity, credential and ledger answer is synthetic. */
import { reviewAction } from "../../../sdk/typescript/src/review.js";
import { reviewTrust, type ConnectConfig } from "../../../packages/connect/src/index.js";
import { FIXTURE_LEDGER, addInference, createFixtureState, fixtureConfig, fixtureKey, inferenceNonce, label, startFixture, type Fixture } from "../../../packages/connect/src/fixture.js";
import { ReviewGate, signSubmission, type ReviewRecord, type Unsigned } from "./gate.js";
import { serve } from "./server.js";
import { Store } from "./store.js";

const config: Readonly<ConnectConfig> = fixtureConfig;
/** A signed review request, and the inference receipt an agent would have recorded for it. */
export async function syntheticSubmission(fixture: Fixture, name: string, options: { passport?: keyof Fixture["passports"]; output?: 0 | 1 | null; now?: number } = {}) {
  const { passport = "valid", output = 1, now = Date.now() } = options;
  const inferenceExpiry = FIXTURE_LEDGER + 500, input = "00" + label("review-input/" + name).slice(2);
  const unsigned: Unsigned = { request_id: label("review/" + name), subject: fixture.subject, passport: fixture.passports[passport], content: label("review-text/" + name),
    expires_at: Math.floor(now / 1000) + 600, inference: { nonce: inferenceNonce(inferenceExpiry, name), input, expires_at: inferenceExpiry } };
  if (output !== null) {
    const action = await reviewAction(reviewTrust(config)!, { subject: unsigned.subject, passport: unsigned.passport, content: unsigned.content, request_id: unsigned.request_id, input });
    await addInference(fixture.state, { subject: unsigned.subject, nonce: unsigned.inference.nonce, action, input, expiresAt: inferenceExpiry }, { output });
  }
  return signSubmission(config, unsigned, fixtureKey("agent"));
}

export async function runDemo(print: (line: string) => void = console.log) {
  const fixture = await createFixtureState(), ledger = await startFixture(fixture.state), store = new Store(":memory:");
  let clock = 0;
  const gate = new ReviewGate(store, { config, endpoint: ledger.rpcUrl, mode: "fixture", retryMs: 1_000, now: () => Date.now() + clock,
    limits: { requestMs: 1_000, totalMs: 10_000, responseBytes: 1024 * 1024, attempts: 1, retryMs: 10 } });
  const app = await serve(gate), results: { step: string; status: number; state: string; reasons: string }[] = [];
  const post = async (step: string, body: unknown) => {
    const response = await fetch(app.url + "/reviews", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const record = await response.json() as ReviewRecord & { error?: string };
    const row = { step, status: response.status, state: record.error ?? record.state, reasons: record.decision?.reasons.join(", ") ?? "" };
    results.push(row);
    print(`${step.padEnd(42)} ${String(row.status).padEnd(4)} ${row.state.padEnd(16)} ${row.reasons}`);
  };
  try {
    print("Synthetic data on an offline fixture ledger. Nothing here is on Stellar.\n");
    const good = await syntheticSubmission(fixture, "good");
    await post("valid agent and approved inference", good);
    await post("the same request sent again", good);
    await post("same ID, other content, new signature", signSubmission(config, { ...good, content: label("swapped") }, fixtureKey("agent")));
    await post("signed by another key", signSubmission(config, (await syntheticSubmission(fixture, "forged")), fixtureKey("stranger")));
    await post("revoked passport", await syntheticSubmission(fixture, "revoked", { passport: "revoked" }));
    await post("inference decided against it", await syntheticSubmission(fixture, "negative", { output: 0 }));
    await post("no inference recorded", await syntheticSubmission(fixture, "absent", { output: null }));
    fixture.state.faults.authorized = "http-500";
    const waiting = await syntheticSubmission(fixture, "outage");
    await post("ledger RPC is failing", waiting);
    delete fixture.state.faults.authorized;
    clock += 2_000;
    await gate.retryDue();
    await post("the held request after recovery", waiting);
    print(`\nPublished in this application: ${store.published().length} of ${new Set(results.map(r => r.step)).size} submissions. No on-chain acceptance was made.`);
    return { results, published: store.published().length };
  } finally { await app.close(); await ledger.close(); store.close(); }
}
