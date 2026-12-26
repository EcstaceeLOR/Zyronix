# Conformance suite

The suite checks how an integration behaves when evidence is valid, invalid or unavailable. **Passing is not a security audit or a certification.** It covers the listed behaviours on synthetic data only.

```sh
npm run build
python3 tools/evidence/evidence_capsule.py build > /tmp/capsule.json
npm run conformance -- --capsule /tmp/capsule.json --report /tmp/report.json
npm run conformance -- --adapter examples/ai-review-gate/conformance-adapter.mjs --capsule /tmp/capsule.json
```

The exit code is 0 when no case failed, 1 when one did and 2 for a usage error. Without `--capsule`, evidence cases are marked not applicable.

## Test your integration

Write a module that exports an adapter. Each case starts its own synthetic Stellar RPC on loopback HTTP, so the adapter can call an integration written in any language.

```js
export default {
  name: "my-application",
  // Required. Read through rpcUrl with these pins, and return your decision.
  async evaluate({ rpcUrl, indexerUrl, config, request }) {
    return { outcome: "allowed" | "denied" | "indeterminate", reasons: ["optional"] };
  },
  // Optional. Compare the bytes with the expected digest.
  async checkEvidence(data, expectedSha256) { return { accepted: false }; },
  // Optional. Needed for the application cases.
  async startApplication({ rpcUrl, config, addInference }) {
    return { submit: async (id, request) => ({ status: "" }), effects: async () => 0, stop: async () => {} };
  },
};
```

The [review gate adapter](../../examples/ai-review-gate/conformance-adapter.mjs) is a complete example.

## Cases

| Group | Covers |
| --- | --- |
| `valid` | A valid passport, a request-bound inference, an agreeing index, recovery from one transient error |
| `invalid` | Unknown, revoked, expired and mismatched passports; revoked and expired certificates; disabled profiles; replayed, expired, negative and mismatched inferences; malformed identifiers; wrong network, issuer, policy, relation and contract code |
| `operational` | Timeouts, dropped connections, HTTP and RPC errors, redirects, malformed and oversized responses, stale and archived state, contradictions, and an index that is unavailable, stale, incomplete or conflicting |
| `evidence` | Intact, altered, truncated and unsupported files |
| `application` | One effect per request, replays, concurrent duplicates, denials and outages |

A case passes only with the expected outcome. An integration that always refuses fails the valid cases. An exception also fails, because the caller gets no decision to act on. Reason names are advisory for other implementations and are reported as `reason_matched`.

The report uses the schema `zyronix-connect-conformance-report-v1`. The synthetic ledger is a small model of the contract rules, not a Soroban host, and it does not verify proofs.
