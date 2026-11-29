# PR #5 scope and acceptance reconciliation

Owner-directed Development Kit (PR #2 superseded and closed), architecture PR #1 at d1c42dbc41e4a51466025578c9458ea9dd3581e5. All evidence must refer to exact final head; CI logs and independent review are linked in PR description, not duplicated as mutable claims in source.

| Agreed requirement | Mechanism | Verification |
| --- | --- | --- |
| Environment-first engineering, root cause and regression | architecture checker, checker fixtures, raw RTK test failure preserved, PR template | CI positive/negative ownership, import, alias and greenfield fixtures; rejected RTK wrapper check |
| Reproducible setup and automatic discoverability | kit setup/check/context, local .agents skill, root README pointer, locked tools | OS matrix setup, context and raw check; inspect skill and PR #1 coordination |
| RTK | current pinned OSS archive, compact Git commands, raw tests/builds | checksum, version, actual token counts and marker/exit benchmark |
| GBrain | Git-backed context; no redundant index service | context output at actual checkout, inspect feature map. Alternative evaluated; no present need for external store |
| GStack / PStack | relevant single-agent review, QA, runtime evidence and feature map practices; no whole plugin | executable review/context commands, inspect skill and template; multi-agent workflows explicitly excluded |
| UI/UX Pro Max + Apple HIG | pinned guidance/data/Python search, native design reference | verified file hashes and real UX and design-system queries; rendered UI outside kit scope |
| Architecture, dependencies, authorization and integration checks | compiler boundary gate, actual native checks when app exists, evidence checklist | checker fixtures; no invented product tests; actual auth, data, provider and business checks with their implementing slices |
| Independent review and correction | scope checklist, exact head CI, Codex review and findings process | real review required; no self-approval or merge if unavailable |
| Formal verification | selective use for an implemented high-impact invariant | no concrete product concurrency model yet; no speculative suite |
| Production separation and autonomy | isolated cache and read-only Actions, one agent, no runtime policy | inspect PR file list and execution logs; no credential use or production deployment |

No silent deferrals: optional overlapping tool installations were evaluated and rejected on fit; future application-specific tests and formal models are not agreed kit implementation requirements. Independent Codex review of the final head remains a mandatory merge gate.
