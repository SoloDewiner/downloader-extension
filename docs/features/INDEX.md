# Feature tree

Global rule 1-5-2. Scaffold landed 2026-10-01 (plan 002): build identity, page shells and capability messaging are real; everything else is `✗ missing`, seeded from the plans so the gaps are visible. Rewrite leaves from code as features land.

Access axes, all leaves unless stated: role `user` (single local user, no accounts) · mode `free` (no tiers in v1) · device `desktop` (Chrome, macOS/Windows/Linux) · scenario `normal`; `first run`, `empty`, `error`, `DRM` called out per leaf.

Leaf format: `status · where · how verified`.

- `01-extension.md` — build & install, toolbar/badge, popup, download manager, options, background detection and engine
- `02-test-fixtures.md` — fixture server, protections, one page per delivery type, verification matrix (D1–D21)
