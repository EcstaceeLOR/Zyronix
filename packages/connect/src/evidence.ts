/** Historical evidence. Integrity shows the bytes are the expected ones, and nothing about present authorization. */
export const CAPSULE_VERSION = "zyronix-review-evidence-capsule-v1";
/** From tools/evidence/README.md at commit 12fab1b. Obtain it independently of any capsule you receive. */
export const REVIEW_CAPSULE_SHA256 = "8664aa59d149e29fa107f11c8af4810034dd0a38d56687eef729f8ea4b5630ba";
export const MAX_EVIDENCE_BYTES = 17 * 1024 * 1024;

export interface IntegrityReport {
  classification: "integrity_only";
  status: "match" | "mismatch";
  sha256: string;
  bytes: number;
  proofs_verified: false;
  ledger_verified: false;
  authorization: "unknown";
}
async function sha256(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(data));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
export async function checkIntegrity(data: Uint8Array, expected: string): Promise<IntegrityReport> {
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error("Expected digest must be 64 lowercase hex characters");
  if (data.byteLength > MAX_EVIDENCE_BYTES) throw new Error("Evidence exceeds the size limit");
  const actual = await sha256(data);
  return { classification: "integrity_only", status: actual === expected ? "match" : "mismatch", sha256: actual,
    bytes: data.byteLength, proofs_verified: false, ledger_verified: false, authorization: "unknown" };
}

export interface CapsuleReport extends IntegrityReport { artifacts: { path: string; bytes: number; sha256: string }[] }
/** The capsule encoding is canonical, so a match with an independent digest fixes every byte in it. */
export async function inspectCapsule(data: Uint8Array, expected: string): Promise<CapsuleReport> {
  const report = await checkIntegrity(data, expected);
  // Contents of an unexpected file are not parsed or shown.
  if (report.status !== "match") return { ...report, artifacts: [] };
  const capsule = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  if (capsule.version !== CAPSULE_VERSION || !Array.isArray(capsule.artifacts)) throw new Error("Unsupported evidence format");
  return { ...report, artifacts: capsule.artifacts.map(({ path, bytes, sha256: digest }: Record<string, unknown>) =>
    ({ path: String(path), bytes: Number(bytes), sha256: String(digest) })) };
}

export interface RecordedTransaction { hash: string; name: string; status: "SUCCESS" | "FAILED"; ledger: number; exercise: string }
/** Transactions named in the published composite-review receipt. The caller must check the file's digest first. */
export function recordedTransactions(receipt: unknown): RecordedTransaction[] {
  const r = receipt as { version?: unknown; transactions?: Record<string, { hash: string; status: string; ledger: number }> };
  if (r?.version !== "zyronix-verified-review-testnet-v1" || !r.transactions) throw new Error("Unsupported evidence format");
  return Object.entries(r.transactions).map(([name, tx]) => {
    if (!/^[0-9a-f]{64}$/.test(tx.hash) || !Number.isInteger(tx.ledger) || (tx.status !== "SUCCESS" && tx.status !== "FAILED")) {
      throw new Error("Unsupported evidence format");
    }
    return { hash: tx.hash, name, status: tx.status, ledger: tx.ledger, exercise: "verified-review-testnet" };
  });
}
