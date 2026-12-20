import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { catalog, type Session } from "./protocol.ts";
import { control, Failure, gate, newSession } from "./gateway.ts";
import { ledger, verify } from "./network.ts";

async function body(req: IncomingMessage) {
  if (req.headers["content-type"] !== "application/json")
    throw new Failure(415, "json_required");
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 2048) throw new Failure(413, "body_too_large");
  }
  try {
    const value = JSON.parse(data);
    if (!value || typeof value !== "object") throw Error();
    return value;
  } catch {
    throw new Failure(400, "invalid_json");
  }
}
const types: Record<string, string> = {
  "index.html": "text/html",
  "app.js": "text/javascript",
  "style.css": "text/css",
  "manrope.woff2": "font/woff2",
  "plex.woff2": "font/woff2",
};
function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

export function createGateway() {
  const sessions = new Map<string, Session>();
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    );
    try {
      const host = req.headers.host;
      if (
        !host ||
        !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ||
        (req.headers.origin && req.headers.origin !== "http://" + host)
      )
        throw new Failure(403, "local_only");
      const path = req.url ?? "/";
      const file = path === "/" ? "index.html" : path.slice(1);
      if (req.method === "GET" && Object.hasOwn(types, file)) {
        const content = await readFile(
          new URL("../dist/" + file, import.meta.url),
        );
        res.writeHead(200, { "Content-Type": types[file] });
        return res.end(content);
      }
      if (req.method === "GET" && path === "/api/ledger")
        return reply(res, 200, await ledger());
      if (req.method === "GET" && path.startsWith("/api/tx/")) {
        const hash = path.slice(8);
        if (!/^[a-f0-9]{64}$/i.test(hash))
          throw new Failure(400, "invalid_hash");
        return reply(res, 200, await verify(hash));
      }
      if (req.method === "POST" && path === "/api/session") {
        const { agent, cap } = await body(req);
        const s = newSession(agent, cap);
        if (sessions.size >= 256)
          sessions.delete(sessions.keys().next().value!);
        sessions.set(s.id, s);
        return reply(res, 201, s);
      }
      const id = req.headers["orbit-session"];
      const session = typeof id === "string" ? sessions.get(id) : undefined;
      const route = catalog.find((r) => r.path === path);
      if (!route && path !== "/api/control")
        throw new Failure(404, "not_found");
      if (!session) throw new Failure(401, "session_missing");
      if (req.method === "POST" && path === "/api/control") {
        const { action } = await body(req);
        return reply(res, 200, control(session, action));
      }
      if (req.method === "GET" && route) {
        const proof = req.headers["payment-signature"];
        if (Array.isArray(proof)) throw new Failure(400, "malformed_payload");
        const result = gate(session, route, proof);
        res.setHeader(result.header, result.value);
        return reply(res, result.status, result.body);
      }
      throw new Failure(405, "method_not_allowed");
    } catch (e) {
      if (e instanceof Failure)
        return reply(res, e.status, { error: e.message });
      if (req.url?.startsWith("/api/"))
        return reply(res, 502, { error: "request_failed" });
      return reply(res, 500, { error: "server_error" });
    }
  });
}

const isMain =
  import.meta.main ??
  (Boolean(process.argv[1]) &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href);

if (isMain) {
  const port = Number(process.env.PORT ?? 4402);
  createGateway().listen(port, "127.0.0.1", () =>
    console.log("Orbit402  http://127.0.0.1:" + port),
  );
}
