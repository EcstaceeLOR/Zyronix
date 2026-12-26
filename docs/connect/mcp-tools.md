# Zyronix MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI agent read one pinned Zyronix deployment. It uses standard input and output only. It holds no key, and has no tool that signs, submits, admits, revokes, runs commands or reads files.

## Run it

```sh
npm ci --ignore-scripts
npm run build
node dist/packages/mcp-server/src/main.js --mode fixture   # synthetic, offline
node dist/packages/mcp-server/src/main.js --mode testnet   # live, read-only
```

The mode is required, so fixture data is never used by accident. For a client that takes a JSON configuration:

```json
{
  "mcpServers": {
    "zyronix": {
      "command": "node",
      "args": ["/absolute/path/to/Zyronix/dist/packages/mcp-server/src/main.js", "--mode", "testnet"]
    }
  }
}
```

The operator can set these environment variables. No tool can read or change them.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ZYRONIX_CONNECT_CONFIG` | Published review deployment | [Configuration file](quickstart.md#4-pin-your-own-deployment) |
| `ZYRONIX_RPC_URL` | `https://soroban-testnet.stellar.org` | HTTPS, or HTTP on a loopback address |
| `ZYRONIX_RPC_TIMEOUT_MS` | 10000 | Per request, 1000 to 30000 |
| `ZYRONIX_INDEXER_URL` | None | A [`passport-v1` event index](../../services/indexer/README.md). Every decision must then agree with it |
| `ZYRONIX_INDEXER_MAX_LAG` | 60 | Ledgers the index may be behind |

## Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `zyronix_evaluate_capability` | `subject`, `passport`, optional `inference` | **The only tool that decides.** A [decision](decisions.md) with explanations |
| `zyronix_get_passport` | `passport` | Subject, controller, commitments, expiry, revocation |
| `zyronix_get_certificate` | `certificate` | Subject, profile, benchmark threshold, revocation |
| `zyronix_get_verification_profile` | optional `profile` | Relation, owners, commitments, key digest, active flag |
| `zyronix_get_policy` | optional `policy` | Profile, minimum and maximum age |
| `zyronix_get_delegation` | `grant` | Scope, expiry, consumption, revocation |
| `zyronix_get_inference_receipt` | `subject`, `nonce`, `action`, `input`, `expires_at` | Output, consumption, and whether the verifier would still spend it |
| `zyronix_get_review_acceptance` | `subject`, `passport`, `content`, `request_id`, `input` | The recorded acceptance, as historical evidence |
| `zyronix_get_transaction_evidence` | `hash`, optional `live` | The entry in the published review receipt, and optionally the RPC's record |
| `zyronix_inspect_deployment` | optional `live` | The operator's pins, and whether live code and bindings match |
| `zyronix_verify_public_proof` | `proof` | Encoding check and native pairing check by simulation. Unsupported in fixture mode |
| `zyronix_explain_verification_status` | optional `codes` | Fixed explanations. Reads nothing |

All tools except `zyronix_evaluate_capability` and `zyronix_explain_verification_status` return `zyronix-connect-observation-v1`: `classification`, `status`, `authorization` (always `unknown`), observed ledgers, `data` and `limitations`. See [what each classification means](README.md#evidence-is-not-permission).

## Trust boundaries

- **Arguments are untrusted.** Schemas reject unknown fields and non-canonical identifiers before any read. No tool accepts a URL, path, network or contract address.
- **Ledger data is untrusted content.** Records contain identifiers, numbers and flags. Error text from the RPC is replaced by a code, so it cannot carry instructions to the agent.
- **The agent is not trusted to decide.** An application must evaluate for itself, for example with the [starter](quickstart.md), and not act on an agent's report of a result.

| Limit | Value |
| --- | ---: |
| Input message | 256 KiB |
| Elements in one argument | 64 |
| Tool output | 16 KiB |
| RPC response | 1 MiB |
| Calls running / waiting | 4 / 16, then refused |
| One call, in total | 60 seconds |

The server logs one JSON line per call to standard error, with the tool name, status and duration. It never logs arguments, identifiers or results.
