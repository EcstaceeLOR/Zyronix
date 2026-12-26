# Connect quickstart

You need Node.js 22.13 or newer and Git. No wallet, key or account is needed.

## 1. Run the offline demonstration

```sh
git clone https://github.com/Zyronix-protocol/Zyronix.git
cd Zyronix
npm ci --ignore-scripts
npm run build
npm run connect:demo
```

It starts a synthetic ledger on your machine and evaluates eight passports. Only the valid one runs the protected operation. The output is labelled synthetic.

## 2. Read Stellar Testnet

```sh
ZYRONIX_NETWORK=testnet node dist/examples/zyronix-connect-starter/src/main.js testnet
```

This reads the [published review deployment](../verified-review-testnet.md). Its passports were revoked or have expired, and its profiles were disabled on purpose, so the expected decision is `denied`. If the RPC cannot be reached, the result is `unavailable` or `indeterminate`. It never falls back to fixture data.

| Variable | Required | Meaning |
| --- | --- | --- |
| `ZYRONIX_NETWORK` | Yes | Must be `testnet` |
| `ZYRONIX_RPC_URL` | No | Your Stellar RPC. HTTPS, or HTTP on a loopback address |
| `ZYRONIX_CONNECT_CONFIG` | No | Your configuration file |

See [.env.example](../../examples/zyronix-connect-starter/.env.example). None of these values is a secret.

## 3. Use it in your application

Copy [client.ts](../../examples/zyronix-connect-starter/src/client.ts):

```ts
const gate = new ZyronixGate(testnetSettings(process.env));
const { decision, performed } = await gate.guard({ subject, passport }, () => publishReview());
if (!performed) console.log(decision.outcome, decision.reasons);
```

`guard` runs your function only for a fresh `allowed` decision about that exact request. You still need to:

1. **Authenticate the subject.** A passport ID is public. Require a signature from the subject, as the [review gate](review-gate.md) does.
2. **Make the operation happen once.** Store a request ID before acting.
3. **Treat `indeterminate` as a refusal.** You may retry it a limited number of times.

## 4. Pin your own deployment

Copy [testnet-verified-review.json](../../packages/connect/config/testnet-verified-review.json) and replace every value with one you obtained independently, not from the party asking for access. Unknown fields are rejected.

| Field | Meaning |
| --- | --- |
| `source` | Any account address. Used for simulation only; it never signs |
| `issuer`, `registry` | Contract addresses and code hashes |
| `policy` | Policy ID and the exact profile, relation, minimum and maximum age you reviewed |
| `expect` | The controller, model and benchmark a passport must name |
| `freshness` | Maximum age of the newest ledger, and how many ledgers the reads may span |
| `delegation`, `inference`, `application` | Optional. Tools that need a missing part answer `unsupported` |

## 5. Check your integration

Run the [conformance suite](conformance.md) against it.
