// Each action reaches the right iphone-control tool with iphone-control's
// argument names, and each result comes back in the shape the types promise.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { TOOLS } from "../src/executor.js";
import { physicalIphoneExecutor } from "../src/index.js";
import { type FakeViewer, ctx, disposeAll, executor, startFakeViewer, text } from "./helpers.js";

const a = physicalIphoneExecutor.actions;
let v: FakeViewer | null = null;

afterEach(async () => {
  await disposeAll();
  await v?.close();
  v = null;
});

// Not a real JPEG: the executor only sizes and hashes the bytes.
const IMAGE = Buffer.from("not really a jpeg, but bytes").toString("base64");

describe("arguments", () => {
  it.each([
    [a.status(), "iphone_status", {}],
    [
      a.launchApp({ app: "Settings", readback: "elements" }),
      "iphone_launch_app",
      // biome-ignore lint/suspicious/noThenProperty: iphone-control's argument name, asserted as sent.
      { app: "Settings", then: "elements" },
    ],
    [
      a.terminateApp({ app: "com.apple.Preferences" }),
      "iphone_terminate_app",
      { app: "com.apple.Preferences" },
    ],
    [a.openUrl({ url: "prefs:root=General" }), "iphone_open_url", { url: "prefs:root=General" }],
    [
      a.tapElement({ kind: "Button", id: "done", match: "exact", index: 1, scroll: "down" }),
      "iphone_tap_element",
      { text: "", kind: "Button", id: "done", match: "exact", index: 1, scroll: "down" },
    ],
    [a.tap({ x: 10, y: 20, count: 2 }), "iphone_tap", { x: 10, y: 20, count: 2 }],
    [
      a.longPress({ x: 10, y: 20, seconds: 1.2 }),
      "iphone_long_press",
      { x: 10, y: 20, seconds: 1.2 },
    ],
    [
      a.swipe({ fromX: 200, fromY: 700, toX: 200, toY: 300, seconds: 0.4, hold: 0 }),
      "iphone_swipe",
      { from_x: 200, from_y: 700, to_x: 200, to_y: 300, seconds: 0.4, hold: 0 },
    ],
    [
      a.typeText({ text: "hello", submit: true }),
      "iphone_type_text",
      { text: "hello", submit: true },
    ],
    [a.pressButton({ button: "home" }), "iphone_press_button", { button: "home" }],
    [
      a.waitFor({ text: "General", state: "appeared", timeoutSeconds: 8 }),
      "iphone_wait_for",
      { text: "General", state: "appeared", timeout: 8 },
    ],
    [
      a.listElements({ filter: "Button", limit: 20 }),
      "iphone_list_elements",
      { filter: "Button", limit: 20 },
    ],
    [
      a.screenshot({ label: "Board", region: { x: 0, y: 100, width: 200, height: 200 } }),
      "iphone_screenshot",
      { x: 0, y: 100, width: 200, height: 200 },
    ],
  ])("%o calls %s with its own argument names", async (action, tool, args) => {
    v = await startFakeViewer();
    v.tools.set(tool, () =>
      tool === "iphone_screenshot"
        ? { result: { content: [{ type: "image", data: IMAGE, mimeType: "image/jpeg" }] } }
        : text("ok"),
    );
    const exec = await executor(v.url);
    await exec.execute(action, ctx());
    expect(TOOLS[action.kind]).toBe(tool);
    expect(v.toolCalls()[0]?.body?.params?.arguments).toEqual(args);
  });
});

describe("results", () => {
  it("returns delivery and the elements a readback asked for", async () => {
    v = await startFakeViewer();
    v.tools.set("iphone_tap_element", () =>
      text('Tapped Cell "General"\n--- Screen after the action ---\n…', {
        structuredContent: {
          type: "elements",
          elements: [{ type: "StaticText", label: "About", x: 16, y: 120, width: 80, height: 22 }],
          matched_count: 1,
          truncated: false,
          delivery: "sent",
          readback: { settle: "ok", screen: "ok" },
        },
      }),
    );
    const exec = await executor(v.url);
    const outcome = await exec.execute(
      a.tapElement({ text: "General", readback: "elements" }),
      ctx(),
    );
    expect(outcome.status).toBe("completed");
    expect(outcome.diagnostics).toBeUndefined();
    expect(outcome.raw).toEqual({
      delivery: "sent",
      text: expect.stringContaining("Tapped"),
      elements: [{ type: "StaticText", label: "About", x: 16, y: 120, width: 80, height: 22 }],
      screenshot: null,
    });
  });

  it("reports a tap on nothing as not sent, without failing the step", async () => {
    v = await startFakeViewer();
    v.tools.set("iphone_tap_element", () =>
      text('No element matches "Genral". The requested input was not sent.', {
        structuredContent: { delivery: "not_sent" },
      }),
    );
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.tapElement({ text: "Genral" }), ctx());
    expect(outcome.status).toBe("completed");
    expect(outcome.raw.delivery).toBe("not_sent");
  });

  it("leaves delivery null for a tool that does not report it", async () => {
    v = await startFakeViewer();
    v.tools.set("iphone_launch_app", () => text("Launched com.apple.Preferences"));
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.launchApp({ app: "Settings" }), ctx());
    expect(outcome.raw.delivery).toBeNull();
  });

  it("returns a screenshot's size and digest, never its bytes, and says it is not attached", async () => {
    v = await startFakeViewer();
    v.tools.set("iphone_screenshot", () => ({
      result: {
        content: [
          { type: "image", data: IMAGE, mimeType: "image/jpeg" },
          { type: "text", text: "Screenshot 402x874 points" },
        ],
        structuredContent: { type: "screenshot", width: 402, height: 874, point_width: 402 },
      },
    }));
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.screenshot({ label: "Settings home" }), ctx());
    expect(outcome.status).toBe("completed");
    expect(outcome.raw).toEqual({
      label: "Settings home",
      text: "Screenshot 402x874 points",
      screenshot: {
        attached: false,
        mimeType: "image/jpeg",
        bytes: 28,
        sha256: createHash("sha256").update(Buffer.from(IMAGE, "base64")).digest("hex"),
        width: 402,
        height: 874,
      },
    });
    expect(JSON.stringify(outcome)).not.toContain(IMAGE);
    expect(outcome.diagnostics?.map((d) => d.code)).toEqual([
      "physical-iphone.screenshot-not-attached",
    ]);
    expect(outcome.diagnostics?.[0]?.message).toContain("ADR-008 D2");
    expect(outcome.subAction).toEqual({ label: "Screenshot: Settings home" });
  });

  it("returns a wait that was met, and fails one that was not", async () => {
    v = await startFakeViewer();
    let met = true;
    v.tools.set("iphone_wait_for", () =>
      met
        ? text('Appeared: StaticText "General" (0.4 s)')
        : text('No element containing "General" appeared within 5 s; take a screenshot', {
            isError: true,
          }),
    );
    v.tools.set("iphone_status", () => text("WDA ready: True\nLocked: unlocked\nDaemon: Ready"));
    const exec = await executor(v.url);
    const found = await exec.execute(a.waitFor({ text: "General" }), ctx());
    expect(found).toMatchObject({ status: "completed", raw: { met: true } });
    met = false;
    const missing = await exec.execute(a.waitFor({ text: "General" }), ctx());
    expect(missing).toMatchObject({ status: "failed", raw: { met: false } });
    expect(missing.diagnostics?.[1]?.message).toContain("the cause is on the screen");
  });

  it("returns listed elements with iphone-control's counts", async () => {
    v = await startFakeViewer();
    v.tools.set("iphone_list_elements", () =>
      text('Button "Back" …', {
        structuredContent: {
          type: "elements",
          elements: [{ type: "Button", label: "Back", x: 8, y: 50, width: 60, height: 44 }],
          matched_count: 12,
          truncated: true,
        },
      }),
    );
    const exec = await executor(v.url);
    const outcome = await exec.execute(a.listElements({ limit: 1 }), ctx());
    expect(outcome.raw).toMatchObject({ matchedCount: 12, truncated: true });
    expect(outcome.raw.elements).toHaveLength(1);
  });
});
