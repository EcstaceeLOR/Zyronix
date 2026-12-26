# Reference application: AI review gate

A document-processing agent asks to publish a review. The [application](../../examples/ai-review-gate) checks the agent before it publishes anything. All data is synthetic, and the "publication" is a row in a local database.

```sh
npm ci --ignore-scripts
npm run build
npm run review-gate:demo
```

The demonstration runs offline over loopback HTTP: an accepted request, a replay, a changed request, a forged signature, a revoked passport, a negative inference, a missing inference, and an outage followed by recovery.

To read the published Testnet deployment instead, without changing anything:

```sh
node dist/examples/ai-review-gate/src/main.js inspect-testnet
```

It shows a real past acceptance, then evaluates the same agent now. The expected answer is `denied`.

## What happens to a request

1. **Authenticate.** The subject signs the request ID, passport, content commitment, deadline and inference reference. The signature also names this application, so it cannot be reused at another. A bad signature leaves no record.
2. **Record once.** The subject and request ID are the key. Repeating a request returns the stored record. Reusing an ID with other content is a conflict.
3. **Bind the inference.** The application derives the action from the request itself, so an inference for other content does not match.
4. **Evaluate** with [Connect](decisions.md). An inference is always required.
5. **Publish and accept in one database transaction**, or do neither.

| State | Next states |
| --- | --- |
| `received` | `evaluating` |
| `evaluating` | `accepted`, `denied`, `held`, `abandoned` |
| `held` | `evaluating`, `abandoned` |
| `accepted`, `denied`, `abandoned` | None |

An `indeterminate` decision holds the request. It is retried up to five times with a doubling delay, and abandoned after that or at its deadline. If the process stops during an evaluation, its lease expires and the request is held again. A slow worker that wakes later cannot complete an attempt it no longer owns.

## The record

`GET /reviews/{subject}/{request_id}` returns `zyronix-review-gate-record-v1` with the state and the full decision. It always says `scope: "application_only"` and `on_chain_acceptance: null`. **This application does not consume the inference or grant on the ledger**, so another application could accept the same inference. To enforce one use everywhere, submit an `execute` call to the existing [verified review contract](../verified-review.md).

The HTTP server is a loopback demonstration. It has no TLS, rate limits per caller or operator access control.
