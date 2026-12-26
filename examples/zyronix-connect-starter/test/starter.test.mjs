import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createFixtureState, fixtureConfig, startFixture } from "../../../dist/packages/connect/src/fixture.js";
import { ZyronixGate, testnetSettings } from "../../../dist/examples/zyronix-connect-starter/src/client.js";
import { offline } from "../../../dist/examples/zyronix-connect-starter/src/main.js";

const root = new URL("../../../", import.meta.url), main = "dist/examples/zyronix-connect-starter/src/main.js";

test("the offline demonstration runs the operation for the valid passport only", async () => {
  const summary = await offline(() => {});
  assert.deepEqual(Object.entries(summary).filter(([, v]) => v.ran).map(([name]) => name), ["valid"]);
  assert.equal(Object.keys(summary).length, 8);
});

test("the live demonstration needs an explicit network and never falls back to fixtures", () => {
  assert.throws(() => testnetSettings({}), /ZYRONIX_NETWORK=testnet/);
  assert.throws(() => testnetSettings({ ZYRONIX_NETWORK: "mainnet" }), /ZYRONIX_NETWORK=testnet/);
  assert.equal(testnetSettings({ ZYRONIX_NETWORK: "testnet" }).mode, "testnet");
  const run = spawnSync(process.execPath, [main, "testnet"], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.deepEqual([run.status, run.stdout], [1, ""]);
  // Nothing listens on this port. The result must say so, with no synthetic data in it.
  const down = spawnSync(process.execPath, [main, "testnet"], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, ZYRONIX_NETWORK: "testnet", ZYRONIX_RPC_URL: "http://127.0.0.1:9/" } });
  assert.equal(down.status, 0);
  assert.match(down.stdout, /dependency_unavailable/);
  assert.match(down.stdout, /"outcome": "indeterminate"/);
  assert.doesNotMatch(down.stdout, /synthetic|fixture|"found"/i);
});

test("missing records, unsupported parts and failures are different results", async () => {
  const fixture = await createFixtureState(), ledger = await startFixture(fixture.state);
  try {
    const gate = new ZyronixGate({ mode: "fixture", config: fixtureConfig, endpoint: ledger.rpcUrl });
    assert.equal((await gate.passport(fixture.passports.valid)).status, "found");
    assert.deepEqual(await gate.passport("ab".repeat(32)), { status: "not_found" });
    const { delegation: _d, application: _a, ...smaller } = fixtureConfig;
    assert.deepEqual(await new ZyronixGate({ mode: "fixture", config: smaller, endpoint: ledger.rpcUrl }).delegation(fixture.accepted.grant), { status: "unsupported", reason: "unsupported_configuration" });
    fixture.state.archived = true;
    assert.deepEqual(await gate.passport(fixture.passports.valid), { status: "unavailable", reason: "state_archived" });
  } finally { await ledger.close(); }
});

test("the example environment holds no secret and names every variable the code reads", () => {
  const example = readFileSync(new URL("examples/zyronix-connect-starter/.env.example", root), "utf8");
  assert.doesNotMatch(example, /\bS[A-Z2-7]{55}\b/);
  for (const name of readFileSync(new URL("examples/zyronix-connect-starter/src/client.ts", root), "utf8").match(/ZYRONIX_[A-Z_]+/g)) assert.ok(example.includes(name), name);
});
