# C3 Architecture & Migration Plan — Agent persistence

Date: 2026-10-10. Stage: **STEP 1 PLAN ONLY — refined plan pending approval**.
Audited HEAD: `54876b671f0346b091545ede662bd19e20de74be`.
Branch: `feature/dispatcher-service/agent-c1-contracts`.

## Decision record and authorization boundaries

The user accepted G1 generation binding, G2 important audit structural/scalar SQL
validation and G3 internal sanitized RETENTION_ACTION in principle. The user also
accepted installExtensions=false together with synchronize=false, migrationsRun=false
and dropSchema=false for the explicit harness. These are design decisions, not
authorization to modify entities, write migrations, initialize PostgreSQL or begin C3.
The original C2 baseline remains unchanged until its first refinement component is
separately approved. This updated plan is the review artifact for that next decision.

| Gate             | Requires separate approval                                 | Permitted work after that approval                                                                | Still prohibited                                                                                    |
| ---------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| PLAN             | Current authorization                                      | Documentation refinement, read-only Git/source inspection and checkpoint preparation              | Entity/repository/migration code, database/container startup and migration execution                |
| OFFLINE-METADATA | Each C3.0 component                                        | Approved entity/mapper refinement and offline unit/metadata tests, starting with G1 only          | Migration implementation, DataSource.initialize, Docker, PostgreSQL and following components        |
| OFFLINE-DDL      | Reviewed metadata and explicit C3.2/3 scope                | Migration source, pure harness/factory guards, mock QueryRunner DDL tests and catalog test source | Running migration up/down, any DB connection or container startup                                   |
| DISPOSABLE-SETUP | Explicit setup approval after reviewing harness guards     | Start only the owned standalone test container, bootstrap/probe it and verify ownership           | Business target connections, migration execution, full Compose stack                                |
| PG-EXECUTION     | Verified disposable report and explicit execution approval | Approved migration up/down/constraint/permission tests on the exact verified target               | Unknown targets, production credentials, runtime AppModule registration and unapproved repositories |
| REPOSITORY       | Each storage component reviewed independently              | Its manager-bound source/unit tests; DB tests only if PG-EXECUTION covers that component          | C4 worker/orchestration, RabbitMQ, OpenRouter and business execution                                |

A negative target guard is tested offline before DISPOSABLE-SETUP. Finding Docker CLI
or approving migration source does not grant either setup or execution permission.
The disposable report identifies ownership and nonsecret server characteristics;
no credential-bearing URL is included. A later execution gate never retrospectively
turns offline tests into a PostgreSQL verification claim.

## Scope and source evidence

C2 is accepted by the user. C3 will make the approved ten-table mappings executable
and add small persistence components with separate review gates. This document does
not authorize migration execution, database connections or runtime registration.
No business writer, routing algorithm, publisher, consumer, approval endpoint,
worker scheduler or OpenRouter adapter belongs to this change. Live inference remains
**BLOCKED_LIVE_INFERENCE**; the privacy filters and human-approval boundary remain fixed.

| Evidence                                                                                                      | Verified finding                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.agents/AGENTS.md`, root `CODEX.md`, `.agents/CODEX.md`                                                      | Contract-first delivery, service/Git conventions, document synchronization and database safety apply.                                                                                                                                                                                |
| `.agents/skills/git-workflow/SKILL.md`                                                                        | Existing feature branch has the right scope. A proposed checkpoint is not permission to commit or push.                                                                                                                                                                              |
| `.agents/PROJECT_PROGRESS_AND_FLOWS.md`, `.agents/HANDOVER_DISPATCH_FLEXIBLE_2026-09-05.md`, Dispatcher skill | Existing offer/driver acceptance remains authoritative. C3 changes only Agent persistence.                                                                                                                                                                                           |
| `../agent-planning/p0-contract-review.md`, sections 2.2–2.3 and open questions                                | Stable episode, reanalysis generations, durable deadline/fencing, conservative model consumption and mandatory server-scoped validation. User decisions Q2/Q3/Q11 supersede earlier unresolved alternatives.                                                                         |
| `src/agent/contracts/*`, `src/agent/agent-config.ts`                                                          | Strict C1 validation; 8 tools, 8192 bytes/tool, 49152-byte input, 3 infrastructure attempts, 4 model attempts, 90-second deadline, 120-second lease; 30/20/10 UTC budget.                                                                                                            |
| Eight `src/agent/entities/*.entity.ts` files                                                                  | Ten entities: budget file declares three. Named metadata totals are 10 PKs, 12 RESTRICT FKs, 9 UNIQUE constraints, 73 CHECKs, 27 indexes, including 3 partial unique indexes.                                                                                                        |
| `src/agent/persistence/*`, all metadata specs, `agent-c2-readiness.spec.ts`                                   | Pure mappers and offline graph validation; no database enforcement or atomic transactions are proven.                                                                                                                                                                                |
| `.agents/C2_AGENT_PERSISTENCE_FINAL_REVIEW_2026-10-10.md`                                                     | Accepted retention anchors, referenced keys, remaining SQL/privacy/transaction gaps and cleanup dependencies.                                                                                                                                                                        |
| `src/app.module.ts`                                                                                           | Top-level `dotenv.config()` and business credentials; explicit eight business entities, two existing migrations, no Agent registration and no autoLoadEntities. synchronize defaults true unless explicitly false; migrationsRun is true. Never import this module into the harness. |
| `src/migrations/1760000000000-StopStatusEventOutbox.ts`, `1760000000001-ArrivalExceptionRequest.ts`           | Existing business migrations have unconditional destructive down paths. Agent migrations must have their own explicit allowlist/history and guarded rollback; these files stay unchanged.                                                                                            |
| `src/dispatch/stop-status-event-outbox.integration.spec.ts`                                                   | Existing opt-in integration uses OUTBOX_TEST_DATABASE_URL, synchronize=true and migrationsRun=true. Do not reuse it for Agent schema tests.                                                                                                                                          |
| Installed TypeORM `driver/postgres/PostgresDriver.js:317–360`                                                 | afterConnect defaults installExtensions on and can issue CREATE EXTENSION for UUID columns. synchronize=false alone does not eliminate initialization DDL.                                                                                                                           |
| Installed TypeORM `PostgresQueryRunner.js:2832`, PostgresDriver bigint/date handling                          | Named composite FKs emit positional pairs; default FK match behavior is used. Date strings are supported; enabling parseInt8 changes bigint parsing and must be avoided.                                                                                                             |
| package.json, package-lock.json, installed package manifests                                                  | TypeORM 1.1.0, pg 8.23.0 and exact Zod 4.6.5. Dependency files have no diff against HEAD. No install is proposed.                                                                                                                                                                    |

Paths starting with `src/` are relative to `dispatcher-service/`. The disposable
server version, actual schema, privileges, transaction behavior and production
PostgreSQL version are **UNVERIFIED**. Docker CLI is present; engine readiness and an
owned disposable database have not been verified. No Docker stack or PostgreSQL
connection was started during this review.

## Architecture and migration execution

Reuse the approved entities and pure mappers. The C3 DataSource is an explicitly
constructed tooling/test object, not another application module or business database.
It uses only the ten Agent entities, an explicit Agent migration list and a dedicated
`agent_migrations` bookkeeping table. No entity/migration globs, dotenv, environment URL
fallback, subscribers, automatic synchronization or automatic migration execution.

Proposed configuration is `synchronize=false`, `migrationsRun=false`,
`installExtensions=false`, `dropSchema=false`, no generated UUID/default extension,
no replication and no query/payload/parameter logging. UUIDs come from trusted callers.
Do not set parseInt8=true or global numeric parsers. Credentials are injected by the
verified harness capability, held in memory and excluded from diagnostics.

Use explicit `public.agent_*` table qualification to preserve the existing metadata
namespace. A dedicated Agent schema would require a separate reviewed mapping change;
it is not silently introduced here. Test-only identity bookkeeping lives outside the
Agent table set. TypeORM migration bookkeeping is infrastructure, not an eleventh Agent
domain entity. Runtime registration/connection wiring is deferred to the C6 safety
review; the tooling factory does not become an application import by accident.

Two ordered, explicitly named migrations are proposed, with monotonically increasing
13-digit timestamps selected only when implementation is approved:

1. `AgentFoundationSchema`: all ten tables, local constraints, referenced unique keys,
   FKs and indexes. Explicit handwritten DDL reviewed against offline metadata; no
   schema generation from a live/business database and no CREATE TABLE IF NOT EXISTS
   masking an incompatible pre-existing table.
2. `AgentFoundationIntegrity`: reviewed audit payload defense and controlled immutable
   field/purge guards. Permissions are provisioned through a separately reviewed role
   script, not assumed to be available to the application's connection.

Run both within one explicit PostgreSQL transaction (`runMigrations` transaction all),
with a migration advisory lock allocated in a dedicated Agent namespace. It is distinct
from the future shared dispatch write mutex. Set bounded lock/statement timeouts and
UTC locally. New empty tables use ordinary transactional indexes; CONCURRENTLY is not
needed. Check names, normalized definitions, FK positional pairs, predicates and types
against a reviewed metadata manifest and pg_catalog after up. Do not require string
identity between PostgreSQL-rendered expressions and TypeORM expressions.

Role provisioning is cluster administration, outside table migration ownership. The
disposable harness can provision test roles after its safety verification. Deployment
role provisioning remains a separate authorized operation. No role creation on an
unknown/business target is part of C3 tests.

```mermaid
flowchart LR
    C[Approved C1 contracts and C2 mappings] --> G[Review generation and audit gaps]
    G --> T[Pure target guard]
    T --> M[Offline DDL review]
    M --> V[Separate approval and verify disposable PostgreSQL]
    V --> D[Separate execution approval and actual DB tests]
    D --> A[Admission and audit transactions]
    A --> L[Lease and budget storage primitives]
    L --> E[Evidence and controlled retention]
    E --> R[C3 review gate]
    R -. separate approval .-> W[C4 orchestration]
```

### Ten-table migration dependency order

| Order | Table                     | Keys / dependencies                                                         | CHECKs / indexes in accepted C2 |
| ----: | ------------------------- | --------------------------------------------------------------------------- | ------------------------------- |
|     1 | agent_cases               | UUID PK; episode UNIQUE; partial unique exhausted manifest                  | 6 / 2                           |
|     2 | agent_budget_days         | UTC date PK; immutable daily snapshots                                      | 3 / 1                           |
|     3 | agent_runs                | Case FK; UNIQUE(case,generation); UNIQUE(case,id); proposed triple key      | 18 / 5                          |
|     4 | agent_evidence            | Run FK; UNIQUE(run,toolCallId)                                              | 9 / 3                           |
|     5 | agent_budget_reservations | Run and day FKs; request UNIQUE; five-column binding UNIQUE                 | 5 / 3                           |
|     6 | agent_model_attempts      | Run FK; five-column reservation FK; UNIQUE(run,attemptNo)                   | 8 / 4                           |
|     7 | agent_worker_control      | Optional active Run FK; fixed singleton PK; partial active-run unique       | 7 / 1                           |
|     8 | agent_admission_receipts  | Required Case FK and proposed case/run/generation FK; scoped request UNIQUE | 5 / 2                           |
|     9 | agent_retention_holds     | Required Run FK; UNIQUE(run,holderType,holderId)                            | 5 / 3                           |
|    10 | agent_audit_log           | Required Case FK; optional composite case/run FK                            | 7 / 3                           |

Within this order create all columns/NOT NULL/PK/local CHECKs and nonpartial UNIQUE
keys first, then the twelve FKs in dependency order, then indexes, then integrity
objects/privileges. All FKs remain ON DELETE RESTRICT, immediate and nondeferrable.
Partial indexes are not referenced UNIQUE keys. Column pair ordering must be explicit.
Do not seed workflow data during migration. Singleton insertion is an idempotent
repository bootstrap operation, not evidence that a worker has been started.

### Rollback

Application rollback disables admission/retention and drains transactions; the additive
Agent schema stays in place. Populated-schema down is refused. No automatic DROP
CASCADE, TRUNCATE, business table removal, cursor reset or privileged owner bypass.
Destructive production recovery needs a separately reviewed backup/export and approval;
this plan does not authorize it.

For a verified disposable target, down first checks _all_ ten tables for any rows and
external dependencies, under the same migration lock. A nonempty singleton or tombstone
also blocks down. Drop integrity objects first and tables in reverse order, explicitly
removing FKs as needed. Do not automatically drop cluster roles, extensions, public
schema or test ownership marker. Up/down/up tests use a newly created empty target;
fixture database/container disposal is a separate, ownership-checked operation. Guarded
down failure must leave tables, data and migration history unchanged.

## SQL Constraint / DDL Feasibility Matrix

Status here means proposed PostgreSQL feasibility, not executed verification.

| Contract                | Database DDL                                                                                 | Transaction / C4 responsibility                                                                 | Gate / gap                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Stable exhausted case   | PK, episode UNIQUE, kind/source/episode CHECK and partial source unique                      | Authorized source lookup; never replace case after cleanup                                      | Preserve sourceManifestId without FK to business tables.                                                                           |
| Generation identity     | UNIQUE(case_id,generation), bounded bigint cursor                                            | Lock case, allocate cursor, insert run/receipt atomically; never MAX(history)                   | Terminal cursor 9007199254740992 is exhaustion, not allocatable generation.                                                        |
| Receipt generation      | **Add UNIQUE(case_id,id,generation); triple FK from receipt**                                | Trusted replay/conflict classification and scoped hashes                                        | Approved C2 currently only checks case/run ownership. Targeted entity/tests amendment requires explicit approval before DDL.       |
| Required FK nullability | All receipt/binding columns NOT NULL; FK MATCH SIMPLE is harmless there                      | Mandatory trusted run binding                                                                   | NOT NULL is required; CHECK alone can accept UNKNOWN.                                                                              |
| Optional audit run      | Case NOT NULL with direct FK; nullable run and composite MATCH SIMPLE; event/run-scope CHECK | Backend chooses correct event scope                                                             | Case-only event skips run FK only. Non-null wrong-case run must fail. MATCH FULL would incorrectly reject intended case-only rows. |
| Active-run uniqueness   | Partial unique case index over QUEUED/RUNNING/RETRY_WAIT                                     | Terminalize old run before admitting reanalysis; explicit generation creation                   | No simultaneous retry and reanalysis run. Terminal history does not block a new generation.                                        |
| Run state row shape     | Accepted 18 CHECKs, NOT NULL fields, millisecond clocks                                      | Legal transitions; immutable first execution/deadline; counters/fences monotonic across updates | Row CHECKs do not compare OLD and NEW or establish a live owner.                                                                   |
| Lease / slot            | Fixed slot CHECK/PK, ownership all-null/all-complete, positive int8 and local clocks         | Lock slot+run; compare both fences/owner/activeRun/expiry/deadline on every write               | Historical lease must not FK to a changing run lease column.                                                                       |
| Budget day              | Limits/counter CHECKs; date PK; UTC expiry arithmetic                                        | First writer freezes snapshot; atomic day lock/update                                           | Local counters bounded; equality to reservation/attempt sums is not a CHECK.                                                       |
| Reservation binding     | Five-column UNIQUE(id,run,pool,day,lease) + attempt five-column FK, all NOT NULL             | Pool derives from run trigger; current lease verified; day rollover/release serialized          | Existing FK is feasible; cannot prove trigger/pool mapping, quota sums or current fencing.                                         |
| Model attempt           | UNIQUE(run,attemptNo), 1..4, state/metadata/provider/usage CHECKs                            | One durable consumed admission before any HTTP; no refunds after ambiguous dispatch             | 429/timeout/unknown count. Attempt identity does not prove provider received a request.                                            |
| Evidence identity       | PK/run FK/tool uniqueness; projection identity/byte/purge CHECKs                             | Strict ToolResult parsing, allowlist/case authorization and fenced insert                       | ORM update:false is not SQL immutability. Role/guard tests required.                                                               |
| Audit JSONB             | Current object/exact key/byte checks; proposed typed SQL predicate described below           | Strict event mapper, actor from trusted state, stable event IDs                                 | Current keys alone allow e.g. free text under a known key; needs defense before direct database use.                               |
| Retention clocks        | Exact 30/90 absolute-day anchors; released hold lifecycle CHECK                              | Shared run lock/protection recheck; finite dependency cleanup                                   | review_deadline never releases ACTIVE. Time passing does not automatically delete data.                                            |
| Bigint / numeric        | int8 and numeric(20,12), bounds                                                              | Decimal string parsing, no Number conversion; big integer arithmetic                            | Verify actual PG/driver round trips including fences >2^53.                                                                        |
| UTF-8 bytes             | UTF8 database; TEXT octet_length; separate JSONB::text byte check                            | Validate serialized envelope before persistence/model use; reject, never truncate               | JSONB order/spacing differs; it is not canonical fingerprint input.                                                                |
| Timestamp/date          | timestamptz(3), date, UTC-qualified day expressions, fixed seconds/hours intervals           | Normalize server write clock to ms; evaluate after acquiring locks                              | SQL timestamp rounding and session timezone/DST must be integration tested.                                                        |

### Accepted design decisions and exact C2 refinement scope

**G1 — Receipt generation binding.** Recommend adding
`uq_agent_runs_case_id_generation` on `(case_id,id,generation)` and strengthening the
existing `fk_agent_admission_receipts_case_run` to
`(case_id,run_id,admitted_generation) -> agent_runs(case_id,id,generation)`.
Keep UNIQUE(case,id), because AuditLog still references it. This adds one UNIQUE
constraint, preserves twelve FKs and does not change C1 public contracts. A cross-table
CHECK is unsuitable; a constraint trigger would add unnecessary race/locking complexity.
G1 is accepted in principle. Change only the following five files after the user
approves the first OFFLINE-METADATA component; they have not been modified here:

- `src/agent/entities/agent-run.entity.ts`: add the named triple UNIQUE, keeping both existing unique keys and the active-run predicate.
- `src/agent/entities/agent-admission-receipt.entity.ts`: add admittedGeneration/generation as the third positional pair on the existing named FK. All three source columns remain NOT NULL.
- `src/agent/entities/agent-run-metadata.spec.ts`: assert the exact complete triple referenced key and preserve existing run-state/fencing checks.
- `src/agent/entities/agent-admission-receipt-metadata.spec.ts`: verify source/target positional pairs, nonnull columns, RESTRICT and matching referenced UNIQUE.
- `src/agent/entities/agent-c2-readiness.spec.ts`: expect ten UNIQUE constraints instead of nine and test the complete graph without driver.connect or initialize.

No receipt/run pure mapper or C1 public schema change is required for G1. Validate
generation mismatch both with mapper fixtures where already supported and, later,
an actual PostgreSQL FK test; offline metadata cannot prove SQL rejection. The migration
must use the same constraint names and ordered column pairs as the approved metadata.

**G2 — Audit SQL privacy defense.** Retain strict Zod validation, then mirror the seven
event payload types in named row-local SQL predicates: exact keys, JSON primitive types,
UUID/decimal/date lexical bounds, enum/model/provider allowlists, nullable pairs,
usage arithmetic and outcome/reason/cost conditions. Use CASE guards before casts;
wrap complete mandatory predicates in IS TRUE. Unknown keys and JSON null in a required
value fail. A SQL predicate must reject sensitive/free text placed under `caseKind`,
`holderId`, `reason` or other known keys, not just reject a new `phone` key.
Calendar-date validation and decimal precision must have explicit boundary tests.
Do not pretend the SQL predicate is a general implementation of every Zod refinement.
Config/projection nested validation remains mandatory in the repository; direct writes
are restricted to controlled roles. G2 is accepted in principle; its precise offline
implementation remains a separate review component and does not extend C1 public schemas.

Use eight named per-event scalar checks, with an explicit inactive-event bypass and a
required active-event predicate ending in IS TRUE. The existing exact-key, version,
actor, byte, run-scope and clock checks remain. Proposed names and required defenses:

| Named CHECK                          | Required scalar / cross-field defense                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ck_agent_audit_log_case_details      | caseKind JSON string in the existing two-value allowlist                                                                                                                                                                              |
| ck_agent_audit_log_admission_details | Canonical decimal generation string 0..9007199254740991; trigger PROACTIVE/REACTIVE/SMOKE                                                                                                                                             |
| ck_agent_audit_log_state_details     | Both status strings in the C1 status allowlist; fromStatus differs from toStatus                                                                                                                                                      |
| ck_agent_audit_log_budget_details    | Valid UUID reservationId; pool allowlist; real calendar YYYY-MM-DD; JSON integer grantedCalls 1..2                                                                                                                                    |
| ck_agent_audit_log_model_details     | Attempt integer 1..4; closed outcome/reason; exact requested model/provider pair; actual pair all-null or equal; usage all-null or bounded integers with total=sum; bounded canonical decimal cost and nonzero policy-error condition |
| ck_agent_audit_log_hold_details      | holderType strict existing allowlist; holderId UUID string; state ACTIVE/RELEASED                                                                                                                                                     |
| ck_agent_audit_log_replay_details    | receiptId UUID string; outcome REPLAY/CONFLICT/EXPIRED                                                                                                                                                                                |
| ck_agent_audit_log_retention_details | Strict G3 shape, UUID operationId, allowlisted action/target, JSON integer counts 0..1000 and action/target/count consistency                                                                                                         |

Missing JSON fields and JSON null differ: required fields reject both; declared nullable
model metadata accepts JSON null only in valid all-null branches. Validate primitive
type before extraction/casting so a numeric string cannot pass an integer check and a
number cannot pass a generation-string check. PostgreSQL JSONB numeric representation
does not preserve lexical spelling: enforce integer mathematical value, range and type,
not an impossible distinction between JSON 1 and 1.0 after JSONB normalization. Integer
counts must reject fractions. Bound decimal string length/precision before guarded
numeric conversion. UUID lexical rules follow the actual C1 UuidSchema, not a broader
cast that accepts alternate spellings. Validate calendar components in guarded expressions,
including leap years, instead of relying on permissive text normalization.

The model check mirrors existing audit mapper semantics for ADMITTED/COMPLETED reasons,
TIMED_OUT/OUTCOME_UNKNOWN absence of actual/usage/cost, PROVIDER_ERROR reasons and
COST_POLICY_VIOLATION. It must not strengthen unrelated approved provider contracts by
inventing required successful usage. Backend authorization, trusted actor/reference
construction and validation remain necessary even if every local scalar check passes.

**G3 — Cleanup audit taxonomy.** Current seven event codes have no purge/cleanup event.
Recommend one internal, case-only `RETENTION_ACTION` with strict details
`{operationId: UUID, action: CONTENT_PURGE|HISTORY_DELETE, target: EVIDENCE|MODEL_INPUT|RUN_HISTORY,
evidenceCount: bounded integer, attemptCount: bounded integer, deletedRowCount: bounded integer}`.
Counts are 0..1000 per bounded batch; nonapplicable counts must be zero. No raw payload,
free-text reason, provider error, principal, target run FK or removed content is copied.
Use stable audit UUID equal to the cleanup operation ID. Insert it in the same transaction
as purge/deletion so rollback leaves neither action nor success audit. Group operations
by case; all involved cases already exist as tombstones. Retain this event for 90 days
from the actual action, not the source event. Expiring old RETENTION_ACTION rows is
bookkeeping covered by a batch operational summary with counts only; do not recursively
emit another RETENTION_ACTION for deleting those audit records. Failed transactions can
emit a closed error code in sanitized operational telemetry, never a false success audit.
G3 is accepted in principle; its exact component implementation is still gated. No
eleventh domain table or proposal/approval entity is proposed. CONTENT_PURGE permits
EVIDENCE or MODEL_INPUT, with deletedRowCount=0 and the unrelated content count=0.
HISTORY_DELETE permits RUN_HISTORY, evidenceCount=attemptCount=0, and a bounded positive
deletedRowCount for the actual dependency rows/run removed. CONTENT_PURGE has a positive
applicable content count. No-op cleanup does not create a success event or a new clock.
operationId equals the event UUID, checked in both mapper and SQL. It is a durable
action identity, not a foreign key to the run being deleted. The Case FK remains;
case tombstones are not cleanup targets.

G2/G3 together may modify only `src/agent/entities/agent-audit-log.entity.ts`,
`src/agent/persistence/agent-audit-log.mapper.ts`, their two paired specs and
`src/agent/entities/agent-c2-readiness.spec.ts`, plus required documentation. Existing
seven event shapes remain unchanged. Add RETENTION_ACTION to exact-key and case-only
run-scope branches; mapper uses a strict discriminated branch, never arbitrary JSONB.
Separate G2 and G3 review stops are supported: first seven scalar checks (80 total),
then the eighth retention check (81 total). Combined with G1 the target is ten tables,
ten PKs, twelve FKs, ten UNIQUEs, **81 CHECKs**, twenty-seven indexes. These are planned
totals; accepted C2 still has nine UNIQUEs and seventy-three CHECKs today.

Keep schemaVersion=1 for unchanged existing event shapes and this additive internal
code; old readers reject an unfamiliar code, so coordinate reader upgrades before
writing RETENTION_ACTION. No public API/domain event change or tolerant parsing fallback.
Any incompatible payload change requires a separate versioned contract review.

The offline metadata inventory must confirm these planned totals before DDL source is
approved. SQL execution stays UNVERIFIED until the separate PG-EXECUTION gate passes.

### CHECK NULL and temporal semantics

PostgreSQL rejects a CHECK when it is false, not when it is NULL. Required scalar
columns therefore use NOT NULL. Optional lifecycle branches must state IS NULL/IS NOT
NULL explicitly; required JSON expressions end in IS TRUE. Negative tests must omit
each required key, use JSON null, partially populate ownership/usage, and use SQL NULL
independently. SQL errors for malformed TEXT::jsonb are rejection, but do not prove
strict backend validation or yield permission to store an unvalidated payload.

Use clock_timestamp sampled **after locks are acquired**, normalized to millisecond
precision for decisions and persisted clocks. Transaction-start now() alone can be stale
after waiting for a lock. Deadlines are checked immediately before each mutation; never
change run_deadline_at on retry/heartbeat. SQL parameter binding handles dates and
bigint strings; do not interpolate client identifiers or cast through JavaScript Number.
Session UTC is required, and UTC-day CHECKs explicitly use AT TIME ZONE 'UTC' so a
different test session timezone cannot reinterpret a budget day.

## Disposable PostgreSQL Safety Plan

Recommend a Node/PowerShell-compatible harness using the existing Docker CLI and pg,
with one standalone PostgreSQL container. No new testcontainer dependency or full
Compose stack is necessary. A dedicated Compose file is an alternative requiring its
own review; neither option has been created or run.

Before any database connection or migration:

1. Approve this plan, G1–G3 and the fixture policy. Pin a PostgreSQL image version/digest
   compatible with the deployment target after the target major version is established.
   Current production version and engine availability remain UNVERIFIED.
2. Generate a unique test session nonce, container label, database/user identity and
   ephemeral credentials in memory. Publish a random port only on 127.0.0.1. No host
   data directory, existing volume, external network or production secret file.
3. Obtain the target only from the harness-created container ID and inspected port
   mapping/labels. Require an exact session ownership match and disposable marker.
   A caller-supplied URL, environment flag, database name suffix or localhost check
   alone is never sufficient. Wrong host/port/container/nonce is rejected before connect.
4. Bootstrap only this proven container with a test-only identity record in a harness
   schema. Keep administrative connection capability private. Confirm current_database,
   current_user, ownership, nonce, UTF8, server version, timezone and expected empty
   Agent namespace before creating the migration DataSource. These read-only probes are
   themselves forbidden until the external ownership gate has passed.
5. Return an unforgeable in-process verified-target capability. The factory accepts this
   capability, not DB_HOST/DATABASE_URL or business configuration. Reject unknown keys,
   AppModule/subscriber imports, synchronize/migrationsRun/dropSchema/extension installs.
6. Initialize with installExtensions=false; verify no initialization DDL through spies
   and real privilege tests. Run only the explicitly approved Agent migrations by a
   deliberate harness method, after identity revalidation on that connection.
7. Restrict fixtures to synthetic UUIDs and sanitized values. Redact SQL parameters and
   credentials from errors. Teardown re-inspects exact owned container/volume paths;
   it never removes an unrelated container, database, directory or shared volume.

Identity/marker/permission failure stops tests and does not try a less restricted URL.
No automatic fallback to an existing local PostgreSQL or production database. Disposable
connection details are not committed or shown in chat. A harness marker and migration
history are test/infrastructure objects, not changes to the ten-table Agent contract.
Database connections, Docker startup and fixture deletion need the implementation
approval and successful ownership check; this PLAN performs none of them.

## Repository Transaction Boundary Design

Repositories accept an explicit transaction EntityManager and trusted server commands;
they reuse C1 schemas and C2 mappers. No generic save(entity)/arbitrary SQL escape hatch,
automatic infrastructure initialization, HTTP, broker or model calls in transactions.
Methods return closed internal outcomes and durable identities. Public endpoints and
worker scheduling are out of scope. All repository components have separate review gates.

### Lock order and common rules

Proposed single lock order for operations touching multiple Agent resources:
`worker slot -> case IDs ascending -> run IDs ascending -> budget UTC days ascending
-> reservation IDs ascending -> attempt IDs ascending -> receipt/hold/evidence IDs ascending`.
An operation may skip earlier resources; it must not acquire them later while holding
a later lock. Cleanup never repairs the worker slot after locking a run; that repair is
a separate fenced transaction. Repositories may use SKIP LOCKED only for discovery,
then re-read under this order. Discovery does not grant write authority.

Admission and cleanup lock the same Case then Run boundary. Evidence/hold acquisition,
release and content purge serialize on Run. Budget operations lock slot and Run before
the day/reservation; they do not attempt the reverse order. A future shared dispatch
commit has its own approved business lock order; Agent approval is not wired here.
Before introducing a transaction spanning business and Agent state in P4, reconcile
both lock orders explicitly rather than nesting transactions or taking a proposal lock
first.

READ COMMITTED with explicit locks and conditional updates is proposed. Local lock
timeout 2 seconds and statement timeout 5 seconds keep commits short. On deadlock or
serialization abort, return a retryable closed error; only the trusted orchestration
layer may retry within the original deadline and infrastructure cap. Unknown COMMIT
outcome must be reconciled by stable command/receipt/attempt/audit identity. Never
blindly repeat a consumed model attempt or invent a fresh run after uncertain commit.

| Component                   | Atomic boundary                                                                                                                                                                                               | Failure / recovery                                                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Case + admission repository | Lock/create stable case; inspect scoped receipt; freeze validated config; increment cursor; insert QUEUED run, receipt and stable admission audit together                                                    | UNIQUE request conflict reloads receipt. Same fingerprint replays old run even terminal; different fingerprint conflicts. Rollback leaves cursor/run/receipt unchanged.                             |
| Run / lease repository      | Lock slot then case/run; conditional first claim or retry claim; increment both fences, set owner; preserve first start/deadline/counters; heartbeat checks current identities and fresh DB clock             | Lost lease/deadline prevents late evidence/result/attempt writes. Recovery may terminalize old run, not create a new proactive episode. P2 later rechecks the same case.                            |
| Budget / attempt repository | Lock slot/run/day/reservation; reserve exact pool calls; before dispatch atomically decrement reserved, increment consumed/run count and insert unique ADMITTED ledger row plus audit; advance durable pacing | Reservation duplicate requires matching full identity. No HTTP until committed admission. Commit-unknown reloads ledger; never resends uncertain attempt. Counts conserved after timeout/429/crash. |
| Evidence repository         | Lock run, verify both fences/live owner/deadline; strict full ToolResult validation and contextual binding; insert immutable evidence and tool counter atomically                                             | Tool-call replay with matching fingerprint returns identity without increment; mismatch conflicts. Backend context never comes from model input.                                                    |
| Audit repository            | Strict event mapper, trusted actor construction, stable event ID, optional trusted run binding; insert through caller's transaction                                                                           | Duplicate stable ID only replays equivalent semantic event; mismatch conflicts. Reads do not extend timestamps or create events.                                                                    |
| Hold / retention repository | Lock case/run; validate authorized server-issued holder; acquire once or release once; controlled purge/deletion rechecks every protection                                                                    | Review deadlines never release. Concurrent acquire vs cleanup serializes; acquisition after purge fails rather than claiming intact content. Released rows have finite cleanup.                     |

Quota reservations are sized two for initial model reasoning and one for extra calls.
Run trigger determines PROACTIVE versus REACTIVE (SMOKE uses REACTIVE). No pool borrowing.
Day limits are initialized once with INSERT ON CONFLICT plus locked read; runtime config
changes do not mutate snapshots. Releasing outstanding calls cannot decrease consumed
counts. Reconcile reservation/ledger aggregates before deleting their historical rows;
history deletion does not refund budget. UTC day rollover expires/releases old unused
reservation under the same locks and obtains a new-day reservation before a new attempt.
A new lease cannot reuse an old-lease reservation without explicit release/re-reserve.

```mermaid
sequenceDiagram
    participant Caller as Trusted caller
    participant Repo as Admission repository
    participant DB as PostgreSQL
    Caller->>Repo: Validated case, hashes and stable command identity
    Repo->>DB: Begin, lock case, read scoped receipt
    alt Existing receipt
        DB-->>Repo: Original identity, fingerprint and guarantee
        Repo-->>Caller: REPLAY, CONFLICT or EXPIRED
    else New permitted admission
        Repo->>DB: Allocate cursor, insert run, receipt and audit
        Repo->>DB: Commit
        DB-->>Repo: Durable admission identity
        Repo-->>Caller: New run identity
    end
    Note over Repo,DB: No model, broker or business write in transaction
```

An ADMITTED row is a conservative consumed admission; crash before socket dispatch can
overcount. That is accepted to prevent quota overspend. C3 tests this storage primitive
with synthetic commands; C4 coordinates it with actual execution/recovery. Separate
connections are essential for quota/admission/lease races; promises on one connection
are not a concurrency proof.

### Admission receipt guarantee after expiry

Guaranteed replay lasts at least the immutable guarantee_until, anchored to creation
plus 90 absolute days. Terminal state does not shorten it. While a receipt remains,
the current mapper returns REPLAY/CONFLICT/EXPIRED and EXPIRED does not authorize a new
insert under the same key. Recommended repository policy preserves this behavior:
expired retained keys return EXPIRED; callers use a new key for explicit reanalysis.

After authorized cleanup has deleted an expired receipt and its replay protections,
the same key may be treated as a new admission, subject to stable case, active-run,
cooldown, current authorization and monotonic cursor rules. No permanent key tombstone
or indefinite idempotency guarantee is promised. The caller-facing guarantee must say
so before any admission API is exposed. Cleanup and admission lock the same case, then
re-read the receipt/guarantee; they cannot race deletion with promised replay. Preserved
receipts protect linked run identity until deletion is permitted.

## Permissions, immutability and retention

Logical roles below are proposed privilege profiles, not created roles or verified
production credentials. The application must never run with schema-owner privileges.

| Role               | Allowed                                                                                           | Denied / restrictions                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| agent_schema_owner | Explicit migrations and integrity objects in Agent namespace                                      | NOLOGIN; not inherited by runtime/cleanup. No business DDL in the harness.                                                                  |
| agent_runtime      | Validated transactional SELECT/INSERT; column-scoped state/accounting UPDATE; audit SELECT/INSERT | No DDL, audit UPDATE/DELETE, evidence identity/content UPDATE, immutable snapshots or receipt identity UPDATE, arbitrary history DELETE.    |
| agent_reader       | Restricted views containing identity/status/safe metadata                                         | No default projection/config/details reads; privileged evidence reader must be separately authorized. select:false is not an access policy. |
| agent_retention    | EXECUTE narrowly scoped purge/cleanup procedures                                                  | No unrestricted UPDATE/DELETE or owner membership. Cannot remove case tombstones or current worker row.                                     |

Use static, schema-qualified SQL and parameterized commands. Revoke PUBLIC execution
on privileged procedures and schema creation from nonowners. If SECURITY DEFINER is
needed for controlled purge, set a safe fixed search_path, give EXECUTE only to retention,
validate target/state/time/protections inside the procedure and lock the same Case/Run
boundary. Procedure owner has only the required Agent table rights, not superuser.
Table-level UPDATE grants must not override intended column restrictions.

Evidence/projection purge is one-way: only permitted content becomes NULL and the
purge timestamp is set. Identity, fingerprints, lease/tool/run fields, retention anchors
and audit-integrity fields cannot change. A guarded OLD/NEW transition or privilege
boundary is necessary because ORM update:false cannot establish immutability. Audit
business records cannot update; controlled expired-row deletion is separate. Run
identity/first execution/deadline and daily limit snapshots are protected by update
allowlists plus repository transition validation. Owner bypass remains an administrative
trust boundary and is not described as tamper-proof cryptographic storage.

Retain content for 30 days and histories/audit for the existing 90-day anchors. An active
run, ACTIVE hold, live workflow, current worker reference, admission guarantee or
outstanding recovery need can postpone otherwise eligible purge/deletion. Eligibility
never creates authority. Cleanup cannot infer remote/P2 workflow closure from a review
deadline; unknown ownership keeps the hold active and reports a closed diagnostic.

Receipt replay returns run identity, not historical model content. Its guarantee protects
the receipt and linked run metadata; it does not by itself require 90-day model/evidence
content retention. Do not automatically acquire a content-blocking ADMISSION_RECEIPT
hold for every identity-only receipt. If such an ACTIVE hold actually exists, honor it
until its authorized owner releases it; never infer release from guarantee expiry.
Content may purge after 30 days when no active workflow/hold/recovery requires it,
while replay identity stays protected for the 90-day guarantee. This distinction avoids
unnecessarily turning the 30-day content policy into a blanket 90-day policy.

Controlled cleanup order is: eligible content purge; expired run-scoped audit/history
children; eligible RELEASED holds; expired receipts after guarantee/protection checks;
terminal attempts; closed reservations; evidence metadata; unreferenced terminal runs;
unreferenced expired budget days. All relevant row-specific 90-day deadlines still apply.
Sibling order may vary; attempts must precede reservations and all run dependants must
precede the run. Current worker reference must already be cleared through fenced
repository logic. Keep compact case tombstone/next_generation and worker slot forever
pending their separate lifecycle policy. Do not extend expiry on reads, replay or
idempotent release. Late genuine events can retain their own FK until their own expiry.

No cleanup scheduler/background job is implemented in C3. C3 supplies controlled,
explicitly invoked storage operations and tests; C4 orchestrates recovery and later
runtime flags. Deployment access/role wiring remains gated before C6.

## Integration Test Matrix

All database rows below are **planned, not run**. Baseline unit tests are not substitutes.

| Group               | Scenarios                                                                                                                                                                        | Acceptance / component gate                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Target safety       | Wrong host/container/database/owner/nonce, production env present, unsupported factory options, no capability, initialized wrong schema                                          | Reject before connecting or before DDL at the appropriate gate; never fallback. Harness component.                                                            |
| Initialization      | synchronize/migrationsRun/installExtensions false, no AppModule/subscribers, unprivileged connection                                                                             | No automatic DDL, migrations or extension install. Separate from future C6 disabled application startup.                                                      |
| Up/catalog          | Empty target up; explicit named keys/73 baseline or approved revised checks/indexes; no business tables; up again; mid-migration injected failure                                | Exact approved graph, transaction rollback, migration history correct; second run does not mutate schema.                                                     |
| Down                | Empty up/down/up; populated table/singleton/tombstone; external dependency                                                                                                       | Empty owned rollback works; nonempty/dependency down fails without data/schema/history loss; no CASCADE.                                                      |
| FK/key              | Every FK; missing target; cross-case run; generation mismatch; each of five reservation binding columns changed; NULL required FK                                                | Reject invalid rows by expected constraint; valid historical binding remains usable for reads.                                                                |
| Optional run        | Case-only audit null run; required-run code null; nonexistent case; wrong-case nonnull run                                                                                       | Only intended null run accepted; MATCH SIMPLE never bypasses direct Case FK.                                                                                  |
| CHECK null/state    | Each required SQL column null; partial lease/usage; JSON key missing/null/wrong primitive; illegal statuses/phases/retry/terminal clocks                                         | Mutation rejected; no UNKNOWN predicate hole. Parameterized cases for every named CHECK.                                                                      |
| Audit/privacy       | Sensitive unknown key and sensitive value in known key; invalid schema/code/actor/date/usage/cost; boundary bytes; JSONB key reordering                                          | Reject invalid/sensitive details; semantic round trip preserves valid record; no JSONB-order fingerprint.                                                     |
| Evidence/projection | Missing identity, invalid JSON/status/tool; 8192/49152 UTF8 boundaries with multibyte characters; tombstone round trip                                                           | Reject oversized/invalid data; no truncation; CONTENT_PURGED is never full ToolEvidence.                                                                      |
| Types/clocks        | bigint >2^53 to int8 maximum; safe-generation and terminal cursor bounds; numeric decimal precision; UTC midnight/leap day; session UTC/Asia/Bangkok/DST zone; sub-ms timestamps | String precision intact; dates do not shift; approved ms rounding/normalization; exact absolute retention intervals.                                          |
| Permissions         | Runtime audit UPDATE/DELETE; evidence identity change; content restore; snapshots mutation; wrong role purge; reader sensitive SELECT                                            | Permission/guard rejection; valid append and authorized protected cleanup work. Administrative owner is a separate trust boundary.                            |
| Admission race      | At least two real connections, same key/same payload; same key/different payload; two keys/same case; cleanup vs replay; injected failure after cursor increment                 | One receipt/run/generation, replay/conflict as specified; no cursor leak after rollback; no promised-reference deletion. Run when admission repository ready. |
| Quota race          | Saturated 30/20/10; competing reserve/consume/release; duplicate request; duplicate attempt 1..4; wrong run/pool/day/lease; day rollover                                         | Counters/ledger conserved, no quota overrun or duplicate attempt, proactive cannot consume reactive reserve. Run with budget repository.                      |
| Lease race          | Two claimers; stale slot or run fence; expiry while blocked; heartbeat after deadline; retry/restart; late evidence/attempt write                                                | One owner; no late writes; deadline/model/tool/infra counts never reset. Run with lease repository; end-to-end recovery belongs to C4.                        |
| Retention race      | ACTIVE past review; release twice; released history expiry; acquisition vs purge/delete; guarantee still live; unknown recovery; FK dependency order                             | Protected data survives; finite released-row cleanup; atomic action+audit; no restored purged content. Run with retention component.                          |
| Unknown outcome     | Disconnect around admission COMMIT; consumed but unsent attempt; terminal write ambiguity; duplicate audit ID                                                                    | Reload durable identity, conserve consumed calls, no blind retry/refund/new generation. Repository storage now, worker/provider coordination C4.              |

Use QueryRunner connections with barriers and bounded timeouts, not sleeps as the race
oracle. Assert SQLSTATE/constraint identity and durable totals, not just thrown errors.
Constraint tests run under unprivileged roles where possible; migrator privileges must
not mask application permission failures. No RabbitMQ/model/network service needed.

## File-by-file implementation plan and review gates

Every path here is TO-BE; no listed implementation file has been created in STEP 1.
Paired tests are delivered with each component. Keep existing dispatcher writers,
AppModule, dependencies, routing and business migrations unchanged.

| Gate  | Planned files under dispatcher-service/                                                                                                                                                                                                    | Scope / review stop                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| C3.0  | Existing agent-run.entity.ts, agent-admission-receipt.entity.ts and their metadata specs; agent-c2-readiness.spec.ts                                                                                                                       | Only approved G1 triple binding and aggregate metadata update; offline review first.                                                |
| C3.0b | Existing agent-audit-log.entity.ts, agent-audit-log.mapper.ts, paired specs/readiness                                                                                                                                                      | Only separately approved G2/G3 internal payload/SQL extensions; no C1 public change.                                                |
| C3.1  | `test/agent-postgres/owned-postgres-harness.ts`, `target-guard.ts`, `target-guard.spec.ts`, `fixtures.ts`, `jest-agent-integration.json`                                                                                                   | Pure target guards first; then explicitly approved standalone owned container verification. No AppModule/production env.            |
| C3.2  | `src/agent/persistence/agent-data-source.ts`, `agent-data-source.spec.ts`; `src/agent/migrations/<timestamp>-AgentFoundationSchema.ts`; `test/agent-postgres/agent-migration.integration-spec.ts`, `agent-constraints.integration-spec.ts` | Safe explicit factory and ten-table up/guarded down/catalog/null/type tests. No connection on import.                               |
| C3.3  | `src/agent/migrations/<later-timestamp>-AgentFoundationIntegrity.ts`; `test/agent-postgres/agent-roles.fixture.ts`, `agent-permissions.integration-spec.ts`                                                                                | Controlled integrity/purge SQL and privilege profiles. Provision test roles only on verified owned server.                          |
| C3.4  | `src/agent/persistence/agent-transaction.ts`, `agent-case-admission.repository.ts`, paired unit tests; `test/agent-postgres/agent-admission.integration-spec.ts`                                                                           | Manager-bound admission/cursor/receipt/audit atomics and races; separate component review.                                          |
| C3.5  | `agent-run-lease.repository.ts`, paired tests; `test/agent-postgres/agent-lease.integration-spec.ts`                                                                                                                                       | Storage claim/heartbeat/fencing/terminalize commands. No loop, timer, worker process or case recovery trigger.                      |
| C3.6  | `agent-budget-attempt.repository.ts`, paired tests; `test/agent-postgres/agent-quota.integration-spec.ts`                                                                                                                                  | Atomic reservation/consumption/ledger/release primitives, multiple connections. No budget service/HTTP dispatch.                    |
| C3.7  | `agent-evidence.repository.ts`, `agent-audit.repository.ts`, paired tests; `test/agent-postgres/agent-evidence-audit.integration-spec.ts`                                                                                                  | Strict append/fenced evidence/semantic replay and permission checks. Shared audit insert helper precedes repositories that need it. |
| C3.8  | `agent-retention.repository.ts`, paired tests; `test/agent-postgres/agent-retention.integration-spec.ts`                                                                                                                                   | Protected explicitly invoked purge/history cleanup and holds. No cleanup worker or scheduler.                                       |

Dependency order is separately reviewed G1 -> G2 -> G3 offline metadata refinements
-> pure C3.1 guard -> C3.2/3 offline DDL/factory/permission-test source review ->
DISPOSABLE-SETUP approval and owned environment verification -> PG-EXECUTION approval
and actual C3.2/3 database tests -> common transaction/audit append helper from C3.4/7 -> C3.4 admission
-> C3.5 lease -> C3.6 budget -> C3.7 evidence -> C3.8 retention. The gate labels group
review subjects; the audit helper is deliberately delivered before any transactional
component that calls it. Approve each component rather than implementing the whole
table at once. C4 orchestration/recovery implementation and C6 startup safety remain
separate phases.

All repository paths after C3.4 are relative to `src/agent/persistence/`. Planning and
completion updates belong in this document, PROJECT_PROGRESS_AND_FLOWS and Dispatcher
skill. Package scripts may add an explicit `test:agent:integration` command only after
approval; no new dependencies are needed. The integration config matches
`test/agent-postgres/*.integration-spec.ts`, outside the existing src unit-test matcher,
so ordinary test commands cannot accidentally start a database.

Planned commands: existing `npx --no-install tsc --noEmit`, targeted ESLint/Prettier,
Jest unit command excluding `integration.spec.ts`, and a future explicit
`npx --no-install jest --config test/agent-postgres/jest-agent-integration.json --runInBand`.
The latter must obtain a verified harness capability and has not been run. Do not use
the package lint/format scripts with --fix/--write during validation. No production
migration command is supplied or authorized here.

## Git checkpoint and verification

Before this document, the working tree contains two modified tracked documentation
files and 32 untracked files: 31 C2 source/spec files in Agent entities/persistence and
the accepted C2 final review. No dependency, business, AppModule, migration or other
service diff. HEAD is the accepted C1 checkpoint; C2 has not been committed.

Propose a local checkpoint commit:
`feat(dispatcher): checkpoint approved C2 agent persistence contracts`.
Stage only the enumerated C2 source/test files, C2 final review and **C2-only hunks** in
the two shared docs. Exclude this C3 plan and the C3-only documentation hunks. Review
the index and whitespace/secret boundaries before commit. Never git add . or include
build output, credentials, agent-planning files from another repository, or unrelated
changes. No staging, commit or push has been performed; commit still needs authorization.

The current preparation artifact is `.agents/C2_CHECKPOINT_PREPARATION_2026-10-10.md`.
It enumerates 32 exact new-file paths and their SHA-256 digests plus the C2-only
LF-normalized content digests for both shared documents. The intended checkpoint has
34 paths. Its excluded set includes both this C3 plan and the preparation artifact;
only C2 hunks from shared documents are eligible. The Git index is empty. This is a
concrete checkpoint preparation, not a commit or permission to commit automatically.

At this refinement review HEAD/branch are unchanged; there are two tracked modified
shared docs and 34 untracked files (the 32 accepted C2 files, C3 plan and checkpoint
preparation). Dependency/business/AppModule/migration files remain unchanged. Only
planning documents changed in this turn. Preserve source hashes before C3.0 edits.

Read-only baseline checks were rerun during the preceding planning turn. No source
changed in this documentation-only refinement, so the accepted baseline is preserved;
compile/unit tests were not unnecessarily rerun here. A narrower Agent/dispatch run
passed 834 tests in 29 suites; it omitted 16 existing Demand tests. The full nonintegration
command is therefore the baseline comparison, not that subset:

`npx --no-install jest --runInBand --forceExit --testPathIgnorePatterns='integration\.spec\.ts$' --silent`

Compiler, Agent ESLint and Agent Prettier check pass. Git/dependency checks include
untracked source/spec files. Existing regression tests still emit legacy broker
ECONNREFUSED/force-exit diagnostics; passing unit tests do not verify infrastructure.
The final full run passed **850/850 tests in 32 suites**: 111 C1, 558 C2 and 181
existing regression tests. No DB integration ran.

## Risks, unresolved decisions and acceptance gates

| Decision / risk                | Recommendation / gate                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1 receipt generation mismatch | Design accepted in principle; approve the exact five-file OFFLINE-METADATA component before changing C2 source.                                                                      |
| G2 SQL audit scalar privacy    | Design accepted in principle; approve named typed checks/tests separately. Backend validation and authorization remain mandatory.                                                    |
| G3 cleanup audit code          | Internal sanitized case-only design accepted in principle; approve strict payload/count/no-op semantics before its component. No public or broker change.                            |
| Deployment PG version/pooler   | UNVERIFIED. Establish major version, UTF8, role/procedure capabilities and transaction-lock behavior before selecting pinned fixture image; match deployment before rollout.         |
| Disposable target              | UNVERIFIED; Docker CLI presence is insufficient. No integration/migration until owned target verification passes.                                                                    |
| Runtime entity registration    | Deferred C6. Existing AppModule defaults are unsafe for adding Agent entities automatically. Prove disabled startup issues no Agent DDL/migrations/extensions before runtime wiring. |
| Privilege delivery             | Logical profiles planned; production credentials/roles unverified. No assumption that current business DB account can enforce least privilege.                                       |
| Large JSONB/config validators  | SQL guards cover specified identities/shape/types; trusted mapper/context authorization still required. No claim of SQL/Zod equivalence.                                             |
| Global accounting and fences   | FK/local CHECK metadata is not conservation/live ownership. Multi-connection tests are required for each ready repository.                                                           |
| Retention owner truth          | UUID nonreuse and workflow authority are trusted server invariants; a removed UNIQUE row cannot prove them forever. Unknown owner/recovery prevents cleanup.                         |
| Receipt expiry after deletion  | Bounded guarantee only. Same key can become a new generation after legitimate expiry+cleanup; permanent idempotency is not promised.                                                 |
| Repository/worker distinction  | C3 storage methods only. No C4 worker admission loop, HTTP, recovery schedule, P2 case re-trigger or business execution.                                                             |

### Acceptance checklist

- [x] C2 acceptance recorded; source, rules, ten mappings and dependency baseline audited.
- [x] Contract gaps, SQL NULL/optional FK semantics, mutation/authorization boundaries documented.
- [x] Explicit migration ordering, rollback refusal and disposable-target gates specified.
- [x] Small repository components and concurrency matrix separated from C4 coordination.
- [x] No source/dependency/AppModule/business migration change, database connection or inference.
- [x] User accepts G1/G2/G3 design principles and four disabled harness initialization options.
- [x] Exact metadata/mapper refinement files and offline-versus-execution gates documented.
- [x] Working tree/index rechecked; exact local C2 checkpoint manifest prepared without staging or commit.
- [ ] User approves this refined C3 PLAN and the first five-file G1 OFFLINE-METADATA component.
- [ ] Local C2 checkpoint separately authorized and scoped; no push.
- [ ] Owned disposable target and pinned compatible image verified before first database work.
- [ ] Actual DDL/permissions/round trips/up/down/catalog tests pass on verified PostgreSQL.
- [ ] Repository transactions, conservation, replay, fencing and retention races pass with real connections.
- [ ] C4 recovery and C6 disabled-startup gates passed in their own phases; not claimed by C3 metadata tests.

**Stop at STEP 1. No C3 migration or repository implementation has started.**

### First component proposed for approval: C3.0 / G1 only

Deliver the two entity refinements and three metadata test changes listed under G1,
plus their documentation updates. Add the triple UNIQUE first, then receipt third FK
pair, then offline tests. Preserve NOT NULL/RESTRICT, legacy keys, C1 contracts, all
other entities/mappers and active-run semantics. Acceptance is exact paired columns
and referenced UNIQUE, offline graph coverage, no implicit defaults/cascades, no driver
initialization, focused and full nonintegration tests, compile/lint/format/whitespace
and a scoped file diff. PG enforcement remains UNVERIFIED at that review stop.
G2/G3, migration source, harness/container creation and database connections are outside
that first component approval. A local C2 checkpoint must precede these source changes
only after the user explicitly authorizes the prepared commit scope.
