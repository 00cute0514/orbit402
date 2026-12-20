import { Keypair } from "@stellar/stellar-sdk/base";
import {
  catalog,
  decode,
  merchant,
  signChallenge,
  xlm,
  type Challenge,
  type Session,
} from "../src/protocol.ts";
import type { ledger, verify } from "../src/network.ts";

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const endpoint = el<HTMLSelectElement>("endpoint"),
  budget = el<HTMLSelectElement>("budget");
const steps = [...document.querySelectorAll("#steps li")];
const tabs = [...document.querySelectorAll<HTMLButtonElement>("#tabs button")];
const controls = ["tomorrow", "revoke", "expire"];
let state: Session, key: Keypair;
let last: { proof: string; path: string } | undefined;
let messages: { label: string; body: unknown }[] = [];
const reasons: Record<string, string> = {
  nonce_used: "This nonce has already been spent.",
  daily_cap: "This payment would exceed the daily cap.",
  recipient_denied: "The recipient is outside the allowlist.",
  insufficient_vault: "The vault has insufficient funds.",
  session_missing: "Start a new session to continue.",
  revoked: "Session revoked. Start a new session.",
  expired: "Session expired. Start a new session.",
};
function verdict(text: string, kind = "") {
  el("verdict").textContent = text;
  el("verdict").dataset.state = kind;
}
function show(index: number) {
  tabs.forEach((tab, i) =>
    tab.setAttribute("aria-pressed", String(i === index)),
  );
  const entry = messages[index];
  el("header").textContent = entry?.label ?? "No exchange recorded";
  el("payload").textContent = entry
    ? JSON.stringify(entry.body, null, 2)
    : "Run a payment to inspect the decoded HTTP exchange.";
  button("copy").disabled = !entry;
  el("payload").scrollTop = 0;
}
tabs.forEach((tab, i) => (tab.onclick = () => show(i)));
button("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(el("payload").textContent ?? "");
    el("copy").textContent = "Copied";
  } catch {
    el("copy").textContent = "Select JSON to copy";
  }
  setTimeout(() => (el("copy").textContent = "Copy JSON"), 1600);
};
function step(index: number, text: string, style = "done") {
  steps[index].className = style;
  steps[index].querySelector("output")!.textContent = text;
}
function clear() {
  messages = [];
  last = undefined;
  steps.forEach((_, i) => step(i, i ? "Waiting" : "Ready", ""));
  show(0);
}
function render() {
  const active = state.status === "active";
  const left = active ? state.cap - state.spent : 0;
  const fraction = left / state.cap;
  el("life").textContent =
    state.status[0].toUpperCase() + state.status.slice(1);
  el("life").classList.toggle("closed", !active);
  el("available").textContent = xlm(left);
  el("spent").textContent = xlm(state.spent) + " XLM spent";
  el("arc").setAttribute("stroke-dasharray", fraction + " 1");
  el("pin").setAttribute(
    "transform",
    "rotate(" + (fraction - 1) * 180 + " 184 158)",
  );
  el("recipient").textContent = merchant.slice(0, 5) + "…" + merchant.slice(-5);
  el("recipient").title = merchant;
  el("balLabel").textContent = active ? "Vault balance" : "Returned to owner";
  el("balance").textContent =
    xlm(active ? state.balance : state.returned) + " XLM";
  el("clock").textContent =
    new Date(state.now * 1000).toISOString().slice(5, 16).replace("T", " ") +
    "Z / " +
    state.nonce;
}
async function busy(fn: () => Promise<void>) {
  const inputs = document.querySelectorAll<
    HTMLButtonElement | HTMLSelectElement
  >("#local button:not(#tabs button,#copy),#local select");
  inputs.forEach((x) => (x.disabled = true));
  try {
    await fn();
  } catch {
    verdict("Request failed. Start a new session and retry.", "blocked");
  } finally {
    inputs.forEach((x) => (x.disabled = false));
    const closed = state?.status !== "active";
    [...controls, "run"].forEach((id) => (button(id).disabled = closed));
    button("replay").disabled = closed || !last;
  }
}
async function post(path: string, data: unknown) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Orbit-Session": state?.id ?? "",
    },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw Error();
  return (await response.json()) as Session;
}

function start() {
  return busy(async () => {
    const fresh = Keypair.random();
    const next = await post("session", {
      cap: Number(budget.value),
      agent: fresh.publicKey(),
    });
    key = fresh;
    state = next;
    clear();
    render();
    verdict("Session ready. No payment signed yet.");
  });
}
budget.onchange = start;
button("reset").onclick = start;
for (const action of controls)
  button(action).onclick = () =>
    busy(async () => {
      state = await post("control", { action });
      clear();
      render();
      verdict(
        state.status === "active"
          ? "Daily allowance reset at 00:00 UTC."
          : "Session " +
              state.status +
              ". " +
              xlm(state.returned) +
              " XLM returned.",
      );
    });

catalog.forEach((r) => endpoint.add(new Option(r.path, r.path)));
function describe() {
  const route = catalog[endpoint.selectedIndex];
  el("price").textContent = xlm(route.amount) + " XLM / call";
  el("hint").textContent =
    route.title +
    " / " +
    [
      "Estimate fees from sample transactions.",
      "Read the sample XLM order book.",
      "Try a request above the default cap.",
      "Test the merchant allowlist.",
    ][endpoint.selectedIndex];
}
endpoint.onchange = () => {
  describe();
  clear();
  button("replay").disabled = true;
  verdict(
    state.status === "active"
      ? "Ready to request a new quote."
      : reasons[state.status],
  );
};
async function send(path: string, proof?: string) {
  return fetch(path, {
    headers: {
      "Orbit-Session": state.id,
      ...(proof ? { "Payment-Signature": proof } : {}),
    },
  });
}
async function settle(attempt: { proof: string; path: string }) {
  const response = await send(attempt.path, attempt.proof);
  const body = await response.json();
  messages[0] = {
    label: "GET " + attempt.path + " / HTTP " + response.status,
    body: body.data ? { source: body.source, data: body.data } : body,
  };
  if (response.ok) {
    state = body.session;
    messages[3] = {
      label: "Payment-Response / decoded",
      body: decode(response.headers.get("payment-response")!),
    };
    step(2, "200 OK");
    verdict("Resource unlocked. Signature verified locally.", "success");
    render();
  } else {
    messages.length = 3;
    step(2, String(response.status), "blocked");
    verdict(reasons[body.error] ?? body.error, "blocked");
  }
  show(0);
}
button("run").onclick = () =>
  busy(async () => {
    clear();
    const route = catalog[endpoint.selectedIndex];
    const r = await send(route.path);
    if (r.status !== 402) {
      step(0, String(r.status), "blocked");
      throw Error();
    }
    const q = decode<Challenge>(r.headers.get("payment-required")!);
    step(0, "402");
    messages[1] = { label: "Payment-Required / decoded", body: q };
    const proof = signChallenge(key, q, state, route);
    messages[2] = { label: "Payment-Signature / decoded", body: decode(proof) };
    step(1, "Ed25519");
    last = { proof, path: route.path };
    await settle(last);
  });
button("replay").onclick = () =>
  busy(async () => {
    if (last) await settle(last);
  });

let sample = "",
  interval: number | undefined;
async function refresh() {
  if (button("refresh").disabled) return;
  button("refresh").disabled = true;
  try {
    const r = await fetch("/api/ledger");
    if (!r.ok) throw Error();
    const head: Awaited<ReturnType<typeof ledger>> = await r.json();
    sample = head.hash;
    el("sequence").textContent = "#" + head.sequence.toLocaleString("en-US");
    el("close").textContent = new Date(head.closed * 1000).toUTCString();
    el("protocol").textContent = String(head.protocol);
    el("median").textContent = head.fees.median + " stroops";
    el("p90").textContent = head.fees.p90 + " stroops";
    el("feeLedger").textContent = head.fees.ledger;
    el("health").textContent = "RPC and Horizon / refresh every 15 seconds";
    button("sample").disabled = false;
  } catch {
    el("health").textContent =
      "Testnet unavailable. Any values shown are stale.";
  } finally {
    button("refresh").disabled = false;
  }
}
button("refresh").onclick = refresh;
button("sample").onclick = () => {
  el<HTMLInputElement>("hash").value = sample;
};
el("lookup").onsubmit = async (e) => {
  e.preventDefault();
  const submit = el("lookup").querySelector(".primary") as HTMLButtonElement;
  submit.disabled = true;
  el("txstatus").textContent = "Reading Testnet…";
  el("tx").textContent = "";
  try {
    const response = await fetch(
      "/api/tx/" + el<HTMLInputElement>("hash").value,
    );
    if (!response.ok) throw Error();
    const data: Awaited<ReturnType<typeof verify>> = await response.json();
    el("txstatus").textContent =
      data.status === "NOT_FOUND"
        ? "Not found in recent RPC history."
        : data.status + " / Testnet envelope hash matched";
    el("tx").textContent = JSON.stringify(data, null, 2);
  } catch {
    el("txstatus").textContent =
      "Verification unavailable. Retry with a recent Testnet hash.";
  } finally {
    submit.disabled = false;
  }
};
function mode(live: boolean) {
  el("local").hidden = live;
  el("live").hidden = !live;
  el("network").textContent = live ? "Testnet read-only" : "Local sandbox";
  button("home").setAttribute("aria-pressed", String(!live));
  button("explore").setAttribute("aria-pressed", String(live));
  window.clearInterval(interval);
  if (live) {
    void refresh();
    interval = window.setInterval(refresh, 15000);
  }
}
button("home").onclick = () => mode(false);
button("explore").onclick = () => mode(true);
describe();
void start();
