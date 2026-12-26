# AI review gate

A reference application that checks an AI agent before publishing its synthetic review. See the [guide](../../docs/connect/review-gate.md).

| File | Purpose |
| --- | --- |
| [src/gate.ts](src/gate.ts) | Authentication, evaluation, retries |
| [src/store.ts](src/store.ts) | Request states and the publication, in SQLite |
| [src/server.ts](src/server.ts) | Loopback HTTP |
| [conformance-adapter.mjs](conformance-adapter.mjs) | Runs the [conformance suite](../../docs/connect/conformance.md) against it |
