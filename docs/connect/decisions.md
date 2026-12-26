# Decisions and reason codes

`evaluateCapability` returns a decision with the schema `zyronix-connect-decision-v1`.

| Outcome | Meaning | What to do |
| --- | --- | --- |
| `allowed` | The pinned registry evaluated the policy as satisfied, and nothing contradicted it | Act once, before the decision expires |
| `denied` | The ledger gave a definite reason to refuse | Do not act or retry unchanged |
| `indeterminate` | Something could not be established | Do not act. A limited retry is reasonable |

A decision is `allowed` only if every check passes. Any trust problem makes it `indeterminate`, even if a denial was also seen, because a refusal from an unverified source is not a verdict either.

## What is checked

1. The request has canonical identifiers. Malformed requests are refused before any network use.
2. The RPC serves Testnet and its newest ledger is recent.
3. The issuer and registry run the pinned code, and the registry is bound to the pinned issuer and policy.
4. The passport names the requesting subject and the configured controller, model and benchmark. It is not revoked or expired.
5. The on-chain policy and profile are exactly the configured ones. The profile is active, and the certificate is unrevoked and recent enough.
6. If an inference is required, its receipt is bound to this exact request, and the verifier would still spend it. This is a simulation: nothing is spent.
7. If an event index is configured, it is current and does not contradict the ledger.
8. Last, the registry's own `authorized` call returns true.

## Fields

| Field | Contents |
| --- | --- |
| `decision_id` | SHA-256 over all other fields. It detects damage. It is not a signature |
| `outcome`, `reasons` | The result and its codes |
| `source` | `mode` is `testnet` or `fixture`; `evidence` is the kind of data used; `index` says whether an index agreed |
| `contracts`, `policy`, `request` | What was evaluated. A Core V2 policy cannot change, so its ID is also its version |
| `credential`, `inference` | Lifecycle status, certificate and ledgers |
| `observed` | Range of ledgers that answered, the newest close time and the evaluation time |
| `freshness.expires_at` | Unix seconds after which the decision permits nothing |
| `limitations` | Statements to keep with the decision |

Gate on `permits(decision, request, mode)`, not on `outcome` alone. It rejects decisions that are altered, expired, from the wrong mode or about another request. If decisions cross a trust boundary, sign or authenticate them yourself.

## Reason codes

Codes are stable and never reused. New ones may be added, so treat an unknown code as a refusal.

| Code | Outcome | Meaning |
| --- | --- | --- |
| `policy_satisfied` | allowed | The pinned registry evaluated the passport, certificate and issuer policy as satisfied in a live read. |
| `request_malformed` | denied | An identifier in the request is not in its canonical form. |
| `passport_not_found` | denied | The pinned registry holds no passport with this ID. |
| `passport_revoked` | denied | The subject or controller revoked the passport. Revocation is permanent. |
| `passport_expired` | denied | The observed ledger is at or past the passport's expiry. |
| `subject_mismatch` | denied | The passport belongs to another subject. |
| `controller_mismatch` | denied | The passport names a controller other than the configured one. |
| `model_mismatch` | denied | The passport covers a model commitment other than the configured one. |
| `benchmark_mismatch` | denied | The passport covers a benchmark commitment other than the configured one. |
| `certificate_revoked` | denied | The issuer revoked the certificate behind the passport. Revocation is permanent. |
| `certificate_expired` | denied | The certificate is older than the policy's maximum age. |
| `profile_disabled` | denied | The issuer disabled the verification profile. Disablement is permanent. |
| `policy_not_satisfied` | denied | The live policy evaluation returned false for a reason the individual records do not explain. |
| `inference_missing` | denied | The operation needs a request-bound inference and none is recorded for it. |
| `inference_mismatch` | denied | The recorded inference is bound to another action, input or model. |
| `inference_negative` | denied | The recorded inference decided against the operation. |
| `inference_consumed` | denied | The inference receipt was already spent. |
| `inference_expired` | denied | The observed ledger is at or past the inference deadline. |
| `inference_refused` | denied | The verifier would refuse to spend this receipt now, for example because its profile is disabled or too old. |
| `historical_evidence_only` | indeterminate | Only historical evidence was supplied. It cannot show present authorization. |
| `wrong_network` | indeterminate | The RPC serves a network other than the configured one. |
| `contract_pin_unverified` | indeterminate | A configured contract is unavailable, archived, or runs code other than its pinned hash. |
| `binding_mismatch` | indeterminate | The registry is bound to an issuer or policy other than the configured one. |
| `policy_mismatch` | indeterminate | The on-chain policy differs from the configured profile, minimum or maximum age. |
| `unsupported_profile` | indeterminate | The profile is missing or uses a relation this configuration does not accept. |
| `unsupported_configuration` | indeterminate | The configuration lacks a component this evaluation needs. |
| `state_archived` | indeterminate | A needed ledger entry is archived. Archived is not the same as revoked or missing. |
| `response_malformed` | indeterminate | A dependency returned data that does not match the expected contract format. |
| `dependency_timeout` | indeterminate | The ledger RPC did not answer in time. |
| `dependency_unavailable` | indeterminate | The ledger RPC could not be reached or refused the read. |
| `observation_stale` | indeterminate | The observed ledger is too old, or the reads span too many ledgers. |
| `conflicting_results` | indeterminate | Two sources disagree about the same credential. |
| `indexer_unavailable` | indeterminate | The required event index could not be read. |
| `indexer_stale` | indeterminate | The required event index is behind or has a recorded gap. |
| `internal_error` | indeterminate | The evaluation failed unexpectedly. |
