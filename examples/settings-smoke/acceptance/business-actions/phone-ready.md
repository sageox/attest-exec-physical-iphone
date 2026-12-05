---
aliases:
  fast:
    - "{persona} has the test iPhone ready"
---

# Phone ready

iphone-control reports the phone connected, WebDriverAgent running and the
screen unlocked.

```yaml runspec=fast
version: 2
source:
  kind: action
  id: phone-ready
operations:
  - call: { surface: phone, module: settings, verb: ready }
    assert:
      - expr: '.data.daemon == "Ready"'
        check: The phone is connected and ready
      - expr: '.data.wdaReady == true'
        check: WebDriverAgent is running
      - expr: '.data.locked == false'
        check: The screen is unlocked
```
