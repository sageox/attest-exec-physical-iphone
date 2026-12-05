# Changelog

## Unreleased

- **New:** the `physical-iphone` executor for Attest. It drives a real iPhone or iPad through iphone-control's HTTP MCP endpoint: `status`, `launchApp`, `terminateApp`, `openUrl`, `tapElement`, `tap`, `longPress`, `swipe`, `typeText`, `pressButton`, `waitFor`, `listElements` and `screenshot`.
- **Transport:** a small MCP Streamable HTTP client (JSON and SSE answers, session ids), with an optional SHA-256 pin for the viewer's self-signed certificate. `zod` is the only runtime dependency.
- **Safety:** inputs are never retried; one whose delivery is unknown says so. The token never appears in an outcome.
- **Known gap:** screenshots return their size and SHA-256, not the image, until Attest offers executor packages an evidence writer (ADR-008 D2, D5).
