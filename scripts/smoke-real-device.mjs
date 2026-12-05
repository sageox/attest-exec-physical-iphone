#!/usr/bin/env node
// Read-only smoke check against a real iphone-control viewer, run on the host.
//
//   IPHONE_CONTROL_URL=http://127.0.0.1:8200/mcp IPHONE_CONTROL_TOKEN=… pnpm smoke
//
// Starts nothing and touches nothing on the phone: it calls `status` only
// (iphone_status reads state and never unlocks). It prints one pass/fail line
// with diagnostic codes, never the device's name, the foreground app or any
// screen content, so the line is safe to paste into a PR. Needs `pnpm build`.
import { createPhysicalIphoneExecutor, physicalIphoneConfigSchema } from "../dist/index.js";

const env = {};
for (const name of ["IPHONE_CONTROL_URL", "IPHONE_CONTROL_TOKEN", "IPHONE_CONTROL_TLS_FINGERPRINT"])
  if (process.env[name]) env[name] = process.env[name];
if (!env.IPHONE_CONTROL_URL || !env.IPHONE_CONTROL_TOKEN) {
  console.error("smoke: set IPHONE_CONTROL_URL (the viewer's /mcp) and IPHONE_CONTROL_TOKEN");
  process.exit(2);
}

const config = physicalIphoneConfigSchema.parse(
  env.IPHONE_CONTROL_TLS_FINGERPRINT
    ? { tlsFingerprint: { fromEnv: "IPHONE_CONTROL_TLS_FINGERPRINT" } }
    : {},
);
const resources = {
  require(name) {
    throw new Error(`smoke: no session resource ${name}`);
  },
  env,
};
const executor = await createPhysicalIphoneExecutor(config, resources);
const outcome = await executor.execute(
  { executor: "physical-iphone", kind: "status", payload: {} },
  { signal: AbortSignal.timeout(30_000) },
);
await executor.dispose?.();

// iphone_status names other attached devices with their iOS versions, but not
// the one it controls, so the controlled phone's version cannot be read here.
const ios = "iOS major version: not reported by iphone_status";
if (outcome.status === "completed") {
  console.log(`smoke: PASS (${ios})`);
} else {
  const codes = (outcome.diagnostics ?? []).map((d) => d.code).join(", ");
  console.log(`smoke: FAIL ${outcome.status} (${codes || "no diagnostic"}; ${ios})`);
  process.exitCode = 1;
}
