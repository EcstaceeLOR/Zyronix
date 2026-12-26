/** Durable request state. The protected effect commits in the same transaction as acceptance. */
import { DatabaseSync } from "node:sqlite";

export type State = "received" | "evaluating" | "held" | "accepted" | "denied" | "abandoned";
/** Every permitted change of state. Accepted, denied and abandoned are final. */
export const TRANSITIONS: Readonly<Record<State, readonly State[]>> = {
  received: ["evaluating"], held: ["evaluating", "abandoned"], evaluating: ["accepted", "denied", "held", "abandoned"],
  accepted: [], denied: [], abandoned: [],
};
export interface Row {
  subject: string; request_id: string; digest: string; body: string; state: State; attempts: number;
  next_attempt_at: number; lease_until: number; decision: string | null; created_at: number; updated_at: number;
}

export class Store {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS requests (
        subject TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('received','evaluating','held','accepted','denied','abandoned')),
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0,
        decision TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (subject, request_id)) STRICT;
      CREATE TABLE IF NOT EXISTS published (
        subject TEXT NOT NULL, request_id TEXT NOT NULL, content TEXT NOT NULL, decision_id TEXT NOT NULL, published_at INTEGER NOT NULL,
        PRIMARY KEY (subject, request_id), FOREIGN KEY (subject, request_id) REFERENCES requests) STRICT;`);
  }
  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = work(); this.db.exec("COMMIT"); return value; } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  get(subject: string, requestId: string): Row | null {
    return (this.db.prepare("SELECT * FROM requests WHERE subject=? AND request_id=?").get(subject, requestId) as Row | undefined) ?? null;
  }
  /** Returns the stored row, and whether this call created it. */
  register(row: Pick<Row, "subject" | "request_id" | "digest" | "body">, now: number): { row: Row; created: boolean } {
    return this.transaction(() => {
      const { changes } = this.db.prepare(`INSERT INTO requests (subject,request_id,digest,body,state,next_attempt_at,created_at,updated_at)
        VALUES (?,?,?,?,'received',?,?,?) ON CONFLICT DO NOTHING`).run(row.subject, row.request_id, row.digest, row.body, now, now, now);
      return { row: this.get(row.subject, row.request_id)!, created: Number(changes) === 1 };
    });
  }
  /** Take the only evaluation slot for a request. The attempt number is a fence against a slow earlier worker. */
  claim(subject: string, requestId: string, now: number, leaseMs: number): number | null {
    const { changes } = this.db.prepare(`UPDATE requests SET state='evaluating', attempts=attempts+1, lease_until=?, updated_at=?
      WHERE subject=? AND request_id=? AND state IN ('received','held') AND next_attempt_at<=?`).run(now + leaseMs, now, subject, requestId, now);
    return Number(changes) === 1 ? this.get(subject, requestId)!.attempts : null;
  }
  /** Finish an evaluation. `publish` is the side effect: it exists if and only if the request is accepted. */
  finish(subject: string, requestId: string, attempt: number, to: Exclude<State, "received" | "evaluating">,
    detail: { decision: string | null; nextAttemptAt?: number; publish?: { content: string; decisionId: string } }, now: number): boolean {
    if (!TRANSITIONS.evaluating.includes(to) || (to === "accepted") !== Boolean(detail.publish)) throw new Error("Invalid transition");
    return this.transaction(() => {
      const { changes } = this.db.prepare(`UPDATE requests SET state=?, decision=COALESCE(?,decision), next_attempt_at=?, lease_until=0, updated_at=?
        WHERE subject=? AND request_id=? AND state='evaluating' AND attempts=?`)
        .run(to, detail.decision, detail.nextAttemptAt ?? now, now, subject, requestId, attempt);
      if (Number(changes) !== 1) return false;
      if (detail.publish) this.db.prepare("INSERT INTO published VALUES (?,?,?,?,?)").run(subject, requestId, detail.publish.content, detail.publish.decisionId, now);
      return true;
    });
  }
  /** A process that died while evaluating leaves an expired lease. Nothing was published, so holding it is safe. */
  recover(now: number): number {
    return Number(this.db.prepare("UPDATE requests SET state='held', lease_until=0, next_attempt_at=?, updated_at=? WHERE state='evaluating' AND lease_until<=?").run(now, now, now).changes);
  }
  due(now: number, limit = 20): Row[] {
    return this.db.prepare("SELECT * FROM requests WHERE state IN ('received','held') AND next_attempt_at<=? ORDER BY next_attempt_at LIMIT ?").all(now, limit) as unknown as Row[];
  }
  published(): { subject: string; request_id: string; content: string; decision_id: string; published_at: number }[] {
    return this.db.prepare("SELECT * FROM published ORDER BY published_at").all() as never;
  }
  close() { this.db.close(); }
}
