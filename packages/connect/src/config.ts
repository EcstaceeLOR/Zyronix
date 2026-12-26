/** Operator configuration. Every pin must come from a source independent of the evidence being checked. */
import { Networks, StrKey } from "@stellar/stellar-sdk";
import { BLS_FR, type BlsRelation } from "../../../sdk/typescript/src/bls.js";
import type { DelegationTrust } from "../../../sdk/typescript/src/delegation.js";
import type { HorizonTrust } from "../../../sdk/typescript/src/horizon.js";
import type { PassportTrust } from "../../../sdk/typescript/src/passport.js";
import type { ReviewTrust } from "../../../sdk/typescript/src/review.js";

export const CONFIG_SCHEMA = "zyronix-connect-config-v1";
export interface ContractPin { address: string; wasm: string }
export interface ConnectConfig {
  schema: typeof CONFIG_SCHEMA;
  name: string;
  network: "testnet";
  /** Any valid account address. Used as the source of simulations; it never signs. */
  source: string;
  issuer: ContractPin;
  registry: ContractPin;
  policy: { id: string; profile: string; relation: BlsRelation; minimum: number; max_age_ledgers: number };
  /** What a passport must cover. Set by the relying application, never by the requester. */
  expect: { controller: string; model: string; benchmark: string };
  freshness: { max_age_seconds: number; max_ledger_spread: number };
  delegation?: ContractPin;
  inference?: ContractPin & { profile: string; key_digest: string; model: string };
  application?: ContractPin;
}

export class ConfigError extends Error {
  constructor(path: string, problem: string) {
    super(`Invalid configuration: ${path} ${problem}`);
    this.name = "ConfigError";
  }
}
type Fields = Record<string, unknown>;
function object(value: unknown, path: string, required: string, optional = ""): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConfigError(path, "must be an object");
  const names = required.split(" "), allowed = new Set([...names, ...optional.split(" ")]);
  for (const name of names) if (!Object.hasOwn(value, name)) throw new ConfigError(`${path}.${name}`, "is missing");
  // The unknown name is input, so it is not repeated in the message.
  if (Object.keys(value).some(name => !allowed.has(name))) throw new ConfigError(path, "has an unknown field");
  return value as Fields;
}
export const isDigest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && !/^0+$/.test(v);
export const isScalar = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && BigInt("0x" + v) < BLS_FR;
export const isAccount = (v: unknown): v is string => typeof v === "string" && StrKey.isValidEd25519PublicKey(v);
export const isContract = (v: unknown): v is string => typeof v === "string" && StrKey.isValidContract(v);
export const isIdentity = (v: unknown): v is string => isAccount(v) || isContract(v);
export const isLedger = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 0xffffffff;

function need(ok: boolean, path: string, problem: string) { if (!ok) throw new ConfigError(path, problem); }
function pin(value: unknown, path: string, extra = "") {
  const v = object(value, path, ("address wasm " + extra).trim());
  need(isContract(v.address), path + ".address", "must be a contract address");
  need(isDigest(v.wasm), path + ".wasm", "must be a 64-character lowercase SHA-256");
  return v;
}
function range(value: unknown, path: string, min: number, max: number) {
  need(Number.isInteger(value) && (value as number) >= min && (value as number) <= max, path, `must be an integer from ${min} to ${max}`);
}

export function parseConfig(input: unknown): Readonly<ConnectConfig> {
  const c = object(input, "config", "schema name network source issuer registry policy expect freshness",
    "delegation inference application");
  need(c.schema === CONFIG_SCHEMA, "config.schema", `must be ${CONFIG_SCHEMA}`);
  need(typeof c.name === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(c.name), "config.name", "must be a short lowercase name");
  need(c.network === "testnet", "config.network", "must be testnet; no other network is supported");
  need(isAccount(c.source), "config.source", "must be a public account address");
  const pins = [pin(c.issuer, "config.issuer"), pin(c.registry, "config.registry")];
  const p = object(c.policy, "config.policy", "id profile relation minimum max_age_ledgers");
  need(isDigest(p.id), "config.policy.id", "must be a policy ID");
  need(isDigest(p.profile), "config.policy.profile", "must be a profile ID");
  need(p.relation === "atlas16-bls12-381-threshold-v1" || p.relation === "bls-reference-exact-v1", "config.policy.relation", "is not supported");
  range(p.minimum, "config.policy.minimum", 0, p.relation === "bls-reference-exact-v1" ? 4 : 16);
  range(p.max_age_ledgers, "config.policy.max_age_ledgers", 1, 0xffffffff);
  const e = object(c.expect, "config.expect", "controller model benchmark");
  need(isIdentity(e.controller), "config.expect.controller", "must be a Stellar address");
  need(isScalar(e.model), "config.expect.model", "must be a commitment");
  need(isScalar(e.benchmark), "config.expect.benchmark", "must be a commitment");
  const f = object(c.freshness, "config.freshness", "max_age_seconds max_ledger_spread");
  range(f.max_age_seconds, "config.freshness.max_age_seconds", 5, 600);
  range(f.max_ledger_spread, "config.freshness.max_ledger_spread", 0, 100);
  if (c.delegation !== undefined) pins.push(pin(c.delegation, "config.delegation"));
  if (c.inference !== undefined) {
    const i = pin(c.inference, "config.inference", "profile key_digest model");
    need(isDigest(i.profile), "config.inference.profile", "must be a profile ID");
    need(isDigest(i.key_digest), "config.inference.key_digest", "must be a key digest");
    need(isScalar(i.model), "config.inference.model", "must be a commitment");
    pins.push(i);
  }
  if (c.application !== undefined) {
    pins.push(pin(c.application, "config.application"));
    need(c.delegation !== undefined && c.inference !== undefined, "config.application", "needs delegation and inference");
  }
  need(new Set(pins.map(v => v.address)).size === pins.length, "config", "must name distinct contracts");
  return deepFreeze(structuredClone(input)) as ConnectConfig;
}
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

export const passportTrust = (c: ConnectConfig): PassportTrust => ({
  registry: c.registry.address, registryWasm: c.registry.wasm, issuer: c.issuer.address, issuerWasm: c.issuer.wasm, policy: c.policy.id });
export const delegationTrust = (c: ConnectConfig): DelegationTrust | null => c.delegation
  ? { ...passportTrust(c), target: c.delegation.address, targetWasm: c.delegation.wasm } : null;
export const horizonTrust = (c: ConnectConfig): HorizonTrust | null => c.inference
  ? { network: Networks.TESTNET, verifier: c.inference.address, verifierWasm: c.inference.wasm, profile: c.inference.profile,
      keyDigest: c.inference.key_digest, model: c.inference.model } : null;
export function reviewTrust(c: ConnectConfig): ReviewTrust | null {
  if (!c.application || !c.delegation || !c.inference) return null;
  const only = ({ address, wasm }: ContractPin) => ({ address, wasm });
  return { application: c.application.address, applicationWasm: c.application.wasm, config: {
    verifier: only(c.inference), delegation: only(c.delegation), registry: only(c.registry), issuer: only(c.issuer),
    policy: c.policy.id, controller: c.expect.controller, evaluation_model: c.expect.model, benchmark: c.expect.benchmark,
    inference_model: c.inference.model, profile: c.inference.profile } };
}

/** The endpoint is operator configuration. It is never taken from a request, an agent or a document. */
export function parseEndpoint(value: string, label: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new ConfigError(label, "must be a URL"); }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  need(url.protocol === "https:" || (url.protocol === "http:" && loopback), label, "must use HTTPS, or HTTP on a loopback address");
  need(!url.username && !url.password && !url.hash, label, "must not contain credentials or a fragment");
  return url;
}
