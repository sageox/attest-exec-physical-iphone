import { createAttestApp, defineSurface } from "@sageox/attest";
import { physicalIphoneExecutor } from "@sageox/attest-driver-physical-iphone";
import { shuruProvider } from "@sageox/attest/backends/shuru";

// The Mac the phone is attached to, running `iphone-control viewer --lan`. A
// name the session can resolve: Shuru uses a public resolver, so not `.local`.
const MAC_HOST = process.env.IPHONE_MAC_HOST ?? "phone-mac.example.com";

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
    env: { IPHONE_CONTROL_URL: `https://${MAC_HOST}:8200/mcp` },
    // Bound below: Shuru keeps the real value out of the VM and adds it to
    // requests to MAC_HOST only.
    secretNames: ["IPHONE_CONTROL_TOKEN"],
    allowHosts: [MAC_HOST],
  },
});

const phone = app.registerSurface(defineSurface({ id: "phone" }));
app.registerDrivers({
  surface: phone,
  root: new URL("./acceptance/drivers/phone/", import.meta.url),
});
app.registerExecutor(physicalIphoneExecutor);
app.useSessionProvider(
  shuruProvider({
    secrets: { IPHONE_CONTROL_TOKEN: { env: "IPHONE_CONTROL_TOKEN", hosts: [MAC_HOST] } },
  }),
);

export default app;
