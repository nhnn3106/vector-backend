# C2 Final Review / Readiness Assessment — Agent persistence

Date: 2026-10-10. Source HEAD: `54876b671f0346b091545ede662bd19e20de74be`.
Scope: ten Agent table mappings and pure persistence helpers, offline only.
Baseline before AuditLog: 743 tests / 29 suites. Final verification: 850 tests / 32 suites.

## Assessment

**C2 source/metadata foundation is ready for user review. C3 execution is NOT authorized.**
The complete ten-table graph builds offline. AuditLog adds 98 focused tests; final
graph review adds nine tests. 111 C1 tests, 558 C2 tests and 181 existing Dispatcher
regression tests pass. TypeScript, targeted ESLint/Prettier and tracked/untracked
whitespace checks pass. No database was initialized or contacted for Agent work.
Legacy regression suites still emit broker/force-exit diagnostics; their pass does not
verify RabbitMQ or PostgreSQL availability. Integration suites were excluded explicitly.

No migration, dependency change, registration, repository, worker, provider, business
write or cleanup job is implemented. C1 public contracts and previously approved C2
source remain unchanged. No commit/push. Live inference is BLOCKED_LIVE_INFERENCE.

## Verified ten-table graph

| Table                     | PK                 | CHECKs | Indexes | Main protection / mapping                                                            |
| ------------------------- | ------------------ | -----: | ------: | ------------------------------------------------------------------------------------ |
| agent_cases               | UUID               |      6 |       2 | Stable source episode; compact tombstone; bigint next_generation                     |
| agent_runs                | UUID               |     18 |       5 | Case FK; generation uniqueness; active-case partial unique; explicit fences/deadline |
| agent_evidence            | UUID               |      9 |       3 | Run FK; immutable evidence; controlled TEXT purge; 30/90-day clocks                  |
| agent_budget_days         | UTC date string    |      3 |       1 | Immutable daily limit snapshots; pool/global counters                                |
| agent_budget_reservations | UUID               |      5 |       3 | Run/day FKs; request uniqueness; run/pool/day/lease binding                          |
| agent_model_attempts      | UUID               |      8 |       4 | Run/reservation FKs; unique attempt 1..4; conserved consumed admission               |
| agent_worker_control      | Fixed varchar slot |      7 |       1 | Singleton; bigint fence; optional active run; 120-second lease and pacing            |
| agent_admission_receipts  | UUID               |      5 |       2 | Required case/run binding; scoped hashed idempotency; guarantee >=90 days            |
| agent_retention_holds     | UUID               |      5 |       3 | Required run; one owner lifecycle; ACTIVE protection; released history clock         |
| agent_audit_log           | UUID               |      7 |       3 | Required case, optional composite run; bounded strict details; event-based 90 days   |

Aggregate metadata: 10 named PKs, 12 RESTRICT FKs, 9 UNIQUE constraints,
73 CHECKs and 27 indexes (including three partial unique indexes).
Names are collision-free and <=63 UTF-8 bytes. All composite FK target column sets
match complete primary/UNIQUE keys; TypeORM may normalize column order. Positional
source/target pairs, rather than decorator order alone, are verified. No VersionColumn,
generated IDs, eager/cascading relationships, persistence hooks or implicit defaults.
Bigint has no number transformer; timestamptz precision is explicitly three everywhere.

```mermaid
erDiagram
    AgentCase ||--o{ AgentRun : owns
    AgentCase ||--o{ AgentAdmissionReceipt : scopes
    AgentCase ||--o{ AgentAuditLog : scopes
    AgentRun ||--o{ AgentEvidence : evidence
    AgentRun ||--o{ AgentBudgetReservation : reserves
    AgentBudgetDay ||--o{ AgentBudgetReservation : budgets
    AgentBudgetReservation ||--o{ AgentModelAttempt : binds
    AgentRun ||--o{ AgentModelAttempt : attempts
    AgentRun ||--o| AgentWorkerControl : active_run
    AgentRun ||--o{ AgentAdmissionReceipt : admitted
    AgentRun ||--o{ AgentRetentionHold : protects
    AgentRun o|--o{ AgentAuditLog : optional_run
```

Worker control is a current singleton, not history. Case tombstones retain the minimum
approved identity/cursor. Neither is eligible for generic history cleanup.

## AuditLog contract and privacy review

Seven INTERNAL persistence codes translate approved P0/C1 concepts; they are not new
public APIs or RabbitMQ domain events. There are no proposal/approval execution codes.

| Code                   | Strict details                                                                                                                | Run binding                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| CASE_REGISTERED        | caseKind                                                                                                                      | NULL; required case FK remains enforced      |
| RUN_ADMITTED           | decimal-string generation, trigger                                                                                            | Required                                     |
| RUN_STATE_CHANGED      | different fromStatus/toStatus from C1 status enum                                                                             | Required                                     |
| BUDGET_RESERVED        | reservationId UUID, pool, UTC day, grantedCalls 1..2                                                                          | Required                                     |
| MODEL_ATTEMPT_RECORDED | attemptNo 1..4, outcome, requested model/provider, nullable actual model/provider, closed reason, nullable bounded usage/cost | Required                                     |
| RETENTION_HOLD_CHANGED | holderType, holderId UUID, ACTIVE/RELEASED                                                                                    | Required                                     |
| ADMISSION_REPLAY       | receiptId UUID, REPLAY/CONFLICT/EXPIRED                                                                                       | NULL; avoids adding a fresh run FK on replay |

Details use strict per-event schemas and reject unknown keys, wrong primitive types,
free-text errors, sensitive fields and text smuggled into enum/UUID/date/cost fields.
There is no prompt, response, GPS, phone, address, JWT, API key, stack trace or hidden
reasoning column. No truncation occurs. Usage is complete-or-empty, totals agree and
model/provider IDs reuse C1 configuration literals. Actual provider metadata is nullable
and must match the configured target when reported. ADMITTED/TIMED_OUT/OUTCOME_UNKNOWN
cannot invent actual provider, usage or cost. Nonzero observed cost is accepted only
with PROVIDER_ERROR/COST_POLICY_VIOLATION; it never permits paid calls or live inference.
Closed audit reasons summarize ledger errors; they never copy a raw provider message.

Actor references are `actor_<64 lowercase hex>` SHA-256 pseudonyms over fixed-order
UTF-8 JSON tuples in domain `vector.agent.audit.actor.v1`, trusted SYSTEM/DISPATCHER
kind and canonical principal UUID. Raw principal identity is not returned or stored.
Pseudonymization is neither authentication nor anonymity: authorized readers, trusted
actor construction and access policies remain repository/application prerequisites.

Backend validates the ENTIRE serialized audit snapshot <=8192 UTF-8 bytes. SQL separately
bounds the UTF-8 JSONB text representation <=8192 bytes and requires an object with
exact mandatory/allowed keys for its event. These representations are not byte-identical;
typed details are small and independently bounded. No JSONB-order-based fingerprint is
stored or computed. Append-only helper compares validated objects semantically, including
JSONB key reordering. SQL shape checks do not replace backend scalar/refinement validation.

Mapper requires an explicit validated run binding when runId is present and rejects
case/run mismatch. That supplied binding must come from trusted server state; parsing
it does not prove database ownership. In PostgreSQL, optional composite FK uses default
MATCH SIMPLE: NULL run skips that FK, while the independent non-null Case FK remains.
With a non-null run both FK components must reference the same existing AgentRun row.
Details are select:false and must be explicitly selected; missing data cannot become an
empty or apparently valid audit record.

Audit clocks require created_at >= occurred_at and history_expires_at exactly event +
2160 hours. Delayed persistence never grants another 90 days; old case-only events can
already be eligible on insertion. Reads and idempotent replay preserve original identity,
occurrence and expiry. Audit repository must use stable event IDs for actual business
operations; it must not manufacture fresh events on ordinary reads/idempotent lookup.

## DB constraints versus transactional invariants

| Concern              | Present offline evidence                                              | Must verify/implement in C3/C4                                                                                               |
| -------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Case/run allocation  | UNIQUE(case,generation), stable cursor mapping                        | Lock/CAS case cursor; allocate run+receipt atomically; no MAX(history)                                                       |
| Receipt binding      | Composite FK case/run, immutable generation scalar bounds             | admitted_generation equals referenced run; scope authorization; concurrent replay/conflict                                   |
| Worker/run ownership | Independent explicit bigint fences, lease shape checks                | Atomic singleton claim; coordinate both fences/owners; server-clock deadline; no reset on retry/restart                      |
| Quota                | Local accounting CHECKs; scoped reservation FK; attempt uniqueness    | Atomic global/pool admission/consumption/release across DB connections; attempt ledger/counter consistency                   |
| Outcome unknown      | Durable ADMITTED/OUTCOME_UNKNOWN mappings; consumed budget preserved  | Reconcile without refunding consumed attempts or resending unknown operations                                                |
| Evidence/input purge | Immutable identities, purge markers, 30/90-day clocks                 | Reject purge with active workflow/hold/receipt/recovery; column permissions/fenced transitions                               |
| Hold ownership       | Strict UUID/type, unconditional owner UNIQUE, one-way pure transition | Real owner authority/existence; nonreuse after cleanup; serialize cleanup/acquire/release                                    |
| Audit integrity      | Immutable ORM columns; pure unchanged check; strict whitelist         | INSERT/SELECT business role without UPDATE/DELETE; controlled cleanup role; actual constraint execution                      |
| Privacy              | Strict typed mapper validation; SQL object/key/byte checks            | Authorized access, mandatory mapper use, direct SQL defenses/privileges; SQL does not enforce every nested scalar refinement |
| History cleanup      | Explicit anchors, indexes and RESTRICT dependencies                   | Active protection and finite, dependency-aware cleanup/recovery; DELETE privileges narrowly controlled                       |

No confirmed prior-component source gap was changed. Existing approved limitations remain
explicit: FK cannot enforce a scalar generation equality absent a matching referenced
key; local CHECK cannot establish quota ledger sums; ORM flags cannot establish SQL
immutability; deletion removes owner-key history and cannot prove UUID nonreuse.
Future stronger DB constraints or roles must be reviewed in C3; do not silently change
approved entities/public contracts or claim offline tests are PostgreSQL integration.

## Retention/dependency review

Evidence and model input content: 30 days, protected by active workflows/holds/recovery.
History: run terminal +90 days; evidence creation +90; attempts admission +90;
reservations creation +90; budget day UTC end +90; audit occurrence +90; holds release
+90. Admission guarantee is at least receipt creation +90 and never refreshed by replay.

Eligibility is not deletion permission. Proposed cleanup order, after shared protection
checks/locking: controlled content purge; expired audit rows; eligible RELEASED holds;
expired receipts outside guarantee; expired terminal attempts; closed reservations;
unreferenced budget days and terminal run histories. Relative ordering of sibling rows
can vary, but attempts precede reservations, all run children precede runs, and all
active references/guarantees must be rechecked in the deletion transaction. FKs are
RESTRICT, never cascade. Release/clear current worker active-run reference through its
fenced repository before history deletion; do not delete the singleton control row.
Keep case tombstones/cursors. ACTIVE hold review deadline never authorizes release.
Released hold expiry is finite, so its FK does not require permanent run retention.
Late meaningful events can delay deletion until their own retention expires; merely
reading/replaying must not create a new run-scoped retention clock.

## Schema safety and C3 prerequisites

Static AppModule AST check reads source without importing/starting AppModule. Current
forRoot/forFeature registration is business-only, with explicit entity/migration lists,
no autoLoadEntities and no Agent module imports. synchronize uses synchronizeSchema
(default true unless TYPEORM_SYNCHRONIZE=false); migrationsRun remains true for EXISTING
migrations. No Agent entity/migration may enter that path during C2/C3. Static isolation
does not satisfy the C6 disabled-startup integration gate. Preserve synchronized restart
and later feature-flag safety rules before runtime registration.

Before any C3 migration or DB integration execution:

- Obtain explicit user approval for C3 design/scope.
- Verify a uniquely identified disposable PostgreSQL instance/database, isolated from
  business data, with clear lifecycle/ownership; never infer safety from a URL/name.
- Record PostgreSQL version, UTF8 server encoding, timezone and bigint parser behavior.
- Use a dedicated explicit migration harness with synchronize=false/migrationsRun=false;
  do not import AppModule or load business credentials.
- Create referenced PK/UNIQUE keys before composite FKs (or add FKs after all tables).
  Suggested parent ordering: cases, runs/budget_days, evidence/reservations/current
  worker/receipts/holds/audit, then model attempts after reservations. No FK cycles.
- Test actual CHECK NULL semantics, optional-run MATCH SIMPLE, cross-case rejection,
  full referenced key coverage, indexes, bigint/UTC round trips and rollback ordering.
- Decide DB role/column permissions for append-only audit/evidence identity, controlled
  purge and cleanup, before persistence is used.
- Design multi-connection race tests for quotas, claims/fencing, admission idempotency,
  unknown outcome and acquire/release versus cleanup; execute with C3/C4 repositories.

## Review checklist

- [x] Ten-table metadata graph and pure mapper suites complete offline.
- [x] Audit strict privacy/actor/event schemas, event-based expiry and semantic comparison.
- [x] Composite referenced keys, required/null relationships and named identifier limits.
- [x] Prior components, public C1 contracts and business/AppModule source preserved.
- [x] Full non-integration tests, compile/lint/format/whitespace verification pass.
- [x] Retention/dependency, SQL-versus-repository limits and schema startup risks recorded.
- [ ] User reviews AuditLog internal taxonomy/payloads and this final assessment.
- [ ] C3 contract/migration plan approved; disposable PostgreSQL verified before execution.
- [ ] PostgreSQL constraints, append-only permissions and transactional races proven.
- [ ] C6 disabled startup proven before Agent runtime registration.

Stop here. No C3 migration or database action is authorized by this assessment.
