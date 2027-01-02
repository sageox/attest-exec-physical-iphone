/**
 * A fake iphone-control viewer: an in-process HTTP(S) server speaking the
 * slice of MCP Streamable HTTP the real one does (bearer auth, session ids,
 * JSON or SSE answers), with scripted tool results and failure modes.
 */
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer as createHttpServer,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ExecutorContext,
  InteractionExecutor,
  SessionResourceMap,
  SessionResourceName,
  SessionResources,
} from "@sageox/attest";
import { MissingSessionResourceError } from "@sageox/attest";
import { createPhysicalIphoneExecutor } from "../src/executor.js";
import { type IphoneAction, physicalIphoneConfigSchema } from "../src/schema.js";

export const TOKEN = "tok_7f3a9c2e5b1d4f6a8c0e2b4d6f8a0c2e";

export const ctx = (signal?: AbortSignal): ExecutorContext => ({
  signal: signal ?? new AbortController().signal,
});

export function resources(env: Record<string, string>): SessionResources {
  return {
    require<N extends SessionResourceName>(name: N): SessionResourceMap[N] {
      throw new MissingSessionResourceError(name);
    },
    env,
    // This executor attaches no files and mints no secrets.
    evidence: { write: async () => undefined },
    secrets: { learn: () => undefined },
  };
}

export type ToolResultBody = {
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type ToolReply =
  | { result: ToolResultBody }
  /** Never answer: the client's own deadline must end it. */
  | { hang: true }
  /** Send headers and a priming event, then close without a response. */
  | { cutOff: true }
  | { httpStatus: number; body?: string; contentType?: string; headers?: Record<string, string> }
  | { rpcError: { code: number; message: string } };

export type ToolHandler = (args: Record<string, unknown>, request: Recorded) => ToolReply;

export interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: { id?: number; method?: string; params?: Record<string, unknown> } | null;
}

export const text = (value: string, extra: Partial<ToolResultBody> = {}): ToolReply => ({
  result: { content: [{ type: "text", text: value }], ...extra },
});

export interface FakeViewer {
  url: string;
  port: number;
  requests: Recorded[];
  tools: Map<string, ToolHandler>;
  /** Forget every session, as a restarted viewer would. */
  expireSessions(): void;
  toolCalls(name?: string): Recorded[];
  close(): Promise<void>;
}

export async function startFakeViewer(
  options: {
    token?: string;
    framing?: "json" | "sse";
    tls?: { key: string; cert: string };
  } = {},
): Promise<FakeViewer> {
  const token = options.token ?? TOKEN;
  const framing = options.framing ?? "sse";
  const requests: Recorded[] = [];
  const tools = new Map<string, ToolHandler>();
  const sessions = new Set<string>();
  let sessionSeq = 0;

  const answer = (res: ServerResponse, id: number, payload: unknown, sessionId?: string) => {
    const message = JSON.stringify({ jsonrpc: "2.0", id, ...(payload as object) });
    const headers: Record<string, string> = sessionId ? { "mcp-session-id": sessionId } : {};
    if (framing === "json") {
      res.writeHead(200, { ...headers, "content-type": "application/json" });
      res.end(message);
      return;
    }
    res.writeHead(200, { ...headers, "content-type": "text/event-stream" });
    // iphone-control 0.3.8's viewer opens every answer with an empty-data
    // priming event (seen on a real viewer); an id-only event and a
    // notification are allowed too. The client must skip all three and find
    // the response by id.
    res.write("data: \nid: 0\nretry: 3000\n\n");
    res.write("id: 1\n\n");
    res.write(
      `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "working" } })}\n\n`,
    );
    // Split mid-event, CRLF included, so the reader's chunk handling is exercised.
    const event = `event: message\r\ndata: ${message}\r\n\r\n`;
    const cut = Math.floor(event.length / 2);
    res.write(event.slice(0, cut));
    setImmediate(() => res.end(event.slice(cut)));
  };

  const handle = (req: IncomingMessage, res: ServerResponse, raw: string) => {
    let body: Recorded["body"] = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    const recorded: Recorded = {
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      body,
    };
    requests.push(recorded);
    if (req.url !== "/mcp") {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res
        .writeHead(401, {
          "content-type": "text/plain",
          "www-authenticate": 'Bearer realm="iphone-control"',
        })
        // Echoes what it was sent, as a careless server might: the executor
        // must not carry it into an outcome.
        .end(`log in: Authorization: Bearer <token> (got ${req.headers.authorization ?? "none"})`);
      return;
    }
    const sessionId = req.headers["mcp-session-id"];
    if (req.method === "DELETE") {
      if (typeof sessionId === "string") sessions.delete(sessionId);
      res.writeHead(200).end();
      return;
    }
    if (body?.method === "initialize") {
      const id = `sess-${++sessionSeq}`;
      sessions.add(id);
      answer(
        res,
        body.id ?? 0,
        {
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "iphone-control", version: "0.3.8" },
          },
        },
        id,
      );
      return;
    }
    if (typeof sessionId !== "string" || !sessions.has(sessionId)) {
      res.writeHead(404, { "content-type": "text/plain" }).end("session not found");
      return;
    }
    if (body?.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (body?.method === "tools/call") {
      const name = String(body.params?.name ?? "");
      const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
      const handler = tools.get(name);
      const reply: ToolReply = handler
        ? handler(args, recorded)
        : { rpcError: { code: -32602, message: `unknown tool ${name}` } };
      if ("hang" in reply) return;
      if ("cutOff" in reply) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("id: 0\nretry: 3000\n\n");
        setImmediate(() => res.socket?.destroy());
        return;
      }
      if ("httpStatus" in reply) {
        res
          .writeHead(reply.httpStatus, {
            "content-type": reply.contentType ?? "text/plain",
            ...reply.headers,
          })
          .end(reply.body ?? "");
        return;
      }
      if ("rpcError" in reply) {
        answer(res, body.id ?? 0, { error: reply.rpcError });
        return;
      }
      answer(res, body.id ?? 0, { result: reply.result });
      return;
    }
    res.writeHead(400).end("bad request");
  };

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => handle(req, res, Buffer.concat(chunks).toString("utf8")));
  };
  const server: Server = options.tls
    ? createHttpsServer({ key: options.tls.key, cert: options.tls.cert }, listener)
    : createHttpServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `${options.tls ? "https" : "http"}://127.0.0.1:${port}/mcp`,
    port,
    requests,
    tools,
    expireSessions: () => sessions.clear(),
    toolCalls: (name) =>
      requests.filter(
        (r) =>
          r.body?.method === "tools/call" && (name === undefined || r.body.params?.name === name),
      ),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A throwaway self-signed certificate for 127.0.0.1, made with openssl, and its SHA-256. */
export function selfSignedCert(): { key: string; cert: string; fingerprint: string } {
  const dir = mkdtempSync(join(tmpdir(), "fake-viewer-tls-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "2",
        "-subj",
        "/CN=fake-viewer",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
      ],
      { stdio: "ignore" },
    );
    const cert = readFileSync(join(dir, "cert.pem"), "utf8");
    return {
      key: readFileSync(join(dir, "key.pem"), "utf8"),
      cert,
      fingerprint: new X509Certificate(cert).fingerprint256,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const live: InteractionExecutor<IphoneAction>[] = [];

/** An executor pointed at `url`; disposed by `disposeAll` (call it in afterEach). */
export async function executor(
  url: string,
  options: { token?: string; config?: Record<string, unknown>; env?: Record<string, string> } = {},
) {
  const config = physicalIphoneConfigSchema.parse({
    connectTimeoutMs: 2_000,
    requestTimeoutMs: 5_000,
    ...options.config,
  });
  const exec = await createPhysicalIphoneExecutor(
    config,
    resources({
      IPHONE_CONTROL_URL: url,
      IPHONE_CONTROL_TOKEN: options.token ?? TOKEN,
      ...options.env,
    }),
  );
  live.push(exec);
  return exec;
}

export async function disposeAll(): Promise<void> {
  await Promise.all(live.splice(0).map((exec) => exec.dispose?.()));
}

/** Every string anywhere in `value`, for "never appears" assertions. */
export function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}
