// Pure pieces: the status reader, the SSE reader and the two-cause messages
// for failures the loopback transport tests cannot stage.
import { describe, expect, it } from "vitest";
import { transportDiagnostic } from "../src/diagnose.js";
import { TransportError } from "../src/mcp-client.js";
import { SseReader } from "../src/sse.js";
import { parseStatus } from "../src/status.js";

describe("parseStatus", () => {
  it("reads iphone-control's English status", () => {
    expect(
      parseStatus(
        "WDA ready: True\nLocked: locked (actions unlock automatically)\nForeground app: com.apple.springboard\nScreen: 402x874.5 points\nDaemon: Ready · Wi-Fi",
      ),
    ).toEqual({
      daemon: "Ready",
      wdaReady: true,
      locked: true,
      foregroundApp: "com.apple.springboard",
      screen: { width: 402, height: 874.5 },
    });
  });

  it("reads the Chinese wording the viewer uses on a Chinese-locale Mac", () => {
    expect(
      parseStatus(
        "WDA 就绪: False\n锁屏: 未锁屏\n前台 App: com.apple.Preferences\n屏幕: 820x1180 点\n守护进程: 就绪",
      ),
    ).toEqual({
      daemon: "就绪",
      wdaReady: false,
      locked: false,
      foregroundApp: "com.apple.Preferences",
      screen: { width: 820, height: 1180 },
    });
  });

  it("counts possibly locked as locked, and leaves what it was not told null", () => {
    expect(parseStatus("Locked: possibly locked (the screen looks like…)").locked).toBe(true);
    expect(parseStatus("Daemon: Phone not connected")).toEqual({
      daemon: "Phone not connected",
      wdaReady: null,
      locked: null,
      foregroundApp: null,
      screen: null,
    });
  });
});

describe("SseReader", () => {
  it("joins data lines, skips comments and data-less events, and survives any split", () => {
    const stream =
      ': keep-alive\r\nid: 0\r\nretry: 3000\r\n\r\nevent: message\r\ndata: {"a":\r\ndata: 1}\r\n\r\ndata: last\n\n';
    for (let cut = 0; cut <= stream.length; cut++) {
      const reader = new SseReader();
      const events = [...reader.push(stream.slice(0, cut)), ...reader.push(stream.slice(cut))];
      expect(events.map((e) => e.data)).toEqual(['{"a":\n1}', "last"]);
      expect(events[0]?.event).toBe("message");
      expect(events[0]?.id).toBe("0");
    }
  });
});

describe("transportDiagnostic", () => {
  const context = {
    url: new URL("https://mac.example.test:8200/mcp"),
    tool: "iphone_tap",
    connectTimeoutMs: 10_000,
    requestTimeoutMs: 60_000,
  };
  const message = (error: TransportError) => transportDiagnostic(error, context).message;

  it("names the viewer and the url when a remote port refuses", () => {
    const text = message(
      new TransportError({ kind: "refused", code: "ECONNREFUSED" }, "no", "refused"),
    );
    expect(text).toContain("Two causes");
    expect(text).toContain("iphone-control viewer --lan");
    expect(text).toContain("url names the wrong host or port");
  });

  it("blames the session's proxy, not the viewer, for a trusted certificate that is not the pin", () => {
    const text = message(
      new TransportError(
        { kind: "tls-pin-mismatch", presented: "AA:BB", intercepted: true },
        "no",
        "mismatch",
      ),
    );
    expect(text).toContain("Shuru");
    expect(text).toContain("Remove `tlsFingerprint`");
  });

  it("puts the allowlist's plain-HTTP trap first for an http url that never connects", () => {
    const text = transportDiagnostic(new TransportError({ kind: "connect-timeout" }, "no", "t"), {
      ...context,
      url: new URL("http://192.168.1.20:8200/mcp"),
    }).message;
    expect(text.indexOf("plain HTTP")).toBeLessThan(text.indexOf("asleep"));
  });

  it("says an IP address needs allowAllHosts, since it sends no SNI to match", () => {
    const text = transportDiagnostic(
      new TransportError({ kind: "unreachable", code: "EHOSTUNREACH" }, "no", "u"),
      { ...context, url: new URL("https://192.168.1.20:8200/mcp") },
    ).message;
    expect(text).toContain("allowAllHosts");
    expect(text).toContain("only private, link-local and Tailscale addresses");
  });
});
