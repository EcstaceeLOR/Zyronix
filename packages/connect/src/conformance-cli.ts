#!/usr/bin/env node
/** Runs the conformance suite against an adapter module, or against this library when none is given. */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runConformance, type ConformanceAdapter } from "./conformance.js";
import { evaluateCapability } from "./decision.js";
import { checkIntegrity } from "./evidence.js";

const LIMITS = { requestMs: 1_000, totalMs: 10_000, responseBytes: 1024 * 1024, attempts: 2, retryMs: 50 };
export const libraryAdapter: ConformanceAdapter = {
  name: "zyronix-connect",
  evaluate: ({ rpcUrl, indexerUrl, config, request }) => evaluateCapability(request, { config, endpoint: new URL(rpcUrl), mode: "fixture", limits: LIMITS,
    ...(indexerUrl ? { indexer: { url: new URL(indexerUrl), maxLagLedgers: 60, timeoutMs: 2_000 } } : {}) }),
  checkEvidence: async (data, expected) => ({ accepted: (await checkIntegrity(data, expected)).status === "match" }),
};

const USAGE = "usage: conformance-cli.js [--adapter MODULE.mjs] [--capsule CAPSULE.json] [--report REPORT.json]";
async function main() {
  const options: Record<string, string> = {}, args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    if (!["--adapter", "--capsule", "--report"].includes(args[i]) || !args[i + 1] || options[args[i]]) throw new Error(USAGE);
    options[args[i]] = args[i + 1];
  }
  const adapter = options["--adapter"] ? (await import(pathToFileURL(resolve(options["--adapter"])).href)).default as ConformanceAdapter : libraryAdapter;
  if (typeof adapter?.evaluate !== "function") throw new Error("The adapter module must export a default object with evaluate()");
  const report = await runConformance(adapter, options["--capsule"] ? readFileSync(options["--capsule"]) : undefined);
  for (const c of report.cases) if (c.status !== "passed") console.log(`${c.status.toUpperCase()} ${c.id}: expected ${c.expected}, got ${c.actual}`);
  console.log(`${report.adapter}: ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.not_applicable} not applicable`);
  console.log(report.notice);
  if (options["--report"]) writeFileSync(options["--report"], JSON.stringify(report, null, 2) + "\n");
  process.exitCode = report.conformant ? 0 : 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : "Conformance run failed"); process.exitCode = 2; });
}
