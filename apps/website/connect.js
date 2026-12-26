import config from "../../packages/connect/config/testnet-verified-review.json";
import recorded from "./connect-fixtures.json";
import { evaluateCapability, parseDecision, permits } from "../../packages/connect/src/decision.js";
import { parseConfig } from "../../packages/connect/src/config.js";
import { REVIEW_CAPSULE_SHA256, checkIntegrity } from "../../packages/connect/src/evidence.js";
import { explainReason } from "../../packages/connect/src/reasons.js";

// Published by the signed Testnet exercise. Public identifiers, not credentials.
const EXAMPLE = { subject: "GBVGG3JL7VVFM4RPBOHGKPKLBFIGSJF7U6JWLXK6BFSWH5ZEBAKJTRAW", passport: "389bc8f2fb4db97d7ad51e0cfb0c7f682d956dce61f00d3eb5dbb853e2760505" };
const TONE = { allowed: "good", denied: "bad", indeterminate: "" };
const FILE_LIMIT = 17 * 1024 * 1024;

export function mountConnect({ renderFacts, clearFacts, status, release }) {
  const form = document.getElementById("connect-form"), evidence = document.getElementById("connect-evidence");
  const reasons = document.getElementById("connect-reasons"), button = document.getElementById("connect-run");
  const field = (name, owner = form) => owner.elements.namedItem(name);
  let serial = 0;

  function reset() {
    serial++;
    button.disabled = false;
    const live = field("mode").value === "testnet";
    for (const group of form.querySelectorAll("[data-connect-mode]")) {
      group.hidden = group.dataset.connectMode !== field("mode").value;
      for (const input of group.querySelectorAll("input")) input.disabled = group.hidden;
    }
    button.textContent = live ? "Evaluate on Testnet" : "Show decision";
    clearFacts("connect-facts");
    reasons.replaceChildren();
    reasons.hidden = true;
    status("connect-status", "Choose a source, then show a decision.");
  }
  function show(decision, usable) {
    const { observed } = decision, live = decision.source.mode === "testnet";
    renderFacts("connect-facts", [
      ["Outcome", decision.outcome],
      ["Data", live ? "Live read of Stellar Testnet" : "Synthetic fixture. No ledger was read."],
      ["Usable now", usable ? "Yes, until it expires" : decision.outcome === "allowed" ? "No. A saved decision expires, so evaluate again." : "No"],
      ["Passport status", decision.credential.status.replace("_", " ")],
      ["Observed ledgers", observed.from_ledger === null ? "None" : `${observed.from_ledger} to ${observed.to_ledger}`],
      ["Policy", decision.policy.id], ["Decision ID", decision.decision_id],
    ]);
    reasons.replaceChildren(...decision.reasons.map(code => {
      const item = document.createElement("li"), { meaning, next_step } = explainReason(code);
      item.textContent = `${code}: ${meaning} ${next_step}`;
      return item;
    }));
    reasons.hidden = false;
    status("connect-status", { allowed: "Allowed at the observed ledger.", denied: "Denied.", indeterminate: "Indeterminate. Treat this as a refusal." }[decision.outcome], TONE[decision.outcome]);
  }

  for (const { id, title } of recorded.scenarios) field("scenario").append(new Option(title, id));
  field("subject").value = EXAMPLE.subject;
  field("passport").value = EXAMPLE.passport;
  field("digest", evidence).value = REVIEW_CAPSULE_SHA256;
  reset();
  form.addEventListener("input", reset);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    reset();
    const current = serial, live = field("mode").value === "testnet";
    button.disabled = true;
    try {
      let decision, request;
      if (live) {
        request = { subject: field("subject").value.trim(), passport: field("passport").value.trim() };
        status("connect-status", "Reading Stellar Testnet…");
        document.getElementById("connect-status").focus({ preventScroll: true });
        decision = await evaluateCapability(request, { config: parseConfig(config), endpoint: new URL("https://soroban-testnet.stellar.org"), mode: "testnet" });
      } else {
        const scenario = recorded.scenarios.find(item => item.id === field("scenario").value);
        request = scenario.request;
        decision = await parseDecision(scenario.decision);
      }
      const usable = await permits(decision, request, decision.source.mode);
      if (current === serial) show(decision, usable);
    } catch {
      if (current === serial) status("connect-status", "No decision could be made. Treat this as a refusal.", "bad");
    } finally {
      if (current === serial) release(button);
    }
  });
  evidence.addEventListener("input", () => status("connect-evidence-status", ""));
  evidence.addEventListener("submit", async event => {
    event.preventDefault();
    const [file] = field("file", evidence).files, say = (text, tone) => status("connect-evidence-status", text, tone);
    if (!file || file.size > FILE_LIMIT) return say("Choose a file of up to 17 MiB.", "bad");
    try {
      const report = await checkIntegrity(new Uint8Array(await file.arrayBuffer()), field("digest", evidence).value.trim());
      if (report.status === "match") say("The bytes match. Integrity only: no proof, ledger or permission was checked.", "good");
      else say(`The bytes do not match. This file has SHA-256 ${report.sha256}`, "bad");
    } catch { say("Enter the expected SHA-256 as 64 lowercase hex characters.", "bad"); }
  });
  document.getElementById("privacy-clear").addEventListener("click", () => { evidence.reset(); field("digest", evidence).value = REVIEW_CAPSULE_SHA256; status("connect-evidence-status", ""); reset(); });
}
