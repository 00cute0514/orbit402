import {
  Address,
  Networks,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { hex } from "./protocol.ts";

export const server = new rpc.Server("https://soroban-testnet.stellar.org", {
  timeout: 12000,
});
async function horizon(path: string) {
  const response = await fetch("https://horizon-testnet.stellar.org/" + path, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("Horizon unavailable");
  return response.json();
}

export async function ledger() {
  const [head, fees, recent] = await Promise.all([
    server.getLatestLedger(),
    horizon("fee_stats"),
    horizon("transactions?limit=1&order=desc"),
  ]);
  return {
    sequence: head.sequence,
    protocol: head.protocolVersion,
    closed: Number(head.closeTime),
    hash: recent._embedded.records[0].hash,
    fees: {
      median: fees.fee_charged.p50,
      p90: fees.fee_charged.p90,
      ledger: fees.last_ledger,
    },
  };
}
export async function verify(hash: string) {
  if (!/^[0-9a-f]{64}$/i.test(hash))
    throw Error("Expected a 64 digit transaction hash");
  const result = await server.getTransaction(hash.toLowerCase());
  if (result.status === "NOT_FOUND")
    return {
      status: result.status,
      oldest: result.oldestLedger,
      latest: result.latestLedger,
    };
  const { digest, operations } = inspectEnvelope(
    result.envelopeXdr.toXDR("base64"),
    hash,
  );
  return {
    status: result.status,
    ledger: result.ledger,
    hash: digest,
    operations,
    created: result.createdAt,
  };
}

export function inspectEnvelope(envelope: string, hash: string) {
  const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
  const digest = hex(tx.hash());
  if (digest !== hash.toLowerCase()) throw Error("Transaction hash mismatch");
  const operations = tx.operations.map((op) => {
    if (op.type === "invokeHostFunction") {
      const fn = op.func.value;
      if (
        fn &&
        typeof fn === "object" &&
        "functionName" in fn &&
        "contractAddress" in fn
      ) {
        const call = {
          type: op.type,
          method: String(fn.functionName),
          contract: Address.fromScAddress(fn.contractAddress).toString(),
        };
        if (
          call.method === "spend" &&
          fn.args.map((v) => v.type).join(",") ===
            "scvAddress,scvI128,scvU64,scvBytes"
        ) {
          const [recipient, amount, nonce, receipt] = fn.args.map((v) =>
            scValToNative(v),
          );
          if (receipt.length === 32)
            return {
              ...call,
              recipient,
              amount: String(amount),
              nonce: String(nonce),
              receipt: hex(receipt),
            };
        }
        return call;
      }
    }
    return { type: op.type };
  });
  return { digest, operations };
}
