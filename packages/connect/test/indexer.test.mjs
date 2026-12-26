// The index check against the real services/indexer API, over a database built by the real indexer from synthetic events.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { indexedPassport } from "../../../dist/packages/connect/src/indexer.js";
import { fixtureConfig } from "../../../dist/packages/connect/src/fixture.js";

const SERVE = `
import sqlite3, sys, tempfile, threading
sys.path.insert(0, '.')
from pathlib import Path
from api import server_for
from indexer import Indexer
from test_indexer import CONTRACT, RPC
from test_passport_events import OTHER, PASSPORT, event
path = Path(tempfile.mkdtemp()) / 'passport.db'
db = sqlite3.connect(path)
rpc = RPC()
rpc.events = [event(10, 1, 'passport_issued'), event(10, 2, 'passport_issued', OTHER), event(11, 1, 'passport_revoked')]
status = Indexer(db, CONTRACT, events='passport-v1').sync(rpc, 10, window=5)
db.close()
server = server_for(path, port=0)
threading.Thread(target=server.serve_forever, daemon=True).start()
print(server.server_port, CONTRACT, PASSPORT, OTHER, status['indexed_through'], flush=True)
sys.stdin.read()
`;

test("the published index API satisfies the corroboration contract", async () => {
  const child = spawn("python3", ["-c", SERVE], { cwd: fileURLToPath(new URL("../../../services/indexer", import.meta.url)), stdio: ["pipe", "pipe", "inherit"] });
  try {
    const line = await new Promise((done, reject) => { child.stdout.once("data", data => done(String(data))); child.once("exit", () => reject(new Error("index did not start"))); });
    const [port, contract, revoked, other, through] = line.trim().split(" ");
    const options = { url: new URL(`http://127.0.0.1:${port}`), maxLagLedgers: 5 }, ledger = Number(through) + 1;
    assert.deepEqual(await indexedPassport(options, contract, revoked, ledger), { indexed_through: Number(through), issued: true, revoked: true });
    assert.deepEqual(await indexedPassport(options, contract, other, ledger), { indexed_through: Number(through), issued: true, revoked: false });
    assert.equal((await indexedPassport(options, contract, "12".repeat(32), ledger)).issued, false);
    const code = expected => error => error.code === expected;
    await assert.rejects(indexedPassport(options, contract, other, ledger + 100), code("indexer_stale"));
    await assert.rejects(indexedPassport(options, fixtureConfig.registry.address, other, ledger), code("indexer_unavailable"), "an index of another contract");
    await assert.rejects(indexedPassport({ ...options, url: new URL("http://127.0.0.1:9") }, contract, other, ledger), code("indexer_unavailable"));
    await assert.rejects(indexedPassport({ ...options, maxBytes: 10 }, contract, other, ledger), code("indexer_unavailable"));
  } finally { child.stdin.end(); child.kill(); }
});
