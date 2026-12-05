/**
 * The session factory the Attest daemon loads from this package by name. It
 * runs inside the session (a Linux microVM on Shuru) while the phone hangs off
 * a Mac, so it owns no device: it is an MCP client of the Mac's
 * `iphone-control viewer`, reached over the session's network.
 */
import type {
  Diagnostic,
  ExecutorContext,
  ExecutorOutcome,
  InteractionExecutor,
  InteractionExecutorFactory,
  RawOf,
  SessionResources,
} from "@sageox/attest";
import { z } from "zod";
import {
  CODE,
  type FailureContext,
  deliveryUnknownDiagnostic,
  diagnostic,
  screenshotNotAttachedDiagnostic,
  transportDiagnostic,
} from "./diagnose.js";
import { McpClient, type ToolResult, TransportError, digestBase64 } from "./mcp-client.js";
import {
  EXECUTOR_ID,
  type FromEnv,
  type IphoneAction,
  type IphoneActionKind,
  type IphoneDelivery,
  type IphoneElement,
  type IphoneScreenshot,
  type IphoneStatusRaw,
  type PhysicalIphoneConfig,
  normalizeFingerprint,
  payloadSchemas,
  physicalIphoneConfigSchema,
  urlProblem,
} from "./schema.js";
import { parseStatus } from "./status.js";

type Outcome = ExecutorOutcome<unknown>;
type Payload = Record<string, unknown>;

/** Each action's iphone-control MCP tool (crates/ictl-mcp/src/schema.rs). */
export const TOOLS = {
  status: "iphone_status",
  launchApp: "iphone_launch_app",
  terminateApp: "iphone_terminate_app",
  openUrl: "iphone_open_url",
  tapElement: "iphone_tap_element",
  tap: "iphone_tap",
  longPress: "iphone_long_press",
  swipe: "iphone_swipe",
  typeText: "iphone_type_text",
  pressButton: "iphone_press_button",
  waitFor: "iphone_wait_for",
  listElements: "iphone_list_elements",
  screenshot: "iphone_screenshot",
} as const satisfies Record<IphoneActionKind, string>;

/** Actions that change the phone, and so report whether their input was delivered. */
const INPUT_KINDS: ReadonlySet<IphoneActionKind> = new Set([
  "launchApp",
  "terminateApp",
  "openUrl",
  "tapElement",
  "tap",
  "longPress",
  "swipe",
  "typeText",
  "pressButton",
]);

// The tools iphone-control returns a `delivery` field for (ictl-mcp
// result.rs, `reports_input`). The others answer only in text.
const DELIVERY_REPORTING: ReadonlySet<IphoneActionKind> = new Set([
  "tapElement",
  "tap",
  "longPress",
  "swipe",
  "typeText",
]);

// A status read is one quick daemon round trip; 10 s keeps a wedged viewer
// from spending the rest of a failed step's budget on the explanation.
const STATUS_PROBE_MS = 10_000;

// Values shorter than this are left alone by the token scrub: they would
// rewrite ordinary words. Viewer tokens are 256-bit random strings.
const MIN_SCRUB_LENGTH = 8;

const DELIVERY_VALUES: readonly IphoneDelivery[] = ["sent", "not_sent", "unknown"];

/** Drops unset fields, and passes `readback` on as iphone-control's `then`. */
function compact(values: Payload): Payload {
  const { readback, ...rest } = values;
  const args = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
  // biome-ignore lint/suspicious/noThenProperty: iphone-control's argument name; the value is a string.
  if (readback !== undefined) args.then = readback;
  return args;
}

/** The tool's arguments, in iphone-control's names. */
function toolArgs(kind: IphoneActionKind, p: Payload): Payload {
  switch (kind) {
    case "status":
      return {};
    case "launchApp":
    case "terminateApp":
      return compact({ app: p.app, readback: p.readback });
    case "openUrl":
      return compact({ url: p.url, readback: p.readback });
    case "tapElement":
      return compact({
        // Required by the tool, and allowed empty when kind or id finds the element.
        text: p.text ?? "",
        kind: p.kind,
        id: p.id,
        match: p.match,
        index: p.index,
        scroll: p.scroll,
        readback: p.readback,
      });
    case "tap":
      return compact({ x: p.x, y: p.y, count: p.count, readback: p.readback });
    case "longPress":
      return compact({ x: p.x, y: p.y, seconds: p.seconds, readback: p.readback });
    case "swipe":
      return compact({
        from_x: p.fromX,
        from_y: p.fromY,
        to_x: p.toX,
        to_y: p.toY,
        seconds: p.seconds,
        hold: p.hold,
        readback: p.readback,
      });
    case "typeText":
      return compact({ text: p.text, replace: p.replace, submit: p.submit, readback: p.readback });
    case "pressButton":
      return compact({ button: p.button, readback: p.readback });
    case "waitFor":
      return compact({
        text: p.text ?? "",
        state: p.state,
        kind: p.kind,
        id: p.id,
        match: p.match,
        timeout: p.timeoutSeconds,
      });
    case "listElements":
      return compact({ filter: p.filter, limit: p.limit });
    case "screenshot": {
      const region = p.region as Payload | undefined;
      return region ? { x: region.x, y: region.y, width: region.width, height: region.height } : {};
    }
  }
}

function textOf(result: ToolResult): string {
  return result.content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function deliveryOf(structured: Record<string, unknown> | null): IphoneDelivery | null {
  const value = structured?.delivery;
  return DELIVERY_VALUES.includes(value as IphoneDelivery) ? (value as IphoneDelivery) : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function elementsOf(structured: Record<string, unknown> | null) {
  const list = structured?.elements;
  if (!Array.isArray(list)) return null;
  const elements: IphoneElement[] = list
    .filter((e): e is Record<string, unknown> => e !== null && typeof e === "object")
    .map((e) => ({
      type: String(e.type ?? ""),
      label: String(e.label ?? ""),
      x: num(e.x) ?? 0,
      y: num(e.y) ?? 0,
      width: num(e.width) ?? 0,
      height: num(e.height) ?? 0,
    }));
  return {
    elements,
    matchedCount: num(structured?.matched_count),
    truncated: structured?.truncated === true,
  };
}

/** The image's size and digest; the bytes themselves are not kept (see IphoneScreenshot). */
function screenshotOf(result: ToolResult): IphoneScreenshot | null {
  const image = result.content.find(
    (block) => block.type === "image" && typeof block.data === "string",
  );
  if (!image?.data) return null;
  // A tool's own screenshot reports its geometry at the top level; an
  // action's `readback: "screenshot"` nests it under `screenshot`.
  const s = result.structuredContent;
  const nested = s?.screenshot;
  const geometry =
    nested !== null && typeof nested === "object" ? (nested as Record<string, unknown>) : s;
  return {
    attached: false,
    mimeType: image.mimeType ?? "application/octet-stream",
    ...digestBase64(image.data),
    width: num(geometry?.width),
    height: num(geometry?.height),
  };
}

function emptyStatus(text = ""): IphoneStatusRaw {
  return {
    text,
    daemon: null,
    wdaReady: null,
    locked: null,
    foregroundApp: null,
    screen: null,
  };
}

/** The raw result each kind promises, filled with "nothing happened". */
function emptyRaw(kind: IphoneActionKind, payload: Payload, delivery: IphoneDelivery | null) {
  if (kind === "status") return emptyStatus();
  if (INPUT_KINDS.has(kind)) return { delivery, text: "", elements: null, screenshot: null };
  if (kind === "waitFor") return { met: false, text: "" };
  if (kind === "listElements")
    return { elements: [], matchedCount: null, truncated: false, text: "" };
  return {
    label: typeof payload.label === "string" ? payload.label : "",
    screenshot: null,
    text: "",
  };
}

/** Every string in `value` with `secret` replaced, so no outcome can carry the token. */
function scrub<T>(value: T, secret: string): T {
  if (secret.length < MIN_SCRUB_LENGTH) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.split(secret).join("[token]");
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, inner]) => [k, walk(inner)]));
    return v;
  };
  return walk(value) as T;
}

interface Connection {
  url: URL;
  token: string;
  fingerprint: string | null;
}

/**
 * Reads `{ fromEnv }` references from the session's approved environment,
 * never the host's `process.env`: an undeclared host variable would escape
 * the session's secret masking.
 */
function resolveConnection(
  config: PhysicalIphoneConfig,
  env: Readonly<Record<string, string>>,
): Connection | Diagnostic {
  const problem = (field: string, message: string) =>
    diagnostic("error", CODE.config, `physical-iphone ${field}: ${message}`, { field });
  const read = (field: string, binding: FromEnv, kind: string): string | Diagnostic => {
    const value = env[binding.fromEnv];
    if (value !== undefined && value.trim() !== "") return value.trim();
    return problem(
      field,
      `reads session env "${binding.fromEnv}", but the session has no value for it. Two causes, two fixes: the name is not declared, so add it to \`session.secretNames\` (${kind}) and bind it in the backend; or it is declared but the backend resolved no value, so set the host variable its \`shuruProvider\` \`secrets\` binding reads before running. Exporting a host variable alone declares nothing.`,
    );
  };

  const url =
    typeof config.url === "string"
      ? config.url
      : read("url", config.url, "or `session.env` for a plain address");
  if (typeof url !== "string") return url;
  const urlIssue = urlProblem(url);
  if (urlIssue !== null) return problem("url", urlIssue);

  const token = read("token", config.token, "the token is a secret");
  if (typeof token !== "string") return token;

  let fingerprint: string | null = null;
  if (config.tlsFingerprint !== null) {
    const raw =
      typeof config.tlsFingerprint === "string"
        ? config.tlsFingerprint
        : read("tlsFingerprint", config.tlsFingerprint, "or `session.env`");
    if (typeof raw !== "string") return raw;
    fingerprint = normalizeFingerprint(raw);
    if (fingerprint === null)
      return problem(
        "tlsFingerprint",
        "is not a SHA-256 fingerprint: 64 hex digits, colons optional",
      );
    if (new URL(url).protocol === "http:")
      return problem("tlsFingerprint", "pins a TLS certificate, but url is plain http://");
  }
  return { url: new URL(url), token, fingerprint };
}

export const createPhysicalIphoneExecutor: InteractionExecutorFactory<
  PhysicalIphoneConfig,
  IphoneAction
> = (config, resources: SessionResources) => {
  const parsed = physicalIphoneConfigSchema.safeParse(config);
  if (!parsed.success)
    throw new Error(`physical-iphone executor config is invalid: ${z.prettifyError(parsed.error)}`);
  const settings = parsed.data;

  // Resolved on the first action, not here: a project that registers this
  // executor but runs a web-only scenario should not fail to boot because the
  // Mac's address is unset.
  let connection: Connection | Diagnostic | undefined;
  let client: McpClient | null = null;
  let disposing: Promise<void> | null = null;

  const connect = (): { client: McpClient; connection: Connection } | Diagnostic => {
    connection ??= resolveConnection(settings, resources.env);
    if (!("url" in connection)) return connection;
    client ??= new McpClient({
      url: connection.url,
      token: connection.token,
      fingerprint: connection.fingerprint,
      connectTimeoutMs: settings.connectTimeoutMs,
      requestTimeoutMs: settings.requestTimeoutMs,
    });
    return { client, connection };
  };

  /** What the phone says about itself, to tell a phone-side cause from a step-side one. */
  const deviceState = async (live: McpClient, ctx: ExecutorContext): Promise<Diagnostic> => {
    try {
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(STATUS_PROBE_MS)]);
      const status = parseStatus(textOf(await live.callTool(TOOLS.status, {}, signal)));
      const facts = [
        `daemon ${status.daemon ?? "unknown"}`,
        `WDA ready ${status.wdaReady ?? "unknown"}`,
        `locked ${status.locked ?? "unknown"}`,
        `foreground app ${status.foregroundApp ?? "unknown"}`,
      ].join(", ");
      const cause =
        status.daemon !== null && status.daemon !== "Ready"
          ? `The phone is not ready (${status.daemon}): fix that on the Mac (\`iphone-control status\`, \`iphone-control setup\`) before reading anything into the step.`
          : status.wdaReady === false
            ? "WebDriverAgent is not running, so reading and tapping by text cannot work: check `iphone-control status` on the Mac."
            : status.locked === true
              ? "The phone is locked: unlock it, or configure iphone-control's auto-unlock."
              : "The phone looks ready, so the cause is on the screen: what the step looked for was not there, or something covered it. Take a screenshot.";
      return diagnostic(
        "info",
        CODE.deviceState,
        `iphone_status after the failure: ${facts}. ${cause}`,
      );
    } catch (error) {
      const reason = error instanceof TransportError ? error.failure.kind : String(error);
      return diagnostic(
        "info",
        CODE.deviceState,
        `iphone_status could not be read after the failure (${reason}), so the phone's state is unknown.`,
      );
    }
  };

  const run = async (action: IphoneAction, ctx: ExecutorContext): Promise<Outcome> => {
    const kind = action.kind as IphoneActionKind;
    const schema = payloadSchemas[kind] as z.ZodType | undefined;
    const fail = (payload: Payload, ...diagnostics: Diagnostic[]): Outcome => ({
      status: "failed",
      raw: emptyRaw(kind, payload, INPUT_KINDS.has(kind) ? "not_sent" : null),
      diagnostics,
    });
    if (schema === undefined)
      return {
        status: "failed",
        raw: null,
        diagnostics: [
          diagnostic(
            "error",
            CODE.unknownAction,
            `the physical-iphone executor has no ${JSON.stringify(kind)} action`,
          ),
        ],
      };
    const valid = schema.safeParse(action.payload);
    if (!valid.success)
      // Issues name paths and rules, never values: a payload can carry typed text.
      return fail(
        {},
        diagnostic(
          "error",
          CODE.invalidPayload,
          `invalid physical-iphone ${kind} payload: ${z.prettifyError(valid.error)}`,
        ),
      );
    const payload = valid.data as Payload;
    if (disposing)
      return fail(payload, diagnostic("error", CODE.disposed, "the executor is shutting down"));
    const live = connect();
    if (!("client" in live)) return fail(payload, live);

    const tool = TOOLS[kind];
    const context: FailureContext = {
      url: live.connection.url,
      tool,
      connectTimeoutMs: settings.connectTimeoutMs,
      requestTimeoutMs: settings.requestTimeoutMs,
    };
    let result: ToolResult;
    try {
      result = await live.client.callTool(tool, toolArgs(kind, payload), ctx.signal);
    } catch (error) {
      if (!(error instanceof TransportError)) throw error;
      const delivery = INPUT_KINDS.has(kind)
        ? error.delivered === "no"
          ? "not_sent"
          : "unknown"
        : null;
      const timedOut = error.failure.kind === "timeout" || error.failure.kind === "aborted";
      return {
        status: timedOut ? "timeout" : "failed",
        raw: emptyRaw(kind, payload, delivery),
        diagnostics: [
          transportDiagnostic(error, context),
          ...(delivery === "unknown" ? [deliveryUnknownDiagnostic(tool)] : []),
        ],
      };
    }

    const text = textOf(result);
    const reported = deliveryOf(result.structuredContent);
    // A tool that reports delivery but did not (an older iphone-control) is
    // treated as "may have reached the phone", the answer that is never unsafe.
    const delivery = INPUT_KINDS.has(kind)
      ? (reported ?? (DELIVERY_REPORTING.has(kind) ? "unknown" : null))
      : null;
    const screenshot = screenshotOf(result);
    const diagnostics: Diagnostic[] = [];
    if (screenshot) diagnostics.push(screenshotNotAttachedDiagnostic());
    if (delivery === "unknown") diagnostics.push(deliveryUnknownDiagnostic(tool));

    if (result.isError) {
      diagnostics.unshift(
        diagnostic(
          "error",
          CODE.toolError,
          `${tool}: iphone-control reported: ${text || "(no message)"}`,
          {
            delivery,
          },
        ),
      );
      if (kind !== "status") diagnostics.push(await deviceState(live.client, ctx));
    }
    const status = result.isError ? "failed" : "completed";
    const elements = elementsOf(result.structuredContent);

    switch (kind) {
      case "status":
        return { status, raw: { text, ...parseStatus(text) }, diagnostics };
      case "waitFor":
        return { status, raw: { met: !result.isError, text }, diagnostics };
      case "listElements":
        return {
          status,
          raw: { ...(elements ?? { elements: [], matchedCount: null, truncated: false }), text },
          diagnostics,
        };
      case "screenshot": {
        const label = payload.label as string;
        if (!result.isError && screenshot === null)
          diagnostics.push(
            diagnostic("error", CODE.protocol, `${tool}: the answer carried no image`),
          );
        return {
          status: !result.isError && screenshot === null ? "failed" : status,
          raw: { label, screenshot, text },
          diagnostics,
          subAction: { label: `Screenshot: ${label}` },
        };
      }
      default:
        return {
          status,
          raw: { delivery, text, elements: elements?.elements ?? null, screenshot },
          diagnostics,
        };
    }
  };

  const instance: InteractionExecutor<IphoneAction> = {
    id: EXECUTOR_ID,
    async execute<A extends IphoneAction>(
      action: A,
      ctx: ExecutorContext,
    ): Promise<ExecutorOutcome<RawOf<A>>> {
      let outcome: Outcome;
      try {
        outcome = await run(action, ctx);
      } catch (error) {
        outcome = {
          status: "failed",
          raw: null,
          diagnostics: [
            diagnostic(
              "error",
              CODE.internal,
              `physical-iphone ${String(action.kind)} failed: ${error instanceof Error ? error.message : String(error)}`,
            ),
          ],
        };
      }
      if (outcome.diagnostics?.length === 0) {
        const { diagnostics: _empty, ...rest } = outcome;
        outcome = rest;
      }
      // Belt and braces: core masks approved secrets in the envelope, and this
      // executor never writes the token itself; this catches a viewer echoing it.
      const token = connection && "token" in connection ? connection.token : null;
      return (token ? scrub(outcome, token) : outcome) as ExecutorOutcome<RawOf<A>>;
    },
    /** Ends the MCP session and closes every connection. Idempotent; never throws. */
    dispose(): Promise<void> {
      disposing ??= client ? client.close() : Promise.resolve();
      return disposing;
    },
  };
  return instance;
};
