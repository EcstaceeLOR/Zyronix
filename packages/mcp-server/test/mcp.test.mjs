import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createFixtureState, fixtureConfig, label, startFixture } from "../../../dist/packages/connect/src/fixture.js";
import { parseDecision } from "../../../dist/packages/connect/src/index.js";
import { TOOL_NAMES } from "../../../dist/packages/mcp-server/src/tools.js";

const root = new URL("../../../", import.meta.url), main = fileURLToPath(new URL("dist/packages/mcp-server/src/main.js", root));
const execute = JSON.parse(readFileSync(new URL("docs/deployments/verified-review-testnet.json", root), "utf8")).transactions.execute;
const proof = JSON.parse(readFileSync(new URL("tools/verify/fixtures/bls-atlas16/vector.json", root), "utf8"));

async function connect(args = ["--mode", "fixture"], env = {}) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [main, ...args], env: { PATH: process.env.PATH, ...env }, stderr: "pipe" });
  const client = new Client({ name: "zyronix-test", version: "1.0.0" });
  let stderr = "";
  transport.stderr.on("data", chunk => { stderr += chunk; });
  await client.connect(transport);
  return { client, transport, call: (name, input = {}) => client.callTool({ name, arguments: input }), logs: () => stderr };
}
/** The real server process, pointed at a fixture ledger the test controls. It believes it is in Testnet mode. */
async function controlled(run, extra = () => ({})) {
  const fixture = await createFixtureState(), ledger = await startFixture(fixture.state);
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const directory = mkdtempSync(join(tmpdir(), "zyronix-mcp-")), path = join(directory, "config.json");
  writeFileSync(path, JSON.stringify(fixtureConfig));
  const session = await connect(["--mode", "testnet"], { ZYRONIX_CONNECT_CONFIG: path, ZYRONIX_RPC_URL: ledger.rpcUrl.href, ZYRONIX_RPC_TIMEOUT_MS: "1000", ...extra(ledger) });
  try { return await run({ ...fixture, ledger, ...session }); } finally { await session.client.close(); await ledger.close(); rmSync(directory, { recursive: true }); }
}
const inferenceInput = ({ inference }) => ({ subject: inference.subject, nonce: inference.nonce, action: inference.action, input: inference.input, expires_at: inference.expiresAt });

test("every tool is discoverable, described, strict and marked read-only", async () => {
  const { client } = await connect();
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [...TOOL_NAMES].sort());
    for (const tool of tools) {
      assert.ok(tool.description.length > 40, tool.name);
      assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.destructiveHint], [true, false], tool.name);
      assert.equal(tool.inputSchema.additionalProperties, false, tool.name + " accepts unknown fields");
      assert.ok(tool.outputSchema, tool.name);
      for (const field of Object.keys(tool.inputSchema.properties ?? {})) {
        assert.doesNotMatch(field, /(^|_)(url|rpc|endpoint|path|file|secret|seed|private|key|command)(_|$)/i, `${tool.name}.${field}`);
      }
    }
    assert.match(client.getInstructions(), /indeterminate.*refusal/s);
  } finally { await client.close(); }
});

test("each reader returns classified evidence with unknown authorization", async () => {
  const { passports, subject, accepted } = await createFixtureState(), { client, call } = await connect();
  const { review } = accepted;
  const inputs = {
    zyronix_get_certificate: { certificate: accepted.certificate }, zyronix_get_passport: { passport: passports.valid }, zyronix_get_verification_profile: {},
    zyronix_get_policy: {}, zyronix_get_delegation: { grant: accepted.grant }, zyronix_get_inference_receipt: inferenceInput(accepted),
    zyronix_get_review_acceptance: review, zyronix_get_transaction_evidence: { hash: execute.hash }, zyronix_inspect_deployment: {},
  };
  try {
    for (const [name, input] of Object.entries(inputs)) {
      const { structuredContent: value, content, isError } = await call(name, input);
      assert.ok(!isError, name + " " + JSON.stringify(value));
      assert.deepEqual([value.schema, value.mode, value.authorization, value.network], ["zyronix-connect-observation-v1", "fixture", "unknown", "testnet"], name);
      assert.ok(value.data && ["found", "verified"].includes(value.status), name);
      assert.ok(value.limitations.some(l => /Synthetic/.test(l)) && value.limitations.some(l => /does not establish/.test(l)), name);
      assert.deepEqual(JSON.parse(content[0].text), value, "text and structured results agree");
    }
    const get = async (name, input) => (await call(name, input)).structuredContent;
    assert.equal((await get("zyronix_get_review_acceptance", review)).classification, "historical_evidence");
    const evidence = await get("zyronix_get_transaction_evidence", { hash: execute.hash });
    assert.deepEqual([evidence.classification, evidence.data.recorded.ledger], ["integrity_only", execute.ledger]);
    assert.equal((await get("zyronix_get_inference_receipt", inputs.zyronix_get_inference_receipt)).data.spendable_now, false);
    for (const [name, field] of [["certificate", "certificate"], ["passport", "passport"], ["policy", "policy"], ["verification_profile", "profile"], ["delegation", "grant"]]) {
      const missing = await get("zyronix_get_" + name, { [field]: label("absent") });
      assert.deepEqual([missing.status, missing.data], ["not_found", null], name);
    }
    assert.equal((await get("zyronix_get_transaction_evidence", { hash: label("absent") })).status, "not_found");
    const unsupported = await get("zyronix_verify_public_proof", { proof });
    assert.deepEqual([unsupported.status, unsupported.classification], ["unsupported", "unavailable"], "the fixture never claims to verify a proof");
    assert.equal(subject, review.subject);
  } finally { await client.close(); }
});

test("only the evaluation tool decides, and it returns a checkable decision", async () => {
  const { passports, subject, accepted } = await createFixtureState(), { client, call } = await connect();
  const evaluate = async input => (await call("zyronix_evaluate_capability", input)).structuredContent;
  try {
    const good = await evaluate({ subject, passport: passports.valid });
    assert.equal(good.decision.outcome, "allowed");
    await parseDecision(good.decision);
    assert.match(good.decision.limitations[0], /Synthetic/);
    const { subject: _, ...spent } = inferenceInput(accepted);
    const replayed = await evaluate({ subject, passport: passports.valid, inference: spent });
    assert.deepEqual([replayed.decision.outcome, replayed.decision.reasons], ["denied", ["inference_consumed"]]);
    assert.equal(replayed.explanation[0].code, "inference_consumed");
    const { structuredContent } = await call("zyronix_explain_verification_status", { codes: ["state_archived"] });
    assert.deepEqual(structuredContent.reasons.map(r => [r.code, r.outcome]), [["state_archived", "indeterminate"]]);
  } finally { await client.close(); }
});

test("invalid parameters are refused without touching the ledger", () => controlled(async ({ call, ledger, passports, subject }) => {
  const id = passports.valid;
  for (const [name, input] of [
    ["zyronix_get_passport", {}], ["zyronix_get_passport", { passport: id.slice(1) }], ["zyronix_get_passport", { passport: id.toUpperCase() }],
    ["zyronix_get_passport", { passport: "0".repeat(64) }], ["zyronix_get_passport", { passport: id, rpc_url: "http://169.254.169.254/" }],
    ["zyronix_get_passport", { passport: ["a"] }], ["zyronix_get_certificate", { certificate: "../../../etc/passwd" }], ["zyronix_get_policy", { policy: "x".repeat(100_000) }],
    ["zyronix_evaluate_capability", { subject: "G" + "A".repeat(55), passport: id }], ["zyronix_evaluate_capability", { subject, passport: id, outcome: "allowed" }],
    ["zyronix_get_inference_receipt", { subject, nonce: id, action: id, input: "f".repeat(64), expires_at: 1 }], ["zyronix_explain_verification_status", { codes: ["made_up"] }],
    ["zyronix_verify_public_proof", { proof: { rows: Array(5_000).fill(1) } }],
  ]) {
    const result = await call(name, input).catch(error => ({ isError: true, rejected: error }));
    assert.equal(result.isError, true, `${name} ${JSON.stringify(input).slice(0, 80)}`);
  }
  await assert.rejects(async () => { const r = await call("zyronix_submit_transaction", {}); if (r.isError) throw new Error("unknown tool"); });
  assert.deepEqual(ledger.calls, []);
}));

test("dependency failures are coded, bounded and free of remote text", () => controlled(async ({ call, state, passports, subject, logs }) => {
  for (const [fault, reason] of [["http-500", "dependency_unavailable"], ["hang", "dependency_timeout"], ["oversized", "response_malformed"], ["rpc-error", "dependency_unavailable"], ["redirect", "dependency_unavailable"]]) {
    state.faults.get = fault;
    const { isError, structuredContent: value } = await call("zyronix_get_passport", { passport: passports.valid });
    assert.deepEqual([isError, value.status, value.classification, value.reason, value.data], [true, "unavailable", "unavailable", reason, null], fault);
    assert.doesNotMatch(JSON.stringify(value), /IGNORE|127\.0\.0\.1|synthetic outage/, fault);
    assert.equal((await call("zyronix_evaluate_capability", { subject, passport: passports.valid })).structuredContent.decision.outcome, "indeterminate", fault);
  }
  delete state.faults.get;
  state.passphrase = "Public Global Stellar Network ; September 2015";
  assert.equal((await call("zyronix_get_passport", { passport: passports.valid })).structuredContent.reason, "wrong_network");
  assert.ok(!logs().includes(passports.valid) && !logs().includes(subject), "identifiers stay out of the log");
  assert.doesNotMatch(logs(), /IGNORE/);
}));

test("a configured index must agree with every decision", () => controlled(async ({ call, state, passports, subject }) => {
  const outcome = async () => { const { decision } = (await call("zyronix_evaluate_capability", { subject, passport: passports.valid })).structuredContent; return [decision.outcome, decision.reasons[0]]; };
  assert.deepEqual(await outcome(), ["allowed", "policy_satisfied"]);
  state.index.mode = "conflict";
  assert.deepEqual(await outcome(), ["indeterminate", "conflicting_results"]);
  state.index.mode = "unavailable";
  assert.deepEqual(await outcome(), ["indeterminate", "indexer_unavailable"]);
}, ledger => ({ ZYRONIX_INDEXER_URL: ledger.indexerUrl.href })));

test("concurrent calls are bounded and all answered", () => controlled(async ({ call, passports, subject }) => {
  const results = await Promise.all(Array.from({ length: 40 }, () => call("zyronix_evaluate_capability", { subject, passport: passports.valid })));
  const allowed = results.filter(r => r.structuredContent?.decision.outcome === "allowed").length, busy = results.filter(r => r.isError).length;
  assert.equal(allowed + busy, 40);
  assert.ok(allowed >= 20 && busy > 0, `${allowed} allowed, ${busy} busy`);
}));

test("stdout carries only protocol messages and the process stops with its client", async () => {
  const child = spawn(process.execPath, [main, "--mode", "fixture"], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH } });
  let out = "", err = "";
  child.stdout.on("data", chunk => { out += chunk; });
  child.stderr.on("data", chunk => { err += chunk; });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } } }) + "\n");
  child.stdin.write("this is not json\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "zyronix_explain_verification_status", arguments: { codes: ["policy_satisfied"] } } }) + "\n");
  for (let i = 0; i < 100 && out.split("\n").length < 3; i++) await new Promise(done => setTimeout(done, 50));
  child.stdin.end();
  const code = await new Promise(done => child.once("exit", done));
  assert.equal(code, 0);
  const lines = out.trim().split("\n").map(line => JSON.parse(line));
  assert.ok(lines.every(line => line.jsonrpc === "2.0") && lines.some(line => line.id === 2 && line.result));
  assert.match(err, /"event":"ready"/);
  assert.match(err, /"writes":false/);
});

test("SIGTERM stops the server cleanly", async () => {
  const child = spawn(process.execPath, [main, "--mode", "fixture"], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH } });
  await new Promise(done => child.stderr.once("data", done));
  child.kill("SIGTERM");
  assert.equal(await new Promise(done => child.once("exit", done)), 0);
});

test("unsafe operator settings stop the server before it starts", () => {
  const run = (args, env = {}) => spawnSync(process.execPath, [main, ...args], { encoding: "utf8", input: "", env: { PATH: process.env.PATH, ...env } });
  for (const [args, env] of [[[]], [["--mode", "mainnet"]], [["--mode", "testnet", "--sign"]], [["--mode", "testnet"], { ZYRONIX_RPC_URL: "http://169.254.169.254/" }],
    [["--mode", "testnet"], { ZYRONIX_RPC_URL: "https://user:hunter2@example.org" }], [["--mode", "testnet"], { ZYRONIX_RPC_TIMEOUT_MS: "0" }],
    [["--mode", "testnet"], { ZYRONIX_CONNECT_CONFIG: fileURLToPath(new URL("package.json", root)) }]]) {
    const { status, stdout, stderr } = run(args, env);
    assert.deepEqual([status, stdout], [2, ""], JSON.stringify(args));
    assert.doesNotMatch(stderr, /hunter2|169\.254/, "values are not echoed");
  }
});

test("the server source has no signing, submission, shell or dynamic file access", () => {
  const sources = ["packages/mcp-server/src/main.ts", "packages/mcp-server/src/tools.ts", ...["reader", "decision", "transport", "indexer", "config", "evidence", "reasons"].map(f => `packages/connect/src/${f}.ts`)];
  for (const path of sources) {
    assert.doesNotMatch(readFileSync(new URL(path, root), "utf8"), /sendTransaction\(|\.sign\(|fromSecret|child_process|\beval\(|new Function|writeFile/, path);
  }
});
