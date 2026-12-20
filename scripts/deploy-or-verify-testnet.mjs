import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  hash,
  nativeToScVal,
  scValToNative,
} from "@stellar/stellar-sdk";
import { ledger, server, verify } from "../src/network.ts";
import { hex, spendOperation } from "../src/protocol.ts";

const networkPassphrase = Networks.TESTNET;
const address = (account) => new Address(account).toScVal();
const amount = (n) => nativeToScVal(n, { type: "i128" });

export async function submit(key, op) {
  const account = await server.getAccount(key.publicKey());
  const raw = new TransactionBuilder(account, {
    fee: "10000",
    networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const tx = await server.prepareTransaction(raw);
  tx.sign(key);
  const response = await server.sendTransaction(tx);
  if (!["PENDING", "DUPLICATE"].includes(response.status))
    throw Error("Submission failed: " + response.status);
  console.log("Testnet transaction", response.hash);
  for (let attempt = 0; attempt < 45; attempt++) {
    await delay(2000);
    const result = await server.getTransaction(response.hash);
    if (result.status === "SUCCESS") {
      if (hex(tx.hash()) !== response.hash)
        throw Error("Unexpected transaction hash");
      return result;
    }
    if (result.status === "FAILED") throw Error("Testnet rejected transaction");
  }
  throw Error("Confirmation timeout. Verify the printed hash before retrying.");
}

export function operations(wasm, owner, agent, merchant, expires) {
  const native = Asset.native().contractId(networkPassphrase);
  return {
    upload: Operation.uploadContractWasm({ wasm }),
    create: Operation.createCustomContract({
      address: new Address(owner),
      wasmHash: hash(wasm),
      salt: randomBytes(32),
      constructorArgs: [
        address(owner),
        address(agent),
        address(merchant),
        address(native),
        amount(500000n),
        nativeToScVal(expires, { type: "u64" }),
      ],
    }),
    fund: (id) =>
      new Contract(native).call(
        "transfer",
        address(owner),
        address(id),
        amount(1000000n),
      ),
    pay: (id) =>
      spendOperation(
        id,
        merchant,
        100000n,
        0n,
        hash(new TextEncoder().encode("Orbit402 Testnet /v1/fees")),
      ),
    reclaim: (id) => new Contract(id).call("reclaim"),
  };
}

function requireReturnValue(result, label) {
  if (!result || result.returnValue === undefined || result.returnValue === null)
    throw Error("Missing Soroban returnValue for " + label);
  return scValToNative(result.returnValue);
}

export async function runDeployFlow({
  ops,
  owner,
  agent,
  submitFn = submit,
  verifyFn = verify,
  log = console.log,
  warn = console.warn,
}) {
  await submitFn(owner, ops.upload);
  const created = await submitFn(owner, ops.create);
  const id = requireReturnValue(created, "create");
  log("Testnet contract", id);
  await submitFn(owner, ops.fund(id));
  const paid = await submitFn(agent, ops.pay(id));
  if (requireReturnValue(paid, "spend") !== 100000n)
    throw Error("Unexpected vault debit");
  const refund = await submitFn(owner, ops.reclaim(id));
  if (requireReturnValue(refund, "reclaim") !== 900000n)
    throw Error("Unexpected refund");
  log("Vault closed. Returned 0.090 XLM on Testnet.");
  let verified = null;
  try {
    verified = await verifyFn(paid.txHash);
    log(JSON.stringify(verified, null, 2));
  } catch (err) {
    warn(
      "Secondary verification read failed after confirmed spend and reclaim:",
      paid.txHash,
      err instanceof Error ? err.message : String(err),
    );
  }
  return {
    contractId: id,
    spendTxHash: paid.txHash,
    reclaimTxHash: refund.txHash,
    verified,
  };
}

async function deploy() {
  const wasm = await readFile(
    new URL("../artifacts/orbit_vault.wasm", import.meta.url),
  );
  const owner = Keypair.random(),
    agent = Keypair.random();
  const ownerId = owner.publicKey(),
    agentId = agent.publicKey();
  // The owner also receives the example payment. Friendbot funds only disposable keys.
  for (const id of [ownerId, agentId]) {
    const res = await fetch("https://friendbot.stellar.org/?addr=" + id, {
      signal: AbortSignal.timeout(45000),
    });
    if (!res.ok)
      throw Error("Friendbot did not fund account: HTTP " + res.status);
    await res.arrayBuffer();
  }
  const head = await server.getLatestLedger();
  const ops = operations(
    wasm,
    ownerId,
    agentId,
    ownerId,
    BigInt(head.closeTime) + 3600n,
  );
  console.log("WASM digest", hex(hash(wasm)));
  await runDeployFlow({ ops, owner, agent });
}

async function run() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--deploy") return deploy();
  if (args.length > 1) throw Error("Pass one transaction hash or --deploy");
  const target = args[0] || process.env.ORBIT_TX;
  const head = target ? null : await ledger();
  if (head)
    console.log("Read-only Testnet sample, unrelated to this project", head);
  const txHash = target || head?.hash;
  if (!txHash) throw Error("No transaction hash available");
  const result = await verify(txHash);
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "SUCCESS") process.exitCode = 1;
}

const isMain =
  import.meta.main ??
  (Boolean(process.argv[1]) &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href);

if (isMain)
  run().catch((e) => {
    console.error(
      "Testnet task failed.",
      String(e.message)
        .replace(/S[A-Z2-7]{55}/g, "[redacted]")
        .slice(0, 300),
    );
    process.exitCode = 1;
  });
