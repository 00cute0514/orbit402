import { randomUUID } from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk/base";
import {
  challenge,
  decode,
  hex,
  intent,
  merchant,
  type Route,
  type Session,
} from "./protocol.ts";

const day = 86400;
const start = Date.UTC(2026, 11, 14) / 1000;
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64");
export class Failure extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

export function newSession(agent: string, cap: number): Session {
  if (
    typeof agent !== "string" ||
    !StrKey.isValidEd25519PublicKey(agent) ||
    ![300000, 500000, 1000000].includes(cap)
  )
    throw new Failure(400, "invalid_session");
  return {
    id: randomUUID(),
    agent,
    cap,
    now: start,
    expires: start + 2 * day,
    spent: 0,
    balance: 1000000,
    nonce: 0,
    returned: 0,
    status: "active",
  };
}

export function control(s: Session, action: string) {
  if (s.status !== "active") throw new Failure(403, s.status);
  const previousDay = Math.floor(s.now / day);
  switch (action) {
    case "advance":
      s.now += 61;
      break;
    case "tomorrow":
      s.now = (Math.floor(s.now / day) + 1) * day;
      break;
    case "expire":
      s.now = s.expires;
      break;
    case "revoke":
      s.status = "revoked";
      break;
    default:
      throw new Failure(400, "unknown_action");
  }
  if (s.now >= s.expires) s.status = "expired";
  if (s.status !== "active") {
    s.returned = s.balance;
    s.balance = 0;
  } else if (Math.floor(s.now / day) !== previousDay) s.spent = 0;
  return s;
}

function resource(route: Route) {
  const samples = [100, 100, 120, 150, 190, 210, 260, 300, 360, 400];
  switch (route.path) {
    case "/v1/fees":
      return {
        unit: "stroops/op",
        median: (samples[4] + samples[5]) / 2,
        p90: samples[8],
        observations: samples.length,
      };
    case "/v1/depth":
      return {
        pair: "XLM/USDC",
        bids: [
          [0.12, 920],
          [0.119, 4220],
        ],
        asks: [
          [0.121, 880],
          [0.122, 3420],
        ],
      };
    case "/v1/archive":
      return { unit: "stroops/op", samples };
    default:
      throw new Failure(403, "recipient_denied");
  }
}

export function gate(s: Session, route: Route, proof?: string) {
  if (s.status !== "active") throw new Failure(403, s.status);
  const quote = challenge(s, route);
  if (proof === undefined)
    return {
      status: 402,
      header: "Payment-Required",
      value: encode(quote),
      body: quote,
    };
  let payment;
  try {
    payment = decode<{
      x402Version: number;
      resource: typeof quote.resource;
      accepted: (typeof quote.accepts)[number];
      payload: { signature: string };
    }>(proof);
    if (
      !payment?.accepted?.extra ||
      typeof payment.payload?.signature !== "string"
    )
      throw Error();
  } catch {
    throw new Failure(400, "malformed_payload");
  }
  const { nonce, until } = payment.accepted.extra;
  if (nonce !== s.nonce) throw new Failure(409, "nonce_used");
  if (!Number.isSafeInteger(until) || until <= s.now)
    throw new Failure(410, "quote_expired");
  if (
    payment.x402Version !== 2 ||
    JSON.stringify(payment.resource) !== JSON.stringify(quote.resource) ||
    JSON.stringify(payment.accepted) !== JSON.stringify(quote.accepts[0])
  )
    throw new Failure(400, "terms_changed");
  const { tx, receipt } = intent(quote);
  const signature = Buffer.from(payment.payload.signature, "base64");
  if (
    signature.length !== 64 ||
    !Keypair.fromPublicKey(s.agent).verify(tx.hash(), signature)
  )
    throw new Failure(401, "invalid_signature");
  if (route.payTo !== merchant) throw new Failure(403, "recipient_denied");
  if (s.spent + route.amount > s.cap) throw new Failure(403, "daily_cap");
  if (route.amount > s.balance) throw new Failure(403, "insufficient_vault");
  const data = resource(route);
  s.spent += route.amount;
  s.balance -= route.amount;
  s.nonce++;
  const result = {
    success: true,
    network: "stellar:local",
    simulated: true,
    transaction: hex(tx.hash()),
    receipt: hex(receipt),
    nonce,
  };
  return {
    status: 200,
    header: "Payment-Response",
    value: encode(result),
    body: { data, source: "fixture", session: s, result },
  };
}
