---
aliases:
  verification:
    - "{persona} sees General in Settings"
---

# General is in Settings

The General row appears, and the screen is captured. The screenshot's size
and SHA-256 are recorded; the image itself is not attached yet.

```yaml runspec=verification
version: 2
source:
  kind: verification
  id: settings-general
operations:
  - call: { surface: phone, module: settings, verb: seeGeneral }
    assert:
      - expr: '.data.general == true'
        check: General appeared
      - expr: '.data.screenshotTaken == true'
        check: The phone returned a screenshot
```
