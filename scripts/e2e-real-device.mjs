#!/usr/bin/env node
// End-to-end check of every read path and a few reversible actions, against a
// real iphone-control viewer, run on the host.
//
//   IPHONE_CONTROL_URL=http://127.0.0.1:8200/mcp IPHONE_CONTROL_TOKEN=… node scripts/e2e-real-device.mjs
//
// What it does to the phone, and nothing else: opens Settings, opens General,
// returns to the home screen and closes Settings. It changes no setting, types
// nothing and taps only the "General" label, by exact text.
// It stops at the first failed step, and before acting at all if the phone is
// locked. Output is one line per step with its status and diagnostic codes,
// never screen content, element text or the device's name. Needs `pnpm build`.
import { createPhysicalIphoneExecutor, physicalIphoneConfigSchema } from "../dist/index.js";

const env = {};
for (const name of ["IPHONE_CONTROL_URL", "IPHONE_CONTROL_TOKEN"])
  if (process.env[name]) env[name] = process.env[name];
if (!env.IPHONE_CONTROL_URL || !env.IPHONE_CONTROL_TOKEN) {
  console.error("e2e: set IPHONE_CONTROL_URL (the viewer's /mcp) and IPHONE_CONTROL_TOKEN");
  process.exit(2);
}

const executor = await createPhysicalIphoneExecutor(physicalIphoneConfigSchema.parse({}), {
  require(name) {
    throw new Error(`e2e: no session resource ${name}`);
  },
  env,
});

const SETTINGS = "com.apple.Preferences";
const steps = [
  ["status", {}],
  ["launchApp", { app: SETTINGS }],
  // The root list's first screen may not hold "General" (iOS 27 puts the
  // account card and suggestions first), so wait on the title and let the tap
  // scroll to its target.
  ["waitFor", { text: "Settings", match: "exact", state: "appeared", timeoutSeconds: 15 }],
  ["listElements", {}],
  ["screenshot", { label: "Settings root" }],
  ["tapElement", { text: "General", match: "exact", scroll: "down" }],
  ["waitFor", { text: "About", match: "exact", state: "appeared", timeoutSeconds: 15 }],
  ["pressButton", { button: "home" }],
  ["terminateApp", { app: SETTINGS }],
];

let failed = false;
try {
  for (const [kind, payload] of steps) {
    const started = Date.now();
    const outcome = await executor.execute(
      { executor: "physical-iphone", kind, payload },
      { signal: AbortSignal.timeout(60_000) },
    );
    const codes = (outcome.diagnostics ?? []).map((d) => d.code).join(",") || "-";
    // Shapes only, never values: proves the read paths return data without printing it.
    const raw = outcome.raw ?? {};
    const shape = Object.keys(raw).sort().join(",");
    console.log(`e2e: ${kind} ${outcome.status} ${Date.now() - started}ms diagnostics=${codes} raw=[${shape}]`);
    if (kind === "status" && raw.locked === true) {
      console.log("e2e: STOP the phone is locked; unlock it and rerun (nothing was done)");
      failed = true;
      break;
    }
    if (outcome.status !== "completed") {
      failed = true;
      break;
    }
  }
} finally {
  await executor.dispose?.();
}
console.log(failed ? "e2e: FAIL" : "e2e: PASS");
process.exitCode = failed ? 1 : 0;
