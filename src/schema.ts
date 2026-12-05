/**
 * The executor's wire contract: config, action payloads and results. Payloads
 * are validated here at runtime too, because a driver writes them as literals
 * that never pass through the host-side constructors.
 */
import type { InteractionAction } from "@sageox/attest";
import { z } from "zod";

export const EXECUTOR_ID = "physical-iphone";

// A name with `=`, whitespace or a leading digit cannot be set in any
// session's environment, so it can never resolve: refused at finalize.
const envName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be a POSIX environment variable name");
const fromEnv = z.strictObject({ fromEnv: envName });
export type FromEnv = z.infer<typeof fromEnv>;

/**
 * Why a URL is refused, or null. Never echoes the URL: the viewer's login link
 * carries the token in its query, and that link is what people paste.
 */
export function urlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "url is not an absolute URL";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return "url must be https:// (or http:// for a viewer on this machine)";
  if (url.username !== "" || url.password !== "")
    return "url must not carry a user name or password; the token goes in `token`";
  // `?token=` is the viewer's browser login link. Pasted here it would put the
  // token into every log line that names the url.
  if (url.search !== "" || url.hash !== "")
    return "url must not have a query or fragment (the viewer's `?token=` login link is not the MCP url); use https://<mac>:<port>/mcp and put the token in `token`";
  return null;
}

const literalUrl = z.string().superRefine((value, ctx) => {
  const problem = urlProblem(value);
  if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
});

const FINGERPRINT_HEX = /^[0-9A-F]{64}$/;

/**
 * A SHA-256 certificate fingerprint in Node's `fingerprint256` form
 * (`AB:CD:…`, 32 pairs), which is also how iphone-control and browsers print
 * it. Colons, spaces and case are forgiven; null when it is not 64 hex digits.
 */
export function normalizeFingerprint(value: string): string | null {
  const hex = value.replace(/[\s:]/g, "").toUpperCase();
  if (!FINGERPRINT_HEX.test(hex)) return null;
  return hex.match(/../g)?.join(":") ?? null;
}

const literalFingerprint = z.string().superRefine((value, ctx) => {
  if (normalizeFingerprint(value) === null)
    ctx.addIssue({
      code: "custom",
      message: "tlsFingerprint must be a SHA-256 fingerprint: 64 hex digits, colons optional",
    });
});

export const physicalIphoneConfigSchema = z
  .strictObject({
    /** The viewer's MCP endpoint, `https://<mac>:<port>/mcp`. */
    url: z.union([literalUrl, fromEnv]).default({ fromEnv: "IPHONE_CONTROL_URL" }),
    // Only by reference: a literal would be written into the project bundle
    // manifest, which is plain JSON and never masked.
    token: fromEnv.default({ fromEnv: "IPHONE_CONTROL_TOKEN" }),
    /** SHA-256 of the viewer's certificate; null verifies against the session's trusted CAs. */
    tlsFingerprint: z.union([literalFingerprint, fromEnv]).nullable().default(null),
    // 10 s: a LAN or Tailscale connect plus TLS handshake takes well under a
    // second; anything slower is a blocked or asleep Mac, and failing fast
    // leaves the step budget to say why.
    connectTimeoutMs: z.number().int().positive().default(10_000),
    // 60 s: above the longest a healthy call takes (iphone_wait_for's 30 s cap,
    // plus up to 10 s of `then` settling and ~8 s for an app launch), and below
    // iphone-control's own 150 s queue for a busy daemon (an auto-unlock in
    // progress), so a stuck daemon fails the step instead of hanging the run.
    requestTimeoutMs: z.number().int().positive().default(60_000),
  })
  .superRefine((config, ctx) => {
    if (
      config.tlsFingerprint !== null &&
      typeof config.url === "string" &&
      urlProblem(config.url) === null &&
      new URL(config.url).protocol === "http:"
    )
      ctx.addIssue({
        code: "custom",
        path: ["tlsFingerprint"],
        message: "tlsFingerprint pins a TLS certificate, but url is plain http://",
      });
  });

export type PhysicalIphoneConfig = z.infer<typeof physicalIphoneConfigSchema>;

// --- Payloads --------------------------------------------------------------

/**
 * After an input, wait for the screen to settle and read it back in the same
 * call (iphone-control's `then` argument, renamed so no payload is thenable).
 */
const readback = z.enum(["none", "elements", "screenshot"]).optional();
// Points, as iphone-control takes them. The upper bound only rejects nonsense:
// the largest iPad is under 1400 points on its long edge.
const coordinate = z.number().finite().min(0).max(10_000);
const appRef = z.string().min(1).max(512);
const matchMode = z.enum(["auto", "exact", "contains"]).optional();
const elementKind = z.string().min(1).max(64).optional();
const elementId = z.string().min(1).max(512).optional();
// Typed text is keystrokes, not a file transfer: 16 KiB is far past any form
// field and far below the viewer's 1 MiB request cap.
const MAX_TYPED_BYTES = 16 * 1024;

const needsTarget = (p: { text?: string; kind?: string; id?: string }) =>
  (p.text ?? "") !== "" || p.kind !== undefined || p.id !== undefined;
const TARGET_MESSAGE = "give text, or kind or id to find an element without text";

export const statusPayloadSchema = z.strictObject({});
export const launchAppPayloadSchema = z.strictObject({ app: appRef, readback });
export const terminateAppPayloadSchema = z.strictObject({ app: appRef, readback });
export const openUrlPayloadSchema = z.strictObject({ url: z.string().min(1).max(8192), readback });
export const tapElementPayloadSchema = z
  .strictObject({
    text: z.string().max(1024).optional(),
    kind: elementKind,
    id: elementId,
    match: matchMode,
    index: z.number().int().min(0).max(1000).optional(),
    scroll: z.enum(["down", "up"]).optional(),
    readback,
  })
  .refine(needsTarget, { message: TARGET_MESSAGE });
export const tapPayloadSchema = z.strictObject({
  x: coordinate,
  y: coordinate,
  count: z.number().int().min(1).max(10).optional(),
  readback,
});
export const longPressPayloadSchema = z.strictObject({
  x: coordinate,
  y: coordinate,
  seconds: z.number().positive().max(30).optional(),
  readback,
});
export const swipePayloadSchema = z.strictObject({
  fromX: coordinate,
  fromY: coordinate,
  toX: coordinate,
  toY: coordinate,
  seconds: z.number().positive().max(10).optional(),
  hold: z.number().min(0).max(5).optional(),
  readback,
});
export const typeTextPayloadSchema = z
  .strictObject({
    text: z.string().refine((text) => Buffer.byteLength(text) <= MAX_TYPED_BYTES, {
      message: `must be at most ${MAX_TYPED_BYTES} bytes`,
    }),
    replace: z.boolean().optional(),
    submit: z.boolean().optional(),
    readback,
  })
  // Empty text only means something as "empty the field".
  .refine((p) => p.text !== "" || p.replace === true, {
    message: "text may be empty only with replace: true (which empties the field)",
  });
export const pressButtonPayloadSchema = z.strictObject({
  button: z.enum(["home", "volume_up", "volume_down", "lock"]),
  readback,
});
export const waitForPayloadSchema = z
  .strictObject({
    text: z.string().max(1024).optional(),
    state: z.enum(["appeared", "disappeared"]).optional(),
    kind: elementKind,
    id: elementId,
    match: matchMode,
    // iphone-control caps a wait at 30 s; asking for more would be cut silently.
    timeoutSeconds: z.number().positive().max(30).optional(),
  })
  .refine(needsTarget, { message: TARGET_MESSAGE });
export const listElementsPayloadSchema = z.strictObject({
  filter: z.string().max(1024).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
export const screenshotPayloadSchema = z.strictObject({
  /** Names the screenshot in the report; the author's words, never screen content. */
  label: z.string().min(1).max(200),
  /** Zoom into this region (points); omit for the whole screen. */
  region: z
    .strictObject({
      x: coordinate,
      y: coordinate,
      width: z.number().positive().max(10_000),
      height: z.number().positive().max(10_000),
    })
    .optional(),
});

export type IphoneStatusPayload = z.infer<typeof statusPayloadSchema>;
export type IphoneLaunchAppPayload = z.infer<typeof launchAppPayloadSchema>;
export type IphoneTerminateAppPayload = z.infer<typeof terminateAppPayloadSchema>;
export type IphoneOpenUrlPayload = z.infer<typeof openUrlPayloadSchema>;
export type IphoneTapElementPayload = z.infer<typeof tapElementPayloadSchema>;
export type IphoneTapPayload = z.infer<typeof tapPayloadSchema>;
export type IphoneLongPressPayload = z.infer<typeof longPressPayloadSchema>;
export type IphoneSwipePayload = z.infer<typeof swipePayloadSchema>;
export type IphoneTypeTextPayload = z.infer<typeof typeTextPayloadSchema>;
export type IphonePressButtonPayload = z.infer<typeof pressButtonPayloadSchema>;
export type IphoneWaitForPayload = z.infer<typeof waitForPayloadSchema>;
export type IphoneListElementsPayload = z.infer<typeof listElementsPayloadSchema>;
export type IphoneScreenshotPayload = z.infer<typeof screenshotPayloadSchema>;
export type IphoneReadback = NonNullable<IphoneTapPayload["readback"]>;

// --- Results ---------------------------------------------------------------

/**
 * iphone-control's own report of whether an input reached the phone. `sent`
 * acknowledges sending, not the effect on screen. `unknown` means it may have.
 */
export type IphoneDelivery = "sent" | "not_sent" | "unknown";

/** One element on screen, as iphone-control lists it: box in points, top-left corner. */
export type IphoneElement = {
  type: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * What the phone returned for a screenshot. The image itself is not attached
 * to the run: Attest has no public evidence writer for a device image yet
 * (ADR-008 D2, D5), so `attached` is false and a diagnostic says so.
 */
export type IphoneScreenshot = {
  attached: false;
  mimeType: string;
  bytes: number;
  sha256: string;
  /** Pixel size, when iphone-control reports it. */
  width: number | null;
  height: number | null;
};

/** What `iphone_status` said, read into fields; null where it did not say. */
export type IphoneStatusRaw = {
  /** iphone-control's own words, which name the device and the foreground app. */
  text: string;
  /** The daemon line: `Ready`, `Phone not connected`, `Starting WDA`… */
  daemon: string | null;
  wdaReady: boolean | null;
  /** True when locked or possibly locked. */
  locked: boolean | null;
  foregroundApp: string | null;
  screen: { width: number; height: number } | null;
};

/** The result of an action that touches the phone. */
export type IphoneInputRaw = {
  /** Null when the tool does not report delivery (launch, terminate, open URL, buttons) and the call completed. */
  delivery: IphoneDelivery | null;
  text: string;
  /** The screen after the action, with `readback: "elements"`. */
  elements: IphoneElement[] | null;
  /** The screen after the action, with `readback: "screenshot"`. */
  screenshot: IphoneScreenshot | null;
};

export type IphoneWaitRaw = { met: boolean; text: string };

export type IphoneElementsRaw = {
  elements: IphoneElement[];
  /** How many matched the filter before `limit`; null from an iphone-control too old to say. */
  matchedCount: number | null;
  truncated: boolean;
  text: string;
};

export type IphoneScreenshotRaw = {
  label: string;
  screenshot: IphoneScreenshot | null;
  text: string;
};

// --- Actions ---------------------------------------------------------------

type Id = typeof EXECUTOR_ID;
export type IphoneStatusAction = InteractionAction<
  Id,
  "status",
  IphoneStatusPayload,
  IphoneStatusRaw
>;
export type IphoneLaunchAppAction = InteractionAction<
  Id,
  "launchApp",
  IphoneLaunchAppPayload,
  IphoneInputRaw
>;
export type IphoneTerminateAppAction = InteractionAction<
  Id,
  "terminateApp",
  IphoneTerminateAppPayload,
  IphoneInputRaw
>;
export type IphoneOpenUrlAction = InteractionAction<
  Id,
  "openUrl",
  IphoneOpenUrlPayload,
  IphoneInputRaw
>;
export type IphoneTapElementAction = InteractionAction<
  Id,
  "tapElement",
  IphoneTapElementPayload,
  IphoneInputRaw
>;
export type IphoneTapAction = InteractionAction<Id, "tap", IphoneTapPayload, IphoneInputRaw>;
export type IphoneLongPressAction = InteractionAction<
  Id,
  "longPress",
  IphoneLongPressPayload,
  IphoneInputRaw
>;
export type IphoneSwipeAction = InteractionAction<Id, "swipe", IphoneSwipePayload, IphoneInputRaw>;
export type IphoneTypeTextAction = InteractionAction<
  Id,
  "typeText",
  IphoneTypeTextPayload,
  IphoneInputRaw
>;
export type IphonePressButtonAction = InteractionAction<
  Id,
  "pressButton",
  IphonePressButtonPayload,
  IphoneInputRaw
>;
export type IphoneWaitForAction = InteractionAction<
  Id,
  "waitFor",
  IphoneWaitForPayload,
  IphoneWaitRaw
>;
export type IphoneListElementsAction = InteractionAction<
  Id,
  "listElements",
  IphoneListElementsPayload,
  IphoneElementsRaw
>;
export type IphoneScreenshotAction = InteractionAction<
  Id,
  "screenshot",
  IphoneScreenshotPayload,
  IphoneScreenshotRaw
>;

export type IphoneAction =
  | IphoneStatusAction
  | IphoneLaunchAppAction
  | IphoneTerminateAppAction
  | IphoneOpenUrlAction
  | IphoneTapElementAction
  | IphoneTapAction
  | IphoneLongPressAction
  | IphoneSwipeAction
  | IphoneTypeTextAction
  | IphonePressButtonAction
  | IphoneWaitForAction
  | IphoneListElementsAction
  | IphoneScreenshotAction;

export type IphoneActionKind = IphoneAction["kind"];

export const payloadSchemas = {
  status: statusPayloadSchema,
  launchApp: launchAppPayloadSchema,
  terminateApp: terminateAppPayloadSchema,
  openUrl: openUrlPayloadSchema,
  tapElement: tapElementPayloadSchema,
  tap: tapPayloadSchema,
  longPress: longPressPayloadSchema,
  swipe: swipePayloadSchema,
  typeText: typeTextPayloadSchema,
  pressButton: pressButtonPayloadSchema,
  waitFor: waitForPayloadSchema,
  listElements: listElementsPayloadSchema,
  screenshot: screenshotPayloadSchema,
} as const satisfies Record<IphoneActionKind, z.ZodType>;
