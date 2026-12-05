---
aliases:
  primary:
    - "{persona} opens Settings"
---

# Open Settings

Quit Settings first, so it opens on its first screen rather than where it was
left.

```yaml runspec=primary
version: 2
source:
  kind: action
  id: open-settings
operations:
  - call: { surface: phone, module: settings, verb: open }
    assert:
      - expr: '.data.launched == true'
        check: Settings launched
```
