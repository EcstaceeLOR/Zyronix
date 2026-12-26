# Zyronix Connect

**Experimental, read-only and Stellar Testnet only.** Connect lets an application or AI agent check Zyronix evidence before it acts. It adds no contract and changes no protocol rule. No part of it has been independently reviewed.

| Part | Location | Purpose |
| --- | --- | --- |
| Library | [packages/connect](../../packages/connect) | Pinned reads, [decisions](decisions.md), evidence checks |
| MCP server | [packages/mcp-server](../../packages/mcp-server) | [Twelve read-only tools](mcp-tools.md) for AI agents |
| Starter | [examples/zyronix-connect-starter](../../examples/zyronix-connect-starter) | [Quickstart](quickstart.md) for your own application |
| Reference application | [examples/ai-review-gate](../../examples/ai-review-gate) | [A review gate](review-gate.md) with durable state |
| Conformance suite | [packages/connect/src/conformance.ts](../../packages/connect/src/conformance.ts) | [Checks](conformance.md) for any integration |

## How it fits together

```text
AI agent ── MCP (stdio) ──┐
your application ─────────┼─> packages/connect ─> existing TypeScript clients ─> operator's RPC ─> pinned contracts
reference application ────┘          └─> optional event index: can hold a decision, never allow one
```

- **The contracts decide policy.** The registry's `authorized` call gives the verdict. Connect reads the individual records only to explain a refusal or to notice a contradiction.
- **The operator sets every pin.** Contract addresses, code hashes, policy, expected model, benchmark and controller, and the RPC address come from configuration. A request or an agent cannot supply any of them.
- **Existing clients do the decoding.** Connect reuses the Core V2, passport, delegation, Horizon and review clients in [sdk/typescript](../../sdk/typescript).
- **Nothing is cached between evaluations.** Within one evaluation, the network passphrase and each contract's code hash are read once.

## Evidence is not permission

| Classification | What it shows | What it does not show |
| --- | --- | --- |
| `current_ledger_read` | A record or verdict from the pinned contracts at the observed ledger | Anything after that ledger |
| `mathematical_proof_verification` | A proof is valid under the key supplied with it | That the issuer admitted the key, or that its setup was sound |
| `integrity_only` | The bytes match an expected digest | That a proof is valid or a ledger accepted anything |
| `historical_evidence` | Something was recorded in the past | That it is authorized now |
| `indexed_observation` | An event index saw events | Authority: the ledger decides |
| `unavailable` | Nothing could be established | That the record is missing or revoked |

Every inspection reports `authorization: "unknown"`. Only a [decision](decisions.md) with the outcome `allowed` permits an operation.

## Limits

- Testnet, development setups and synthetic data only.
- Separate reads are not one atomic snapshot. For one-time use enforced on the ledger, use the [verified review contract](../verified-review.md).
- Sessions, signing, submission and SEP-10 or SEP-45 sign-in are out of scope.
- The packages are not published to npm. Use them from this repository.

See the [threat model](../security/connect-threat-model.md).
