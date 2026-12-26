#!/usr/bin/env node
/** Zyronix Connect MCP server over stdio. stdout carries only the protocol. */
import { readFileSync, statSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { DEFAULT_LIMITS, ConfigError, parseConfig, parseEndpoint, type ConnectConfig, type IndexerOptions } from "../../connect/src/index.js";
import { createFixtureState, fixtureConfig, startFixture } from "../../connect/src/fixture.js";
import { TOOL_NAMES, VERSION, createServer, type ServerOptions } from "./tools.js";

const USAGE = `zyronix-mcp ${VERSION} (read-only)
  --mode fixture              synthetic offline data
  --mode testnet              live reads from the pinned Testnet deployment
Operator environment, never settable by an agent:
  ZYRONIX_CONNECT_CONFIG      configuration file (default: the published review deployment)
  ZYRONIX_RPC_URL             Stellar RPC (default: https://soroban-testnet.stellar.org)
  ZYRONIX_RPC_TIMEOUT_MS      per-request timeout, 1000 to 30000
  ZYRONIX_INDEXER_URL         optional passport-v1 event index that every decision must agree with
  ZYRONIX_INDEXER_MAX_LAG     ledgers the index may be behind, default 60`;
const log = (entry: object) => process.stderr.write(JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");

function integer(name: string, fallback: number, min: number, max: number): number {
  const text = process.env[name];
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!/^[0-9]{1,6}$/.test(text) || value < min || value > max) throw new ConfigError(name, `must be an integer from ${min} to ${max}`);
  return value;
}
function configFile(): Readonly<ConnectConfig> {
  const path = process.env.ZYRONIX_CONNECT_CONFIG ?? new URL("../../../../packages/connect/config/testnet-verified-review.json", import.meta.url);
  if (statSync(path).size > 64 * 1024) throw new ConfigError("ZYRONIX_CONNECT_CONFIG", "is too large");
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch { throw new ConfigError("ZYRONIX_CONNECT_CONFIG", "is not readable JSON"); }
  return parseConfig(value);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") { process.stderr.write(USAGE + "\n"); return; }
  if (args.length !== 2 || args[0] !== "--mode" || (args[1] !== "fixture" && args[1] !== "testnet")) throw new ConfigError("arguments", "must be --mode fixture or --mode testnet");
  const mode = args[1];
  const limits = { ...DEFAULT_LIMITS, requestMs: integer("ZYRONIX_RPC_TIMEOUT_MS", DEFAULT_LIMITS.requestMs, 1_000, 30_000) };
  const options: ServerOptions = { mode, limits, log, config: fixtureConfig, endpoint: new URL("http://127.0.0.1/") };
  let stopFixture = async () => {};
  if (mode === "fixture") {
    const { state } = await createFixtureState(), fixture = await startFixture(state);
    options.endpoint = fixture.rpcUrl;
    stopFixture = fixture.close;
  } else {
    options.config = configFile();
    options.endpoint = parseEndpoint(process.env.ZYRONIX_RPC_URL ?? "https://soroban-testnet.stellar.org", "ZYRONIX_RPC_URL");
    if (process.env.ZYRONIX_INDEXER_URL !== undefined) {
      const indexer: IndexerOptions = { url: parseEndpoint(process.env.ZYRONIX_INDEXER_URL, "ZYRONIX_INDEXER_URL"),
        maxLagLedgers: integer("ZYRONIX_INDEXER_MAX_LAG", 60, 0, 100_000) };
      options.indexer = indexer;
    }
  }
  const server = createServer(options);
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 256 * 1024 });
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log({ event: "stopped", signal });
    const forced = setTimeout(() => process.exit(0), 2_000);
    forced.unref();
    await server.close().catch(() => {});
    await stopFixture().catch(() => {});
    process.exit(0);
  };
  process.once("SIGINT", () => void stop("SIGINT"));
  process.once("SIGTERM", () => void stop("SIGTERM"));
  await server.connect(transport);
  const closed = server.server.onclose;
  server.server.onclose = () => { closed?.(); void stop("closed"); };
  log({ event: "ready", mode, deployment: options.config.name, tools: TOOL_NAMES.length, writes: false });
}

main().catch(error => {
  // Configuration messages name the field, never the value.
  process.stderr.write((error instanceof ConfigError ? error.message : "The server could not start") + "\n" + USAGE + "\n");
  process.exit(2);
});
