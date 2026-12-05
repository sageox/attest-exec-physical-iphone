# Example: Settings smoke

Opens Settings on a real iPhone and checks that the General row appears. It changes nothing on the phone beyond opening and quitting Settings.

| Piece | File |
|---|---|
| Scenario | [`acceptance/features/settings.feature`](acceptance/features/settings.feature) |
| Driver | [`acceptance/drivers/phone/settings.ts`](acceptance/drivers/phone/settings.ts) |
| App file | [`attest.server.ts`](attest.server.ts) |

## Run it

On the Mac: `iphone-control viewer --lan`, and a token from `iphone-control viewer token add attest`. Then, from the package root (the app file imports `dist/`):

```bash
pnpm build
export IPHONE_MAC_HOST=phone-mac.example.com IPHONE_CONTROL_TOKEN=…
pnpm exec attest compile --app examples/settings-smoke
pnpm exec attest exec --app examples/settings-smoke
```

It is not run by the test suite: it needs a phone, a Mac the session can reach, and Shuru.

<details><summary>What you'll see</summary>

- Three passing steps, or a failed one whose diagnostic names both the network-setup cause and the phone-side one.
- The screenshot step records the image's size and SHA-256 with a `screenshot-not-attached` warning: Attest has no public way to attach a device image yet.

</details>
