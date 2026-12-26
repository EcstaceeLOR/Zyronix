// Regenerates connect-fixtures.json from the offline fixture ledger: node apps/website/connect-fixtures.mjs --write
import { readFileSync, writeFileSync } from "node:fs";
import { evaluateCapability } from "../../dist/packages/connect/src/index.js";
import { createFixtureState, fixtureConfig, startFixture } from "../../dist/packages/connect/src/fixture.js";

const NOW = Date.UTC(2026, 11, 26), path = new URL("connect-fixtures.json", import.meta.url);
const SCENARIOS = [
  ["valid", "Valid passport", "valid"], ["revoked", "Revoked passport", "revoked"], ["expired", "Expired passport", "expired"],
  ["certificate-revoked", "Certificate revoked by the issuer", "certificate_revoked"], ["other-model", "Passport for another model", "other_model"],
  ["disabled-profile", "Verification profile disabled", "valid", s => { s.profileActive = false; }],
  ["outage", "Ledger RPC unavailable", "valid", s => { s.faults.authorized = "http-500"; }],
  ["conflict", "Sources contradict each other", "certificate_revoked", s => { s.verdict = true; }],
];
export async function buildFixtures() {
  const scenarios = [];
  for (const [id, title, passport, arrange] of SCENARIOS) {
    const { state, passports, subject } = await createFixtureState();
    state.now = () => NOW;
    arrange?.(state);
    const ledger = await startFixture(state), request = { subject, passport: passports[passport] };
    try {
      scenarios.push({ id, title, request, decision: await evaluateCapability(request, { config: fixtureConfig, endpoint: ledger.rpcUrl, mode: "fixture", now: () => NOW,
        limits: { requestMs: 2_000, totalMs: 10_000, responseBytes: 1024 * 1024, attempts: 1, retryMs: 1 } }) });
    } finally { await ledger.close(); }
  }
  return JSON.stringify({ notice: "Synthetic decisions from the offline fixture ledger. Not Stellar data.", scenarios }, null, 1) + "\n";
}
if (process.argv[2] === "--write") writeFileSync(path, await buildFixtures());
export const committed = () => readFileSync(path, "utf8");
