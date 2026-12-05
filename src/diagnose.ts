/**
 * Turns a transport failure into the diagnostic a reader can act on. Most of
 * these symptoms have two owners, the session's network setup (the harness)
 * and the Mac or phone, so each message names both with its own fix, the
 * harness first when the executor cannot tell which fired ("Failures with two
 * causes" in Attest's executor guide).
 */
import type { Diagnostic } from "@sageox/attest";
import type { TransportError } from "./mcp-client.js";
import { EXECUTOR_ID } from "./schema.js";

export const CODE = {
  invalidPayload: `${EXECUTOR_ID}.invalid-payload`,
  unknownAction: `${EXECUTOR_ID}.unknown-action`,
  config: `${EXECUTOR_ID}.config`,
  unreachable: `${EXECUTOR_ID}.unreachable`,
  tlsUntrusted: `${EXECUTOR_ID}.tls-untrusted`,
  tlsPinMismatch: `${EXECUTOR_ID}.tls-pin-mismatch`,
  tlsHandshake: `${EXECUTOR_ID}.tls-handshake`,
  authRejected: `${EXECUTOR_ID}.auth-rejected`,
  authRateLimited: `${EXECUTOR_ID}.auth-rate-limited`,
  readOnlyToken: `${EXECUTOR_ID}.read-only-token`,
  forbidden: `${EXECUTOR_ID}.forbidden`,
  redirected: `${EXECUTOR_ID}.redirected`,
  notMcp: `${EXECUTOR_ID}.not-mcp`,
  httpError: `${EXECUTOR_ID}.http-error`,
  rpcError: `${EXECUTOR_ID}.rpc-error`,
  timeout: `${EXECUTOR_ID}.timeout`,
  invocationAborted: `${EXECUTOR_ID}.invocation-aborted`,
  connectionLost: `${EXECUTOR_ID}.connection-lost`,
  protocol: `${EXECUTOR_ID}.protocol-error`,
  disposed: `${EXECUTOR_ID}.disposed`,
  toolError: `${EXECUTOR_ID}.tool-error`,
  deviceState: `${EXECUTOR_ID}.device-state`,
  deliveryUnknown: `${EXECUTOR_ID}.delivery-unknown`,
  screenshotNotAttached: `${EXECUTOR_ID}.screenshot-not-attached`,
  internal: `${EXECUTOR_ID}.internal-error`,
} as const;

export function diagnostic(
  severity: Diagnostic["severity"],
  code: string,
  message: string,
  detail?: Diagnostic["detail"],
): Diagnostic {
  return { severity, code, message, ...(detail ? { detail } : {}) };
}

export interface FailureContext {
  url: URL;
  tool: string;
  connectTimeoutMs: number;
  requestTimeoutMs: number;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** One error diagnostic for a transport failure. Never carries the token. */
export function transportDiagnostic(error: TransportError, context: FailureContext): Diagnostic {
  const { url, tool } = context;
  const host = url.hostname;
  const where = `${url.origin}${url.pathname}`;
  const plainHttp = url.protocol === "http:";
  const failure = error.failure;
  const code = "code" in failure && failure.code ? ` (${failure.code})` : "";
  const fail = (c: string, message: string, detail: Record<string, string> = {}) =>
    diagnostic("error", c, `${tool}: ${message}`, { url: where, ...detail });

  switch (failure.kind) {
    case "dns":
      return fail(
        CODE.unreachable,
        `the session cannot resolve ${host}${code}. Two causes, two fixes: the host is missing from an armed \`session.allowHosts\` (a missing host fails at DNS inside the session), so add "${host}" there; or the name does not resolve from the session (Shuru resolves through a public resolver, so a \`.local\` or LAN-only name never does), so use a name public DNS answers with the Mac's address, or the Mac's IP address with \`session.allowAllHosts: true\`.`,
      );
    case "refused":
      if (LOOPBACK.has(host))
        return fail(
          CODE.unreachable,
          `nothing accepted the connection at ${url.host}${code}. Two causes, two fixes: inside an Attest session ${host} is the session itself, not the Mac, so point url at the Mac's name or address and run \`iphone-control viewer --lan\` there; or, on the Mac itself, the viewer is not running on that port (\`iphone-control viewer --port ${url.port || "8200"}\`).`,
        );
      return fail(
        CODE.unreachable,
        `nothing accepted the connection at ${url.host}${code}. Two causes, two fixes: the viewer is not listening there, so run \`iphone-control viewer --lan\` on the Mac (without --lan it listens on 127.0.0.1 only) and check its port (8200 unless --port says otherwise); or url names the wrong host or port.`,
      );
    case "unreachable":
    case "connect-timeout": {
      const symptom =
        failure.kind === "connect-timeout"
          ? `no connection to ${url.host} within ${context.connectTimeoutMs}ms`
          : `no route to ${url.host}${code}`;
      const network = plainHttp
        ? "this url is plain HTTP, and under an armed `session.allowHosts` plain HTTP never connects (the allowlist matches TLS SNI), so use https:// or `session.allowAllHosts: true`"
        : `the session may not reach it: an armed \`session.allowHosts\` must list "${host}", and an IP address sends no TLS SNI to match, so an address needs \`session.allowAllHosts: true\``;
      return fail(
        CODE.unreachable,
        `${symptom}. Two causes, two fixes: ${network}; or the Mac does not answer: it is asleep or off the network, a firewall blocks the port, or the viewer refuses the caller (it accepts only private, link-local and Tailscale addresses).`,
      );
    }
    case "connect-failed":
      return fail(CODE.unreachable, `could not connect to ${url.host}${code}: ${error.message}`);
    case "tls-untrusted":
      if (failure.code === "ERR_TLS_CERT_ALTNAME_INVALID")
        return fail(
          CODE.tlsUntrusted,
          `the certificate at ${url.host} does not name "${host}"${code}. Use a name the certificate lists in url, or pin the certificate with \`tlsFingerprint\` instead of checking its names.`,
        );
      return fail(
        CODE.tlsUntrusted,
        `the session does not trust the certificate at ${url.host}${code}. The viewer serves a self-signed certificate unless given one. Two fixes: pin it with \`tlsFingerprint\` (the SHA-256 that \`iphone-control service status\` and the viewer's start-up print); or give the viewer a certificate the session trusts (\`iphone-control viewer --tls-cert … --tls-key …\`).`,
      );
    case "tls-handshake":
      return fail(
        CODE.tlsHandshake,
        `the TLS handshake with ${url.host} failed${code}. Two causes, two fixes: the viewer is serving plain HTTP there (it speaks HTTPS only with --lan or a certificate), so start it with --lan; or another server holds that port, so check the port in url.`,
      );
    case "tls-pin-mismatch":
      if (failure.intercepted)
        return fail(
          CODE.tlsPinMismatch,
          `the certificate at ${url.host} is not the pinned one, yet the session trusts it: something between the session and the Mac terminates TLS. On Shuru that is the session's own proxy, which presents its certificate for every host a secret is bound to, so a pin can never match while the token is bound to "${host}". Remove \`tlsFingerprint\` and let the viewer's certificate be checked upstream, or stop binding the token to this host.`,
          { url: where, presented: failure.presented },
        );
      return fail(
        CODE.tlsPinMismatch,
        `the certificate at ${url.host} has SHA-256 ${failure.presented}, not the pinned tlsFingerprint. Two causes, two fixes: the viewer made a new certificate (it does when the Mac gets a new name or address), so read the fingerprint again from \`iphone-control service status\` and update tlsFingerprint; or another server answered, so check url's host and port.`,
        { url: where, presented: failure.presented },
      );
    case "http-status":
      return httpDiagnostic(failure.status, failure.body, failure.location, context);
    case "rpc-error":
      return fail(
        CODE.rpcError,
        `the viewer refused the MCP request: ${failure.message} (JSON-RPC ${failure.code}). Check that this iphone-control version offers ${tool}: \`iphone-control --version\`.`,
      );
    case "timeout":
      if (plainHttp)
        return fail(
          CODE.timeout,
          `no answer within requestTimeoutMs (${context.requestTimeoutMs}ms). Two causes, two fixes: this url is plain HTTP, and under an armed \`session.allowHosts\` a plain-HTTP request hangs instead of failing, so use https:// or \`session.allowAllHosts: true\`; or the viewer's daemon is busy (an auto-unlock, a slow WDA), so check \`iphone-control status\` on the Mac or raise requestTimeoutMs.`,
        );
      return fail(
        CODE.timeout,
        `no answer within requestTimeoutMs (${context.requestTimeoutMs}ms). The daemon behind the viewer may be busy (an auto-unlock, WDA restarting): check \`iphone-control status\` on the Mac, or raise requestTimeoutMs.`,
      );
    case "aborted":
      return fail(
        CODE.invocationAborted,
        `the verb's invocation budget ran out first. Raising requestTimeoutMs will not help: raise perInvocationTimeoutMs on the backend, or split the verb.`,
      );
    case "connection-lost":
      return fail(
        CODE.connectionLost,
        `the connection closed before the viewer answered${code}: the viewer was stopped or restarted, or its token was removed mid-call.`,
      );
    case "protocol":
      return fail(CODE.protocol, `the viewer's answer could not be read: ${failure.reason}.`);
    case "closed":
      return fail(CODE.disposed, "the executor is shutting down; nothing was sent.");
  }
}

function httpDiagnostic(
  status: number,
  body: string,
  location: string | null,
  context: FailureContext,
): Diagnostic {
  const { url, tool } = context;
  const where = `${url.origin}${url.pathname}`;
  const fail = (code: string, message: string) =>
    diagnostic("error", code, `${tool}: ${message}`, { url: where, status });
  if (status === 401)
    return fail(
      CODE.authRejected,
      `the viewer refused the token (401). Two causes, two fixes: the session sent a value the viewer never saw, because on Shuru a bound secret is substituted only for the hosts its binding lists, so the token's \`secrets\` binding in \`shuruProvider\` must list "${url.hostname}" exactly as url names it; or the token is wrong, replaced or removed, so read it again on the Mac with \`iphone-control viewer token\` (or \`viewer token show <name>\`).`,
    );
  if (status === 429)
    return fail(
      CODE.authRateLimited,
      "the viewer is refusing wrong tokens for the rest of this minute (429: more than 20 in a minute). Some client, this run or another, sends a wrong token: fix it, then run again after a minute.",
    );
  if (status === 403 && /read-only/i.test(body))
    return fail(
      CODE.readOnlyToken,
      "the token is read-only (403), and read-only tokens cannot use /mcp. Use one that may operate: `iphone-control viewer token add <name>` (without --read-only).",
    );
  if (status === 403)
    return fail(
      CODE.forbidden,
      `the viewer refused the request before checking the token (403). It answers only to its own names and addresses: start it with \`--lan-host ${url.hostname}\` (the Mac's name, <name>.local and its addresses are accepted already).`,
    );
  if (status >= 300 && status < 400)
    return fail(
      CODE.redirected,
      `the viewer redirected the request${location ? ` to ${location}` : ""} (${status}). From the network it serves HTTPS only: use https:// in url.`,
    );
  if (status === 404)
    return fail(
      CODE.notMcp,
      `${where} has no MCP endpoint (404). Check that url ends in /mcp and points at \`iphone-control viewer\`, not another server on that port.`,
    );
  return fail(
    CODE.httpError,
    `the viewer answered HTTP ${status}${body.trim() ? `: ${body.trim().slice(0, 200)}` : ""}.`,
  );
}

/** Added whenever an input may have reached the phone without a confirmed answer. */
export function deliveryUnknownDiagnostic(tool: string): Diagnostic {
  return diagnostic(
    "warning",
    CODE.deliveryUnknown,
    `${tool}: the input may have reached the phone, but no confirmed answer came back. It was not retried, since a repeated tap or typed text is not safe: look at the screen (screenshot or listElements) before the next input.`,
  );
}

export function screenshotNotAttachedDiagnostic(): Diagnostic {
  return diagnostic(
    "warning",
    CODE.screenshotNotAttached,
    "the phone's screenshot was taken but not attached to the run: Attest gives executor packages no public way to write a device image yet (ADR-008 D2 proposes an evidence writer, D5 a `native` screen kind). Its size and SHA-256 are in the result.",
  );
}
