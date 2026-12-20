import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Keypair } from "@stellar/stellar-sdk/base";
import { createGateway } from "../src/server.ts";
import {
  catalog,
  decode,
  signChallenge,
  type Challenge,
  type Session,
} from "../src/protocol.ts";

async function setup(t: import("node:test").TestContext, cap = 500000) {
  const server = createGateway().listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port;
  const key = Keypair.random();
  const post = (path: string, data: unknown, id = "") =>
    fetch(base + path, {
      method: "POST",
      body: JSON.stringify(data),
      headers: { "Content-Type": "application/json", "Orbit-Session": id },
    });
  const response = await post("/api/session", { cap, agent: key.publicKey() });
  assert.equal(response.status, 201);
  let state: Session = await response.json();
  const get = (i: number, proof?: string) =>
    fetch(base + catalog[i].path, {
      headers: {
        "Orbit-Session": state.id,
        ...(proof ? { "Payment-Signature": proof } : {}),
      },
    });
  async function quote(i = 0) {
    const r = await get(i);
    assert.equal(r.status, 402);
    const q = decode<Challenge>(r.headers.get("payment-required")!);
    assert.deepEqual(q, await r.json());
    return signChallenge(key, q, state, catalog[i]);
  }
  async function pay(i = 0) {
    const r = await get(i, await quote(i));
    const body = await r.json();
    if (r.ok) {
      assert.deepEqual(decode(r.headers.get("payment-response")!), body.result);
      state = body.session;
    } else assert.equal(r.headers.get("payment-response"), null);
    return body;
  }
  async function control(action: string) {
    const r = await post("/api/control", { action }, state.id);
    assert.equal(r.status, 200);
    state = await r.json();
    return state;
  }
  return { base, post, get, quote, pay, control };
}

test("a signed HTTP retry unlocks the quoted resource and debits exactly once", async (t) => {
  const g = await setup(t);
  const body = await g.pay();
  assert.equal(body.data.median, 200);
  assert.equal(body.session.spent, 100000);
  assert.equal(body.session.balance, 900000);
  assert.equal(body.session.nonce, 1);
  assert.match(body.result.transaction, /^[0-9a-f]{64}$/);
  assert.equal(body.result.simulated, true);
});
test("concurrent identical retries cannot both unlock", async (t) => {
  const g = await setup(t);
  const proof = await g.quote();
  const responses = await Promise.all([g.get(0, proof), g.get(0, proof)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (await responses.find((r) => r.status === 409)!.json()).error,
    "nonce_used",
  );
});
test("rejection preserves the budget, recipient and UTC limits", async (t) => {
  const g = await setup(t, 300000);
  assert.equal((await g.pay(2)).error, "daily_cap");
  assert.equal((await g.pay(3)).error, "recipient_denied");
  assert.equal((await g.pay(1)).session.spent, 300000);
  assert.equal((await g.pay()).error, "daily_cap");
  assert.equal((await g.control("tomorrow")).spent, 0);
  assert.equal((await g.pay()).session.nonce, 2);
});
test("signed quote expires at the clock boundary", async (t) => {
  const g = await setup(t);
  const proof = await g.quote();
  await g.control("advance");
  assert.equal((await g.get(0, proof)).status, 410);
  assert.equal((await g.pay()).session.spent, 100000);
});
for (const action of ["revoke", "expire"])
  test(
    action + " returns only the remaining balance and closes the session",
    async (t) => {
      const g = await setup(t);
      await g.pay();
      const proof = await g.quote();
      const s = await g.control(action);
      assert.equal(s.returned, 900000);
      assert.equal(s.balance, 0);
      assert.equal((await g.get(0, proof)).status, 403);
    },
  );
test("session, route, terms and signature must match the challenge", async (t) => {
  const g = await setup(t),
    other = await setup(t);
  const proof = await g.quote();
  assert.equal((await other.get(0, proof)).status, 400);
  assert.equal((await g.get(1, proof)).status, 400);
  const msg = JSON.parse(atob(proof));
  msg.accepted.amount = "1";
  assert.equal((await g.get(0, btoa(JSON.stringify(msg)))).status, 400);
  msg.accepted.amount = "100000";
  msg.payload.signature = btoa(String.fromCharCode(...new Uint8Array(64)));
  assert.equal((await g.get(0, btoa(JSON.stringify(msg)))).status, 401);
  assert.equal((await g.get(0, "malformed")).status, 400);
  assert.equal((await g.get(0, proof)).status, 200);
});
test("day rollover cannot mint new funds", async (t) => {
  const g = await setup(t, 1000000);
  await g.pay(2);
  await g.control("tomorrow");
  assert.equal((await g.pay(2)).error, "insufficient_vault");
});
test("invalid caps, keys and malformed transaction ids fail before network access", async (t) => {
  const g = await setup(t);
  assert.equal(
    (
      await g.post("/api/session", {
        agent: Keypair.random().publicKey(),
        cap: -1,
      })
    ).status,
    400,
  );
  assert.equal(
    (await g.post("/api/session", { agent: "bad", cap: 300000 })).status,
    400,
  );
  assert.equal((await fetch(g.base + "/api/tx/test")).status, 400);
  assert.equal((await fetch(g.base + "/v1/fees")).status, 401);
});
