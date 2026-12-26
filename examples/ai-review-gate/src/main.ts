/** `demo` runs offline. `inspect-testnet` reads published deployment evidence and changes nothing. */
import { readFileSync } from "node:fs";
import { ConnectReader, evaluateCapability, historicalDecision, parseConfig, parseEndpoint } from "../../../packages/connect/src/index.js";
import { runDemo } from "./demo.js";

const load = (path: string) => JSON.parse(readFileSync(new URL("../../../../" + path, import.meta.url), "utf8"));
const [command = "demo", ...extra] = process.argv.slice(2);
if (extra.length || (command !== "demo" && command !== "inspect-testnet")) {
  console.error("usage: main.js [demo | inspect-testnet]");
  process.exitCode = 2;
} else if (command === "demo") await runDemo();
else {
  const config = parseConfig(load("packages/connect/config/testnet-verified-review.json"));
  const endpoint = parseEndpoint(process.env.ZYRONIX_RPC_URL ?? "https://soroban-testnet.stellar.org", "ZYRONIX_RPC_URL");
  const receipt = load("docs/deployments/verified-review-testnet.json"), { request } = receipt.requests.accepted;
  const capability = { subject: request.subject, passport: request.passport };
  const show = (title: string, value: unknown) => console.log(`\n${title}\n${JSON.stringify(value, null, 2)}`);
  const old = await historicalDecision(config, capability);
  show("From the published receipt alone", { outcome: old.outcome, reasons: old.reasons });
  try {
    const reader = new ConnectReader(config, endpoint), { action, acceptance } = await reader.review(request);
    show("On-chain acceptance recorded on 24 December 2026 (historical)", { action, accepted_at: acceptance?.accepted_at ?? null, observed: reader.session.observed() });
  } catch (error) { show("On-chain acceptance", { unavailable: (error as { code?: string }).code ?? "internal_error" }); }
  const now = await evaluateCapability(capability, { config, endpoint, mode: "testnet" });
  show("Would the same agent be allowed now?", { outcome: now.outcome, reasons: now.reasons, observed: now.observed });
}
