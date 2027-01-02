# Example: Settings smoke

Opens Settings on a real iPhone and checks that the General row appears. It changes nothing on the phone beyond opening and quitting Settings.

| Piece | File |
|---|---|
| Scenario | [`acceptance/features/settings.feature`](acceptance/features/settings.feature) |
| Driver | [`acceptance/drivers/phone/settings.ts`](acceptance/drivers/phone/settings.ts) |
| App file | [`attest.server.ts`](attest.server.ts) |

## Run it

On the Mac the phone is attached to: `iphone-control viewer`, and a token from `iphone-control viewer token add attest`. Then, from the package root, install the package in an empty project beside the example:

```bash
archive="$(pwd)/$(npm pack --silent | tail -1)" example="$(pwd)/examples/settings-smoke"
cd "$(mktemp -d)" && npm init -y && npm pkg set type=module
npm install @sageox/attest "$archive"
cp -R "$example" settings-smoke
export IPHONE_CONTROL_TOKEN=…
npx attest compile --app settings-smoke
npx attest exec --app settings-smoke
```

It is not run by the test suite: it needs a phone attached to this Mac.

<details><summary>What you'll see</summary>

- Three passing steps, or a failed one whose diagnostic names both the network-setup cause and the phone-side one.
- The screenshot step records the image's size and SHA-256 with a `screenshot-not-attached` warning: Attest has no public way to attach a device image yet.

</details>
