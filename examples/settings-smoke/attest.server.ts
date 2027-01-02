import { createAttestApp, defineSurface } from "@sageox/attest";
import { physicalIphoneExecutor } from "@sageox/attest-exec-physical-iphone";
import { hostSessionProvider } from "@sageox/attest/backends/host";

// The session runs on the Mac the phone is attached to, beside
// `iphone-control viewer`, so nothing leaves the machine.
const VIEWER = process.env.IPHONE_CONTROL_URL ?? "http://127.0.0.1:8200/mcp";

const app = createAttestApp({
  project: {
    name: "settings-smoke",
    acceptanceRoot: new URL("./acceptance/", import.meta.url),
    features: "features/**/*.feature",
    businessActions: "business-actions/**/*.md",
    verifications: "verifications/**/*.md",
    compiledRoot: "compiled",
  },
  compiler: {
    excludedTags: [],
    phaseBuckets: { Given: "fast", When: "primary", Then: "verification" },
    ambiguity: "fail",
    requireFreshBeforeExpand: true,
    runSpecVersion: 2,
  },
  personas: "personas.md",
  evidence: { runsRoot: ".attest/runs", cacheRoot: ".attest/cache" },
  session: {
    env: { IPHONE_CONTROL_URL: VIEWER },
    // Read from this Mac's environment and masked in the run's output.
    secretNames: ["IPHONE_CONTROL_TOKEN"],
  },
});

const phone = app.registerSurface(defineSurface({ id: "phone" }));
app.registerDrivers({
  surface: phone,
  root: new URL("./acceptance/drivers/phone/", import.meta.url),
});
app.registerExecutor(physicalIphoneExecutor);
app.useSessionProvider(hostSessionProvider({ name: "physical-iphone (this Mac)" }));

export default app;
