import { test } from "node:test";
import { inspectEnvelope } from "../src/network.ts";
import { hex, spendOperation } from "../src/protocol.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  Account,
  Keypair,
  Networks,
  TransactionBuilder,
  StrKey,
} from "@stellar/stellar-sdk";
test("the bundled contract and all five Testnet operations serialize offline", async () => {
  const script = "../scripts/deploy-or-verify-testnet.mjs";
  const { operations } = await import(script);
  const wasm = await readFile("artifacts/orbit_vault.wasm");
  const mod = new WebAssembly.Module(Uint8Array.from(wasm));
  assert.deepEqual(
    WebAssembly.Module.exports(mod)
      .filter((e) => e.kind === "function")
      .map((e) => e.name)
      .sort(),
    ["__constructor", "policy", "reclaim", "spend"],
  );
  const owner = Keypair.random(),
    agent = Keypair.random();
  const id = StrKey.encodeContract(new Uint8Array(32));
  const ops = operations(
    wasm,
    owner.publicKey(),
    agent.publicKey(),
    owner.publicKey(),
    1900000000n,
  );
  for (const op of [
    ops.upload,
    ops.create,
    ops.fund(id),
    ops.pay(id),
    ops.reclaim(id),
  ]) {
    const tx = new TransactionBuilder(new Account(owner.publicKey(), "0"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(op)
      .setTimeout(60)
      .build();
    const decoded = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET);
    assert.equal(decoded.operations[0].type, "invokeHostFunction");
  }
});

test("a Testnet envelope binds contract, amount, nonce and receipt to the hash", () => {
  const key = Keypair.random();
  const contract = StrKey.encodeContract(new Uint8Array(32).fill(7));
  const op = spendOperation(
    contract,
    key.publicKey(),
    100000n,
    3n,
    new Uint8Array(32).fill(9),
  );
  const tx = new TransactionBuilder(new Account(key.publicKey(), "0"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx.sign(key);
  const { operations } = inspectEnvelope(tx.toXDR(), hex(tx.hash()));
  assert.deepEqual(operations, [
    {
      type: "invokeHostFunction",
      method: "spend",
      contract,
      recipient: key.publicKey(),
      amount: "100000",
      nonce: "3",
      receipt: "09".repeat(32),
    },
  ]);
  assert.throws(
    () => inspectEnvelope(tx.toXDR(), "0".repeat(64)),
    /hash mismatch/,
  );
});

test("runDeployFlow completes reclaim even if secondary verify read times out", async () => {
  const { Address, nativeToScVal } = await import("@stellar/stellar-sdk");
  const script = "../scripts/deploy-or-verify-testnet.mjs";
  const { operations, runDeployFlow } = await import(script);
  const wasm = await readFile("artifacts/orbit_vault.wasm");
  const owner = Keypair.random(),
    agent = Keypair.random();
  const contractId = StrKey.encodeContract(new Uint8Array(32).fill(5));
  const ops = operations(
    wasm,
    owner.publicKey(),
    agent.publicKey(),
    owner.publicKey(),
    1900000000n,
  );
  const calls: string[] = [];
  const summary = await runDeployFlow({
    ops,
    owner,
    agent,
    log: () => {},
    warn: () => {},
    submitFn: async (_signer: unknown, op: unknown) => {
      if (op === ops.upload) {
        calls.push("upload");
        return { txHash: "1".repeat(64), returnValue: nativeToScVal(null) };
      }
      if (op === ops.create) {
        calls.push("create");
        return {
          txHash: "2".repeat(64),
          returnValue: new Address(contractId).toScVal(),
        };
      }
      if (calls.length === 2) {
        calls.push("fund");
        return { txHash: "3".repeat(64), returnValue: nativeToScVal(true) };
      }
      if (calls.length === 3) {
        calls.push("pay");
        return {
          txHash: "4".repeat(64),
          returnValue: nativeToScVal(100000n, { type: "i128" }),
        };
      }
      calls.push("reclaim");
      return {
        txHash: "5".repeat(64),
        returnValue: nativeToScVal(900000n, { type: "i128" }),
      };
    },
    verifyFn: async () => {
      calls.push("verify");
      throw Error("simulated RPC read timeout");
    },
  });
  assert.deepEqual(calls, ["upload", "create", "fund", "pay", "reclaim", "verify"]);
  assert.equal(summary.contractId, contractId);
  assert.equal(summary.spendTxHash, "4".repeat(64));
  assert.equal(summary.reclaimTxHash, "5".repeat(64));
  assert.equal(summary.verified, null);
});
