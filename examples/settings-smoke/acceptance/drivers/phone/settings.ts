// Type-only imports: a driver is bundled into the session, where neither
// package is importable. Actions are written as plain typed literals.
import type { VerbContext } from "@sageox/attest";
import type {
  IphoneLaunchAppAction,
  IphoneScreenshotAction,
  IphoneStatusAction,
  IphoneTerminateAppAction,
  IphoneWaitForAction,
} from "@sageox/attest-driver-physical-iphone";

const SETTINGS = "com.apple.Preferences";

export const verbs = {
  async ready(ctx: VerbContext) {
    const status: IphoneStatusAction = { executor: "physical-iphone", kind: "status", payload: {} };
    const { raw } = await ctx.dispatch(status);
    return { daemon: raw.daemon, wdaReady: raw.wdaReady, locked: raw.locked };
  },

  async open(ctx: VerbContext) {
    const quit: IphoneTerminateAppAction = {
      executor: "physical-iphone",
      kind: "terminateApp",
      payload: { app: SETTINGS },
    };
    await ctx.dispatch(quit);
    const launch: IphoneLaunchAppAction = {
      executor: "physical-iphone",
      kind: "launchApp",
      payload: { app: SETTINGS },
    };
    const launched = await ctx.dispatch(launch);
    return { launched: launched.status === "completed" };
  },

  async seeGeneral(ctx: VerbContext) {
    const wait: IphoneWaitForAction = {
      executor: "physical-iphone",
      kind: "waitFor",
      payload: { text: "General", match: "exact", timeoutSeconds: 10 },
    };
    const waited = await ctx.dispatch(wait);
    const shot: IphoneScreenshotAction = {
      executor: "physical-iphone",
      kind: "screenshot",
      payload: { label: "Settings home" },
    };
    const captured = await ctx.dispatch(shot);
    return {
      general: waited.raw.met,
      // Size and digest only: the image is not attached to the run yet.
      screenshotTaken: (captured.raw.screenshot?.bytes ?? 0) > 0,
    };
  },
};
