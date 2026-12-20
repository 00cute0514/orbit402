import {
  Account,
  Address,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
} from "@stellar/stellar-sdk/base";

const bytes = (value: string) => new TextEncoder().encode(value);
const fixture = (label: string) =>
  StrKey.encodeEd25519PublicKey(hash(bytes(label)));
export const merchant = fixture("Orbit / Meter");
export const vault = StrKey.encodeContract(hash(bytes("Orbit / Demo vault")));
export const catalog = [
  { path: "/v1/fees", title: "Fee forecast", amount: 100000, payTo: merchant },
  { path: "/v1/depth", title: "Market depth", amount: 300000, payTo: merchant },
  {
    path: "/v1/archive",
    title: "Full archive",
    amount: 600000,
    payTo: merchant,
  },
  {
    path: "/v1/partner",
    title: "Unlisted vendor",
    amount: 100000,
    payTo: fixture("External"),
  },
];
export type Route = (typeof catalog)[number];
export type Session = {
  id: string;
  agent: string;
  now: number;
  expires: number;
  cap: number;
  spent: number;
  balance: number;
  returned: number;
  nonce: number;
  status: "active" | "expired" | "revoked";
};
export const xlm = (n: number) => (n / 1e7).toFixed(3);
export const hex = (data: Uint8Array) =>
  Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
export function challenge(s: Session, r: Route) {
  return {
    x402Version: 2,
    resource: { url: r.path, mimeType: "application/json" },
    accepts: [
      {
        scheme: "orbit-vault",
        network: "stellar:local",
        asset: "native",
        amount: String(r.amount),
        payTo: r.payTo,
        maxTimeoutSeconds: 60,
        extra: {
          session: s.id,
          agent: s.agent,
          nonce: s.nonce,
          vault,
          until: Math.min(s.now + 60, s.expires),
        },
      },
    ],
  };
}
export type Challenge = ReturnType<typeof challenge>;
export function spendOperation(
  id: string,
  to: string,
  amount: bigint,
  nonce: bigint,
  receipt: Uint8Array,
) {
  return new Contract(id).call(
    "spend",
    new Address(to).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
    nativeToScVal(nonce, { type: "u64" }),
    nativeToScVal(receipt),
  );
}
export function intent(q: Challenge) {
  const { payTo, amount, extra } = q.accepts[0];
  const receipt = hash(bytes(JSON.stringify(q)));
  const op = spendOperation(
    extra.vault,
    payTo,
    BigInt(amount),
    BigInt(extra.nonce),
    receipt,
  );
  const tx = new TransactionBuilder(
    new Account(extra.agent, String(extra.nonce)),
    {
      networkPassphrase: "Orbit402 / isolated playground",
      fee: "100",
      timebounds: { minTime: 0, maxTime: extra.until },
    },
  )
    .addOperation(op)
    .build();
  return { tx, receipt };
}
export function signChallenge(
  key: Keypair,
  q: Challenge,
  session: Session,
  route: Route,
) {
  if (
    key.publicKey() !== session.agent ||
    JSON.stringify(challenge(session, route)) !== JSON.stringify(q)
  )
    throw Error("Unexpected payment terms");
  const { tx } = intent(q);
  return btoa(
    JSON.stringify({
      x402Version: 2,
      resource: q.resource,
      accepted: q.accepts[0],
      payload: { signature: btoa(String.fromCharCode(...key.sign(tx.hash()))) },
    }),
  );
}
export const decode = <T>(value: string): T => JSON.parse(atob(value));
