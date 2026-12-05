# Agent Instructions

Instructions for AI coding agents (and humans) working on
**`@sageox/attest-exec-physical-iphone`**, an Attest executor package that
drives a real iPhone or iPad through iphone-control's HTTP MCP endpoint.

It runs inside the Attest session VM while the phone hangs off a Mac, so it
owns no device and has no native code.

## Build & Test

```bash
pnpm install                                     # pnpm 10; @sageox/attest is linked from ../attest-public
pnpm exec tsc --noEmit && pnpm exec biome check . && pnpm test   # pretest builds dist/
npm pack --dry-run                               # ships dist, README, CHANGELOG, LICENSE only
```

`pnpm smoke` is a read-only, host-side check against a real viewer: it calls
`status` only and prints pass/fail. Never extend it to tap, type, launch or
screenshot a real phone.

`pnpm e2e:device` is the one host-side check that acts:

- **Steps:** opens Settings, taps "General" (scrolling to it), returns home,
  closes Settings. It stops before acting if the phone is locked.
- **Output:** step status and raw field names only, never values.
- **Rules:** every step reversible, no setting changed. Anything more belongs
  on a dedicated test device. Use a named token and remove it afterwards.

## Layout

| Path | Owns |
|---|---|
| `src/index.ts` | `physicalIphoneExecutor`: host-side registration and action constructors |
| `src/executor.ts` | `createPhysicalIphoneExecutor`, the session factory the daemon loads by name; action → tool mapping |
| `src/mcp-client.ts` | MCP Streamable HTTP client: TLS pin, bearer auth, JSON and SSE answers, session id |
| `src/diagnose.ts` | Every transport failure's diagnostic, naming both causes |
| `src/schema.ts` | Config, payload and result contract (zod) |
| `src/status.ts`, `src/sse.ts` | `iphone_status` text reader; SSE reader |
| `tests/helpers.ts` | The fake viewer: an in-process HTTP(S) MCP server |

## Conventions

- **Comments explain why**, never what: tuned numbers, rejected alternatives, invariants, and what iphone-control does (cite its source path).
- **Runtime dependencies:** `zod` only. Every dependency is staged into every session; justify any addition in the PR.
- **Never retry an input.** The one resend is a tools/call refused with 404 for an expired session, which no tool ran.
- **The token never reaches an outcome.** Not in a message, not in `detail`; the final scrub is a backstop, not the mechanism.
- **Failures name both causes**, the harness (network, allowlist, secret binding) first when the executor cannot tell ("Failures with two causes", Attest's executor guide).
- **Public `@sageox/attest` exports only.** If a capability is missing (an evidence writer for a device image), document the gap; do not reach into core internals.
- **Naming:** in prose this is an "executor package". The glossary reserves "driver" for a project's verb module, which is why the package is `attest-exec-…`, not `attest-driver-…`.

## Tests

- **Behavior over a real socket:** transport tests run the executor against the fake viewer on loopback, HTTP and HTTPS (a throwaway openssl certificate).
- **No sleeps to synchronize.** Wait on a condition (a recorded request) instead.
- **Red-first:** break the behavior, watch the named test fail, restore it, watch it pass.

## Git

- Never commit to `main` directly in shared work; never force-push.
- Commit messages: one line, `type(scope): summary`.
