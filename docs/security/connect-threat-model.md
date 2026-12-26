# Zyronix Connect threat model

Scope: [packages/connect](../../packages/connect), the [MCP server](../connect/mcp-tools.md), and the [review gate](../connect/review-gate.md). The [protocol threat model](threat-model.md) still applies. This document was written with the code and has not been independently reviewed.

## Who is trusted

| Party | Trusted for |
| --- | --- |
| Operator | Configuration: pins, expected model, benchmark and controller, RPC address |
| Pinned contracts | Policy, revocation and expiry, at the observed ledger |
| RPC provider | Reporting ledger state honestly. **There is no light-client proof** |
| Event index | Nothing alone. It can hold a decision back |
| Agent, requester, evidence file, ledger metadata | Nothing |

## Threats

| Threat | Control | What remains |
| --- | --- | --- |
| Agent asks for a write or a shell | No such tool. The RPC wrapper exposes four read methods | An agent may have other tools |
| Prompt injection through returned data | Records are decoded to identifiers, numbers and flags. RPC error text becomes a fixed code | A client may still follow text from elsewhere |
| Agent misreports a result | Applications evaluate for themselves; `permits` checks the request, mode and expiry | An application that trusts the agent's word |
| Malformed or oversized arguments | Strict schemas, 256 KiB messages, 64 elements | Defects in the MCP SDK or schema library |
| Server-side request forgery | No tool takes a URL. Endpoints are operator-only, HTTPS or loopback, and redirects are refused | An operator can configure an internal HTTPS host |
| Resource exhaustion | Four active and 16 waiting calls; limits on time, attempts and response size | One client can use the whole allowance |
| Contract substitution | Code hashes and stored bindings checked in every evaluation | A wrong pin in the configuration |
| Policy substitution | The policy ID and its exact terms are both pinned | Same |
| Wrong network | The passphrase must be Testnet | Testnet can reset |
| Dishonest or stale RPC | Close-time and ledger-spread limits, contradiction checks, optional index | A consistent lie from the RPC. Run your own node |
| Stale, incomplete or hostile index | Must match the contract, network and lag limit. It can never produce `allowed` | It can cause refusals |
| Evidence tampering | SHA-256 from an independent source; contents of a mismatched file are not parsed | A digest supplied with the file proves nothing |
| Stolen passport ID | The review gate requires the subject's signature, bound to that application | Applications that skip authentication |
| Credential replay | Horizon receipts are checked as unspent; the gate stores request IDs | Read-only checks do not spend a receipt, so two applications can accept it |
| Old decision reused | Decisions expire, name their request and carry a digest | A digest is not a signature |
| State changes after the check | Short expiry; the verdict is read last | A window of seconds. On-chain consumption closes it |
| Fixture data mistaken for real | Explicit mode; `permits` checks it; no fallback after a failure | Copied output without its labels |
| Secrets in logs or errors | No secret is accepted. Logs hold tool names, codes and durations. Configuration errors do not repeat values | Your own logging |
| Private inputs disclosed | Tools take public identifiers and public proofs. A proof with extra fields is rejected before it is sent | Queries reveal to the RPC which records interest you |

## Not covered

- Compromise of the operator's machine, Node.js or an installed dependency.
- Soundness of the circuits, setups or contracts. Development setups permit forged proofs by whoever ran them.
- Public exposure of either server. Both are for local use.

Report vulnerabilities through [SECURITY.md](../../SECURITY.md).
