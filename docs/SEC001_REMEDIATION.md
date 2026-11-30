# FINDFIX-SEC-001 local remediation and reviewer handoff

Updated 2026-11-30, Asia/Bangkok. **Disposition — local remediation, independent verification pending.** Codex implemented the changes. Claude Code is the designated later reviewer. No milestone or external gate has received new acceptance.

## Provenance

The remediation worktree is `C:/Projects/FindFix-Remediation`, branch `fix/independent-review-remediation`. The starting HEAD was `fa02f05`. There was no prior SEC-001 branch or implementation in this worktree. Existing milestone branches, review checkouts and unrelated CI helper files were preserved. The final implementation checkpoint is `5e366e5` and the final code/test checkpoint is `bc0fd66`. The only difference between them is the M03 browser driver. The subsequent handoff commit changes documentation only.

Original independent evidence is at `C:/Projects/FindFix-Review-Evidence/REVIEW-002-EXTENDED-20261129/REPORT.md`. Work continued from the documented M05–M07 milestone evidence. No separately identifiable REVIEW-003 report was available. The combined descendant with migrations 001–053 was the implementation and regression target. No correction was backported.

| Milestone | Checkpoint range | Disposition |
|---|---|---|
| M01 | 82676da..f9478f4 | Historical changes required. Rotation and recovery retest on the descendant. |
| M02 | f9478f4..078d34a | Historical changes required. The reviewed M02 head includes a public/track.js change relative to its reported test head. Scheduling, tracking and repeat booking were retested on the descendant. |
| M03 | 078d34a..94c1779 | Historical changes required. Stock, plan activation and platform authorization retest on the descendant. |
| M04 | 94c1779..0e63851 | Historical changes required. Network, claims and identity fixes await independent verification. |
| M05 | 0e63851..7c1063c | Credential selection corrected on the descendant. The checkpoint also changed tests and documentation. |
| M06 | 7c1063c..fbc722a | Acquisition, policy approval and cache findings addressed on the descendant. The final fbc722a commit contains documentation and evidence, despite its test+docs subject. |
| M07 | fbc722a..fa02f05 | Inherited fixes and cache isolation await independent verification. The last checkpoint commit is documentation-only. |

## Original findings

“Observed” below identifies the type of pre-fix evidence in REVIEW-002. A catalog or source observation does not establish a successful unauthorized transaction. Positive and denial tests on the descendant are implementation-team regression evidence. **Every row is pending independent verification.**

| ID and severity | Observed at original checkpoint | Remediation and verification target |
|---|---|---|
| R01 High | Concurrent staging replaced the first candidate at all four heads | `scripts/rotate-context-key.js` exclusively creates the staging file and retains it on uncertain publication. `--inspect` compares installed and staged configurations against the database. Check overlap, interrupted commit, restart and grace expiry. 5cf6388, 2ed6067. |
| R02 High | M02–M03 installed schedule rule trusted a session flag | M04 migration 032 already requires the authenticated event. Check installed definition, appointment duration and legitimate schedule mutations. |
| R03 Medium | Stored notifications contained active public tracking credentials | Queue customer/job references. Resolve for authorized inbox or delivery. Migration 053 revokes archived live credentials and scrubs notifications and sandbox copies. A populated migration and a synthetic transport check persistence, revocation and delivery. `server/tracking.js`, `server/notify/index.js`. 5cf6388, 2ed6067. |
| R04 Medium | Historical Chromium M02 and descendant journeys timed out after repeat booking | `public/app.js` and `public/service.js` guard asynchronous refresh against navigation changes. Run the original M02 browser driver without an extra wait. 5cf6388. |
| R05 High | M03 installed stock-write rule trusted a session flag | M04 migration 032 already requires an authenticated event. Recheck installed guard, concurrent issues, receipts and residual valuation. |
| R06 High | M03 allowed plan activation without an established basis | M04 migration 033 already enforces the prospective activation basis. Recheck plan requests, grants, pinned subscriptions and immutable terms. Review any historical activations separately if a future deployment imports legacy records. |
| R07 High, conditional exposure | Source review and legitimate nested events showed an unverified parent signing dependency | `server/security-context.js` obtains the transaction-verified parent, preserves expiry and restores nesting. Check missing context and normal nested events under findfix_app. 5cf6388. |
| R08 High | Nullable authorization predicates in two network mutators and CDP eligibility | 053 explicitly checks the signed network event and rejects unknown authorization. Check runtime-role denials, authorized network workflows and installed definitions. 5cf6388. |
| R09 High | Claim catalog and detail handler included tenant-only cases in platform scope | 053 narrows the claims helper and row policy. `server/claims.js` requires an engagement for platform operations. Check tenant claim detail, child visibility and valid network case handling. 5cf6388. |
| R10 High | Completed synthetic erasure retained an unused identity-link code | 053 and `server/cdp.js` serialize erasure and new links per profile. Erasure removes codes, closes pending candidates and unlinks records. Historical cleanup is irreversible. Check the persisted code count and competing redemption after completion. 5cf6388, 5e366e5. |
| R11 High | A new self-registered account acquired a verified email without a mailbox challenge | `server/cdp.js` creates an unverified identity. 053 clears historical ACCOUNT_LOGIN verification. Check fresh registration and authorized verification paths. 5cf6388. |
| R12 Medium | Three privileged functions used nullable admin-role comparisons | 053 rejects missing admin identity at entry. Check the exact denial returned by lifecycle, tax and channel mutations. 5cf6388. |

## Additional review findings

| ID and severity | Root cause / files | Verification on repaired implementation |
|---|---|---|
| SEC-N0-01 High | Waitlist registration issued working management and referral credentials only for a new contact. A caller could distinguish enrollment before proving possession. `server/acquisition.js`, `public/join.js`, 053. | A contact-bound short-lived OTP precedes the first contact lookup. Tests cover matching pre-proof response shape, incorrect and exhausted attempts, expiry, replay, provider loss, deduplication and concurrent registration. Existing management codes remain valid. 5cf6388, 21be23a. |
| SEC-N0-02 Medium | Collection activation lacked durable switch history. Closed-state handling, admin erasure and retention needed consistent boundaries. `server/acquisition.js`, `scripts/grant-app.js`, 053. | Serialized notice/switch decisions, owner-attributed switch history, restricted grants, no pending proof after switch-off, separate marketing history and scoped retention. Collection requires notice, stable contact key, enabled switch and ready OTP adapter. Local test mailbox only. 5cf6388, 21be23a. |
| SEC-M05-01 High | A tenant-supplied webhook key name could select an unrelated process environment variable. A similar path existed for custom notification credentials. `server/integrations.js`, `server/notify/providers.js`. | Webhook aliases are tenant-scoped with minimum key length. Custom notification aliases are tenant/channel-scoped. The operator-controlled channel default is still supported. Check signature validation, replay, receipts, rotation, retirement and separate tenant credentials. 5cf6388, 2ed6067, b621424. |
| SEC-M06-01 High | Approval separation only remembered the creator. A second admin could edit a draft and then approve their own changes. `migrations/049_monetization.sql`, superseded by 053. | Database associates drafts and edits with the authenticated actor and checks their participation before approval. Preserve historic events and signed baseline creation. Exercise a third reviewer, activation, rollback and pinning. 5cf6388, 2ed6067. |
| SEC-M07-01 Medium | Shell cache accepted query-bearing requests, ignored response privacy directives and deleted unrelated caches. Late network responses could recreate cleared data. `public/sw.js`, `public/app.js`, `server/app.js`. | Only server-marked static responses qualify. Generation checks and ordered cache mutations protect logout. Test offline navigation, failure feedback, unrelated cache survival, authenticated requests and late responses. 5cf6388, b621424. |
| SEC-OPS-01 Medium | Grant reapplication for an M05 restore referenced waitlist relations introduced in M06. `scripts/grant-app.js`. | Grouped grants by introducing migration. An actual schema-047 dump and restore verified 161 tables, restricted runtime grants and zero mismatches. 2ed6067. |

The M03 browser driver previously awaited a shared success toast after subscription resume. Under concurrent load it observed the earlier suspension toast, then correctly received HTTP 402 on the still-suspended tenant. Commit bc0fd66 waits for the specific tenant, action and committed response before checking write access. The authorization assertions remain intact.

M05 coverage includes corporate representative/branch isolation, worker authorization and concurrency, webhook replay and callbacks, campaign suppression and withdrawal, import reconciliation and rollback, and loopback metrics with redacted route labels. External reverse-proxy authorization is outside this loopback result. M06 includes policy authorship, pinned subscriptions, entitlements, quota races, founding capacity, approved profile projections and the offline shell. M07 includes referral deduplication, moderation and unpublish, fair exposure, missing quota and explicit unlimited, fee previews, zero OWN commission, purge and recovery. No real external adapters or payment transactions were used.

### Evidence provenance and retest limits

REVIEW-002 independently observed R01, R03, R04, R10 and R11 in running historical versions. R02, R05, R06, R07, R08, R09 and R12 also rely on source, installed definitions or SQL semantics. The original report describes the extent of each observation. Historical independent acceptance was withheld. The takeover used the retained evidence and purpose-built defensive regressions. It did not recreate unauthorized intrusions.

For the additional findings, the pre-fix evidence is source and control-flow inspection. Successful repaired-path tests include genuine synthetic enrollments, scoped transport delivery, policy decisions, restored databases and real browser caches. For the reviewer's disposition record the original observation, any new independent reproduction, fix commit, regression outcome and independent verdict separately. Prior implementation-team test passes confer no independent acceptance.

## Technician operations and CWF parity

Read-only CWF reference `ab78cae` has offer acceptance and decline in `app.js:3236` and `:3259`, navigation in `:4000`, travel in `:5340`, check-in in `:6666` and evidence handling in `:6996`. Its `server/lib/technicianCalendar.js:157` protects committed work when editing a day. FindFix uses the existing jobs, offers and calendar endpoints. Mobile Chromium covers receipt of an offer, an alternate time selected by an administrator and confirmed by the customer, assignment acceptance, travel, arrival, check-in, evidence, completion and persisted job history. The destination link was inspected locally. API tests exercise competing accepts, declines, expiry and four acquisition channels on the same calendar. Offline and logout checks run in Chromium. External navigation, GPS, external push, physical-device and screen-reader UAT remain unverified or inactive.

## Readiness and blocking decisions

| Release scope | Current disposition | Blocking decisions or evidence |
|---|---|---|
| N0 prelaunch | CLOSED. Synthetic collection only. | Independent retest of contact proof, storage and activation. Founder approves minimal fields, scope/budget, privacy basis, retention/deletion, marketing consent, anti-spam and contact verification provider. |
| N1 public network | CLOSED. Local directory exercised. | Verification/moderation and image policy, fair exposure, area readiness and availability wording, independent public projection retest. |
| N2 free business tools | CLOSED. Local workflow exercised. | Free-tier boundaries and quotas, founding terms, upgrade/downgrade/grace/export wording, shared calendar/security sign-off, real-device UAT and operational recovery in target environment. |
| G0–G3 paid SaaS | CLOSED. Business validation outstanding. | Paid trials/renewals, pricing, quotas, taxes, notices and explicit consent, accounting/PSP sign-off and genuine T40 sandbox reconciliation. |
| Transactional marketplace | CLOSED. Synthetic awards and exchange only. | Network security retest, legal/PSP, privacy/disclosure, KYC, fulfillment, liability and dispute approvals. No custody authorization. |

Common release evidence outstanding includes remote CI, off-host restore, PITR, target topology, physical-device and screen-reader UAT and independent security verification. Historical milestone and release documents remain the record of their original checkpoints. DOC-003-R1 reconciled the supplied kit at 4791780 and the final finance-terms clarification, with 11/11 V2 baseline hashes matching. Reconciliation confers no commercial approval.

## Integrated evidence and operating measurements

The archive at `C:/Projects/FindFix-Review-Evidence/SEC-001` holds chronological attempts and final run directories. All runs used isolated loopback ports, synthetic accounts, disposable databases and Node 22.23.5 / PostgreSQL 18.3. Hardware was Windows 11, Core i5-10310U, eight logical CPUs and 16,920,174,592 bytes of RAM. The browser, load client and database shared this machine. Timings describe these local workloads.

| Check | Result | Checkpoint and evidence |
|---|---|---|
| Unit | 29/29 | bc0fd66, verified-bc0fd66/unit.log |
| Eligible integration tests and subtests | 343/343 | 5e366e5, 353.3 s. The integration sources and implementation are identical at bc0fd66. |
| Chromium | 8/8 distinct journeys | Base, scheduling, M02, M03, M04, M05, M06 and M07. M03 passed twice with the corrected assertion. M03–M05 were rerun at bc0fd66. The unchanged browser journeys are retained under verified-b621424. |
| Separate competition suite | 24/24 | b621424, eight simultaneous commands per decision |
| Fixed historical expectations | 18/18 | Adapted installed-schema and guard checks, alongside the unmodified historical run (16/18) |
| Independent acceptance | Pending | Original findings and repaired-code evidence are available for the designated reviewer. |

| Workload | Commands / concurrency | Observed outcome |
|---|---|---|
| Urgent technician acceptance | 8 / 8 | One HTTP 201, seven 409. Wall time 1,119 ms, p50 316 ms, p95 1,112 ms. One active allocation. |
| Provider award | 8 / 8 | One 201, seven 409. Wall time 970 ms, p50 727 ms, p95 966 ms. One awarded request. |
| Job exchange | 8 / 8 | One 201, seven 409. Wall time 300 ms, p50 265 ms, p95 286 ms. One selected offer. |
| Same technician and slot | 20 / 20 | One 201, nineteen 409, zero overlaps. Wall time 2.15 s, p95 2,134 ms. |
| Financial and inventory | 40 payments / 20 concurrent, 40 stock issues / 20 concurrent | Collections capped at 50,000 satang; 20 identical payment keys produced one payment. Inventory and value conservation checks passed. |
| Workers | 8 / 8 | All worker invariants passed. Wall time 0.34 s, p95 345 ms. Disconnecting a runtime connection before commit rolled back its work; concurrent restarted sweeps recorded the due breach once. |
| Acquisition and monetization | 60 distinct waitlist attempts / 10, 20 founding approvals / 20, 200 usage events / 25 | Stored records matched accepted requests; capacity 7 held and 40 distinct usage sources counted once. Founding approval p95 567 ms, usage p95 200 ms. Concurrent quota, absent quota denial and explicit unlimited also passed integration. |
| Bounded mixed soak | 8 workers, 180 seconds | 35,622 requests, 197.9 requests/s, p95 111.7 ms. 18,711 HTTP 200, 8,905 HTTP 201 and 8,006 expected HTTP 429. Zero transport errors and zero 5xx. |

Both load drivers passed all 20 invariants. The eight-way race driver passed 24/24 tests and subtests. The first increased-width urgent fixture sent some requests without their offer version and correctly received 428. The retained successful run sent each contender the version supplied by its offer.

The original independent driver ran unchanged against the descendant and returned 16/18. Two expectations are specific to M04: exactly 42 installed migrations and a constant legacy SQL NULL expression yielding denial. The descendant has 53 migrations; the historical expression still returns the same Boolean. A separately retained adaptation checks the 53-version count and the three installed fail-closed definitions, and passed 18/18. The runtime-role integration tests separately check actual authorization denials. The original rotation driver passed, refused the second preparation and preserved the first candidate.

Additional evidence includes a verified schema-047 restore with 161 tables and zero mismatches, grants reprovisioned, signing material excluded, and the runtime role unable to read the signing key. The 053 tracking fixture exercises migration of populated notification and sandbox records. The repository rollback rehearsal covers 053 down through 020 followed by forward migration. N0 switch-off removed the pending proof (1 to 0), and the access-control check found no runtime write privilege on switch history. The dependency audit (`npm audit --omit=dev --json`) reported zero known vulnerabilities at the time of the run.

The eligible integration runner includes 45 of 47 files. The legacy credential-misuse and forged-context suites (`security.test.js` and `hardening-m04.test.js`) and one mixed raw-flag network subtest were excluded. Whole-suite and offensive bypass reproduction status is **NOT RUN**. Ordinary runtime authorization, forbidden tenant reads, consent, transaction-level mutual exclusion and denial regressions were exercised. No claim is made about a penetration test.

The recorded unit command was `node --test test/*.test.js`. The eligible integration command was `node selected.cjs` from the evidence runner, which enumerates the named test files and invokes the repository's disposable-database harness. Browser commands were `node scripts/browser-test.js`, `node scripts/browser-scheduling-test.js` and the six `node scripts/browser-mNN-test.js` drivers for 02 through 07. Load commands were `node scripts/load-test.js` and `node scripts/load-test-m07.js` with `SOAK_SECONDS=180`. The retained `races.cjs` selected the workflow and network fixtures with `FF_RACE_WIDTH=8`. Run from the worktree with its isolated test environment. Each log contains the migration run and the outcome.

- [Synthetic integrations, browser evidence and load JSON](../../FindFix-Review-Evidence/SEC-001/verified-b621424)
- [Final identity-lock integration run](../../FindFix-Review-Evidence/SEC-001/verified-5e366e5/integration.log)
- [M03 browser synchronization, M04/M05 reruns and N0 kill-switch evidence](../../FindFix-Review-Evidence/SEC-001/verified-bc0fd66)
- [Technician mobile home](../../FindFix-Review-Evidence/SEC-001/verified-b621424/browser-browser-m06-test/m06-technician-home-mobile.png), [incoming offer](../../FindFix-Review-Evidence/SEC-001/verified-b621424/browser-browser-test/technician-offer-mobile.png), [field evidence](../../FindFix-Review-Evidence/SEC-001/verified-b621424/browser-browser-test/technician-evidence-mobile.png), [completed history](../../FindFix-Review-Evidence/SEC-001/verified-b621424/browser-browser-test/technician-history-mobile.png)
- [Original independent report](../../FindFix-Review-Evidence/REVIEW-002-EXTENDED-20261129/REPORT.md), [historical reproduction at the descendant](../../FindFix-Review-Evidence/SEC-001/verified-b621424/original/expected.json), [adapted expectations](../../FindFix-Review-Evidence/SEC-001/verified-b621424/updated/expected.json)

## Focused handoff for the independent reviewer

1. Check out the code and test checkpoint in a separate local worktree. Use Node 22, a disposable PostgreSQL database, a separate port, generated local keys and synthetic accounts. Inspect fa02f05..bc0fd66, especially migration 053 and its down script. Keep source and evidence from REVIEW-002 intact.
2. Compare the twelve original observations with the regression targets above. Run the original rotation driver and M02 browser journey. Exercise populated erasure, archived tracking cleanup, signed event nesting and missing-context denials using the actual runtime role.
3. Run the waitlist, corporate, integrations, notification contract, monetization, privacy, recovery and rollback suites. Verify stored rows and consent/activation history, publication rights, and valid access by authorized parties. Exercise the shell logout/offline journey with an unrelated same-origin cache.
4. Rerun the competing workflow and network commands with `FF_RACE_WIDTH=8`. Expect one persisted winner per decision. Inspect rate limits, inventory, invoice and quota invariants. Record independent results per finding and gate before changing its disposition.
