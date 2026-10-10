---
name: dispatcher-service-management
description: Contracts and operational rules for Dispatcher manifests, route versions, stop ETA, and access control.
---

# Dispatcher Service Management

## Agent C1 contracts (2026-10-10)

`dispatcher-service/src/agent/` contains pure Zod 4.6.5 contracts and configuration only.
It is not imported into AppModule. There are no Agent entities, migrations, publishers,
consumers, execution endpoints, workers or provider requests in C1. Existing dispatch
writers, route ordering and driver acceptance remain the sources of business behavior.

- `agent.schemas.ts` validates strict tool results, sanitized evidence/projections, run
  snapshots and transitions. `OK` cannot hide known missing mandatory information;
  `PARTIAL` declares missing facts, and `ERROR` cannot carry success data.
- `agent-events.ts` declares, but does not publish, the exhausted event. Source arithmetic
  is `nextAttempt=(offerAttempt||1)+1`, `maxOfferAttempt=maxRedispatchAttempts+1`, and
  exhaustion is `nextAttempt > maxOfferAttempt`. With default three retries it follows
  the fourth closed offer. New events require a positive persisted attempt; historical
  unknown dates/reasons use a separate reconciliation observation.
- `agent-context.ts` separates structural validation from authorization. Only its server
  factory mints frozen contexts; parsing or copying JSON does not grant authority.
  Factory callers must use trusted repository state and server-issued aliases, never
  client/model data. Snapshot lease checks do not replace atomic PostgreSQL fencing.
- Configuration is parsed from an explicitly supplied environment object, without loading
  `.env`, reading API keys or initializing infrastructure. All flags default off and live
  inference remains `BLOCKED_LIVE_INFERENCE`. Hard caps are tools 8, projection/tool 8192
  bytes, input projection 49152 bytes, infrastructure attempts 3, model attempts 4, run
  90 seconds, lease 120 seconds, and UTC quota 30 (proactive 20, reactive 10).
- Byte checks include the serialized UTF-8 projection envelope. JSON Schema exports
  describe provider structure; backend refinements, scope checks and byte limits are
  mandatory and are not guaranteed by provider schema validation. Structural parity tests
  cover the emitted contract subset, not live provider capability.
- Evidence retention is 30 days; history/audit and admission guarantee are 90 days, with
  active-workflow protection. C1 declares policy, not persistence or cleanup.

Before C6, prove disabled Agent entities/migrations cannot enter startup configuration.
AppModule currently has explicit entity/migration arrays, no autoLoadEntities, default-on
synchronization and migrationsRun=true for existing migrations. Never add Agent migrations
to that automatic list. PostgreSQL concurrency, schema and retention integration tests
require a verified disposable database; mock/unit tests do not satisfy those gates.
RabbitMQ Event Registry: no-op in C1; event schema declaration adds no runtime publisher,
consumer, exchange, queue or binding.

## Agent C2 component 1: case metadata (2026-10-10)

`agent/entities/agent-case.entity.ts` maps `agent_cases` only; it is not registered
in AppModule. Server-issued UUID identity, stable episode/source uniqueness and a
decimal-string bigint generation cursor preserve identity after history cleanup.
Synthetic cases are explicitly separate from exhausted-manifest cases. Named checks
guard nullable source identity and lifecycle fields; tombstones clear cooldown and
last-completed state and carry no evidence or business payload. Cursor allocation,
cleanup eligibility and transaction safety remain future repository responsibilities.

Offline metadata tests build TypeORM metadata without initialization and fail if the
driver attempts to connect. They verify mapping declarations, not PostgreSQL execution
of constraints. No migration, repository, worker, network integration or other Agent
entity has been implemented in this component. Component review precedes AgentRun.

## Agent C2 component 2: run metadata and pure mapper (2026-10-10)

`agent/entities/agent-run.entity.ts` maps `agent_runs` with a named RESTRICT FK to
AgentCase, unique `(case_id,generation)`, and partial unique case ownership across
QUEUED/RUNNING/RETRY_WAIT. Terminal generations release that logical slot. Generation
and both fencing versions remain decimal-string bigint values; no VersionColumn or
automatic persistence hooks are used. Eighteen named checks declare C1 state/phase,
ownership, counters, execution/lease clocks, retries, terminal timestamps and outcome
invariants plus persistence configuration/history rules. Nullable CHECK operands have
explicit guards. History eligibility starts 90 days after terminalization; it does not
authorize deletion while workflow/receipt/recovery protection still applies.

`agent/persistence/agent-persistence-mappers.ts` maps AgentRun only, validating C1
snapshots and explicitly loaded strict configuration. It computes SHA-256 over the
Zod-validated config serialization, preserves bigint strings, rejects precision loss,
and derives history expiry. Config is select:false and must be explicitly loaded for
this mapper; it is never copied into the public run snapshot. These pure functions do
not authorize ownership, allocate generations, enforce transition immutability or
perform atomic quota operations. Repository CAS/DB-clock checks remain C3/C4 gates.

AgentRun metadata and mapper tests are offline. C1 contracts and AgentCase source are
unchanged. There is no application registration, migration, connection, worker or
AgentEvidence implementation. PostgreSQL constraint execution, concurrent admissions,
fenced writes and retention-FK cleanup ordering remain unverified until disposable
database integration tests. RabbitMQ registry remains no-op; live inference is blocked.

## Agent C2 component 3: evidence metadata and content mapper (2026-10-10)

`agent/entities/agent-evidence.entity.ts` maps AgentEvidence with a named RESTRICT
run FK, unique `(run_id,tool_call_id)`, nine named checks and retention lookup indexes.
Immutable columns have update:false; only projection_text and purged_at are updateable
for controlled content purge. This is ORM protection, not direct-SQL authorization.
Lease tokens and safe-integer durations use decimal-string bigint columns. Canonical
projection text includes the entire strict ToolResult envelope and is select:false;
the stored UTF-8 limit is 8192 bytes. JSON identity CHECK wraps nullable comparisons
in IS TRUE, preventing missing fields from passing as SQL UNKNOWN. Full C1 validation
and server-issued reference authorization still belong to the backend, not SQL JSON checks.

`agent/persistence/agent-evidence.mapper.ts` is a separate pure evidence mapper. It
normalizes UUIDs before immutable insert, preserves fingerprints, validates all three
ToolResult statuses and emits CONTENT_AVAILABLE or CONTENT_PURGED without fabricating
full evidence for tombstones. Missing explicitly selected content is an error. A trusted
created_at persistence timestamp anchors 30-day content / 90-day metadata retention;
review/active-workflow protection can postpone actual purge beyond those eligibility dates.
No payload is retained indefinitely. Pure purge-transition validation allows only removal
of content and its one-time marker, preserves immutable fields, permits identical replay,
and never authorizes cleanup or checks live workflow holds by itself.

No evidence repository, cleanup worker, migration, database connection or module startup
registration is implemented. C3/C4 must verify actual PostgreSQL constraint enforcement,
direct-SQL immutability controls, fenced evidence inserts, hold/receipt protection and
cleanup FK ordering. This component does not add other Agent tables or change C1 contracts.
Byte-limit integration tests must also verify PostgreSQL server_encoding is UTF8.
Controlled SQL purge must update content and marker atomically and enforce immutable
identity/fingerprint columns independently of ORM update:false.

## Agent C2 component 4: budget metadata and pure mappers (2026-10-10)

`agent/entities/agent-budget.entity.ts` declares AgentBudgetDay, AgentBudgetReservation
and AgentModelAttempt only. UTC date values are YYYY-MM-DD strings. Named checks bound
global/proactive/reactive daily limits to 30/20/10, require nonnegative reserved/consumed
counters and prevent each pool or global total from exceeding its immutable daily snapshot.
Snapshots are ORM update:false; direct-SQL immutability still needs C3 controls.

Reservations carry globally unique server-issued request UUIDs, restrictive run/day FKs,
positive string-bigint lease versions and grants of 1 or 2 calls. Consumption plus release
cannot exceed granted calls; exhausted balances require a close timestamp. Initial model
reservation is made under a claimed run lease before reasoning; a lost-lease reservation
cannot be reused by another lease. Attempt reservation FK includes reservation ID, run,
pool, UTC day and lease version, targeting a matching named composite UNIQUE. Each run
has at most four distinct attempt numbers. ADMITTED means durable consumed admission
before network, not proof that HTTP was sent. COMPLETED, TIMED_OUT, PROVIDER_ERROR and
OUTCOME_UNKNOWN are terminal outcomes; timeout/429/unknown never imply a quota refund.

Model/provider pairs are the fixed C1 free candidates, not newly approved live routing.
Unknown actual provider/usage/cost remains null. Observed provider identity, if supplied,
must match the requested allowlisted pair. Token metadata allows 0..1,000,000 input/output
and total equals their sum. Latency is 0..90,000 ms; HTTP status 100..599. Cost is an exact
numeric(20,12) decimal string (0..99,999,999.999999999999); any nonzero observation requires
PROVIDER_ERROR/COST_POLICY_VIOLATION, never successful paid inference. These metadata
bounds do not grant inference capability or alter request/model privacy policy.

`agent/persistence/agent-budget.mapper.ts` validates strict internal snapshots, preserves
bigint/numeric strings and UTC precision, and maps only C1 sanitized model input to private
canonical text capped at 49152 UTF-8 bytes including the envelope. Unknown raw prompt,
response or secret properties are rejected. Projection becomes nullable only with its
30-day purge marker; 90-day attempt identity/usage/outcome history remains. Day history
expires 90 days after UTC day end; reservation history after creation; attempt history
after admission. Eligibility alone does not permit cleanup of active/protected workflows.

Pure snapshot comparisons reject counter resets, identity/limit changes, terminal outcome
rewrites and projection resurrection. They perform no reservation, debit, release, HTTP,
clock authority check or cleanup. Smoke uses the reactive pool in the future repository.
C3 must verify actual PostgreSQL FKs/CHECKs/indexes and UTF8 encoding. C3/C4 must verify
atomic cross-row counters/ledger admission, idempotent request replay, duplicate attempts,
live fencing, UTC rollover, configured rate limits and concurrency with multiple connections.
Cleanup order is expired attempts, closed reservations, then day/run history after all
remaining protection/dependencies clear; no cascade deletion. Unresolved admissions and
outstanding reservations require recovery first, not retention-driven deletion.

No migration, budget service, worker, OpenRouter call, application registration or next
C2 component is implemented. Live inference remains BLOCKED_LIVE_INFERENCE.

## Manifest route sources of truth

- The official stop order is `ManifestStop.sequenceOrder`. ETA must never reorder it.
- `Manifest.version` is the official route version. An accepted add-on replaces pending
  stops in one transaction and advances this version; pending/rejected/expired add-ons
  do not change the official route.
- Operational stop states are `PENDING -> IN_PROGRESS -> ARRIVED -> SUCCESS`.
  `COMPLETED` is a legacy terminal alias; `FAILED` and `CANCELED` are terminal.

## Per-stop ETA contract

`GET /api/v1/manifests/{manifestId}/etas` returns `{ success, data }` where data contains:

- `manifestId`, `routeVersion`, `etaCalculatedAt`
- `etaSource`: `CURRENT_GPS | ROUTE_PLAN | FALLBACK | UNAVAILABLE`
- `etaStale`, `routingProvider`, `gpsLastSeenAt`
- `stops[]`: `stopId`, `sequence`, `type`, `status`, `estimatedArrivalAt`,
  `estimatedDurationRemainingSeconds`, and `actualArrivalAt`

ETA is calculated on demand and cached by `manifestId:routeVersion:fingerprint` where
fingerprint is a hash of each stop's `status` and `updatedAt` (sorted by sequence). Concurrent calls
share one in-flight calculation. The service re-reads the version after Location/OSRM
network calls so an old result cannot be cached as the new route. If stop status/updatedAt
changes (same version), fingerprint changes and cache is invalidated.

## ETA calculation rules

- Fresh Location Service GPS is preferred. Stale GPS is explicit fallback data.
- If GPS is missing, only the latest reached stop is a valid route-plan origin. Never
  pretend that an unvisited pickup/delivery coordinate is the driver's current position.
- AI Routing supplies sequential OSRM leg durations via internal-only endpoint
  `POST /api/v1/routing/route-durations` (requires `X-Internal-Api-Key`). When OSRM fails,
  the existing Haversine convention may be used at the configured fallback speed and must be
  marked `FALLBACK`/`HAVERSINE`/stale.
- Service duration is added after each stop before calculating the following stop.
- `ARRIVED` has no arrival countdown; canceled stops are omitted; terminal stops receive
  no new ETA.

## Configuration

- `ETA_CACHE_TTL_SECONDS`
- `ETA_LOCATION_TIMEOUT_MS`, `ETA_ROUTING_TIMEOUT_MS`
- `ETA_FALLBACK_SPEED_KPH`
- `ETA_PICKUP_SERVICE_DURATION_SECONDS`
- `ETA_DELIVERY_SERVICE_DURATION_SECONDS`
- `ETA_RETURN_SERVICE_DURATION_SECONDS`

## Security

- `DISPATCHER` and `SUPER_ADMIN` can see the full manifest ETA.
- `BUSINESS` receives only stops whose persisted `businessUserId` equals JWT `sub`.
- Dispatcher verifies the JWT signature itself; it does not trust caller-supplied identity
  headers.
- Dispatcher sends `X-Internal-Api-Key` when calling AI Routing (`route-durations` and `optimize-vrp`).

## actualArrivalAt

- Only the timestamp of the actual `ARRIVED` event is stored (set on transition to `ARRIVED`).
- `updatedAt` is not used for `actualArrivalAt`. If no reliable arrival timestamp exists, `null` is returned.

## Change synchronization

- The Gateway already routes `/api/v1/manifests/**` to Dispatcher.
- Stop ETA does not publish RabbitMQ events. If that changes, update the Event Registry.

## Server-side arrival geofence

- Driver App confirms a stop through `PATCH /api/v1/manifests/stops/{stopId}/status`; the request carries only status and optional completion metadata, never GPS coordinates or a client-calculated distance.
- `DriverAuthGuard` resolves the Fleet driver from the signed JWT, then `assertStopOwner` runs before Dispatcher contacts Location. The geofence executes only for a target state of `ARRIVED`.
- Dispatcher reads `GET /api/v1/locations/internal/drivers/{driverId}` using `X-Internal-Api-Key`. Missing/invalid GPS, driver mismatch, stale GPS, Location timeout, and non-success responses fail closed.
- Dispatcher compares unrounded Haversine metres using `distanceMeters <= allowedRadiusMeters`. Defaults are pickup 150m, delivery/return 100m, and GPS age 60 seconds; configure `ARRIVAL_GEOFENCE_*`, `ARRIVAL_GPS_MAX_AGE_SECONDS`, and `ARRIVAL_LOCATION_TIMEOUT_MS`.
- `ARRIVED` uses an atomic conditional update by stop id and prior state. A concurrent duplicate that sees the stop already ARRIVED is idempotent and does not publish another `task.status.changed`.
- No RabbitMQ contract was added or changed: the existing `task.status.changed` is emitted only after the verified database update, and `updatedAt` keeps invalidating the existing ETA cache fingerprint.

## Agent C2 component 5: current worker control (2026-10-10)

`agent/entities/agent-worker-control.entity.ts` declares agent_worker_control with
named singleton PK, seven CHECKs, RESTRICT active-run FK and partial unique active-run
index. Slot model-worker-v1 is fixed; fence_version is a decimal-string bigint.
Owner/run/expiry/heartbeat must be all NULL or complete with a positive fence.
Lease expiry is later than heartbeat and at most 120 seconds later. No VersionColumn,
automatic timestamps, defaults, subscriber, startup registration or connection exists.

`agent/persistence/agent-worker-control.mapper.ts` validates strict internal snapshots,
UTC millisecond clocks, bigint precision and ownership. Bounded pacing persists
attempts_per_minute (1..10), last_model_admitted_at and next_model_admission_at; spacing
is ceil(60000/rate) milliseconds. It does not admit requests or implement a scheduler.
Atomic admission must preserve pacing across release/claim, coordinate worker and run
fences, validate run ownership/deadline, and consume quota/attempt identity in one future
transaction. Heartbeat cannot reset the original 90-second run execution deadline.

Current control state is excluded from 30/90-day history cleanup. It has no expiry
column. Clearing an active-run reference is a fenced repository operation, not a mapper
or cascade. Real SQL deletion/access controls and cleanup remain C3/C4 gates.

Offline metadata rechecks the Budget reservation composite FK against the exact named
referenced UNIQUE. PostgreSQL must still verify these definitions during disposable
migration tests. 62 new tests and 581 total non-integration tests pass in 25 suites.
No previous approved component or C1 public contract changed. No migration/connection,
service, provider, RabbitMQ or business logic was introduced. Event Registry: no-op.
Live inference remains BLOCKED_LIVE_INFERENCE; AdmissionReceipt awaits user review.

## Agent C2 component 6: admission receipt metadata and pure identity (2026-10-10)

`agent/entities/agent-admission-receipt.entity.ts` maps agent_admission_receipts only.
Named UUID PK, unique(operation,scope_hash,key_hash), five CHECKs and run/guarantee
indexes preserve compact immutable receipt identity. Required case and composite
case/run FKs are non-null RESTRICT, with no cascade/eager loading. The latter references
existing AgentRun UNIQUE(case_id,id). TypeORM normalizes join order; tests verify each
source/target pair. Admitted generation is a decimal-string bigint <=9007199254740991.
Matching it to the referenced run's generation still requires transactional validation.

`agent/persistence/agent-admission-receipt.mapper.ts` maps strict internal snapshots
and hashes explicit trusted scope/request inputs. ADMIT_RUN is the sole operation;
INITIAL/REANALYSIS is request intent, not another case identity. Fixed-order JSON tuples
use UTF-8 SHA-256 with vector.agent.admission.scope.v1/key.v1/request.v1 domains.
Scope hashes canonical lowercase case/principal UUIDs. Scoped key hashes retain opaque
key bytes without trim/Unicode normalization; keys are well-formed nonblank 1..256 UTF-8
bytes without ASCII controls. Request fingerprint covers trigger, analysis intent,
policy version and config fingerprint. No raw key, principal, prompt or HTTP payload
is persisted. Hashing is neither authorization nor secrecy for low-entropy inputs;
future callers must derive scope from trusted server identity and avoid argument logs.

Guarantee_until is at least created_at + 2160 hours (90 absolute UTC days), with
created_at >= admitted_at. It is never refreshed by replay. Same scoped key/fingerprint
replays the original run identity even after terminalization; differing fingerprint is
IDEMPOTENCY_CONFLICT. Matching receipt at/after guarantee deadline is EXPIRED, not new
admission authorization. Retained mismatched fingerprint remains conflict. Cleanup
eligibility additionally requires no active workflow/holds/recovery dependency. Receipt
deletion must precede run history deletion; case tombstone/cursor remain durable.

Atomic cursor allocation/run/receipt insertion, race resolution, scoped authorization,
deadline based on database clock and actual PostgreSQL constraints remain C3/C4 work.
Schema/hash v1 changes require coordinated backward-compatible lookup/retention strategy;
no silent hash-domain rotation within the guarantee window. Admission receipt is not
P2 inbox/outbox event deduplication. No service, migration, connection, registration,
RetentionHold, AuditLog, provider or business logic exists in this component.
77 new tests / 658 non-integration tests in 27 suites pass. Live inference stays blocked.

## Agent C2 component 7: retention hold metadata and pure lifecycle (2026-10-10)

`agent/entities/agent-retention-hold.entity.ts` maps agent_retention_holds with a named
UUID PK, non-null RESTRICT run FK, strict WORKFLOW/ADMISSION_RECEIPT/RECOVERY holder
types and a UUID owner resource identity. No polymorphic owner FK or principal authority
is fabricated; repositories must validate the corresponding trusted owner lifecycle.
Unconditional UNIQUE(run_id,holder_type,holder_id) covers ACTIVE and RELEASED rows.
Five named CHECKs guard version, holder/state, review clock and NULL-safe lifecycle.
Three partial indexes support active-run protection, due reviews and released cleanup.

One holder tuple has one lifecycle: ACTIVE -> RELEASED. Acquisition replay while ACTIVE
must return the existing identity. Release is irreversible; retry/recovery needing
continued protection keeps the ACTIVE row. A new workflow uses a new server-issued
owner UUID; same-owner reacquisition is unsupported and needs design review if required.
Uniqueness cannot detect reuse after a released row is deleted; source owner lifecycle
and server UUID nonreuse remain transactional/application invariants, not proven by tests.

Review_deadline is optional immutable initial review metadata, never expiry or release.
ACTIVE retains NULL released_at/history_expires_at even after its review deadline passes.
RELEASED has released_at >= created_at and history_expires_at exactly release + 2160
hours (90 absolute UTC days). Replay cannot retimestamp release or extend history.
Eligible released-hold rows must be removed before run history so their RESTRICT FK
does not block deletion indefinitely. Eligibility is not permission: cleanup must still
check active workflows, admission guarantees, holds/recovery and the run's own history
deadline. ACTIVE holds must protect evidence/model projection purge as well as metadata.

`agent/persistence/agent-retention-hold.mapper.ts` uses a strict ACTIVE/RELEASED
discriminated union, validates millisecond UTC timestamps and identity, and exposes pure
transition validation/release-candidate construction only. No CAS, authorization,
acquisition, release transaction, cleanup scheduler or background job is implemented.
Future repositories must lock the same run boundary for cleanup and acquire/release,
re-read protection before purge/delete, and reject acquisitions against removed content.
Metadata tests do not prove any of these concurrent guarantees on real PostgreSQL.
AdmissionReceipt generation consistency remains a C3 database/transaction verification.

85 new tests / 743 non-integration tests in 29 suites pass. No previous approved source,
C1 public contracts, migrations, connections, startup registration, business logic,
proposal/approval, OpenRouter or AuditLog changes. Event Registry: no-op. Live inference
remains BLOCKED_LIVE_INFERENCE. Stop after this component for user review.

## Agent C2 component 8: audit metadata and final assessment (2026-10-10)

`agent/entities/agent-audit-log.entity.ts` maps agent_audit_log with named UUID PK,
required Case RESTRICT FK, optional composite Run RESTRICT FK and seven checks/three
indexes. Nullable run uses PostgreSQL MATCH SIMPLE with case always required; mapper
requires a trusted explicit run binding and validates same case. Audit details are
select:false JSONB with exact required/allowed keys per internal foundation event.
`agent/persistence/agent-audit-log.mapper.ts` implements strict per-event validation,
domain-separated actor pseudonyms, UTF-8 envelope cap 8192 and semantic unchanged checks.
It does not provide database immutability or audit repository/cleanup authorization.

Internal codes: CASE_REGISTERED, RUN_ADMITTED, RUN_STATE_CHANGED, BUDGET_RESERVED,
MODEL_ATTEMPT_RECORDED, RETENTION_HOLD_CHANGED, ADMISSION_REPLAY. They map approved
case/run/budget/provider/hold/idempotency concepts, not new public APIs or broker events.
Details contain only strict resource UUIDs, enums, safe decimal generation, bounded
usage/cost, UTC day and configured/actual model/provider identities. Closed reasons
never copy provider errors. Nonzero cost requires PROVIDER_ERROR/COST_POLICY_VIOLATION;
ADMITTED/TIMED_OUT/OUTCOME_UNKNOWN have no actual provider/usage/cost. C1 configured
model/provider literals are reused; live inference remains BLOCKED_LIVE_INFERENCE.

Audit retention anchors to occurred_at +2160 hours, never to reads/replay or delayed
creation. ADMISSION_REPLAY is case-only so repeated lookup cannot attach a fresh run
history FK. Future repository must not create fresh audit IDs for simple reads/replays.
Append-only is a business policy enforced later by write roles/transactions; update:false
and pure semantic comparison do not prove SQL immutability. JSONB serialization order
is not a fingerprint basis. SQL exact-key/byte checks do not validate every scalar
refinement; trusted repository validation and restricted access remain mandatory.

`agent/entities/agent-c2-readiness.spec.ts` builds all ten mappings offline, validates
referenced keys, identifiers, FK nullability and type metadata, and reads AppModule AST
without importing it. Current registration excludes Agent entities/migrations and has
no autoLoadEntities; existing synchronize/migrationsRun defaults are NOT a C6 safety
proof. C3 disposable PostgreSQL verification and future disabled-startup tests are gates.

Final review: `.agents/C2_AGENT_PERSISTENCE_FINAL_REVIEW_2026-10-10.md` records all tables,
retention/dependency ordering, DB-versus-repository responsibilities and C3 prerequisites.
98 new audit tests +9 joint review tests; 850 total non-integration tests in 32 suites.
Prior C1/C2 source preserved. No migration, database, AppModule, dependency, worker,
cleanup, provider or business changes. Event Registry: no-op. Stop for C2 review, not C3.
