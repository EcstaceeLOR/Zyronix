# packages/connect

Read-only library behind [Zyronix Connect](../../docs/connect/README.md): pinned reads, structured decisions, evidence checks, a synthetic ledger and a conformance suite. Experimental, Stellar Testnet only, not published to npm.

```sh
npm run test:connect
node packages/connect/test/live-testnet.mjs   # opt-in, reads public Testnet, writes nothing
```

`src/index.ts` runs in browsers and Node.js. `src/fixture.ts` and `src/conformance.ts` need Node.js.
