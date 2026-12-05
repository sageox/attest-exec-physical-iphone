// The executor's registration and wire contract: what Attest binds by name,
// what the host-side constructors accept, and what the session factory does
// with config or payloads a driver wrote by hand.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import * as pkg from "../src/index.js";
import {
  type IphoneAction,
  createPhysicalIphoneExecutor,
  physicalIphoneConfigSchema,
  physicalIphoneExecutor,
} from "../src/index.js";
import { CLIENT_VERSION } from "../src/mcp-client.js";
import { ctx, disposeAll, executor, resources } from "./helpers.js";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
  peerDependencies: Record<string, string>;
  dependencies: Record<string, string>;
};

afterEach(disposeAll);

describe("physicalIphoneExecutor registration", () => {
  it("is loaded from this package by name, from a named export of the main entry", () => {
    expect(physicalIphoneExecutor.id).toBe("physical-iphone");
    expect(physicalIphoneExecutor.runtime).toEqual({
      module: manifest.name,
      exportName: "createPhysicalIphoneExecutor",
    });
    expect(manifest.name).toBe("@sageox/attest-driver-physical-iphone");
    const factory = (pkg as Record<string, unknown>)[physicalIphoneExecutor.runtime.exportName];
    expect(typeof factory).toBe("function");
    expect(factory).toBe(createPhysicalIphoneExecutor);
  });

  it("declares @sageox/attest as a bounded peer and zod as its only dependency", () => {
    expect(Object.keys(manifest.peerDependencies)).toEqual(["@sageox/attest"]);
    expect(manifest.peerDependencies["@sageox/attest"]).toMatch(/<1\.0\.0$/);
    expect(Object.keys(manifest.dependencies)).toEqual(["zod"]);
    expect(CLIENT_VERSION).toBe(manifest.version);
  });

  it("has plain-JSON defaults that read the url and token from the session env", () => {
    const defaults = physicalIphoneExecutor.defaults;
    expect(JSON.parse(JSON.stringify(defaults))).toEqual(defaults);
    expect(defaults).toEqual({
      url: { fromEnv: "IPHONE_CONTROL_URL" },
      token: { fromEnv: "IPHONE_CONTROL_TOKEN" },
      tlsFingerprint: null,
      connectTimeoutMs: 10_000,
      requestTimeoutMs: 60_000,
    });
    expect(physicalIphoneExecutor.evidence).toEqual({});
    expect(physicalIphoneExecutor.browser).toBeUndefined();
  });

  it("refuses config that could leak or never work, without echoing the url", () => {
    const loginLink = "https://mac.example.test:8200/?token=abcdef0123456789";
    const refused: unknown[] = [
      { token: "a-literal-token" },
      { url: loginLink },
      { url: "ftp://mac.example.test/mcp" },
      { url: "https://user:pass@mac.example.test/mcp" },
      { tlsFingerprint: "AB:CD" },
      { url: "http://127.0.0.1:8200/mcp", tlsFingerprint: "A".repeat(64) },
      { requestTimeoutMs: 0 },
      { url: { fromEnv: "1BAD" } },
    ];
    for (const config of refused) {
      const result = physicalIphoneConfigSchema.safeParse(config);
      expect(result.success, JSON.stringify(config)).toBe(false);
      expect(JSON.stringify(result.error?.issues)).not.toContain("abcdef0123456789");
    }
    expect(() =>
      createPhysicalIphoneExecutor({ requestTimeoutMs: -1 } as never, resources({})),
    ).toThrow(/physical-iphone executor config is invalid/);
  });

  it("accepts a fingerprint with or without colons, in either case", () => {
    const hex = "ab".repeat(32);
    for (const tlsFingerprint of [hex, hex.toUpperCase(), hex.match(/../g)?.join(":")])
      expect(physicalIphoneConfigSchema.safeParse({ tlsFingerprint }).success).toBe(true);
  });
});

describe("action constructors", () => {
  const a = physicalIphoneExecutor.actions;

  it("build plain JSON actions, mapping nothing", () => {
    const tap = a.tapElement({ text: "General", kind: "Cell", readback: "elements" });
    expect(JSON.parse(JSON.stringify(tap))).toEqual({
      executor: "physical-iphone",
      kind: "tapElement",
      payload: { text: "General", kind: "Cell", readback: "elements" },
    });
    expect(a.status()).toEqual({ executor: "physical-iphone", kind: "status", payload: {} });
    expect(a.listElements()).toEqual({
      executor: "physical-iphone",
      kind: "listElements",
      payload: {},
    });
    expect(a.screenshot({ label: "Settings" }).payload).toEqual({ label: "Settings" });
  });

  it("refuse input the executor would refuse", () => {
    const refusals: (() => unknown)[] = [
      () => a.tapElement({}),
      () => a.tapElement({ text: "" }),
      () => a.waitFor({ text: "General", timeoutSeconds: 31 }),
      () => a.tap({ x: -1, y: 10 }),
      () => a.tap({ x: 1, y: 1, count: 11 }),
      () => a.typeText({ text: "" }),
      () => a.typeText({ text: "x".repeat(16 * 1024 + 1) }),
      () => a.pressButton({ button: "power" as never }),
      () => a.screenshot({ label: "" }),
      // The tool's own name for readback is refused: the payload says `readback`.
      // biome-ignore lint/suspicious/noThenProperty: the refused spelling under test.
      () => a.launchApp({ app: "Settings", then: "elements" } as never),
      () => a.swipe({ fromX: 1, fromY: 1, toX: 1, toY: 1, seconds: 0 }),
    ];
    for (const refuse of refusals) expect(refuse).toThrow();
    expect(a.typeText({ text: "", replace: true }).payload).toEqual({ text: "", replace: true });
    expect(a.tapElement({ text: "", id: "settings.general" }).payload.id).toBe("settings.general");
  });
});

describe("the session factory", () => {
  it("fails a hand-written invalid payload as an outcome, never a throw", async () => {
    const exec = await executor("http://127.0.0.1:9/mcp");
    const outcome = await exec.execute(
      {
        executor: "physical-iphone",
        kind: "tap",
        payload: { x: "ten", y: 5 },
      } as unknown as IphoneAction,
      ctx(),
    );
    expect(outcome.status).toBe("failed");
    expect(outcome.raw).toEqual({
      delivery: "not_sent",
      text: "",
      elements: null,
      screenshot: null,
    });
    expect(outcome.diagnostics?.[0]?.code).toBe("physical-iphone.invalid-payload");

    const unknown = await exec.execute(
      { executor: "physical-iphone", kind: "reboot", payload: {} } as unknown as IphoneAction,
      ctx(),
    );
    expect(unknown.status).toBe("failed");
    expect(unknown.diagnostics?.[0]?.code).toBe("physical-iphone.unknown-action");
  });

  it("reports an unresolved env binding on the action, naming both causes", async () => {
    const exec = await createPhysicalIphoneExecutor(
      physicalIphoneConfigSchema.parse({}),
      resources({ IPHONE_CONTROL_URL: "https://mac.example.test:8200/mcp" }),
    );
    const outcome = await exec.execute(physicalIphoneExecutor.actions.status(), ctx());
    expect(outcome.status).toBe("failed");
    const [d] = outcome.diagnostics ?? [];
    expect(d?.code).toBe("physical-iphone.config");
    expect(d?.message).toContain('"IPHONE_CONTROL_TOKEN"');
    expect(d?.message).toContain("session.secretNames");
    expect(d?.message).toContain("shuruProvider");
    await exec.dispose?.();
  });

  it("refuses a login link from the env without echoing its token", async () => {
    const exec = await executor("https://mac.example.test:8200/?token=abcdef0123456789");
    const outcome = await exec.execute(physicalIphoneExecutor.actions.status(), ctx());
    expect(outcome.diagnostics?.[0]?.code).toBe("physical-iphone.config");
    expect(JSON.stringify(outcome)).not.toContain("abcdef0123456789");
  });
});
