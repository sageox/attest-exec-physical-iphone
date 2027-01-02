# @sageox/attest-exec-physical-iphone

Run Attest BDD scenarios on a real iPhone or iPad. A Gherkin step can open an app, tap by text, type, wait for a label and read the screen, on the device your users hold.

```mermaid
flowchart LR
  subgraph mac [Mac with the phone]
    V[Driver verb] -->|dispatch| X[physical-iphone executor]
    X -->|"MCP, bearer token"| W["iphone-control viewer /mcp"]
    W --> D[iphone-control daemon]
  end
  D -->|"USB or Wi-Fi"| P[iPhone or iPad]
```

It is an Attest **executor package**: a plug-in a driver verb dispatches to. It talks to [iphone-control](https://github.com/Derrors/iphone-control) (MIT) on the Mac the phone is attached to.

## Status

| Piece | State |
|---|---|
| Actions, diagnostics, TLS pin, token masking | Built; tested against a fake viewer |
| Example on this Mac, with Attest's host backend | Passes against a fake viewer |
| Packed tarball staged and bound in a Shuru VM | Verified: `status` ran in the guest |
| Session VM reaching the Mac on Shuru | **Not proven end to end yet** |
| Screenshots in the run report | **Not yet**: size and SHA-256 only |
| Real viewer and device | Passed on a real iPhone (iOS 27, native control), from the Mac: status, launch, wait, list, screenshot, tap with scroll, home, close |

<details><summary>Why screenshots are not attached</summary>

- Attest's only public evidence path for an executor package is `createScreenCapturer`, which draws email HTML or terminal text.
- A device image has no public writer and no screen kind yet. [ADR-008](https://github.com/sageox/attest/blob/main/docs/adr/008-executor-package-platform.md) proposes both: D2 (an evidence writer) and D5 (a `native` screen kind).
- Until then `screenshot` returns `{ attached: false, mimeType, bytes, sha256, width, height }` and a `screenshot-not-attached` warning.

</details>

## Requirements

- A Mac with [iphone-control](https://github.com/Derrors/iphone-control) 0.3.8 or later, set up for the phone.
- Node 22.15+, and `@sageox/attest` 0.5.4 or later to run on the Mac itself. In a Shuru VM, 0.1 or later.
- **A dedicated test device is strongly recommended.** Results carry what the screen shows, and `status` names the device and its foreground app.

## Mac setup

```bash
brew install derrors/tap/iphone-control
iphone-control setup                        # pair, Developer Mode, WebDriverAgent
iphone-control viewer                       # serves /mcp on this Mac, port 8200
iphone-control viewer token add attest      # a token that may operate (not --read-only)
```

## Attest setup

```bash
npm install --save-dev @sageox/attest-exec-physical-iphone
```

In `attest.server.ts`:

```ts
import { physicalIphoneExecutor } from "@sageox/attest-exec-physical-iphone";
import { hostSessionProvider } from "@sageox/attest/backends/host";

const app = createAttestApp({
  // ...project, compiler, personas...
  session: {
    env: { IPHONE_CONTROL_URL: "http://127.0.0.1:8200/mcp" },
    secretNames: ["IPHONE_CONTROL_TOKEN"],
  },
});
app.registerExecutor(physicalIphoneExecutor);
app.useSessionProvider(hostSessionProvider({ name: "physical-iphone (this Mac)" }));
```

Export the token before `attest exec`. Scenarios take turns on the phone, and run as you, with your network: this backend is no sandbox.

<details><summary>Running the session in a Shuru VM instead</summary>

Start the viewer with `--lan` (HTTPS on your network; add names with `--lan-host <name>`), then:

```ts
import { shuruProvider } from "@sageox/attest/backends/shuru";

// session: { env: { IPHONE_CONTROL_URL: "https://phone-mac.example.com:8200/mcp" },
//   secretNames: ["IPHONE_CONTROL_TOKEN"], allowHosts: ["phone-mac.example.com"] }
app.useSessionProvider(
  shuruProvider({
    secrets: {
      IPHONE_CONTROL_TOKEN: { env: "IPHONE_CONTROL_TOKEN", hosts: ["phone-mac.example.com"] },
    },
  }),
);
```

`iphone-control service status` prints the certificate's fingerprint. VM to Mac is **not proven end to end yet**.

</details>

<details><summary>Config fields</summary>

| Field | Default | Meaning |
|---|---|---|
| `url` | `{ fromEnv: "IPHONE_CONTROL_URL" }` | The viewer's MCP endpoint, a literal or a reference |
| `token` | `{ fromEnv: "IPHONE_CONTROL_TOKEN" }` | Reference only: a literal would land in the bundle manifest |
| `tlsFingerprint` | `null` | SHA-256 of the viewer's certificate; see below |
| `connectTimeoutMs` | `10000` | Connect plus TLS handshake |
| `requestTimeoutMs` | `60000` | One tool call, above `waitFor`'s 30 s cap |

- A `url` with a query is refused: the viewer's `?token=` login link is not the MCP endpoint.
- Values resolve on the first action, so a web-only scenario boots without them.

</details>

### Checking the viewer's certificate

The viewer serves a self-signed certificate unless you give it one. Pick how the session checks it.

| Setup | Set | Notes |
|---|---|---|
| Viewer on this Mac over `http://127.0.0.1` (above) | nothing | Nothing leaves the Mac |
| Token bound as a Shuru secret | no `tlsFingerprint` | Shuru's proxy terminates TLS for bound hosts, so a pin cannot match there |
| Session talks to the viewer directly | `tlsFingerprint` | Refused on mismatch before any byte is sent |
| Viewer with a trusted certificate | nothing | `--tls-cert`/`--tls-key`, e.g. from mkcert or `tailscale cert` |

<details><summary>How Shuru changes the TLS picture</summary>

- Shuru never puts a bound secret in the VM. It hands the VM a placeholder and swaps in the real token in its own proxy, for the hosts the binding lists.
- To do that it terminates TLS for those hosts and presents its own certificate, which the session trusts. A pin then sees Shuru's certificate, and the executor says so.
- The proxy then connects to the viewer itself. Whether it accepts a self-signed viewer certificate, or one trusted only in the Mac's keychain, is **not yet verified**.

</details>

## Use it from a driver

A driver runs inside the session, so it imports types only and writes actions as literals:

```ts
import type { VerbContext } from "@sageox/attest";
import type { IphoneLaunchAppAction, IphoneWaitForAction } from "@sageox/attest-exec-physical-iphone";

export const verbs = {
  async openSettings(ctx: VerbContext) {
    const launch: IphoneLaunchAppAction = {
      executor: "physical-iphone",
      kind: "launchApp",
      payload: { app: "com.apple.Preferences" },
    };
    await ctx.dispatch(launch);
    const wait: IphoneWaitForAction = {
      executor: "physical-iphone",
      kind: "waitFor",
      payload: { text: "General", timeoutSeconds: 10 },
    };
    return { general: (await ctx.dispatch(wait)).raw.met };
  },
};
```

[`examples/settings-smoke`](examples/settings-smoke) is a complete project.

## Actions

| Action | iphone-control tool | Returns |
|---|---|---|
| `status` | `iphone_status` | `daemon`, `wdaReady`, `locked`, `foregroundApp`, `screen` |
| `launchApp`, `terminateApp` | `iphone_launch_app`, `iphone_terminate_app` | input result |
| `openUrl` | `iphone_open_url` | input result |
| `tapElement` | `iphone_tap_element` | input result |
| `tap`, `longPress`, `swipe` | `iphone_tap`, `iphone_long_press`, `iphone_swipe` | input result |
| `typeText`, `pressButton` | `iphone_type_text`, `iphone_press_button` | input result |
| `waitFor` | `iphone_wait_for` | `met` |
| `listElements` | `iphone_list_elements` | `elements`, `matchedCount`, `truncated` |
| `screenshot` | `iphone_screenshot` | size and SHA-256, not the image |

An input result is `{ delivery, text, elements, screenshot }`. Ask for the screen after an input with `readback: "elements"` or `"screenshot"`.

<details><summary>Delivery, outcomes and retries</summary>

- **`delivery`** is iphone-control's word on the input: `sent`, `not_sent` or `unknown`. It is `null` for tools that do not report it (launch, terminate, open URL, buttons).
- **A tap on nothing is not a failure:** `tapElement` completes with `delivery: "not_sent"`. Assert on it.
- **Outcomes:** `completed` when iphone-control answered. `failed` when it reported an error or the call never got through. `timeout` when no answer came in time.
- **Nothing is retried.** An input that may have landed reports `delivery: "unknown"` and a `delivery-unknown` warning. Look at the screen before the next input.

</details>

<details><summary>Diagnostics name both causes</summary>

Most failures have a network-setup cause and a Mac or phone cause. Each diagnostic names both, with a fix for each.

| Code | Usually means |
|---|---|
| `physical-iphone.unreachable` | Missing from `session.allowHosts`, unresolvable name, viewer not on `--lan`, or the Mac asleep |
| `physical-iphone.tls-untrusted` | Self-signed viewer certificate and no `tlsFingerprint` |
| `physical-iphone.tls-pin-mismatch` | The viewer made a new certificate, or a TLS proxy sits in between |
| `physical-iphone.auth-rejected` | Wrong token, or the backend did not substitute the secret for this host |
| `physical-iphone.read-only-token` | A `--read-only` token, which `/mcp` refuses |
| `physical-iphone.forbidden` | The viewer does not know the url's host name: add `--lan-host` |
| `physical-iphone.tool-error` | iphone-control's own error, followed by a `device-state` read of `iphone_status` |

</details>

## Known limits

- **VM to Mac is unproven on Shuru.** Shuru resolves names through a public resolver (8.8.8.8 by default), so `.local` names do not resolve. An IP address needs `allowAllHosts`, since it sends no TLS SNI.
- **Screenshots are not attached** to the report yet (see Status).
- **`status` is read from text.** iphone-control returns it as English or Chinese text, per the Mac's locale or `IPHONE_CONTROL_LANG`. Other wordings leave fields null.
- **One phone per viewer.** iphone-control drives one device at a time; nothing resets it between scenarios.

## Security

- **The token** is read only from the session's approved environment. It never appears in a diagnostic, and every outcome is scrubbed of it in case the viewer echoes it.
- **Typed text and element labels** reach the report only through Attest's own masking, which knows approved secrets. A secret the phone displays is published like any screen text.
- **A token that may operate controls the phone.** Prefer a separate named token for Attest and revoke it with `iphone-control viewer token remove <name>`.

## Development

```bash
pnpm install
pnpm exec tsc --noEmit && pnpm exec biome check . && pnpm test
IPHONE_CONTROL_URL=http://127.0.0.1:8200/mcp IPHONE_CONTROL_TOKEN=… pnpm smoke        # optional, read-only
IPHONE_CONTROL_URL=http://127.0.0.1:8200/mcp IPHONE_CONTROL_TOKEN=… pnpm e2e:device   # optional, reversible: Settings › General, then home
```

See [AGENTS.md](AGENTS.md) for layout and conventions.

## License

MIT © 2026 SageOx, Inc. See [LICENSE](LICENSE).
