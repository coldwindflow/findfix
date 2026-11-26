Source: coldwindflow/cwf-services-system, ab78cae9be7d58f3822b47fdadc5540e464b9bc5, accepted FF-001/FF-002 baseline.

- services/jobTiming.js and normalizers.js: copied as inspected, used for duration presets and characterization. Runtime catalog values are tenant-configurable; no CWF prices or tenant privileges.
- ranking.js: stableHash/rankCustomerScheduledCandidates extracted unchanged; unscoped CWF SQL loader excluded. FindFix loads tenant-scoped usage in ../core.js.
- calendar.js: pure normalization/caps/safe-edit functions extracted; CWF database readers excluded. FindFix calendar commands use tenant-scoped SQL and locking.
- intervals.js: merge/free/collision helpers extracted from index.js lines 23778–23966; travel buffer becomes an explicit argument with CWF default 30. Start interval boundaries preserved, including conservative exclusion of the minute immediately before an existing block.
- FindFix service adapters and state machine are new SaaS/security boundaries. Authentication and unguarded mutation routes were not copied.
- urgent.js preserves the group normalization and employment eligibility of server/services/urgent/dispatch.js. The urgent ranking in core.js adapts index.js rankTechniciansForServiceZone to tenant zone arrays and stable person IDs. FindFix defaults to all tenant technicians for backward compatibility with existing local jobs. Published-day and trusted-zone requirements can be enabled per tenant.

Ported tests in test/scheduling.test.js and test/integration/workflow.test.js cover the listed behavior contracts with real FindFix persistence. Original source-regex/monolith tests are not presented as executable FindFix tests. Full 45-file parity/recovery coverage remains to be reconciled before claiming CWF parity.
