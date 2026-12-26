# Zyronix Connect starter

A minimal application that runs an operation only when an agent's passport satisfies a pinned policy. Follow the [quickstart](../../docs/connect/quickstart.md).

- [src/client.ts](src/client.ts): copy this into your application.
- [src/main.ts](src/main.ts): the offline and Testnet demonstrations.
- [.env.example](.env.example): settings for the Testnet demonstration. None is a secret.

```sh
npm run connect:demo
ZYRONIX_NETWORK=testnet node dist/examples/zyronix-connect-starter/src/main.js testnet
```
