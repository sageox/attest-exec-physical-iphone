/**
 * `@sageox/attest-driver-physical-iphone`: an Attest executor package that
 * drives a real iPhone or iPad through iphone-control's HTTP MCP endpoint
 * (`iphone-control viewer`, on the Mac the phone is attached to).
 *
 * Register `physicalIphoneExecutor` on the host; the session daemon loads
 * `createPhysicalIphoneExecutor` from this package by name.
 */
import { defineExecutor } from "@sageox/attest";
import {
  EXECUTOR_ID,
  type IphoneLaunchAppAction,
  type IphoneLaunchAppPayload,
  type IphoneListElementsAction,
  type IphoneListElementsPayload,
  type IphoneLongPressAction,
  type IphoneLongPressPayload,
  type IphoneOpenUrlAction,
  type IphoneOpenUrlPayload,
  type IphonePressButtonAction,
  type IphonePressButtonPayload,
  type IphoneScreenshotAction,
  type IphoneScreenshotPayload,
  type IphoneStatusAction,
  type IphoneSwipeAction,
  type IphoneSwipePayload,
  type IphoneTapAction,
  type IphoneTapElementAction,
  type IphoneTapElementPayload,
  type IphoneTapPayload,
  type IphoneTerminateAppAction,
  type IphoneTerminateAppPayload,
  type IphoneTypeTextAction,
  type IphoneTypeTextPayload,
  type IphoneWaitForAction,
  type IphoneWaitForPayload,
  type PhysicalIphoneConfig,
  payloadSchemas,
  physicalIphoneConfigSchema,
} from "./schema.js";

export { createPhysicalIphoneExecutor } from "./executor.js";
export {
  type IphoneAction,
  type IphoneActionKind,
  type IphoneDelivery,
  type IphoneElement,
  type IphoneElementsRaw,
  type IphoneInputRaw,
  type IphoneLaunchAppAction,
  type IphoneLaunchAppPayload,
  type IphoneListElementsAction,
  type IphoneListElementsPayload,
  type IphoneLongPressAction,
  type IphoneLongPressPayload,
  type IphoneOpenUrlAction,
  type IphoneOpenUrlPayload,
  type IphonePressButtonAction,
  type IphonePressButtonPayload,
  type IphoneScreenshot,
  type IphoneScreenshotAction,
  type IphoneScreenshotPayload,
  type IphoneScreenshotRaw,
  type IphoneStatusAction,
  type IphoneStatusPayload,
  type IphoneStatusRaw,
  type IphoneSwipeAction,
  type IphoneSwipePayload,
  type IphoneTapAction,
  type IphoneTapElementAction,
  type IphoneTapElementPayload,
  type IphoneTapPayload,
  type IphoneTerminateAppAction,
  type IphoneTerminateAppPayload,
  type IphoneReadback,
  type IphoneTypeTextAction,
  type IphoneTypeTextPayload,
  type IphoneWaitForAction,
  type IphoneWaitForPayload,
  type IphoneWaitRaw,
  type PhysicalIphoneConfig,
  physicalIphoneConfigSchema,
} from "./schema.js";

const defaults: PhysicalIphoneConfig = physicalIphoneConfigSchema.parse({});

/**
 * The `physical-iphone` executor type. Register it once, then dispatch its
 * actions from a driver (as typed literals; a driver cannot import this module):
 *
 * ```ts
 * app.registerExecutor(physicalIphoneExecutor);
 * ```
 *
 * The constructors validate their input and throw on anything the executor
 * would refuse, before anything is dispatched.
 */
export const physicalIphoneExecutor = defineExecutor({
  id: EXECUTOR_ID,
  defaults,
  configSchema: physicalIphoneConfigSchema,
  // Nothing is captured automatically: a screenshot after every tap would cost
  // a device round trip per step, and it cannot be attached yet (ADR-008 D2).
  evidence: {},
  // The session daemon resolves the factory by this export name.
  runtime: {
    module: "@sageox/attest-driver-physical-iphone",
    exportName: "createPhysicalIphoneExecutor",
  },
  actions: {
    status: (): IphoneStatusAction => ({ executor: EXECUTOR_ID, kind: "status", payload: {} }),
    launchApp: (input: IphoneLaunchAppPayload): IphoneLaunchAppAction => ({
      executor: EXECUTOR_ID,
      kind: "launchApp",
      payload: payloadSchemas.launchApp.parse(input),
    }),
    terminateApp: (input: IphoneTerminateAppPayload): IphoneTerminateAppAction => ({
      executor: EXECUTOR_ID,
      kind: "terminateApp",
      payload: payloadSchemas.terminateApp.parse(input),
    }),
    openUrl: (input: IphoneOpenUrlPayload): IphoneOpenUrlAction => ({
      executor: EXECUTOR_ID,
      kind: "openUrl",
      payload: payloadSchemas.openUrl.parse(input),
    }),
    tapElement: (input: IphoneTapElementPayload): IphoneTapElementAction => ({
      executor: EXECUTOR_ID,
      kind: "tapElement",
      payload: payloadSchemas.tapElement.parse(input),
    }),
    tap: (input: IphoneTapPayload): IphoneTapAction => ({
      executor: EXECUTOR_ID,
      kind: "tap",
      payload: payloadSchemas.tap.parse(input),
    }),
    longPress: (input: IphoneLongPressPayload): IphoneLongPressAction => ({
      executor: EXECUTOR_ID,
      kind: "longPress",
      payload: payloadSchemas.longPress.parse(input),
    }),
    swipe: (input: IphoneSwipePayload): IphoneSwipeAction => ({
      executor: EXECUTOR_ID,
      kind: "swipe",
      payload: payloadSchemas.swipe.parse(input),
    }),
    typeText: (input: IphoneTypeTextPayload): IphoneTypeTextAction => ({
      executor: EXECUTOR_ID,
      kind: "typeText",
      payload: payloadSchemas.typeText.parse(input),
    }),
    pressButton: (input: IphonePressButtonPayload): IphonePressButtonAction => ({
      executor: EXECUTOR_ID,
      kind: "pressButton",
      payload: payloadSchemas.pressButton.parse(input),
    }),
    waitFor: (input: IphoneWaitForPayload): IphoneWaitForAction => ({
      executor: EXECUTOR_ID,
      kind: "waitFor",
      payload: payloadSchemas.waitFor.parse(input),
    }),
    listElements: (input: IphoneListElementsPayload = {}): IphoneListElementsAction => ({
      executor: EXECUTOR_ID,
      kind: "listElements",
      payload: payloadSchemas.listElements.parse(input),
    }),
    screenshot: (input: IphoneScreenshotPayload): IphoneScreenshotAction => ({
      executor: EXECUTOR_ID,
      kind: "screenshot",
      payload: payloadSchemas.screenshot.parse(input),
    }),
  },
});
