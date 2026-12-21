# Orbit402

A developer can give a metered API client 0.100 XLM, restrict it to one merchant, and cap spending at 0.050 XLM per UTC day. What happens if the client retries the same paid request? Orbit402 lets the API operator inspect both HTTP exchanges and check the remaining balance.

## How to run

Use Node.js 22.18 or later with npm. Run these commands at the repository root. The demo needs no environment variables, wallet, Rust installation, or network access after installation.

```sh
npm ci
npm start
```

Open [127.0.0.1:4402](http://127.0.0.1:4402). The start command bundles the browser app. If the port is busy, set `PORT` in your shell. The server listens on loopback only.

1. Click **Run payment**. The server issues HTTP 402. The browser signs a Stellar transaction digest. The retry returns a fee estimate and leaves 0.040 XLM of daily allowance.
2. Open **402 challenge**, **Signature**, and **Receipt** to inspect the decoded headers. **Replay proof** returns 409 and leaves the vault at 0.090 XLM.
3. Select `/v1/archive` and run again. The quote exceeds the default daily cap. Try `/v1/partner` to see a recipient rejection.
4. Choose **Next day** to reset the daily counter. **Revoke** returns the remaining simulated balance to the owner. Changing the cap creates a fresh session.
5. With internet access, open **Testnet explorer**. Click **Use latest public sample**, then **Verify hash**. Compare the transaction status and ledger with the decoded operation.

![The playground after a signed fee request](docs/playground.png)

## What runs

**Local HTTP.** The browser generates a disposable Ed25519 key with the Stellar SDK. The server stores the public key and policy in memory. Both sides independently construct a Soroban `spend` invocation and a transaction on a private network passphrase. Its arguments include the recipient, amount in stroops, nonce, and a digest of the challenge. The gateway verifies a detached signature before it changes the balance or returns data. It performs that change synchronously in one Node process. Two concurrent retries cannot consume one nonce twice.

**Simulation boundaries.** The clock starts at 00:00 UTC on December 14, 2026. A quote lasts 60 simulated seconds. The session ends after two simulated days. Keys and session IDs vary, while the same actions produce the same decisions and amounts. Resource data is a fixture. The browser does not broadcast payments. The gateway implements a custom `orbit-vault` scheme using the [x402 HTTP header flow](https://docs.x402.org/core-concepts/http-402). It does not implement the [Stellar exact facilitator](https://developers.stellar.org/docs/build/agentic-payments/x402) or accept production wallets.

**Soroban contract.** Each instance holds one policy and one token balance. The owner funds the vault through a token transfer. Only the agent can call `spend` successfully. The contract checks ledger time, merchant, nonce, positive amount and daily cap, then transfers tokens. A failed transfer rolls back the policy change. Before expiry, only the owner can invoke `reclaim`. At expiry spending stops automatically. Anyone can then trigger a refund that always goes to the owner. An on-chain refund needs a transaction. The local controls combine closing and returning the simulated balance.

**Testnet.** The explorer reads [Horizon](https://developers.stellar.org/docs/data/apis/horizon) and [Stellar RPC](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction). It recomputes the transaction hash using the Testnet passphrase. It reports the RPC status separately. For matching `spend` calls it also decodes the arguments. A matching hash alone proves neither merchant identity nor payment for a specific invoice. The public sample is independent of Orbit402.

**Deployment evidence (Verified on Stellar Testnet, 2026-12-21).** Executed via `npm run testnet -- --deploy` against Stellar Testnet (Ledger `6358281`, WASM SHA-256 `47cc612cca091863e9062b04bcc629494f66d0bdc5e78cdb556302055b46d2df`):

- **Soroban Vault Contract ID**: `CA2ZUHSDO2KMTQWPAMOJKWXL7KEALNWMLYR4SUVLCCLB3YC5SAYPSN6I`
- **Upload WASM TX**: `77957aa721dcfaeb5b6feb79237ace800203490eebfd19f75352ab0f40a76cd2`
- **Deploy Vault TX**: `43a550053af69ba483a02151c460b4cbdd996748f0d6636b80c0ceef97702063`
- **Fund Vault TX (`0.100 XLM`)**: `22a9dabc50604bd94725fe81eacf29848f92f6dcbf9068cc149684fad26f8fef`
- **Verified `spend` TX (`100000` stroops / `0.010 XLM`, `nonce: 0`, `SUCCESS`)**: `d8cd4d2cc6d18c829b5561be7e52173a0f9d6452481114d12a53019081214738` (verify anytime with `npm run testnet -- d8cd4d2cc6d18c829b5561be7e52173a0f9d6452481114d12a53019081214738`)
- **Verified `reclaim` Refund TX (`0.090 XLM` returned, `SUCCESS`)**: `60c48b52b65950733980364077fcb746a377c84f89aa49350edb842d32114903`

Note: Stellar Testnet resets periodically and RPC retains bounded history.

## Run the checks

```sh
npm test
npm run build
npm run scan
npm run testnet
```

The first three run locally. The scan checks common credential patterns in the project and built app. Run it in a clean copy without a private environment file. The last command reads a recent public transaction. To check a specific public hash, pass it after `npm run testnet --` or set `ORBIT_TX` in your shell. The example environment file documents these optional variables. No file is loaded automatically.

For Rust tests and a fresh [contract build](https://developers.stellar.org/docs/build/smart-contracts/getting-started/hello-world), use Rust with `wasm32v1-none` and Stellar CLI 30.1.0. The packaged WASM was built with Rust 1.99.0 and the CLI optimizer disabled. Cargo still applies the release profile.

```sh
cargo test --locked --manifest-path contract/Cargo.toml
stellar contract build --locked --optimize=false --manifest-path contract/Cargo.toml --out-dir artifacts
cargo test --locked --manifest-path contract/Cargo.toml --test wasm
```

## Optional Testnet deployment

**This command creates public Testnet records.** Run it only with authorization to publish a disposable test deployment. It has no Mainnet mode.

```sh
npm run testnet -- --deploy
```

The script generates two temporary keys in memory, requests test XLM from Friendbot, uploads the bundled WASM, and creates a vault. It deposits 0.100 test XLM, pays 0.010 to the owner acting as merchant, then closes the vault and checks the 0.090 refund. It prints public hashes and the contract ID. Keep the spend hash and contract ID for judges. Each run creates a new instance. If interrupted, the private keys are discarded. Check any printed hashes before retrying.

## Developer entry points

- [Protocol](src/protocol.ts) defines the route catalog and SDK signing functions.
- [Gateway](src/gateway.ts) applies policy to one session. [Server](src/server.ts) maps HTTP headers and errors.
- [HTTP examples](test/gateway.test.ts) exercise the running server, including replay and expiry.
- [Contract](contract/src/lib.rs) enforces the policy in Soroban. [WASM test](contract/tests/wasm.rs) executes the packaged artifact.
- [Network reader](src/network.ts) checks Testnet envelopes.

The demo keeps at most 256 sessions. Restarting clears them. Its local control API uses the session ID, so do not expose the service or use it for custody. A production deployment needs authenticated administration, durable atomic settlement, invoice reconciliation, contract lifetime management, and independent review.
