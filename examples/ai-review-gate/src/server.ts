/** Loopback HTTP front for the gate. A demonstration, not a hardened public service. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { GateError, type ReviewGate, type ReviewRecord } from "./gate.js";

const MAX_BODY = 8 * 1024, MAX_ACTIVE = 32;
const STATUS = { accepted: 200, denied: 403, held: 202, received: 202, evaluating: 202, abandoned: 410 } as const;
const ERRORS = { malformed: 400, unauthenticated: 401, expired: 400, conflict: 409 } as const;

export async function serve(gate: ReviewGate, port = 0): Promise<{ url: string; server: Server; close(): Promise<void> }> {
  let active = 0;
  const server = createServer(async (request, response) => {
    const send = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store",
      "x-content-type-options": "nosniff" }).end(JSON.stringify(body));
    const reply = (record: ReviewRecord | null) => record ? send(STATUS[record.state], record) : send(404, { error: "not_found" });
    if (active >= MAX_ACTIVE) return void send(503, { error: "busy" });
    active++;
    try {
      const { port: bound } = server.address() as AddressInfo;
      // Refuse other hosts, so a web page cannot reach this service by DNS rebinding.
      if (request.headers.host !== `127.0.0.1:${bound}`) return void send(421, { error: "wrong_host" });
      const lookup = /^\/reviews\/(G[A-Z2-7]{55})\/([0-9a-f]{64})$/.exec(request.url ?? "");
      if (request.method === "GET" && lookup) return void reply(gate.record(lookup[1], lookup[2]));
      if (request.method !== "POST" || request.url !== "/reviews") return void send(404, { error: "not_found" });
      if (request.headers["content-type"] !== "application/json") return void send(415, { error: "expected_json" });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > MAX_BODY) return void send(413, { error: "too_large" }); chunks.push(chunk); }
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return void send(400, { error: "malformed" }); }
      reply(await gate.submit(body));
    } catch (error) {
      if (error instanceof GateError) send(ERRORS[error.code], { error: error.code });
      else if (!response.headersSent) send(500, { error: "internal_error" });
    } finally { active--; }
  });
  server.requestTimeout = 10_000;
  await new Promise<void>((ready, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", ready); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server,
    close: () => new Promise(done => { server.close(() => done()); server.closeAllConnections(); }) };
}
