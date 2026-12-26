/** Pinned reads built on the existing protocol clients. Nothing here signs or submits. */
import { StrKey } from "@stellar/stellar-sdk";
import { ZyronixClient, address, hex, id } from "../../../sdk/typescript/src/index.js";
import { BlsClient, blsKeyValue, type BlsPackage } from "../../../sdk/typescript/src/bls.js";
import { PassportClient, type PassportExpectation } from "../../../sdk/typescript/src/passport.js";
import { DelegationClient } from "../../../sdk/typescript/src/delegation.js";
import { HorizonClient, HorizonError, horizonReceiptId, type HorizonRequest } from "../../../sdk/typescript/src/horizon.js";
import { ReviewClient, type ReviewRequest } from "../../../sdk/typescript/src/review.js";
import { delegationTrust, horizonTrust, passportTrust, reviewTrust, type ConnectConfig } from "./config.js";
import { ConnectError, type ReasonCode } from "./reasons.js";
import { ReadSession, type Limits } from "./transport.js";

export type Mode = "testnet" | "fixture";
/** How strong a piece of information is. Only `current_ledger_read` can feed an authorization decision. */
export type Classification = "current_ledger_read" | "indexed_observation" | "historical_evidence" |
  "integrity_only" | "mathematical_proof_verification" | "unavailable";

/** Exact messages thrown by our own clients. Anything else is reported by the stage that failed. */
const KNOWN: readonly (readonly [RegExp, ReasonCode])[] = [
  [/^Pinned BLS issuer WASM/, "contract_pin_unverified"],
  [/^Pinned (passport|delegation) binding mismatch|^Pinned review configuration mismatch/, "binding_mismatch"],
  [/^RPC is not Stellar Testnet/, "wrong_network"],
  [/require restoration/, "state_archived"],
  // A receipt ID covers the subject and nonce only, so a receipt for another action can be found under it.
  [/^Receipt disagrees with expected request/, "inference_mismatch"],
  [/^HostError|simulation result/, "dependency_unavailable"],
];
export function reasonFor(error: unknown): ReasonCode {
  for (let e = error, depth = 0; e instanceof Error && depth < 5; e = (e as Error).cause as Error, depth++) {
    if (e instanceof ConnectError) return e.code;
    if (e instanceof HorizonError && e.code === "RESTORE") return "state_archived";
    const known = KNOWN.find(([pattern]) => pattern.test((e as Error).message));
    if (known) return known[1];
    if (e instanceof HorizonError && e.code === "PIN" && !e.cause) return "contract_pin_unverified";
  }
  return "response_malformed";
}
async function typed<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (error) { throw new ConnectError(reasonFor(error), { cause: error }); }
}
const unsupported = () => new ConnectError("unsupported_configuration");

export class ConnectReader {
  readonly session: ReadSession;
  private readonly issuer: BlsClient;
  private readonly passports: PassportClient;

  constructor(readonly config: Readonly<ConnectConfig>, readonly endpoint: URL, limits?: Readonly<Limits>) {
    this.session = new ReadSession(endpoint, limits);
    this.issuer = new BlsClient(config.issuer.address, config.source, this.session.server);
    this.passports = new PassportClient(passportTrust(config), config.source, this.session.server);
  }

  /** Sequence and close time of the newest ledger this RPC reports. */
  tip = () => typed(async () => {
    // The session refuses any network other than Testnet.
    await this.session.server.getNetwork();
    // Looking up an unknown hash returns the tip and its close time in a few hundred bytes.
    // getLatestLedger also returns the whole ledger's metadata, over 700 KB on Testnet.
    const { latestLedger, latestLedgerCloseTime } = await this.session.server.getTransaction("0".repeat(64));
    const closed = Number(latestLedgerCloseTime);
    if (!Number.isSafeInteger(closed) || closed <= 0) throw new ConnectError("response_malformed");
    return { ledger: latestLedger, closed_at: closed };
  });
  /** Issuer and registry code hashes, plus the registry's stored issuer and policy. */
  checkBinding = () => typed(() => this.passports.assertBinding());
  private pinnedIssuer = () => this.issuer.assertIssuer(this.config.issuer.wasm);

  passport = (passport: string) => typed(() => this.passports.get(passport));
  /** The contract's own policy verdict. This package never replaces it with a local calculation. */
  authorized = (passport: string, expected: PassportExpectation) => typed(() => this.passports.authorized(passport, expected));

  certificate = (certificate: string) => typed(async () => {
    await this.pinnedIssuer();
    return this.issuer.blsCertificate(certificate);
  });
  policy = (policy: string) => typed(async () => {
    await this.pinnedIssuer();
    return this.issuer.blsPolicy(policy);
  });
  profile = (profile: string) => typed(async () => {
    await this.pinnedIssuer();
    const admission = await this.issuer.admission(profile);
    if (!admission) return null;
    const [variant] = Array.isArray(admission.relation) && admission.relation.length === 1 ? admission.relation : [];
    const relation = variant === "AtlasThreshold" ? "atlas16-bls12-381-threshold-v1" as const
      : variant === "ReferenceExact" ? "bls-reference-exact-v1" as const : null;
    if (!relation) throw new ConnectError("response_malformed");
    const { model_owner, benchmark_owner } = admission;
    for (const owner of [model_owner, benchmark_owner]) {
      if (!StrKey.isValidEd25519PublicKey(owner) && !StrKey.isValidContract(owner)) throw new ConnectError("response_malformed");
    }
    // The key itself is about 1.5 KB of curve points. Its digest identifies it.
    const key = await crypto.subtle.digest("SHA-256", Uint8Array.from(blsKeyValue(admission.key).toXDR()));
    return { relation, model_owner, benchmark_owner, model_commitment: admission.model_commitment,
      benchmark_commitment: admission.benchmark_commitment, circuit_digest: admission.circuit_digest,
      setup_digest: admission.setup_digest, key_xdr_sha256: hex(new Uint8Array(key)), active: await this.issuer.profileActive(profile) };
  });
  /** Pairing check under the key in the package. It says nothing about who admitted that key. */
  verifyProof = (proof: BlsPackage) => typed(async () => {
    await this.pinnedIssuer();
    return this.issuer.verifyPublic(proof, this.config.policy.relation);
  });

  delegation = (grant: string) => {
    const trust = delegationTrust(this.config);
    if (!trust) throw unsupported();
    return typed(() => new DelegationClient(trust, this.config.source, this.session.server).get(grant));
  };
  inference = (request: HorizonRequest) => {
    const trust = horizonTrust(this.config);
    if (!trust) throw unsupported();
    return typed(async () => ({ id: await horizonReceiptId(trust.profile, request),
      receipt: await new HorizonClient(trust, this.config.source, this.session.server).receipt(request) }));
  };
  /** Asks the verifier, by simulation only, whether it would spend this receipt now. That covers its
   * profile's active flag and maximum age, which no getter exposes. Nothing is submitted or spent. */
  inferenceSpendable = (request: HorizonRequest) => {
    const trust = horizonTrust(this.config);
    if (!trust) throw unsupported();
    return typed(async () => {
      const call = new ZyronixClient(trust.verifier, this.config.source, this.session.server);
      try {
        const value = await call.read("consume", id(await horizonReceiptId(trust.profile, request)), address(request.subject), id(request.action));
        if (value.type !== "scvVoid") throw new ConnectError("response_malformed");
        return true;
      } catch (error) {
        // Horizon errors 1 (missing) and 4 (denied) are the contract's refusals. Others are not verdicts.
        if (error instanceof Error && /^HostError: Error\(Contract, #[14]\)/.test(error.message)) return false;
        throw error;
      }
    });
  };
  review = (request: ReviewRequest) => {
    const trust = reviewTrust(this.config);
    if (!trust) throw unsupported();
    return typed(async () => {
      const client = new ReviewClient(trust, this.config.source, this.session.server);
      return { action: await client.action(request), acceptance: await client.receipt(request) };
    });
  };
  /** Code hashes and stored bindings of every configured contract. */
  deployment = () => typed(async () => {
    const review = reviewTrust(this.config), delegation = delegationTrust(this.config);
    if (review) return new ReviewClient(review, this.config.source, this.session.server).assertBinding();
    if (delegation) await new DelegationClient(delegation, this.config.source, this.session.server).assertBinding();
    else await this.passports.assertBinding();
    const { inference } = this.config;
    if (inference) await new BlsClient(inference.address, this.config.source, this.session.server).assertIssuer(inference.wasm);
  });
  transaction = (hash: string) => typed(async () => {
    await this.session.server.getNetwork();
    const found = await this.session.server.getTransaction(hash);
    return found.status === "NOT_FOUND" ? null : { status: found.status, ledger: found.ledger, created_at: Number(found.createdAt) };
  });
}
