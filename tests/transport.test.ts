// The executor against a fake viewer over real HTTP(S) on loopback: auth,
// framing, sessions, TLS pinning, and every failure's outcome and diagnostic.
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { physicalIphoneExecutor } from "../src/index.js";
import {
  type FakeViewer,
  TOKEN,
  ctx,
  disposeAll,
  executor,
  selfSignedCert,
  startFakeViewer,
  strings,
  text,
} from "./helpers.js";

const a = physicalIphoneExecutor.actions;
const viewers: FakeViewer[] = [];

async function viewer(options: Parameters<typeof startFakeViewer>[0] = {}): Promise<FakeViewer> {
  const v = await startFakeViewer(options);
  viewers.push(v);
  return v;
}

afterEach(async () => {
  await disposeAll();
  await Promise.all(viewers.splice(0).map((v) => v.close()));
});

const READY_STATUS =
  "WDA ready: True\nLocked: unlocked\nForeground app: com.apple.Preferences\nScreen: 402x874 points\nDaemon: Ready";

describe.each(["json", "sse"] as const)("an MCP session over %s answers", (framing) => {
  it("sends the token as a bearer on every request, and the session id after initialize", async () => {
    const v = await viewer({ framing });
    v.tools.set("iphone_status", () => text(READY_STATUS));
    const exec = await executor(v.url);

    const outcome = await exec.execute(a.status(), ctx());
    expect(outcome.status).toBe("completed");
    expect(outcome.raw).toMatchObject({ daemon: "Ready", wdaReady: true, locked: false });

    expect(v.requests.map((r) => r.body?.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    for (const request of v.requests) expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const [, initialized, call] = v.requests;
    expect(initialized?.headers["mcp-session-id"]).toBe("sess-1");
    expect(call?.headers["mcp-session-id"]).toBe("sess-1");
    expect(call?.headers["mcp-protocol-version"]).toBe("2025-06-18");
    expect(call?.headers.accept).toBe("application/json, text/event-stream");

    await exec.dispose?.();
    expect(v.requests.at(-1)?.method).toBe("DELETE");
    await exec.dispose?.();
    expect(v.requests.filter((r) => r.method === "DELETE")).toHaveLength(1);
  });
});

describe("a session the viewer forgot", () => {
  it("is opened again, and the tool still runs exactly once", async () => {
    const v = await viewer();
    v.tools.set("iphone_tap", () =>
      text("Tapped (10,20)", { structuredContent: { delivery: "sent" } }),
    );
    const exec = await executor(v.url);
    expect((await exec.execute(a.tap({ x: 1, y: 1 }), ctx())).status).toBe("completed");
    v.expireSessions();

    const outcome = await exec.execute(a.tap({ x: 10, y: 20 }), ctx());
    expect(outcome.status).toBe("completed");
    expect(outcome.raw.delivery).toBe("sent");
    expect(v.requests.filter((r) => r.body?.method === "initialize")).toHaveLength(2);
    // One refused by the 404 before any tool ran, then one that ran.
    const calls = v.requests.filter((r) => r.body?.method === "tools/call");
    expect(calls).toHaveLength(3);
    expect(calls[1]?.headers["mcp-session-id"]).toBe("sess-1");
    expect(calls[2]?.headers["mcp-session-id"]).toBe("sess-2");
  });
});

describe("TLS", () => {
  const cert = selfSignedCert();

  it("talks to a viewer whose certificate matches the pin", async () => {
    const v = await viewer({ tls: cert });
    v.tools.set("iphone_status", () => text(READY_STATUS));
    const lower = cert.fingerprint.replace(/:/g, "").toLowerCase();
    const exec = await executor(v.url, { config: { tlsFingerprint: lower } });
    const outcome = await exec.execute(a.status(), ctx());
    expect(outcome.status).toBe("completed");
  });

  it("refuses a certificate that does not match the pin before sending anything", async () => {
    const v = await viewer({ tls: cert });
    v.tools.set("iphone_status", () => text(READY_STATUS));
    const exec = await executor(v.url, { config: { tlsFingerprint: "AB".repeat(32) } });
    const outcome = await exec.execute(a.tap({ x: 1, y: 1 }), ctx());
    expect(outcome.status).toBe("failed");
    expect(outcome.raw.delivery).toBe("not_sent");
    const [d] = outcome.diagnostics ?? [];
    expect(d?.code).toBe("physical-iphone.tls-pin-mismatch");
    expect(d?.message).toContain(cert.fingerprint);
    expect(d?.message).toContain("iphone-control service status");
    // The server never saw a request: no token went over the refused connection.
    expect(v.requests).toHaveLength(0);
  });

  it("names both fixes for a self-signed certificate with no pin", async () => {
    const v = await viewer({ tls: cert });
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.status(), ctx());
    expect(outcome.status).toBe("failed");
    const [d] = outcome.diagnostics ?? [];
    expect(d?.code).toBe("physical-iphone.tls-untrusted");
    expect(d?.message).toContain("tlsFingerprint");
    expect(d?.message).toContain("--tls-cert");
    expect(v.requests).toHaveLength(0);
  });
});

describe("a tool that reports an error", () => {
  it("fails the action with iphone-control's words and what iphone_status says", async () => {
    const v = await viewer();
    v.tools.set("iphone_tap_element", () =>
      text("WDA isn't running. The requested input was not sent.", {
        isError: true,
        structuredContent: { delivery: "not_sent", stage: "preflight" },
      }),
    );
    v.tools.set("iphone_status", () =>
      text(
        "WDA ready: False\nLocked: locked (no auto-unlock configured; unlock by hand)\nDaemon: Starting WDA",
      ),
    );
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.tapElement({ text: "General" }), ctx());

    expect(outcome.status).toBe("failed");
    expect(outcome.raw).toMatchObject({
      delivery: "not_sent",
      text: expect.stringContaining("WDA"),
    });
    const codes = outcome.diagnostics?.map((d) => d.code);
    expect(codes).toEqual(["physical-iphone.tool-error", "physical-iphone.device-state"]);
    expect(outcome.diagnostics?.[0]?.message).toContain("WDA isn't running");
    expect(outcome.diagnostics?.[1]?.message).toContain("not ready (Starting WDA)");
    expect(v.toolCalls("iphone_tap_element")).toHaveLength(1);
  });
});

describe("delivery that cannot be confirmed", () => {
  it("is never retried when iphone-control says the input may have reached the phone", async () => {
    const v = await viewer();
    v.tools.set("iphone_type_text", () =>
      text(
        "Typing failed midway. Input may have reached the phone. Inspect the screen before retrying.",
        {
          isError: true,
          structuredContent: { delivery: "unknown", stage: "reply" },
        },
      ),
    );
    v.tools.set("iphone_status", () => text(READY_STATUS));
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.typeText({ text: "hello", submit: true }), ctx());

    expect(outcome.status).toBe("failed");
    expect(outcome.raw.delivery).toBe("unknown");
    expect(outcome.diagnostics?.map((d) => d.code)).toContain("physical-iphone.delivery-unknown");
    expect(v.toolCalls("iphone_type_text")).toHaveLength(1);
  });

  it("is unknown, and not retried, when the answer is cut off after sending", async () => {
    const v = await viewer();
    v.tools.set("iphone_tap", () => ({ cutOff: true }));
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.tap({ x: 5, y: 5 }), ctx());
    expect(outcome.status).toBe("failed");
    expect(outcome.raw.delivery).toBe("unknown");
    expect(outcome.diagnostics?.map((d) => d.code)).toEqual([
      "physical-iphone.protocol-error",
      "physical-iphone.delivery-unknown",
    ]);
    expect(v.toolCalls("iphone_tap")).toHaveLength(1);
  });

  it("is unknown, and not retried, when no answer comes within requestTimeoutMs", async () => {
    const v = await viewer();
    v.tools.set("iphone_swipe", () => ({ hang: true }));
    const exec = await executor(v.url, { config: { requestTimeoutMs: 300 } });
    const outcome = await exec.execute(
      a.swipe({ fromX: 200, fromY: 700, toX: 200, toY: 300 }),
      ctx(),
    );
    expect(outcome.status).toBe("timeout");
    expect(outcome.raw.delivery).toBe("unknown");
    expect(outcome.diagnostics?.[0]?.code).toBe("physical-iphone.timeout");
    expect(v.toolCalls("iphone_swipe")).toHaveLength(1);
  });

  it("reports the invocation budget, not the request cap, when the step is aborted", async () => {
    const v = await viewer();
    v.tools.set("iphone_launch_app", () => ({ hang: true }));
    const exec = await executor(v.url);
    const abort = new AbortController();
    const pending = exec.execute(a.launchApp({ app: "Settings" }), ctx(abort.signal));
    // Abort once the call is on the wire.
    while (v.toolCalls("iphone_launch_app").length === 0) await new Promise((r) => setImmediate(r));
    abort.abort();
    const outcome = await pending;
    expect(outcome.status).toBe("timeout");
    expect(outcome.raw.delivery).toBe("unknown");
    expect(outcome.diagnostics?.[0]?.code).toBe("physical-iphone.invocation-aborted");
    expect(outcome.diagnostics?.[0]?.message).toContain("perInvocationTimeoutMs");
  });
});

describe("the token", () => {
  it("never appears in any outcome or diagnostic, even when the viewer echoes it", async () => {
    const v = await viewer();
    const echo = `Tapped. Debug: Authorization: Bearer ${TOKEN}`;
    v.tools.set("iphone_tap", () =>
      text(echo, { structuredContent: { delivery: "sent", note: TOKEN } }),
    );
    v.tools.set("iphone_type_text", () =>
      text(`failed for ${TOKEN}`, { isError: true, structuredContent: { delivery: "not_sent" } }),
    );
    v.tools.set("iphone_status", () => text(`${READY_STATUS}\nToken: ${TOKEN}`));
    const exec = await executor(v.url);
    const outcomes = [
      await exec.execute(a.tap({ x: 1, y: 1 }), ctx()),
      await exec.execute(a.typeText({ text: "secret words" }), ctx()),
      await exec.execute(a.status(), ctx()),
    ];
    // A wrong token, echoed back in the viewer's 401 body.
    const wrong = await executor(v.url, { token: "wrong-token-0123456789abcdef" });
    outcomes.push(await wrong.execute(a.status(), ctx()));
    expect(outcomes[3]?.diagnostics?.[0]?.code).toBe("physical-iphone.auth-rejected");

    const all = strings(outcomes).join("\n");
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("wrong-token-0123456789abcdef");
    expect(all).toContain("[token]");
  });
});

describe("a viewer the session cannot reach", () => {
  it("names the session and the Mac when nothing listens on a loopback port", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const exec = await executor(`https://127.0.0.1:${port}/mcp`);
    const outcome = await exec.execute(a.tap({ x: 1, y: 1 }), ctx());
    expect(outcome.status).toBe("failed");
    expect(outcome.raw.delivery).toBe("not_sent");
    const [d] = outcome.diagnostics ?? [];
    expect(d?.code).toBe("physical-iphone.unreachable");
    expect(d?.message).toContain("Two causes");
    expect(d?.message).toContain("the session itself, not the Mac");
    expect(d?.message).toContain(`iphone-control viewer --port ${port}`);
  });

  it("puts the allowlist first when the name does not resolve", async () => {
    const exec = await executor("https://phone-mac.invalid:8200/mcp");
    const outcome = await exec.execute(a.status(), ctx());
    const [d] = outcome.diagnostics ?? [];
    expect(d?.code).toBe("physical-iphone.unreachable");
    const message = d?.message ?? "";
    expect(message.indexOf("session.allowHosts")).toBeGreaterThan(-1);
    expect(message.indexOf("session.allowHosts")).toBeLessThan(message.indexOf("public resolver"));
  });
});

describe("HTTP refusals", () => {
  it.each([
    [
      403,
      '{"ok":false,"message":"This token is read-only: it can watch the picture, the device\'s state and tasks, but not act"}',
      "physical-iphone.read-only-token",
      "--read-only",
    ],
    [403, "forbidden", "physical-iphone.forbidden", "--lan-host 127.0.0.1"],
    [429, "too many", "physical-iphone.auth-rate-limited", "20 in a minute"],
    [307, "", "physical-iphone.redirected", "https://"],
    [500, "boom", "physical-iphone.http-error", "HTTP 500"],
  ])("maps %i to a diagnostic that says what to change", async (status, body, code, fix) => {
    const v = await viewer();
    v.tools.set("iphone_status", () => ({ httpStatus: status, body }));
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.status(), ctx());
    expect(outcome.status).toBe("failed");
    expect(outcome.diagnostics?.[0]?.code).toBe(code);
    expect(outcome.diagnostics?.[0]?.message).toContain(fix);
  });
});
