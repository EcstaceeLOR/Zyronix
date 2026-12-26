/** Stable machine-readable reason codes. Codes are never renamed or reused; new ones may be added. */
export type Outcome = "allowed" | "denied" | "indeterminate";

const codes = {
  policy_satisfied: ["allowed", "The pinned registry evaluated the passport, certificate and issuer policy as satisfied in a live read.",
    "Act once, promptly, and record the request ID. The verdict covers only the observed ledger."],

  request_malformed: ["denied", "An identifier in the request is not in its canonical form.", "Correct the request. Do not retry it unchanged."],
  passport_not_found: ["denied", "The pinned registry holds no passport with this ID.", "Check the passport ID and the configured registry."],
  passport_revoked: ["denied", "The subject or controller revoked the passport. Revocation is permanent.", "A new passport is needed."],
  passport_expired: ["denied", "The observed ledger is at or past the passport's expiry.", "A new passport is needed."],
  subject_mismatch: ["denied", "The passport belongs to another subject.", "Use the passport issued to this subject."],
  controller_mismatch: ["denied", "The passport names a controller other than the configured one.", "Check the passport and the configuration."],
  model_mismatch: ["denied", "The passport covers a model commitment other than the configured one.", "Evaluate and certify the expected model."],
  benchmark_mismatch: ["denied", "The passport covers a benchmark commitment other than the configured one.", "Use a passport for the expected benchmark."],
  certificate_revoked: ["denied", "The issuer revoked the certificate behind the passport. Revocation is permanent.", "A new certificate and passport are needed."],
  certificate_expired: ["denied", "The certificate is older than the policy's maximum age.", "A new certificate and passport are needed."],
  profile_disabled: ["denied", "The issuer disabled the verification profile. Disablement is permanent.", "Wait for a new profile and a reviewed configuration change."],
  policy_not_satisfied: ["denied", "The live policy evaluation returned false for a reason the individual records do not explain.", "Inspect the records. Do not override the verdict."],
  inference_missing: ["denied", "The operation needs a request-bound inference and none is recorded for it.", "Record an inference for this exact request."],
  inference_mismatch: ["denied", "The recorded inference is bound to another action, input or model.", "Record an inference for this exact request."],
  inference_negative: ["denied", "The recorded inference decided against the operation.", "Do not perform the operation."],
  inference_consumed: ["denied", "The inference receipt was already spent.", "Record a new inference for a new request."],
  inference_expired: ["denied", "The observed ledger is at or past the inference deadline.", "Record a new inference for a new request."],
  inference_refused: ["denied", "The verifier would refuse to spend this receipt now, for example because its profile is disabled or too old.", "Inspect the inference profile and receipt."],

  historical_evidence_only: ["indeterminate", "Only historical evidence was supplied. It cannot show present authorization.", "Perform a live evaluation."],
  wrong_network: ["indeterminate", "The RPC serves a network other than the configured one.", "Fix the operator configuration."],
  contract_pin_unverified: ["indeterminate", "A configured contract is unavailable, archived, or runs code other than its pinned hash.", "Check the deployment against an independent source."],
  binding_mismatch: ["indeterminate", "The registry is bound to an issuer or policy other than the configured one.", "Check the deployment against an independent source."],
  policy_mismatch: ["indeterminate", "The on-chain policy differs from the configured profile, minimum or maximum age.", "Review the policy, then update the configuration deliberately."],
  unsupported_profile: ["indeterminate", "The profile is missing or uses a relation this configuration does not accept.", "Review the profile, then update the configuration deliberately."],
  unsupported_configuration: ["indeterminate", "The configuration lacks a component this evaluation needs.", "Complete the operator configuration."],
  state_archived: ["indeterminate", "A needed ledger entry is archived. Archived is not the same as revoked or missing.", "Restore the entry, then evaluate again."],
  response_malformed: ["indeterminate", "A dependency returned data that does not match the expected contract format.", "Treat the dependency as untrusted until it is understood."],
  dependency_timeout: ["indeterminate", "The ledger RPC did not answer in time.", "Retry later within a fixed limit."],
  dependency_unavailable: ["indeterminate", "The ledger RPC could not be reached or refused the read.", "Retry later within a fixed limit."],
  observation_stale: ["indeterminate", "The observed ledger is too old, or the reads span too many ledgers.", "Use an RPC that follows the network, then evaluate again."],
  conflicting_results: ["indeterminate", "Two sources disagree about the same credential.", "Investigate before retrying. Do not choose the favourable result."],
  indexer_unavailable: ["indeterminate", "The required event index could not be read.", "Restore the index, then evaluate again."],
  indexer_stale: ["indeterminate", "The required event index is behind or has a recorded gap.", "Let the index catch up or rebuild it."],
  internal_error: ["indeterminate", "The evaluation failed unexpectedly.", "Report the failure. Do not perform the operation."],
} as const satisfies Record<string, readonly [Outcome, string, string]>;

export type ReasonCode = keyof typeof codes;
export const REASON_CODES = Object.freeze(Object.keys(codes) as ReasonCode[]);
export const outcomeOf = (code: ReasonCode): Outcome => codes[code][0];
export function explainReason(code: ReasonCode) {
  const [outcome, meaning, next_step] = codes[code];
  return { code, outcome, meaning, next_step };
}

/** Thrown while reading. Carries a code only: raw dependency text is untrusted and is never copied out. */
export class ConnectError extends Error {
  constructor(readonly code: ReasonCode, options?: ErrorOptions) {
    super(codes[code][1], options);
    this.name = "ConnectError";
  }
}
