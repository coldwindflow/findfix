---
name: quality-review
description: Independently review high-risk changes or verify release evidence.
---
# quality-review
Inspect task criteria and diff; prioritize tenant leaks, concurrency, payment duplication, migration and regressions. Run targeted tests. Report actionable findings with path/line and severity. Do not edit unless assigned. Do not repeat review without changed evidence.
Follow AGENTS.md and report only relevant evidence.

For growth changes review cross-tenant leakage, identity merge, purpose grants, queued-send withdrawal, duplicate messages and attribution/fee dedupe.

V3.5: independent review applies to entitlement/quota enforcement (including concurrency), public/private profile isolation, waitlist privacy and any billing path; do not mark T36-T41 or N0-N2 accepted without executed evidence.
