// The documentation must describe what the code does.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { REASON_CODES, explainReason, outcomeOf } from "../../../dist/packages/connect/src/index.js";
import { TOOL_NAMES } from "../../../dist/packages/mcp-server/src/tools.js";

const root = new URL("../../../", import.meta.url), read = path => readFileSync(new URL(path, root), "utf8");
test("every reason code is documented with its real outcome and meaning", () => {
  const rows = [...read("docs/connect/decisions.md").matchAll(/^\| `([a-z_]+)` \| (allowed|denied|indeterminate) \| (.+) \|$/gm)];
  assert.deepEqual(rows.map(([, code, outcome, meaning]) => [code, outcome, meaning]), REASON_CODES.map(code => [code, outcomeOf(code), explainReason(code).meaning]));
});
test("every tool is documented, and no other", () => {
  const listed = [...read("docs/connect/mcp-tools.md").matchAll(/^\| `(zyronix_[a-z_]+)` \|/gm)].map(([, name]) => name);
  assert.deepEqual(listed.sort(), [...TOOL_NAMES].sort());
});
test("Connect documents have working relative links and headings", () => {
  const files = [...readdirSync(new URL("docs/connect/", root)).map(name => "docs/connect/" + name), "docs/security/connect-threat-model.md", "packages/connect/README.md",
    "packages/mcp-server/README.md", "examples/zyronix-connect-starter/README.md", "examples/ai-review-gate/README.md"];
  for (const file of files) for (const [, target] of read(file).replace(/```[\s\S]*?```/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https:/.test(target)) continue;
    const url = new URL(target, new URL(file, root));
    assert.ok(existsSync(new URL(url.pathname, "file://")), `${file} -> ${target}`);
    if (!url.hash) continue;
    const headings = [...readFileSync(new URL(url.pathname, "file://"), "utf8").matchAll(/^#+ (.+)$/gm)].map(([, h]) => h.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-"));
    assert.ok(headings.includes(url.hash.slice(1)), `${file} -> ${target}`);
  }
});
