/**
 * A small MCP Streamable HTTP client for iphone-control's viewer (`/mcp`):
 * initialize, initialized, tools/call, and DELETE on close. Hand-rolled rather
 * than `@modelcontextprotocol/sdk` because every dependency is staged into every
 * Attest session, and this needs four requests' worth of the protocol.
 *
 * What the viewer does, from iphone-control's source (apps/iphone-control/src/viewer):
 * `Authorization: Bearer <token>` on every request, 401 without it; one request
 * per connection; rmcp's stateful Streamable HTTP server behind it, which
 * answers a request as JSON or as an SSE stream and issues `mcp-session-id`.
 */
import { createHash } from "node:crypto";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { type Socket, isIP, connect as netConnect } from "node:net";
import { type TLSSocket, connect as tlsConnect } from "node:tls";
import { SseReader } from "./sse.js";

/** The MCP revision iphone-control's own HTTP tests speak (viewer/mcp.rs). */
export const PROTOCOL_VERSION = "2025-06-18";
export const CLIENT_NAME = "@sageox/attest-driver-physical-iphone";
export const CLIENT_VERSION = "0.1.0";

// A full-screen screenshot comes back as a JPEG scaled to points (a few hundred
// KB as base64). 16 MiB bounds a runaway stream without ever cutting a real answer.
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
// An error body is read only to tell causes apart (a read-only token vs. a Host
// refusal); the viewer's are one line.
const MAX_ERROR_BODY_BYTES = 4096;

/**
 * Whether the tool can have run. `no`: the request never reached tool dispatch
 * (no connection, TLS refused, HTTP-level refusal). `maybe`: it was sent and no
 * whole answer came back, so a tap or typed text may have reached the phone.
 */
export type Delivered = "no" | "maybe";

export type TransportFailure =
  | { kind: "dns" | "refused" | "unreachable" | "connect-failed"; code: string | null }
  | { kind: "connect-timeout" }
  | { kind: "tls-untrusted"; code: string | null }
  | { kind: "tls-handshake"; code: string | null }
  | { kind: "tls-pin-mismatch"; presented: string; intercepted: boolean }
  | {
      kind: "http-status";
      status: number;
      body: string;
      location: string | null;
    }
  | { kind: "rpc-error"; code: number; message: string }
  | { kind: "timeout" }
  | { kind: "aborted" }
  | { kind: "connection-lost"; code: string | null }
  | { kind: "protocol"; reason: string }
  | { kind: "closed" };

export class TransportError extends Error {
  constructor(
    readonly failure: TransportFailure,
    readonly delivered: Delivered,
    message: string,
  ) {
    super(message);
    this.name = "TransportError";
  }
}

export interface ToolContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolResult {
  content: ToolContent[];
  structuredContent: Record<string, unknown> | null;
  isError: boolean;
}

export interface McpClientOptions {
  url: URL;
  token: string;
  /** Normalized `AB:CD:…` SHA-256, or null to verify against trusted CAs. */
  fingerprint: string | null;
  connectTimeoutMs: number;
  requestTimeoutMs: number;
}

interface JsonRpcResponse {
  id: number;
  result?: unknown;
  error?: { code: number; message: string };
}

// JSON-RPC errors these codes name are raised before a tool runs; any other
// error from a tools/call could have come from inside one.
const PRE_DISPATCH_RPC_ERRORS = new Set([-32700, -32600, -32601, -32602]);

const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME", "EAI_NODATA"]);
const UNREACHABLE_CODES = new Set([
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EHOSTDOWN",
  "ENETDOWN",
  "EADDRNOTAVAIL",
]);
// Node's codes for a certificate chain the client does not trust, or one that
// does not name the host.
const UNTRUSTED_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_ISSUER_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function codeOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

function connectFailure(error: unknown, tls: boolean): TransportError {
  const code = codeOf(error);
  const text = error instanceof Error ? error.message : String(error);
  let failure: TransportFailure;
  if (code !== null && DNS_CODES.has(code)) failure = { kind: "dns", code };
  else if (code === "ECONNREFUSED") failure = { kind: "refused", code };
  else if (code !== null && UNREACHABLE_CODES.has(code)) failure = { kind: "unreachable", code };
  else if (tls && code !== null && UNTRUSTED_CODES.has(code))
    failure = { kind: "tls-untrusted", code };
  else if (tls && (code?.startsWith("ERR_SSL") || code === "ECONNRESET"))
    failure = { kind: "tls-handshake", code };
  else failure = { kind: "connect-failed", code };
  return new TransportError(failure, "no", text);
}

/**
 * A connected socket, and for https one whose certificate already passed: the
 * pin when one is set, else the trusted CAs and host name. No request byte is
 * written before this resolves, so a refused certificate never sees the token.
 */
function openSocket(
  options: McpClientOptions,
  signal: AbortSignal,
  sockets: Set<Socket>,
): Promise<Socket> {
  const { url, fingerprint, connectTimeoutMs } = options;
  const tls = url.protocol === "https:";
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port || (tls ? 443 : 80));
  return new Promise<Socket>((resolve, reject) => {
    let settled = false;
    const socket: Socket = tls
      ? tlsConnect({
          host,
          port,
          // SNI carries a name, never an address (Node warns on an IP), and it
          // is what a session's allowlist matches on.
          ...(isIP(host) === 0 ? { servername: host } : {}),
          // With a pin, the pin is the whole check: the viewer's self-signed
          // certificate chains to nothing and may not list the address used.
          rejectUnauthorized: fingerprint === null,
          ALPNProtocols: ["http/1.1"],
        })
      : netConnect({ host, port });
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    const finish = (error: TransportError | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      socket.removeListener("error", onError);
      if (error === null) {
        resolve(socket);
        return;
      }
      socket.destroy();
      reject(error);
    };
    const onAbort = () =>
      finish(new TransportError({ kind: "aborted" }, "no", "aborted while connecting"));
    const onError = (error: unknown) => finish(connectFailure(error, tls));
    const timer = setTimeout(
      () =>
        finish(
          new TransportError(
            { kind: "connect-timeout" },
            "no",
            `no connection within ${connectTimeoutMs}ms`,
          ),
        ),
      connectTimeoutMs,
    );
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    socket.once("error", onError);
    if (!tls) {
      socket.once("connect", () => finish(null));
      return;
    }
    socket.once("secureConnect", () => {
      const secure = socket as TLSSocket;
      if (fingerprint === null) {
        finish(null);
        return;
      }
      const presented = secure.getPeerCertificate().fingerprint256 ?? "";
      if (presented === fingerprint) {
        finish(null);
        return;
      }
      // `authorized` is still computed without rejectUnauthorized: a peer the
      // session's CAs trust but that is not the pinned viewer is a TLS proxy
      // in between (Shuru presents its own for hosts a secret is bound to).
      finish(
        new TransportError(
          { kind: "tls-pin-mismatch", presented, intercepted: secure.authorized },
          "no",
          "certificate fingerprint does not match tlsFingerprint",
        ),
      );
    });
  });
}

function readCapped(response: IncomingMessage, cap: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > cap) {
        response.destroy(new Error(`response is larger than ${cap} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    response.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    // `on`, not `once`: a second error after the first would otherwise be unhandled.
    response.on("error", reject);
    response.once("aborted", () => reject(new Error("response aborted")));
  });
}

function isResponse(message: unknown, id: number): message is JsonRpcResponse {
  if (message === null || typeof message !== "object") return false;
  const m = message as Record<string, unknown>;
  return m.id === id && ("result" in m || "error" in m);
}

/** The response to `id` in an SSE stream; other messages (notifications, priming events) are skipped. */
function readSse(response: IncomingMessage, id: number): Promise<JsonRpcResponse | null> {
  return new Promise((resolve, reject) => {
    const reader = new SseReader();
    let size = 0;
    let done = false;
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => {
      if (done) return;
      size += Buffer.byteLength(chunk);
      if (size > MAX_RESPONSE_BYTES) {
        done = true;
        reject(new Error(`event stream is larger than ${MAX_RESPONSE_BYTES} bytes`));
        response.destroy();
        return;
      }
      for (const event of reader.push(chunk)) {
        if (event.event !== "message" || event.data.trim() === "") continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          continue;
        }
        if (isResponse(parsed, id)) {
          done = true;
          resolve(parsed);
          // The answer is in; the stream has nothing else this call needs.
          response.destroy();
          return;
        }
      }
    });
    response.once("end", () => {
      if (!done) resolve(null);
    });
    response.on("error", (error) => {
      if (!done) reject(error);
    });
  });
}

interface Exchange {
  status: number;
  sessionId: string | null;
  message: JsonRpcResponse | null;
}

export class McpClient {
  private sessionId: string | null = null;
  private protocolVersion = PROTOCOL_VERSION;
  private initializing: Promise<void> | null = null;
  private nextId = 1;
  private closed = false;
  private readonly sockets = new Set<Socket>();

  constructor(private readonly options: McpClientOptions) {}

  private headers(body: string | null): Record<string, string> {
    const headers: Record<string, string> = {
      // Explicit: `url.host` leaves a default port out, as the viewer's Host check expects.
      Host: this.options.url.host,
      Authorization: `Bearer ${this.options.token}`,
      Accept: "application/json, text/event-stream",
    };
    if (body !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(body));
    }
    if (this.sessionId !== null) {
      headers["Mcp-Session-Id"] = this.sessionId;
      headers["Mcp-Protocol-Version"] = this.protocolVersion;
    }
    return headers;
  }

  /**
   * One HTTP request on its own connection. Resolves with the JSON-RPC answer
   * to `id` (or none, for a notification or DELETE); rejects with a
   * TransportError that says whether the request may have been acted on.
   */
  private async exchange(
    method: "POST" | "DELETE",
    body: string | null,
    id: number | null,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<Exchange> {
    const socket = await openSocket(this.options, signal, this.sockets);
    return new Promise<Exchange>((resolve, reject) => {
      let settled = false;
      const finish = (error: TransportError | null, value?: Exchange) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (error !== null) {
          socket.destroy();
          reject(error);
          return;
        }
        resolve(value as Exchange);
      };
      const lost = (detail: unknown) =>
        finish(
          new TransportError(
            { kind: "connection-lost", code: codeOf(detail) },
            "maybe",
            detail instanceof Error ? detail.message : "the connection closed before an answer",
          ),
        );
      const onAbort = () =>
        finish(new TransportError({ kind: "aborted" }, "maybe", "aborted while waiting"));
      const timer = setTimeout(
        () =>
          finish(
            new TransportError({ kind: "timeout" }, "maybe", `no answer within ${timeoutMs}ms`),
          ),
        timeoutMs,
      );
      if (signal.aborted) {
        // Aborted between connecting and writing: nothing was sent.
        finish(new TransportError({ kind: "aborted" }, "no", "aborted before sending"));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });

      const request = httpRequest({
        method,
        path: this.options.url.pathname,
        headers: this.headers(body),
        // The socket is already connected and, for https, verified: the
        // request is written only to it.
        createConnection: () => socket,
      });
      // `on`: after the answer, a reset still reports here, and must not go unhandled.
      request.on("error", lost);
      request.once("response", (response) => {
        const status = response.statusCode ?? 0;
        const sessionHeader = response.headers["mcp-session-id"];
        const sessionId = typeof sessionHeader === "string" ? sessionHeader : null;
        if (status < 200 || status >= 300) {
          readCapped(response, MAX_ERROR_BODY_BYTES)
            .catch(() => "")
            .then((text) => {
              const location = response.headers.location;
              finish(
                new TransportError(
                  {
                    kind: "http-status",
                    status,
                    body: text.slice(0, 500),
                    location: typeof location === "string" ? location : null,
                  },
                  // The viewer refuses before routing (auth, Host, redirect,
                  // unknown session): nothing ran. A 5xx may have come from a
                  // tool that started.
                  status >= 500 ? "maybe" : "no",
                  `HTTP ${status}`,
                ),
              );
            });
          return;
        }
        if (id === null || status === 202 || status === 204) {
          response.resume();
          finish(null, { status, sessionId, message: null });
          return;
        }
        const type = String(response.headers["content-type"] ?? "");
        const read: Promise<JsonRpcResponse | null> = type.startsWith("text/event-stream")
          ? readSse(response, id)
          : readCapped(response, MAX_RESPONSE_BYTES).then((text) => {
              const parsed: unknown = JSON.parse(text);
              return isResponse(parsed, id) ? parsed : null;
            });
        read.then(
          (message) => {
            if (message === null) {
              finish(
                new TransportError(
                  {
                    kind: "protocol",
                    reason: "the answer ended without a response to this request",
                  },
                  "maybe",
                  "no JSON-RPC response",
                ),
              );
              return;
            }
            finish(null, { status, sessionId, message });
          },
          (error: unknown) =>
            finish(
              new TransportError(
                {
                  kind: "protocol",
                  reason: error instanceof Error ? error.message : String(error),
                },
                "maybe",
                "unreadable answer",
              ),
            ),
        );
      });
      request.end(body ?? undefined);
    });
  }

  private async rpc(method: string, params: unknown, signal: AbortSignal): Promise<Exchange> {
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return this.exchange("POST", body, id, signal, this.options.requestTimeoutMs);
  }

  private initialize(signal: AbortSignal): Promise<void> {
    this.initializing ??= (async () => {
      const answer = await this.rpc(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
        },
        signal,
      );
      const error = answer.message?.error;
      if (error)
        throw new TransportError(
          { kind: "rpc-error", code: error.code, message: error.message },
          "no",
          "initialize refused",
        );
      const result = answer.message?.result as { protocolVersion?: unknown } | undefined;
      if (typeof result?.protocolVersion === "string")
        this.protocolVersion = result.protocolVersion;
      this.sessionId = answer.sessionId;
      const notification = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
      await this.exchange("POST", notification, null, signal, this.options.requestTimeoutMs);
    })().catch((error: unknown) => {
      // The next action tries again; initialize changes nothing on the phone.
      this.initializing = null;
      this.sessionId = null;
      throw error;
    });
    return this.initializing;
  }

  /**
   * Calls one tool. Never retried, with one exception that cannot repeat an
   * input: a 404 for an expired session is answered before any tool runs, so
   * the call is sent once more on a fresh session.
   */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    if (this.closed)
      throw new TransportError({ kind: "closed" }, "no", "the executor was disposed");
    await this.initialize(signal);
    let answer: Exchange;
    try {
      answer = await this.rpc("tools/call", { name, arguments: args }, signal);
    } catch (error) {
      const expired =
        error instanceof TransportError &&
        error.failure.kind === "http-status" &&
        error.failure.status === 404 &&
        this.sessionId !== null;
      if (!expired) throw error;
      this.sessionId = null;
      this.initializing = null;
      await this.initialize(signal);
      answer = await this.rpc("tools/call", { name, arguments: args }, signal);
    }
    const message = answer.message as JsonRpcResponse;
    if (message.error)
      throw new TransportError(
        { kind: "rpc-error", code: message.error.code, message: message.error.message },
        PRE_DISPATCH_RPC_ERRORS.has(message.error.code) ? "no" : "maybe",
        "tools/call refused",
      );
    return toolResult(message.result);
  }

  /** Ends the MCP session (best effort) and drops every open connection. Idempotent. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const sessionId = this.sessionId;
    if (sessionId !== null) {
      try {
        await this.exchange(
          "DELETE",
          null,
          null,
          new AbortController().signal,
          this.options.connectTimeoutMs,
        );
      } catch {
        // The viewer forgets an idle session on its own; a failed goodbye is not a failure.
      }
    }
    this.sessionId = null;
    for (const socket of this.sockets) socket.destroy();
  }
}

function toolResult(result: unknown): ToolResult {
  if (result === null || typeof result !== "object")
    throw new TransportError(
      { kind: "protocol", reason: "tools/call returned no result object" },
      "maybe",
      "no result",
    );
  const r = result as Record<string, unknown>;
  const content = Array.isArray(r.content)
    ? r.content.filter(
        (block): block is ToolContent =>
          block !== null && typeof block === "object" && typeof block.type === "string",
      )
    : [];
  const structured = r.structuredContent;
  return {
    content,
    structuredContent:
      structured !== null && typeof structured === "object" && !Array.isArray(structured)
        ? (structured as Record<string, unknown>)
        : null,
    isError: r.isError === true,
  };
}

/** SHA-256 of base64 image data, and its size, without keeping the bytes. */
export function digestBase64(data: string): { bytes: number; sha256: string } {
  const buffer = Buffer.from(data, "base64");
  return { bytes: buffer.length, sha256: createHash("sha256").update(buffer).digest("hex") };
}
