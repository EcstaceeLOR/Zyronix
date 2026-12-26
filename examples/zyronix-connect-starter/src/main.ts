import { readFileSync } from "node:fs";
import { createFixtureState, fixtureConfig, startFixture } from "../../../packages/connect/src/fixture.js";
import { ZyronixGate, describe, testnetSettings } from "./client.js";

const print = (title: string, value: unknown) => console.log(`\n${title}\n${JSON.stringify(value, null, 2)}`);

export async function offline(output = print) {
  const { state, passports, subject, accepted } = await createFixtureState(), ledger = await startFixture(state);
  try {
    const gate = new ZyronixGate({ mode: "fixture", config: fixtureConfig, endpoint: ledger.rpcUrl });
    output("SYNTHETIC DATA. No network is used.", { subject });
    output("Passport", await gate.passport(passports.valid));
    output("Certificate", await gate.certificate(accepted.certificate));
    const summary: Record<string, { outcome: string; reasons: string[]; ran: boolean }> = {};
    for (const [name, passport] of Object.entries(passports)) {
      let ran = false;
      const { decision } = await gate.guard({ subject, passport }, async () => { ran = true; });
      summary[name] = { outcome: decision.outcome, reasons: decision.reasons, ran };
    }
    output("Would the protected operation run?", summary);
    state.faults.authorized = "http-500";
    output("While the ledger is unreachable", describe(await gate.evaluate({ subject, passport: passports.valid })));
    return summary;
  } finally { await ledger.close(); }
}

async function live() {
  const gate = new ZyronixGate(testnetSettings(process.env));
  const receipt = JSON.parse(readFileSync(new URL("../../../../docs/deployments/verified-review-testnet.json", import.meta.url), "utf8"));
  const { id: passport, certificate } = receipt.passports.first, { subject } = receipt.roles;
  print("LIVE READ-ONLY. Stellar Testnet", { deployment: gate.settings.config.name, endpoint: gate.settings.endpoint.origin });
  print("Passport", await gate.passport(passport));
  print("Certificate", await gate.certificate(certificate));
  print("Decision", describe(await gate.evaluate({ subject, passport })));
}

const [command = "offline", ...extra] = process.argv.slice(2);
if (process.argv[1]?.endsWith("main.js")) {
  try {
    if (extra.length || (command !== "offline" && command !== "testnet")) throw new Error("usage: main.js [offline | testnet]");
    await (command === "offline" ? offline() : live());
  } catch (error) { console.error(error instanceof Error ? error.message : "failed"); process.exitCode = 1; }
}
