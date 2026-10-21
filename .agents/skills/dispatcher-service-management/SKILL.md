---
name: dispatcher-service-management
description: Contracts and operational rules for Dispatcher manifests, route versions, stop ETA, and access control.
---


## B3b-START/MARKER preflight: BLOCKED at STEP 0 (2026-10-11)

Direct audit found independent Core and Docker-port entropy. CREATE uses port
credentials, then discards its pending record and zeroes port buffers on success.
Core receives only a fingerprint; no canonical marker/password owner survives for
START/MARKER/B4. Core entropy cannot replace the original target values. A separately
reviewed private target-material continuity prerequisite is required; no source
implementation in this turn. Full evidence and proposed boundary are in the C3.1b
Plan STEP 0 section. Historical1920/39 baseline is not continuity proof.
No Docker/SQL/migration/START/marker/teardown/commit/push. Both authority flags remain
false; BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op. Stop for review.

# Dispatcher Service Management

## AppModule receipt migration registration (2026-10-21)

The business AppModule migration list includes `AgentApprovalReceipts1760000000004`
after AssignmentEventOutbox. Without this registration a normal container startup
can be healthy while approval readback returns 503 because agent_approval_receipts
does not exist. This reuses the existing migration; no receipt schema, permission,
approval authority or event contract is changed. Separate Agent storage still has
no automatic migrations/synchronize. Gateway and RabbitMQ Event Registry: no-op.

## Human approval contract checkpoint (2026-10-18)

`src/dispatch/dto/agent-proposal-approval.schemas.ts` now defines strict, reference-only
approval input and receipt schemas. Requests contain a Decision ID, APPROVE/REJECT
action and optional reason; the proposal fingerprint and UUID idempotency key are
validated separately. Actor, route, Fleet identities, units and TTL are never accepted
as client-owned request fields. An APPROVE receipt must reference an OFFERED manifest;
a REJECT receipt cannot reference a manifest. Neither receipt authorizes driver
acceptance or alters the immutable Agent Decision.

The Human Approval API is now implemented and tested as described below. Public
runtime rollout and Admin UI actions remain pending. The receipt/migration and
reservation components provide the persistence foundation; no autonomous Agent writer
has been added.
The contract is used by the authenticated approval surface, not autonomous Agent composition. RabbitMQ Event Registry:
no-op; existing assignment events remain unchanged.

### Human Approval API component

`POST /api/v1/dispatch/agent-proposals/:proposalId/approval` is implemented in
`DispatchController` through `AgentApprovalService`. `DispatcherAuthGuard` verifies
the signed DISPATCHER/SUPER_ADMIN JWT; actor comes from that principal and the UUID
idempotency key comes from its header. The strict approved request schema accepts only
Decision ID, action and optional reason. HTTP results are 200 for a committed/replayed
receipt, 400 malformed input, 401/403 auth failures, 404 missing references, 409
stale/conflicting input and 503 unavailable trusted storage/calculation dependencies.

`AgentCaseReader.approval` is a trusted in-process storage contract, accessed through
the existing `AgentHostService`, not a client snapshot or an additional public read
endpoint. It uses `agentDecisionToEnvelope` to verify canonical snapshot integrity,
Case/Decision linkage and the latest successful run in an OPEN exhausted Case. The
existing host connection/storage safety applies. Disabled/unavailable Agent host fails
closed. Receipt replay is checked before remote/TTL preflight and again after an error
to recover a same-key request that committed during competing preflight.
The Agent host's configured producer host/port/database must match the actual
Dispatcher DataSource options; Order/Fleet/Location/Routing origins must match that
trusted host's origins. A mixed producer/database or HTTP realm is rejected with 503,
using server-side connection/configuration identities rather than caller flags.
The existing Case read projection now includes `decision.decisionId` for reference-only
approval requests; existing frontend parsing ignores unknown fields until the UI step.

For new APPROVE requests the service reuses manual assignment preparation and runs
the existing `AgentVrpSimulation` against live Order/Fleet/Location, producer DB and
Routing/OR-Tools/OSRM. The complete native-plan proposal hash, pair, units, stop sequence,
distance and duration must match the persisted option. Manual preparation is repeated
around simulation and its business-state fingerprint must remain identical. The new
`prepareManualAssignment` exposes a local persistence callback reused by ordinary
manual assignment; it performs no HTTP while holding reservation locks. For approval
it writes each verified physical-unit stop in the exact approved order, preserving
manual validation/financial snapshots, and uses the validated OSRM proposal metrics
rather than silently substituting the normal manual Haversine estimate.

The receipt root transaction arbitrates requests, rechecks current Decision/TTL, then
the manual callback locks parent rows and rechecks current Decision, source exhaustion,
excluded resources, retained unit coverage and local availability before writing.
Trusted storage reads inside the final callback have a two-second bound; external
preflight must remain within five seconds. Order/Fleet/GPS HTTP and solver work remain
outside the transaction. This is not a distributed transaction across Order/Fleet/Agent
storage; driver acceptance retains its existing fresh eligibility/escrow checks.
REJECT never prepares or creates an offer. APPROVE commits receipt/manifest/stops
atomically and only then uses the existing offer notification path. Existing offer
notifications remain best effort (C8); no new notification-delivery guarantee or
assignment-outbox behavior is claimed. No driver accept is invoked by this endpoint.

Isolated native producer episodes (offsets 40000/50000/60000/70000/80000) generated real
outboxes, broker delivery, Agent Cases/Decisions and real VRP proposals. Native HTTP
tests passed auth/input/reference errors, historical expiry, a disconnected real Agent
storage connection, actual synthetic Fleet and Order coordinate changes, REJECT,
same-key concurrent APPROVE, actor/payload conflicts, immutable Decision and replay
while Agent storage was unavailable. A temporary owner-controlled test-only trigger
forced receipt failure after manual offer writes: both writes rolled back and the
same key subsequently succeeded. The trigger/function were removed. API-vs-manual and
API-vs-auto races used distinct resources for the same unit: business writer 201,
approval 409, one active unit reservation and no false approval receipt in each race.
The auto race used trusted normalized inputs from real Order/Fleet reads, through the
existing internal auto-plan method. No Agent Case/Decision/outbox was inserted by glue.

Evidence is under `acceptance-evidence/agent-real-e2e-20261018/approval-api-results*`.
The latest retained approved Case is `7e022ccf-e3d8-4ce3-b9d7-222bb71f5f5d`, receipt
`a7c43490-84a2-40b7-91af-0cef73adb1e5`, manifest
`acbb5b35-13f7-4613-b39a-bbfb311a1f9c`; this is historical evidence once TTL/offer
expiry passes. Unit tests/regressions: Dispatcher 1772 pass/6 skipped; Gateway 59 pass.
The HTTP harness binds only transient container loopback and is stopped after testing;
no public Gateway/container rollout or browser UI execution is claimed. Business
Dispatcher is unchanged; LLM, payment and driver acceptance were not invoked.

### Durable Human Approval Receipt component

`AgentApprovalReceipt` and explicit migration `AgentApprovalReceipts1760000000004`
define `public.agent_approval_receipts` in the Dispatcher database. Unique keys cover
the idempotency UUID, proposal fingerprint and non-null manifest reference. CHECKs
bind APPROVE to OFFERED plus a manifest and REJECT to REJECTED without one, validate
fingerprints/actor/reason, and keep final receipt timestamps fixed. A local manifest
FK uses RESTRICT; an insert trigger requires a currently persisted OFFERED manifest
and blocks later receipt updates. A receipt describes the historical offer creation
result; later driver acceptance changes the manifest, not that receipt.

Agent Cases/Decisions live in separate Agent storage. Their IDs and Decision fingerprint
are references, not cross-database foreign keys. The future API must load and validate
the trusted persisted Decision/proposal and authenticated actor before new approval;
the repository itself does not establish RBAC, TTL, or remote state eligibility.
Agent Decision immutability and executionAuthority=false are unchanged.

`AgentApprovalReceiptRepository.decide` owns a root READ COMMITTED transaction. Ordered
transaction advisory locks arbitrate key/proposal requests before any offer callback;
database unique constraints remain the final duplicate-write protection. The callback
must use the supplied EntityManager for prepared local business writes and parent-row
reservation, without HTTP or a separate connection/transaction. Offer/stops and final
receipt commit together. Nested transaction entry is rejected so a returned receipt
cannot precede its root commit. Different keys cannot reverse a decided proposal.

The normalized request hash binds actor, action/reason, Decision/proposal and server
provenance. Identical key/payload returns the stored receipt; changed payload/actor
conflicts. `replay` supports authenticated retries before TTL/remote preflight, including
a lost response after commit. A lost connection before commit rolls back both writes
and releases arbitration; retry after commit returns the receipt without a new offer.
Busy/deadlock/serialization conflicts are bounded and not automatically retried.

The migration was explicitly tested up/down/up only on the marked private
`agent_e2e_business_producer`, as non-superuser owner `agent_setup`; concurrent runtime
tests used `agent_business_runtime` with SELECT/INSERT only on the new receipt table.
`test/agent-approval-receipt.postgres.cjs` covers same/different-key races, APPROVE/REJECT,
DB constraints and FK linkage, rollback, commit replay, atomic visibility, connection
loss and composition with the approved reservation helper. These are persistence
tests using synthetic offer fixtures, not Approval API or driver acceptance E2E.

No approval entity/migration has been added to AppModule's automatic startup lists:
that module currently uses migrationsRun=true and optional schema synchronization.
Controlled startup registration is still pending; the API now implements same-transaction
manual writer integration. No business migration, runtime activation, assignment, payment,
broker operation or provider inference was performed. The test schema is retained;
owned test receipt/offer rows are cleaned. Rollback uses the migration down method
only after reviewing/removing any retained receipts in the isolated test database.

### Shipment-unit reservation component

`src/dispatch/shipment-unit-reservation.ts` now requires an active READ COMMITTED
transaction and locks existing `dispatcher_orders` rows in parent UUID order. Missing
parents, cancelled local orders, active unit overlaps and pending add-on claims fail
closed. Legacy order-wide reservations conflict with any selected unit of that parent.
Lock waits are bounded to three seconds; lock timeout/deadlock/serialization failures
return a conflict without automatic retry. Distinct free units of one parent remain
dispatchable after serialized validation. No schema change or backfill is performed;
an order without its local bookkeeping row cannot be offered.

`persistNewManifest` (auto/retry) and `manualAssignOrder` validate reservations inside
the manifest/stops transaction. All three add-on creation paths share
`persistReservedAddonOffer`, which also locks and rechecks the target manifest version,
status, pairing and offer expiry. Initial/add-on acceptance participates in the same
parent protocol, excluding only its own existing reservation. HTTP/solver preflight
stays outside these transactions. The old process queue remains an optimization and
is not the cross-instance safety boundary. This protects writers using this protocol;
it does not introduce a database uniqueness constraint against arbitrary direct SQL.

Explicit `test/shipment-unit-reservation.postgres.cjs` verification ran on the marked
private `agent_e2e_business_producer` database as non-superuser
`agent_business_runtime`, using two service instances with separate DataSources.
Eleven auto/manual/retry/add-on writer races retained one claim each. A deterministic
second connection waited on a PostgreSQL lock and observed the committed winner;
rollback, disjoint units, missing/cancelled parents, reversed lock input, stale add-on
version and real lock timeout checks passed. HTTP preflight data is a fixture in these
transaction tests; this is not Human Approval or driver acceptance E2E. Fixture rows
are cleaned afterward. No business service was restarted or assigned a shipment.

## Optional VRP advisory and reasoning integration (2026-10-17)

This section supersedes earlier statements that simulation/reasoning are absent only
for the reviewed optional runtime wiring. It does not authorize activation or database
operations. `AgentVrpSimulation` reads one exhausted STANDARD parent and up to ten
physical units, considers at most three alternative pairs, requires OR-Tools/OSRM
provenance and packing, then re-reads eligibility/reservations before retaining a
120-second advisory snapshot. It provides no dispatch writer or execution capability.

`AgentReasoningRunner` uses the existing OpenRouter model/provider contract and strict
local output validation. `AgentRunRepository` reserves budget and inserts an admitted
attempt transactionally before HTTP under worker/run/day locks; unresolved attempts
remain consumed. `AgentDecisionRepository` binds successful rankings to a completed
attempt fingerprint and simulation evidence. Tests using transaction doubles do not
prove PostgreSQL concurrency or real broker/service interoperability.

Host simulation requires `AGENT_VRP_SIMULATION_ENABLED=true`, explicit Location/Routing
origins and an internal API key. Reasoning additionally requires LLM enabled and
`AGENT_LLM_LIVE_APPROVED=true`; the existing Agent/runtime opt-ins still apply. Defaults
remain disabled, and the existing migration lists/automatic-execution settings are
unchanged. No Human Approval or C1–C8 business dispatch behavior is changed.

Gemini `gemini-3.5-flash-lite` is available only through the existing standalone smoke
CLI and its internally built synthetic fixture, never production model admission.
Dry-run reads no API key; live smoke needs separate approval and performs one request
without retry. Gemini Free Tier is not ZDR, and OpenRouter privacy filters stay intact.
See `docs/dispatcher-agent-llm-readiness.md` and
`docs/dispatcher-agent-vrp-simulation-report.md` for configuration and limitations.
RabbitMQ Event Registry: no-op; no event, consumer, exchange or binding is added.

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

- C7 HTTP auto-plan boundary (2026-10-13): `POST /api/v1/dispatch/auto-plan`
  uses `DispatcherAuthGuard`. Missing, malformed, expired or invalid JWTs return
  401; authenticated callers without DISPATCHER/SUPER_ADMIN return 403.
- `HttpAutoDispatchPlanRequest` permits only `zoneId`, `maxOrders`, `orderIds`;
  unknown fields (including `orders`/`vehicles`) and invalid field types return
  400. Existing hint handling is unchanged; this fix adds no new selection policy.
- `planAutoDispatchFromHttp` loads eligible candidates via `gatherCandidateOrders`
  from Order Service and persisted dispatch reservations before invoking the
  internal planner. It never accepts client business snapshots. Internal
  `AutoDispatchPlanRequest` snapshot callers remain supported for event/recovery
  workflows; that contract must never be bound to an HTTP endpoint.
- Gateway mapping is unchanged (existing `/dispatch` proxy); RabbitMQ contracts
  and registry are unchanged (no-op). C7 tests use a minimal offline Nest module,
  mocked Order Service/repositories and no AppModule, DB or scheduler startup.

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

## C3 escrow acceptance and recovery

- Initial and addon acceptance use `EscrowAcceptance` and the single new table `escrow_acceptance_operations` (migration `1760000000002`). Register the entity and migration in AppModule; do not start AppModule merely to validate this change because migrations/schedulers run at startup.
- Claim a durable UUID operation under the manifest row lock before any Payment call. A partial unique index permits only one HOLDING/COMPENSATING operation per manifest; a second index permits only one COMPLETED operation per offer/kind.
- `hold-batch` carries `operationId` and returns `{operationId, reservations:[{holdKey,reservationId,ownerOperationId}]}`. Require ownership of every reservation before assignment. Stable `ESCROW-HOLD:{manifestId}:{orderId}` keys remain shared with Order Service.
- Perform Fleet/Order eligibility checks outside transactions, including revalidation after hold. Commit business acceptance and operation COMPLETED atomically; retain initial CAS and addon offer/manifest/stop locks/version checks.
- Compensation cancels the entire operation, not an arbitrary shared reservation. Send `operationId`, all saved hold keys, and known reservation IDs. An uncertain hold response is recovered by operation ownership without guessing reservation IDs. Re-read the operation after commit errors; never compensate COMPLETED acceptance.
- Recovery runs every 15 seconds, processes at most 20 stale rows, and compensates interrupted HOLDING operations after a 60-second lease. Failed compensation remains COMPENSATING with `lastError` and a 30-second retry lease; it blocks another acceptance on that manifest. Payment RPCs time out after 10 seconds and never run under local DB locks. Completed retries return persisted state without another hold/refund/event.
- Payment cancellation fences late holds from the old operation even if release arrives first. Recovery can run on multiple instances because row locks and Payment operation idempotency enforce ownership; the per-process cron guard only prevents overlapping local work.
- Roll out Payment support before enabling the new Dispatcher acceptance flow. Legacy reservations with no owner are never adopted or auto-refunded; reconcile those during rollout. Post-acceptance RabbitMQ/Fleet delivery durability remains the existing separate workflow (C8), outside C3.
- Tests use deterministic offline repository/transaction doubles. PASS does not verify PostgreSQL locking, unique indexes, migration execution or rollback on a real database.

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

## Agent C3 migration and persistence plan (2026-10-10)

C2 was accepted; C3 currently has STEP 1 planning authorization only. Consult
`.agents/C3_AGENT_MIGRATION_PERSISTENCE_PLAN_2026-10-10.md` before proposing implementation.
Do not import AppModule or add Agent entities/migrations to its automatic startup path.
A future owned test harness must disable synchronize, migrationsRun, dropSchema and
installExtensions: installed TypeORM 1.1.0 can otherwise issue extension DDL on initialize.
Never accept business environment credentials or a supplied URL as disposable proof.

Proposed amendments are receipt case/run/generation composite binding, typed SQL audit
details and internal case-only retention action auditing. They are not implemented or
approved by the accepted C2 baseline. Metadata remains ten tables/12 FKs/9 UNIQUEs/73
CHECKs/27 indexes until a targeted contract amendment is approved. C3 storage primitives
are distinct from C4 worker/recovery orchestration and C6 application registration.

850 nonintegration tests in 32 suites and static checks pass again; PostgreSQL behavior,
permissions, quota/lease races and disposable ownership remain unverified. No migration,
connection, repository code, Docker startup, business change, dependency change or Git
commit/push. Proposed C2 checkpoint excludes C3 docs/hunks. Event Registry: no-op.

### C3 refined authorization gates (2026-10-10)

The user accepted G1/G2/G3 design principles and installExtensions=false, synchronize=false,
migrationsRun=false, dropSchema=false. No implementation/execution is authorized yet.
The refined C3 plan enumerates the first five-file G1 metadata-only component and exact
audit entity/mapper/spec refinement scope. Eight typed event CHECKs (including the
internal case-only retention action) would yield 81 CHECKs; triple generation binding
would yield 10 UNIQUEs. Current C2 metadata remains 73 CHECKs/9 UNIQUEs until approved
component edits. Existing seven audit shapes and C1 public contracts stay unchanged.

Approve offline metadata, offline DDL, owned disposable setup and actual PostgreSQL
execution separately. No source approval grants a connection or migration run.
Checkpoint preparation lists exact C2 paths/content hashes and excludes C3 docs/hunks;
index remains empty, no commit/push. Documentation refinement does not rerun or upgrade
the preceding 850-test baseline into database proof. No runtime change; live inference
remains blocked and disposable PostgreSQL unverified. Stop for review. Event Registry: no-op.

### Agent C3.0/G1: approved offline generation FK refinement (2026-10-10)

Local C2 checkpoint `91730d7a46c18790396337b7440915705c0d1053` contains only the verified
32-file manifest and two C2-only shared-doc snapshots (34 paths). C3 artifacts/hunks
remain outside it. No push. The user authorized exactly five G1 source/spec edits and
required documentation updates; no next component is authorized.

AgentRun retains all old keys and adds `uq_agent_runs_case_id_generation` on
(case_id,id,generation). Receipt's existing named `fk_agent_admission_receipts_case_run`
now binds (case_id,run_id,admitted_generation) to that full key. Required source columns,
RESTRICT and bigint strings remain unchanged. Do not remove the old case/id unique:
AuditLog's optional two-column FK still references it. Graph totals after G1 are
10 PKs/12 FKs/10 UNIQUEs/73 CHECKs/27 indexes; planned G2/G3 checks are not implemented.

Offline tests verify positional pairs before comparing complete mappings, reject an
independently reversed target pairing in the metadata oracle, preserve column identity,
nullability/types and all old keys, and keep no-cascade/eager/default/network checks.
51 focused tests and 854 full nonintegration tests pass (32 suites, four added tests).
C1 remains 111, C2 is 562, regression remains 181. Compile/lint/format/whitespace pass.

These tests use existing offline metadata fixtures only, never initialize a DataSource.
No migration/factory/connection, Docker, AppModule, mapper/public schema, business,
repository/worker/provider changes. Actual SQL rejection, referenced-key DDL ordering,
NULL behavior and transactional concurrency remain separately gated and UNVERIFIED.
No G2/G3/DDL/disposable setup. Live inference remains BLOCKED_LIVE_INFERENCE.
Stop for G1 review; Event Registry: no-op.

### Agent C3.0b/G2: approved audit scalar SQL declarations (2026-10-10)

Seven event-specific named CHECKs in agent-audit-log.entity.ts supplement the existing
seven checks. They retain CASE_REGISTERED, RUN_ADMITTED, RUN_STATE_CHANGED,
BUDGET_RESERVED, MODEL_ATTEMPT_RECORDED, RETENTION_HOLD_CHANGED and ADMISSION_REPLAY;
RETENTION_ACTION is not implemented. Internal AGENT_AUDIT_SCALAR_CHECKS exports pure
fixed-key SQL strings for decorators/tests, without configuration or infrastructure.
Production mapper and C1 contracts remain unchanged.

Each expression bypasses other events explicitly, uses an object CASE before JSONB
subtraction, enforces required/exact keys and typed scalar conditions, then IS TRUE
to reject UNKNOWN. The generic exact-key check's object guard is strengthened likewise.
Numeric JSONB extraction casts are inside type-guarded CASE, never an AND cast;
generation also requires lexical bounds before conversion. Integers use trunc equality,
so JSONB normalized 1.0 has the same mathematical integer semantics as backend number 1.
Dates/UUIDs/costs use strict regex, preserving pinned nil/max UUID/year-0000 behavior.
No implicit string-to-number coercion, backend truncation or SQL fingerprint ordering.

Model/provider allowlists, nullable actual/usage/cost, usage sums and outcome/reason/cost
policy match existing backend validation. Completed attempts do not require reported
usage. Timeout/unknown/admitted events cannot claim provider usage; nonzero observed
cost is only policy-error metadata and never permits paid requests.

Graph: 10 PKs/12 FKs/10 UNIQUEs/80 CHECKs/27 indexes. 188 focused and 934 full tests in
32 suites pass (80 new: 29 offline metadata/lexical and 51 backend fixture tests).
Compile/lint/format/whitespace pass. Offline lexical tests do not establish PostgreSQL
evaluation, planner behavior, constraint execution or regex equivalence. Mandatory
future disposable tests must execute all valid/invalid/missing/null/bypass cases and
verify actual target version/numeric/UTF-8 behavior. SQL does not replace authorization.

Four permitted source/spec files changed; mapper production and all other entities
remain intact. No migration, DataSource/factory, initialization, Docker/DB, AppModule,
business, repository/worker/provider or live inference changes. No commit/push for G2;
prior checkpoint remains 91730d7. Stop for G2 review, not G3. Event Registry: no-op.


## Agent C3.0b/G3: internal retention audit metadata (2026-10-10)

G3 adds only the internal RETENTION_ACTION event at schemaVersion=1. Existing seven
codes and their payload semantics remain unchanged. The audit entity and pure mapper,
their two specs, and the C2 readiness spec are the five source files changed. No public
C1 schema, HTTP API or RabbitMQ domain event changes. Event Registry: no-op.

Strict details contain operationId (UUID), action, target, evidenceCount, attemptCount
and deletedRowCount. CONTENT_PURGE/EVIDENCE requires evidenceCount 1..1000 and the other
counts zero; CONTENT_PURGE/MODEL_INPUT requires attemptCount 1..1000 and the other counts
zero; HISTORY_DELETE/RUN_HISTORY requires deletedRowCount 1..1000 and the other counts
zero. No-op success events, unknown fields, sensitive payloads and coercion are rejected.
The mapper uses strict discriminated unions for event and target. The named
ck_agent_audit_log_retention_details CHECK uses the existing event-bypass/object/exact-key
IS TRUE wrapper, UUID lexical validation, CASE-guarded numeric conversion, integer bounds
and the same three action branches. UUID equality uses case-insensitive canonical text
without casting untrusted text to uuid. case_id is required and run_id must be NULL.

operationId equals the audit PK UUID. Future repositories must allocate one stable UUID
per case-scoped action and retain it across retries; a multi-case cleanup batch must not
reuse one audit UUID for all cases. This component validates identity equality but does
not generate identities or implement atomic/idempotent cleanup. It adds no target run or
evidence FK. Existing optional composite Run FK remains for other event types. Audit
history remains occurred_at + 90 days, without read/replay extension. Expiring retention
audit rows is bookkeeping: future cleanup must not emit retention events recursively.
Atomic action+audit, actual row counts, eligibility, permissions and concurrent cleanup
remain future transactional repository responsibilities. Old readers reject the new
internal code; upgrade readers before enabling future writers.

Verification: 278/278 focused tests in three suites and 1024/1024 full nonintegration
tests in 32 suites, up 90 from G2's 934. The additions include all 48 binary count/action/
target combinations, upper/invalid bounds, missing/null/unknown/sensitive fields, required
case, null run, UUID equality, serialization, immutable semantic comparison and retention
clock checks. C1 remains 111, Agent C2/G1/G2/G3 totals 732, Dispatcher regression 181.
TypeScript --noEmit, Agent ESLint/Prettier and tracked/untracked whitespace checks pass.
Metadata totals: 10 PK, 12 FK, 10 UNIQUE, 81 CHECK, 27 indexes (AuditLog: 15 CHECKs).
Existing offline metadata fixtures are reused without initialization; none were created
for G3. SQL parsing, CHECK NULL/UNKNOWN execution, FK enforcement, SQL permissions and
concurrency are UNVERIFIED on PostgreSQL. Metadata tests assert declarations only.

No migration, database connection, Docker, DataSource creation/initialization, AppModule,
cleanup worker/repository, routing or business changes. No commit/push. Existing G1/G2
working-tree changes are retained; HEAD remains checkpoint 91730d7. No scope deviation.
BLOCKED_LIVE_INFERENCE remains. Stop after G3 for review before C3.1 Target Guard.


## Agent C3.1a: pure disposable-target guard (2026-10-11)

C3.1a adds `dispatcher-service/test/agent-postgres/target-contracts.ts`,
`target-guard.ts` and `target-guard.spec.ts`. These files are outside the runtime build
and reuse the installed exact Zod version. No dependency, package script or G1/G2/G3
source changes were made. Tests use an explicit Jest rootDir override to include the
harness directory; default package tests still discover only src tests.

The guard accepts an unknown value with exactly three keys: creationRecord, inspection
and request. All three are descriptions; none establishes trusted provenance. The future
C3.1b adapter must generate the nonce, marker token and ephemeral credentials privately,
create and retain the exact container/image/network IDs, and acquire complete real
inspection observations itself. Callers must not supply the creation record or replace
an inspected snapshot with JSON. Unknown input fields are rejected, including verified,
DATABASE_URL, password and unsupported DataSource options. Environment overrides must
be empty. Environment values are represented only by digests, with exact allowlisted
names and matching inventories. Digests must never be logged; the adapter must hash all
observed values without filtering unknown names, never import production configuration,
and explicitly isolate launch environment from inherited secrets. Pure tests do not
prove that a real launcher or inspection adapter follows these rules.

The strict contract binds nonce and labels to an exact 64-hex container ID, pinned image
ID, owned internal bridge network, database/user, a single 127.0.0.1 mapped TCP port and
nonce/token ownership marker. Network mode/attachment must match the created network
and container, without shared attachments. No host binds, named/anonymous volumes,
volumes-from, secrets, privileges, added capabilities, devices, external host overrides
or shared PID/IPC modes are accepted. The initial storage profile allows one bounded
64 MiB..1 GiB tmpfs at /var/lib/postgresql/data; no disk volume fallback is possible.
This is a proposed narrow inspection profile, not a claim that an unverified PostgreSQL
image or Docker environment supports it. Other PGDATA/image environment layouts require
review before setup. Inspect normalization must preserve extra bindings/mounts/networks
and unsupported security fields so they cannot be silently dropped before validation.

The container-level marker is a pre-connection ownership observation, not the later
PostgreSQL harness marker table. C3.1b must establish the marker's acquisition/provenance
and then separately bootstrap and probe current_database/current_user, database marker,
UTF8, version, timezone and Agent namespace. Guard agreement is insufficient for SQL.
The pure function returns an immutable CONSISTENT_NOT_VERIFIED or REJECTED result with
connectionAuthorized=false in both branches. It returns no URL, credential, identity,
DataSource options, verified-target constructor or capability. Error classifications
are closed: INVALID_CONTRACT, CONTAINER_MISMATCH, OWNERSHIP_MISMATCH,
DATABASE_IDENTITY_MISMATCH, PORT_MAPPING_MISMATCH, MARKER_MISMATCH,
ENVIRONMENT_MISMATCH. Parser issues, stacks, causes and hostile getter messages are
not exposed. There is no target fallback.

The four required explicit flags remain synchronize=false, migrationsRun=false,
dropSchema=false and installExtensions=false. Unknown options and missing, true,
string or null flags are rejected. This contract does not create a DataSource or prove
startup behavior; real privilege/startup tests remain gated.

Verification completed: 88 focused pure tests; full 1112/1112 tests PASS in 33 suites,
up 88 tests and one suite from the accepted 1024/32 baseline. Existing C1 (111), Agent
C2/G1/G2/G3 (732), Dispatcher regression (181) and metadata graph (10 PK, 12 FK,
10 UNIQUE, 81 CHECK, 27 indexes) remain unchanged. TypeScript --noEmit, Agent/harness
ESLint and Prettier pass. Import-isolation mocks forbid infrastructure/configuration,
filesystem and shell module imports; a process.env proxy rejects secret-field access
while loading/evaluating the pure guard. All fixtures contain synthetic identities and
digests only. Tests cover wrong IDs/nonces/labels, database/user, host/port, nonloopback
bindings, unexpected mounts/volumes/secrets/network attachments, missing/forged marker,
unsafe flags/options, environment contamination, duplicate/missing inventories,
unknown fields, trailing newlines, redaction, bounded results and hostile getters.
Even a fully matching forged fixture returns no connection authorization.

Before C3.1b, review and approve the real observation adapter, private creation record,
image version/digest and PGDATA profile, isolated launch environment, marker provenance,
owned network/port/storage behavior, probe sequencing, teardown ownership checks and
in-process capability issuance after verification. The issuer must be private and use
runtime membership validation rather than public constructors or unchecked casts.
Reinspect ownership immediately before privileged actions to address stale observations;
a mismatch aborts without another target. Real Docker/PostgreSQL identity, ownership,
loopback reachability, marker authenticity, permissions and TOCTOU handling remain
UNVERIFIED. No C3.1b execution or capability issuer exists in C3.1a.

Tracked/untracked whitespace checks pass. HEAD remains C2 checkpoint 91730d7, index
empty; existing G1/G2/G3 changes and two planning documents are preserved. No commit/push,
Docker command, database connection, migration, DataSource initialization, AppModule,
repository, worker, business/routing or OpenRouter changes. BLOCKED_LIVE_INFERENCE
remains. Event Registry: no-op. No scope deviation; stop after C3.1a for review.


## Agent C3.1b STEP 1: owned PostgreSQL harness plan (2026-10-11)

The detailed proposal is `.agents/c3-1b-owned-postgres-harness-plan-2026-10-11.md`.
It is PLAN ONLY and changes no harness/source implementation. Accepted C3.1a remains
88 focused tests and 1112 total tests in 33 suites; no tests were rerun for this
documentation-only update. Metadata remains 10 PK, 12 FK, 10 UNIQUE, 81 CHECK, 27 indexes.

The proposed adapter uses fixed local Docker Engine HTTP routes through a reviewed
socket/named pipe, without CLI/shell interpolation, caller inspection or DOCKER_HOST.
Private session creation records bind nonce, exact IDs, profile, ephemeral credentials,
boot identity and marker. Raw inspection policy precedes normalization; labels/ports/
mounts/network/environment cannot be synthesized from expected values. C3.1a outputs
still confer no authorization. External ownership precedes private SQL bootstrap/probes;
SQL database/user/UTF8/timezone/version and a separate harness marker must then match.
Opaque capability membership is private and revocable; CONNECT is distinct from future
single-use MIGRATE permits. C3.1b's migration manifest is empty. Fresh same-connection
revalidation reduces TOCTOU but does not defeat a hostile privileged local daemon/host.
Teardown re-inspects exact owned IDs, performs no volume deletion/prune/DROP DATABASE
and fails closed on uncertainty.

A provisional Linux/amd64 PG17.11-bookworm digest/config-ID tuple is recorded from
Official Image metadata. PGDATA /var/lib/postgresql/data fits C3.1a, whereas PG18+
requires an approved layout revision. Deployment PG version and actual Docker daemon/
image/tmpfs/internal-network/loopback behavior remain UNVERIFIED. Four DataSource flags
stay explicitly false. Runtime AppModule/dotenv/business configuration remain forbidden.
The plan separates offline component implementation, disposable setup and later
migration execution gates. No Docker/container, PostgreSQL, migration, DataSource,
repository, business/provider change or commit/push occurred. BLOCKED_LIVE_INFERENCE
remains. Event Registry: no-op. Stop at C3.1b STEP 1 for review.


## Agent C3.1b B1: immutable image profile and pure descriptions (2026-10-11)

B1 is implemented offline only. New files are
`dispatcher-service/test/agent-postgres/postgres-image-profile.ts` and its paired spec.
`target-contracts.ts` has additive pure description schemas; `target-guard.ts` and its
spec remain unchanged. All harness files remain excluded from the runtime build.

The deep-frozen provisional profile pins postgres:17.11-bookworm, Linux/amd64, and the
three distinct OCI index, platform manifest and config image identifiers recorded in
the approved plan. Pull reference uses the platform manifest; config ID is never used
as a manifest or vice versa. The candidate fixes PGDATA /var/lib/postgresql/data,
one 512 MiB tmpfs, container memory 2 GiB, one CPU (NanoCpus=1000000000), PID limit 128,
restart policy no, Engine minimum 28.0.0, an internal session-owned bridge and one
loopback TCP5432 publication with daemon-assigned host port. These CPU/PID defaults
instantiate the bounded values approved for B1; they are not runtime measurements.

`ProvisionalPostgresProfileSchema` accepts exactly this candidate's closed descriptive
policy, not raw Docker HostConfig. Unknown fields, URL/credential/profile overrides,
floating tags, digest/platform substitutions, binds/volumes/init scripts/WAL mounts,
additional ports, external networking and unsafe options are rejected.
`PostgresProfileRequestSchema` permits only the exact profileId. The frozen constant
and any parsed/cloned description are not authority. No Docker create payload, version
probe, pull or inspection adapter was implemented. Actual raw Docker HostConfig/default
normalization and privilege/execution option coverage must be verified by B2, rather
than inferred from this descriptive schema.

Additive `TargetBootDescriptionSchema` records daemon identity separately from
`daemonBootInstance=UNVERIFIED`, container ID, start timestamp, PID and restart count.
Daemon ID alone does not identify a daemon boot; B2 must establish fresh observation
and supported restart-detection behavior. `TargetProvenanceDescriptionSchema` contains
claimedSource (MOCK/REAL_DOCKER_API), nonce, monotonic capture time and boot description;
parsing REAL_DOCKER_API never makes a caller claim trusted.
`TargetPhaseDescriptionSchema` separates NEW/RESOURCE_CREATED, external verification,
CONNECTABLE, DB_VERIFIED and terminal/closing descriptions with appropriate nullable
observation/role fields. It is not a state-transition executor or freshness validator.
`TargetDatabaseRoleDescriptionSchema` distinguishes bootstrap superuser from probe and
future migration non-superuser roles without granting migration rights.
`TargetPermissionDescriptionSchema` distinguishes CONNECT from FUTURE_MIGRATE but
requires issued=false. Every phase/permission/profile description has false connection
and migration authority. No public constructor, capability issuer or unchecked cast
confers rights. Actual private lifecycle/membership/authorization belongs to B3/B4.

Verification: 117 B1 tests and 88 unchanged C3.1a tests pass (205 focused tests in two
suites). Full suite: 1229/1229 PASS in 34 suites, up 117 and one suite from 1112/33.
C1 111, C2/G1/G2/G3 732 and Dispatcher regression 181 remain unchanged. Metadata stays
10 PK, 12 FK, 10 UNIQUE, 81 CHECK, 27 indexes. TypeScript --noEmit, Agent/harness ESLint,
Prettier and tracked/untracked whitespace pass. Negative tests cover exact/swapped IDs,
tag/platform overrides, invalid PGDATA/resources/mount/network/ports, unknown/sensitive
fields, malformed phase/boot/provenance/roles, immutable nested structures and no
privilege escalation. Import isolation forbids infrastructure modules and uses an
environment proxy to catch configuration/secret access. No tests establish a real
Docker or PostgreSQL fact.

Deployment PostgreSQL version, local daemon/API/boot behavior, image availability,
Docker Desktop Linux/amd64, effective tmpfs and internal-network loopback reachability
remain UNVERIFIED. B1 preserves the four existing false DataSource safety flags and
C3.1a connectionAuthorized=false behavior. No dependency, AppModule, migration,
DataSource, database connection, Docker call, role/schema/marker creation, business or
provider change. No B2-B5 implementation, commit or push. BLOCKED_LIVE_INFERENCE remains.
No scope deviation. Event Registry: no-op. Stop after B1 for review.

## C3.1b/B2 Docker Observation Adapter — offline implementation (2026-10-11)

B1 was accepted by the user; B2 authorizes exactly four new files under
`dispatcher-service/test/agent-postgres/`: `docker-engine-adapter.ts`,
`docker-engine-adapter.spec.ts`, `docker-inspection.ts` and
`docker-inspection.spec.ts`. B1/C3.1a/G1/G2/G3, public contracts, dependencies and
business source are unchanged. This section supersedes earlier "B2 not implemented"
status only for offline code. No real Docker observation has been made.

### Transport contract and fixed routes

The production entry point creates its transport internally and accepts no options,
URL, context, socket override, caller inspection, transport injection or generic
request. Imports and construction perform no I/O. It uses Node HTTP against the
fixed Windows pipe `\\\\.\\pipe\\docker_engine` or Linux `/var/run/docker.sock`, with
GET only, agent=false and no inherited credentials/proxy routing. All inherited
DOCKER_HOST/CONTEXT/CONFIG/TLS_VERIFY/CERT_PATH/API_VERSION keys are rejected,
case-insensitively, without reading their values. There is no endpoint fallback.

| Public observation | Fixed Engine route |
| --- | --- |
| getVersion | /version |
| getInfo | /v1.48/info |
| inspectProfileImage | /v1.48/images/<approved config image ID>/json |
| inspectContainer | /v1.48/containers/<full recorded ID>/json |
| inspectNetwork | /v1.48/networks/<full recorded ID> |
| readOwnershipMarker | /v1.48/containers/<full ID>/archive?path=%2Ftmp%2Fvector-agent-ownership.json |

Version preflight precedes every versioned request; Engine >=28.0.0 and a supported
API range containing 1.48 are required. Full container/network IDs are lowercase
64-character hex, validated before requests. Every individual request has a 5000ms
total deadline (not an idle-only timeout); version preflight plus observation can
take two bounded requests. JSON bytes are capped at 1048576 and archive bytes at
16384, including declared-length and streaming checks. Non-2xx, unsupported content
type/encoding, invalid length, truncated/aborted response, transport error,
unsupported API, invalid UTF8/JSON and invalid observation return closed sanitized
codes. No redirect, retry or alternative daemon is used. Raw bodies and caught
provider messages are never logged, stringified or returned.

### Raw validation and normalization

| Raw object | Enforced offline predicate |
| --- | --- |
| Version/info | Linux amd64/x86_64, minimum Engine/API compatibility, expected daemon ID, inactive Swarm; daemon boot remains UNVERIFIED |
| Image | Distinct pinned artifact and config identities; exact config ID/platform, entrypoint/Cmd, reviewed six default env values, volume/port declarations |
| Container | Exact ID/image/creation timestamp/nonce/default hostname, running state; valid StartedAt/PID/zero RestartCount; optional stored boot fingerprint must match |
| HostConfig | Closed policy with required safety fields; exact resource/restart/network bounds; no binds/volumes-from/capabilities/devices/extra hosts; unsupported execution/security fields fail closed |
| Ports/network | Exact matching observed 5432/tcp->127.0.0.1 host port; no extra ports/IPv6 exposure; one owned internal local bridge and exactly one recorded container attachment |
| PGDATA mount | Actual Mounts shows one writable tmpfs at PGDATA with no source; inspected HostConfig mount specifies exactly 512 MiB; missing size/type/destination is rejected |
| Environment | Complete inventory, duplicate/unknown names rejected; generated DB/user/PGDATA values and all value digests match the supplied description; values/password are not returned |

Core raw fields are mandatory; no expected-profile value fills a missing field.
Known omitted optional API1.48 neutral fields are allowed only as explicitly
declared in the closed HostConfig/config schema; present unsafe values are rejected.
Known Go null empty lists normalize to empty arrays only after validation.
Optional masked/readonly paths, if present, must match Moby28 defaults. Unknown
Config/HostConfig/mount policy fields are rejected. Top-level API informational
metadata may be ignored; it does not contribute safety proof. Empty normalized
secrets reflects the validated closed environment/config/mount policy, not a
purported Docker `Secrets` field. The API mount size is inspected configuration,
not a kernel measurement of effective memory accounting.

### Marker archive policy

Pure encode/decode handles exactly `/tmp/vector-agent-ownership.json`, with a
single basename member `vector-agent-ownership.json` in ustar format, mode0600,
uid/gid0, bounded regular-file JSON content and zero padding/end blocks. Decode
validates checksum, numeric fields and metadata; rejects links, traversal,
duplicate members, PAX/GNU extensions, prefix/unknown metadata, truncated/oversized
archive and invalid UTF8/JSON. Marker schema is reused from C3.1a and rejects
credentials, unknown fields and malformed identity. There is no host extraction,
container write or authority issuance. Marker identity still must match the private
creation record through the future trusted flow.

### Verification and boundaries

B2 focused: 248/248 PASS in two suites. C3.1a+B1+B2 focused: 453/453 PASS
in four suites. Full C1/C2/G1/G2/G3/harness plus Dispatcher regression:
1477/1477 PASS in 36 suites, +248 tests and +2 suites versus 1229/34.
C1=111; C2/G1/G2/G3=732; Dispatcher regression=181; C3.1a=88; B1=117; B2=248.
TypeScript --noEmit, Agent/harness ESLint and Prettier pass. Metadata remains
10 PK / 12 FK / 10 UNIQUE / 81 CHECK / 27 indexes. All B2 HTTP tests mock
node:http at the module boundary; there is no exported test transport injection.
The existing Dispatcher suite still attempts unavailable localhost RabbitMQ;
these legacy warnings are not Docker/PostgreSQL verification.

Docker Desktop endpoint compatibility, actual raw default/omitempty shapes,
RepoDigests behavior after platform-digest pull, local artifact availability,
Engine boot detection, actual tmpfs memory accounting, archive metadata and
internal-bridge loopback reachability remain UNVERIFIED. Strict policy deliberately
fails closed on incompatible raw shapes; no relaxation or missing-field inference.
Synthetic normalization matches unchanged C3.1a but grants no provenance, CONNECT
or MIGRATE permission; every result has connectionAuthorized=false.

B3 remains a separate approval gate: private creation records/nonces/credentials,
owned creation lifecycle, monotonic freshness and boot binding, mutex/teardown,
capability membership/expiry/revocation, phase-aware stopped-container verification
and marker writing must be designed and reviewed before implementation. The B2
running-only predicate cannot authorize teardown. No real setup is authorized by
these offline tests; B4 SQL probes and B5 real-environment tests remain separate.
No Docker CLI/API execution, PostgreSQL connection, DataSource, migration, runtime
registration, repository, provider call, commit or push. BLOCKED_LIVE_INFERENCE
remains. Event Registry: no-op. Stop after B2 for user review.

## C3.1b/B3a Private Session and Capability Foundation (2026-10-11)

User approved B2 and authorized B3a offline only. Exactly four new files:
`test/agent-postgres/owned-postgres-harness.ts`, its paired spec,
`test/agent-postgres/target-capability.ts`, its paired spec. B2/B1/C3.1a,
G1/G2/G3, public C1 contracts and business source remain unchanged. B3b mutations,
B4 SQL and B5 real environment are not authorized or implemented.

### Private session and lifecycle

The public factory accepts no arguments/options. Caller nonce, password, IDs,
URL, inspection or verified claims are rejected before entropy allocation.
Three independent randomBytes(32) allocations hold the 256-bit nonce, independent
marker token and ephemeral password entropy in private buffers. No record, secret
or raw observation is returned. Buffers are zeroed/references cleared on close,
revoke/expiry; partial entropy allocation is zeroed on generation failure.
This is controlled buffer cleanup, not a guarantee of OS-level secure erasure.

Session/core ownership is module-private with WeakMap membership and private
fields. No Docker resource IDs are admitted in production B3a: their future source
must be exact successful creation responses, never caller claims. The private
attestation map has no production producer/setter. No caller-supplied record can
advance state. A stable identity fingerprint is distinguished from a boot
fingerprint first admitted at EXTERNAL_VERIFIED; subsequent gate receipts must
match both. Real canonical record/boot construction and acquisition are B3b/B4 work.

Allowed gate order: NEW -> RESOURCE_CREATED -> EXTERNAL_VERIFIED -> CONNECTABLE
-> DB_VERIFIED. Each promotion requires a single-use private receipt bound to the
exact session and target phase, with finite monotonic capture time no more than
1000ms old and no future timestamp. SQL/external gates cannot be skipped.
Illegal transitions, stale/wrong proof or identity/boot mismatch revoke.
REVOKED never returns to a trusted phase; CLOSED is terminal.
Public close/revoke are separate explicit terminal paths; no public advance API.

A fixed 120000ms harness startup/session deadline is anchored at creation using
performance.now, never reset by progress/retry/read. This is separate from the
Agent run's 90-second deadline and 120-second worker lease. Clock rollback,
non-finite time or clock exception fail closed. Expiry is checked at operation
admission; no background timer/worker or live connection cancellation is claimed.
Normal close moves through CLOSING to CLOSED because B3a owns no external resources.
Future B3b must replace that completion boundary with verified teardown; the current
foundation does not prove resource deletion.

### Capability model and concurrency

Production exports only the session factory and a denial/revocation boundary.
There is no capability constructor, generic mint, proof setter, SQL callback,
query client, DataSource or connection escape hatch. CONNECT always returns
SQL_PROOF_UNAVAILABLE; MIGRATE always denies. CONNECTABLE/DB_VERIFIED descriptions
are not connection rights, including when tests simulate those phases.

The module-private store models opaque frozen handles with private WeakMap entries.
Internal binding covers exact session identity, container/daemon/boot, database,
role/OID, SQL-proof object identity, permission, epoch and expiry <=30000ms capped
by the session deadline. Role/OID identity stays textual; no number coercion.
The production store has no SQL context/issuer. Only isolated test instrumentation
can exercise synthetic mint/membership; MATCHED_INTERNAL_ONLY still returns
connectionAuthorized=false and migrationAuthorized=false.

JSON serialization of a simulated handle throws a sanitized code; object spread,
structuredClone and separate module/session membership are rejected. A clone/serialized
object cannot transfer WeakMap authority. Separate VM/module tests model the
cross-process boundary; they are not actual child-process/environment execution.

Private FIFO mutexes serialize session promotion/admission and capability checks.
Session-to-capability is the lock order; capability code never awaits session locks.
Immediate close/revoke barriers prevent queued issuance/promotion from winning.
Revocation is idempotent and permanent, invalidates all scope handles through
closed state/epoch and clears secrets. Unknown operation/COMMIT outcome taints the
session as REVOKED/OUTCOME_UNKNOWN; no retry, resource adoption or broad cleanup.
There are no network operations to cancel in B3a.

### Offline tests and verification

B3a focused: 96/96 PASS in two suites.
C3.1a/B1/B2/B3a: 549/549 PASS in six suites.
Full unit/regression: 1573/1573 PASS in 38 suites (+96/+2 vs1477/36).
C1=111; C2/G1/G2/G3=732; Dispatcher regression=181; C3.1a=88;
B1=117; B2=248; B3a=96. TypeScript --noEmit, Agent/harness ESLint,
Prettier and tracked/untracked whitespace pass. Metadata stays
10 PK / 12 FK / 10 UNIQUE / 81 CHECK / 27 indexes.

Tests cover entropy/private exports, forbidden caller inputs, forged/reused/cross-session
receipts, gate skipping, monotonic freshness/deadline, identity and boot mismatch,
missing SQL proof, opaque handle cloning/serialization, separate maps, expiry/revocation,
issuance/close races, ambiguous outcome, sanitized provider/clock failures, partial
buffer cleanup and import isolation. Tests compile instrumented private classes into
fresh VM instances inside the spec files only; no test hook or mock attestation is
exported in production. VM assertions prove the model, not real acquisition.
Import tests forbid infrastructure modules and secret environment reads.
Existing Dispatcher RabbitMQ-unavailable warnings remain legacy behavior.

### B3b dependencies and fixed mutation inventory — NOT IMPLEMENTED

| Future operation | Fixed-purpose Engine route/policy |
| --- | --- |
| Create owned internal network | POST /v1.48/networks/create; exact labels/profile, retain full returned ID |
| Create stopped owned container | POST /v1.48/containers/create; fixed profile/network/env, exact returned ID |
| Start returned container | POST /v1.48/containers/<recorded full ID>/start |
| Write fixed marker | PUT /v1.48/containers/<ID>/archive?path=%2Ftmp&noOverwriteDirNonDir=1; exactly the bounded fixed marker member |
| Re-read marker | Existing B2 fixed GET archive; compare private nonce/token/identity |
| Stop owned running container | POST /v1.48/containers/<ID>/stop; bounded grace, fresh phase-aware ownership |
| Remove owned stopped container | DELETE /v1.48/containers/<ID>?force=false&v=false; retain image, no volume removal |
| Remove owned empty network | DELETE /v1.48/networks/<ID>; reinspect ownership and zero attachments |

B3b needs separately reviewed fixed mutation transport (no public method/path/body
injection), trusted creation-response producers, exact private creation records,
canonical stable identity/boot binding, monotonic observations, mutex-held action
admission and phase-aware running/stopped/partial-creation verification. Creation
outcome unknown/missing full ID must not retry/adopt/delete by labels or names.
Neither running-only B2 validation nor public consistency predicates prove teardown.

B4 must supply trusted SQL identity/marker and low-privilege-role proofs before any
CONNECT issuance path is added. An explicit owned-image startup TimeZone policy must
be reviewed against B2's strict Cmd/env acceptance before adding argv or environment
overrides. MIGRATE remains disabled without the later reviewed execution manifest.

Actual daemon/image/network/tmpfs/archive behavior, disposable DB ownership, SQL/role
proofs, real restart/TOCTOU races, connection cancellation and teardown remain
UNVERIFIED. No Docker request, PostgreSQL, DataSource, schema/role/marker creation,
migration, business/runtime change, dependency change, commit or push.
BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op.
No scope deviation. Stop after B3a; B3b requires user review.


## B3b prerequisite: B2 lifecycle-aware inspection refinement (2026-10-11)

The user approved this prerequisite separately. Implementation changes exactly four
existing B2 files under dispatcher-service/test/agent-postgres, plus required docs.
B3b owned resource creation/mutations and harness integration remain NOT IMPLEMENTED.
This section supersedes the preceding prerequisite's pending authorization status.

### Exact source scope

| File | Change |
| --- | --- |
| docker-inspection.ts | Factor shared raw container and network schemas/security comparisons; add lifecycle and empty-network predicates, strict expectations and pure initial Engine description |
| docker-inspection.spec.ts | Add phase/port/mount/boot/network/identity negative and positive fixtures; preserve running and single-attachment regression intent |
| docker-engine-adapter.ts | Add three fixed GET observations, private single initial daemon capture/pinning and fail-closed identity rechecks; no public generic transport |
| docker-engine-adapter.spec.ts | Mock-only lifecycle/initial identity/concurrency/forgery/redaction tests; explicit nine-method fixed inventory |

Existing image, Config, HostConfig, environment inventory/digests, resource limits,
identity/creation timestamp/labels, network mode, effective tmpfs and running boot
checks are reused. HostConfig extensions replace only the phase-specific publication
shape; unknown security fields remain rejected. Legacy validateRawContainerInspection
and validateRawNetworkInspection keep their RUNNING and one-attachment semantics.
B1/C3.1a/B3a/G1/G2/G3/C1, dependencies and business source are unchanged.

### Phase input/output descriptions

validateLifecycleExpectation is a strict phase union with exact required keys:

- STOPPED_BEFORE_START: complete recorded IDs/environment/creation time, port=NULL;
  no boot claim. Raw Status=created, Running=false, PID=0, zero start/finish times,
  RestartCount=0 and no error/exit/paused/restarting/dead/OOM flags. HostConfig must
  request exactly 127.0.0.1:daemon-assigned 5432/tcp (HostPort empty string), one
  configured 512 MiB tmpfs and fixed resource/network policy. Actual Mounts must be
  explicitly empty; observed Ports must be {} or exactly {5432/tcp:null}. Missing
  fields are rejected. Output has actualBinding=NULL and boot=NULL, never a made-up
  effective mount or published port.
- RUNNING: nullable port only for first discovery; a known port is compared exactly.
  Optional prior boot is compared on StartedAt/PID/RestartCount. The new lifecycle
  path retains the daemon-assigned publication request while requiring an actual
  single loopback binding, port 1024..65535, effective tmpfs and valid running boot.
  Output actualBinding and boot are derived from raw observation. Future B3b must
  retain these privately and supply the pinned port/boot for later checks. Legacy
  RUNNING entry point remains separate and unchanged for its already-bound request.
- STOPPED_AFTER_STOP: known port and prior boot required. Raw Status=exited,
  Running=false, PID=0, zero restart/error/exit flags; StartedAt must match prior
  boot and FinishedAt must be at/after StartedAt. Closed HostConfig/environment/
  identity/network validation remains mandatory, requested port remains pending,
  actual publication must be inactive and one exact inspected tmpfs remains required.
  Output boot=NULL and actualBinding=NULL; priorRunningBoot is explicitly historical,
  and stoppedAt is observed. A private stop receipt/provenance belongs to B3b, not
  this public pure predicate. An abnormal exit fails closed rather than relaxing
  identity/storage policy for cleanup.
- EMPTY_OWNED_NETWORK: strict input networkId/sessionNonce; required Containers is
  an explicit object with zero entries, not missing/null/list. Same exact ID/labels,
  local internal bridge, IPAM/options/IPv6/config policy as the original predicate.
  One/multiple endpoints, invalid representation and policy mismatches are rejected.
  The empty-network predicate also rejects unknown top-level fields and alternate
  endpoint/service/peer representations; bounded Name/Created metadata is allowed.
  Output is a descriptive empty endpoint list, not ownership or deletion authority.

All results remain bounded DockerResult descriptions with connectionAuthorized=false.
No capability, SQL proof, MIGRATE permit or mutation permission is issued. Parsed
expectations and synthetic observations never establish trusted provenance.

### Initial daemon capture and subsequent observation boundary

captureInitialDaemonIdentity accepts no caller input. It obtains /version and
/v1.48/info only through the fixed local adapter, validates Linux/amd64, supported
Engine/API and inactive Swarm, then pins the observed daemon ID in a private closure.
Concurrent initial callers share one capture promise; failures cannot repin/retry
against another daemon. A pure describeInitialEngineInfo helper is descriptive only.
getInfo(expectedId) remains the legacy comparison API and does not establish or
replace the internal initial pin. No caller-created raw inspection enters capture.

After capture, observations re-read supported Engine/info before target GET and compare
the private ID. Identity mismatch or unsupported info taints the adapter permanently;
late JSON observations also check that taint. Version and marker observations cannot
bypass a failed identity gate. New inspectLifecycleContainer/inspectEmptyOwnedNetwork
require initial capture. The original legacy methods remain usable without capture
for their old descriptive-only behavior; B3b must use the captured adapter flow.
DaemonBootInstance remains UNVERIFIED. ID equality cannot establish daemon boot,
prevent a privileged host replacement, or close all inspect/action TOCTOU windows.
Transport stays private, GET-only, fixed socket/routes, bounded/redacted and without
URL/CLI/remote fallback. Imports/construction perform no requests.

### Executed offline verification

- B2 focused: 438/438 PASS (two suites), up 190 from accepted 248.
- C3.1a/B1/B2/B3a: 739/739 PASS (six suites); B3a remains 96 unchanged tests.
- Full nonintegration unit/regression: 1763/1763 PASS (38 suites), up 190 from 1573.
- C1=111; C2/G1/G2/G3=732; Dispatcher regression=181; harness=739.
- TypeScript --noEmit, Agent/harness ESLint and Prettier PASS.
- Tracked and all 16 untracked whitespace checks PASS (CRLF-aware); index empty.
- Metadata unchanged: 10 PK / 12 FK / 10 UNIQUE / 81 CHECK / 27 indexes.
- HTTP calls are module-mocked only; no real Docker or PostgreSQL observation.
- Existing regression warnings for unavailable localhost RabbitMQ remain unchanged.

Tests cover all phases, wrong IDs/image/nonce/config/environment, pending and actual
ports, nonloopback/missing/mismatched binding, unknown/unsafe HostConfig, mounts,
missing/malformed boot fields, historical versus current PID, explicit empty network,
one/multiple/invalid endpoints, forged daemon capture, identity replacement/concurrent
capture, import isolation and sanitized errors. Offline tests do not establish Engine
raw compatibility, mount accounting or real lifecycle ownership.

### Git and remaining gates

HEAD stays 91730d7a46c18790396337b7440915705c0d1053 on
feature/dispatcher-service/agent-c1-contracts; index empty. Existing uncommitted
G1/G2/G3 and earlier harness/docs remain. Harness files are still untracked relative
to HEAD; Git HEAD diffs therefore show whole-file additions, not this increment alone.
This turn changed only the four authorized B2 files and progress/skill/plan documents.
No new source file, dependency, runtime registration, migration/DataSource, repository,
provider, Docker mutation, PostgreSQL connection or commit/push.

Actual Docker Desktop/Engine pre-start Mounts/Ports and post-stop tmpfs/port shapes
remain UNVERIFIED. The exact synthetic profile is conservative: incompatible real
shapes fail closed and require review, never automatic normalization into safe proof.
Daemon boot, freshness/TOCTOU, private creation responses, stop provenance, cleanup,
real network reachability and B4 SQL identity remain separate gates. No B3b lifecycle
implementation is authorized by this completion report. BLOCKED_LIVE_INFERENCE kept.
Event Registry: no-op. No scope deviation. Stop for prerequisite review before B3b.


## B2 observation output refinement: initial Created and sanitized snapshot (2026-10-11)

Authorized offline component changes exactly four existing files:
docker-inspection.ts/spec and docker-engine-adapter.ts/spec under
 dispatcher-service/test/agent-postgres (plus this plan/progress/Dispatcher skill).
No B3b mutation, resource creation, harness change or real environment execution.

### Implemented inspection and provenance contracts

- validatePendingCreationDescription is strict structural parsing of the pending
  record with port=NULL, full identities and environment digests. Parsing never
  supplies create provenance or authority. validateRawCreatedContainerInspection
  parses observed Created and reuses the complete STOPPED_BEFORE_START schema and
  inspectCommon identity/image/config/labels/network/HostConfig/environment checks.
  It returns only observed Created/ID/stopped phase with NULL port/boot and false
  connection authority. It cannot acquire/pin ownership on its own.
- inspectCreatedContainer accepts an opaque pending handle, not caller JSON. This
  deliberately refines the input representation to enforce the approved ban on
  forged caller pendingRecord. Module-private WeakMap membership binds the stored
  pending record to the exact adapter instance. Foreign, cloned and serialized
  objects fail before HTTP. No public handle constructor, retain/issuer, transport
  injection or verified flag exists.
- PendingCreationStore.retain is a PRIVATE future trusted-producer boundary. It
  validates full create-response Id, empty reviewed Warnings and exact ID equality
  to the private pending draft, preserving the full strict record. It is not called
  by production in this component: creating resources/adding that producer would
  implement B3b, which is forbidden in this turn. Offline tests instrument it only
  in an isolated compiled VM and still mock node:http. No synthetic proof setter
  or test producer is exported in production.
- Only after private membership and existing daemon pin does capture use the fixed
  exact-ID GET through the existing B2 collector/identity validation. Capture checks
  finite nonnegative monotonic time, no rollback and <=1000ms total observation window.
  The 5000ms transport timer remains; the stricter freshness rejection does not
  authorize a stale response. Concurrent requests for one handle share one in-flight
  observation. Failure taints the handle; no fallback/retry against another target.
- First successful observed creation timestamp is pinned privately by adapter/ID.
  Re-inspection may confirm the same timestamp but cannot replace it. Altered Created
  or inconsistent later expected time fails closed. Captured descriptor is copied
  and frozen privately; mutating the returned description cannot change the pin.
  Timestamp alone is never sufficient: all stopped security checks still apply.

### Shared validated snapshot builder

buildRunningSnapshot is module-private, not a raw JSON/public mapper. Its input is
inspectCommon's internally parsed and security-compared container/env/value result;
no type assertion turns raw input into validated observation. Both legacy RUNNING
and lifecycle RUNNING invoke it only after their unchanged phase/port/boot checks.

Lifecycle RUNNING now returns the sanitized snapshot without network/marker, in
addition to actualBinding/boot. Actual port is read from validated NetworkSettings,
not requested empty HostPort. Full observed env inventory becomes digests, never
password/raw values. PGDATA tmpfs comes from validated actual Mounts and inspected
HostConfig size, never expected profile defaults. Existing validated neutral null
empty-list normalization stays unchanged. STOPPED output is distinct and contains
no running snapshot. No missing required raw field is defaulted or synthesized.

The future harness can combine snapshot with independently validated actual network
and marker observations for unchanged checkTargetConsistency. Mock tests exercise
that full composition and still receive CONSISTENT_NOT_VERIFIED/false authority.
Pure guard agreement is not external ownership or SQL verification. No CONNECT or
MIGRATE issuance exists in this refinement. B1/C3.1a/B3a/G1/G2/G3/C1 are untouched.

### Executed offline checks

- B2 focused: 492/492 PASS, two suites (+54 vs438).
- Full C3.1a/B1/B2/B3a harness: 793/793 PASS, six suites (+54 vs739).
- Full nonintegration unit/regression: 1817/1817 PASS, 38 suites (+54 vs1763).
- C1=111; C2/G1/G2/G3=732; Dispatcher regression=181; harness=793.
- TypeScript --noEmit, Agent/harness ESLint and Prettier PASS.
- Existing ten-table graph unchanged: 10 PK / 12 FK / 10 UNIQUE / 81 CHECK / 27 indexes.
- Existing legacy localhost RabbitMQ unavailable warnings remain regression behavior,
  not Docker/PostgreSQL execution. All new transport tests mock node:http.

New tests cover observed/missing/malformed Created, stopped PID0 and full raw security,
invalid create-response IDs/warnings, caller-forged/cloned/cross-adapter/module handles,
concurrent capture, immutable pin, subsequent timestamp changes, stale/invalid clock,
redaction, full sanitized snapshot/guard composition, no credential values in outputs,
legacy versus lifecycle requested-port semantics and stopped snapshot exclusion.
Existing boot/mount/HostConfig/env/network/binding/import isolation tests remain green.
VM synthetic retention demonstrates the private model only, not real provenance.

### Remaining B3b integration gate and unverified facts

The two DATA OUTPUT dependencies are implemented offline. Actual trusted CREATE
producer wiring is intentionally absent. B3b must feed only its internally acquired
successful response and private generated record into this private producer boundary;
caller data must never become a replacement producer. Since the boundary is private
inside the observation adapter, concrete cross-module integration and its exact file
scope must be reviewed before B3b implementation resumes. The currently authorized
mutation/harness four-file scope cannot access private WeakMap membership directly.
Do not claim B3b is already runnable or solve this by exporting an unchecked setter,
asserting a handle type, accepting caller proof or adding public issuer options.

Real Created timestamp shapes, PGDATA/tmpfs observations, daemon image/boot and network
behavior, actual freshness timing, private producer acquisition and full Docker
lifecycle/cleanup remain UNVERIFIED. There are no Docker mutations or SQL probes.
This component uses an opaque input rather than a raw pendingRecord to satisfy the
explicit provenance requirement; security checks and existing public C1 contracts
have no deviation. The missing producer is a B3b integration gate, not real-env proof.

Git HEAD remains 91730d7a46c18790396337b7440915705c0d1053 on
feature/dispatcher-service/agent-c1-contracts, index empty. Working tree retains
11 tracked modified and16 untracked paths from prior work. This increment changes
only the four approved B2 files and three required documentation files. The B2 files
are still untracked relative to HEAD, so HEAD comparisons include whole-file additions.
Tracked and all untracked whitespace checks are required after this documentation update.
No dependency, DataSource/migration, PostgreSQL, Docker request/resource, AppModule,
business, harness/worker, provider, commit/push or live inference change.
BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op. Stop after this refinement.

## B3b-P0 producer integration: pending approval (2026-10-11)

Read the B3b-P0 section of c3-1b-owned-postgres-harness-plan-2026-10-11.md before
implementing CREATE integration. Existing production pending membership has no
producer; VM retainForTest is not an exported hook or real acquisition proof.
Proposed option A co-locates fixed CREATE, private retain and initial inspect in
one adapter-owned scope. No public mint/register, injected transport, raw response
registration or caller ownership draft is allowed. SessionCore must consume an
exact-port receipt with runtime membership and original deadline checks; interfaces
and successful pure validation cannot grant CONNECT/MIGRATE authority.
Six proposed source files (adapter/spec, mutations/spec, harness/spec) require user
approval before edits. docker-inspection predicates, target-capability, profile and
public contracts stay unchanged. New Docker session entropy is distinct from
existing B3a foundation entropy; both must be erased and no seed transfer assumed.
This entry documents a PLAN, not implemented behavior. No tests rerun, no Engine,
PostgreSQL, migration, business/runtime change or commit/push. Historical baseline
1817/38 remains accepted; real environment is UNVERIFIED and live inference blocked.
Stop after B3b-P0 review. RabbitMQ Event Registry: no-op.

## B3b-CREATE offline integration: accepted scope implemented (2026-10-11)

The six-file CREATE increment implements private same-adapter retain/initial inspect
and single-use receipt consumption by exact SessionCore port to RESOURCE_CREATED.
docker-engine-mutations exports only two fixed CREATE helpers; no generic transport
or arbitrary producer/record ingestion is exposed. Private closed gates in adapter
and mutation modules return DISPOSABLE_SETUP_REQUIRED before real requests. A factory
call cannot authorize mutations. Offline VM gate instrumentation and mocked node:http
exercise actual production composition; they do not issue real setup or SQL authority.
CONNECT remains SQL_PROOF_UNAVAILABLE; MIGRATE remains disabled.
Deadline tightening never resets original Core120seconds. Admission/epoch checks
surround awaited observations/operations; revoked pending membership prevents late
Created pins. Close immediately revokes and returns CLEANUP_REQUIRED/REVOKED when
resources may exist, retaining minimal private candidates without deletion authority.
Existing B3a entropy remains private; added Docker buffers zero on completion/revoke.
No START, RUNNING promotion, marker, stop/remove, SQL/probe/cleanup worker implemented.
Focused272, harness896/7 and full1920/39 PASS; +103 tests, no deletions. TypeScript,
ESLint and Prettier PASS; metadata graph unchanged. SHA-256 verifies exactly six
source differences (four edited/two new),111 other Dispatcher files unchanged.
See the C3.1b Plan completion for file/route inventory, tests, failure handling and
unverified Engine/boot/TOCTOU assumptions. Stop after CREATE review; future setup,
START/MARKER/TEARDOWN and B4 need separate approval. No real Docker/PostgreSQL,
migration, runtime/business change, commit/push or inference. Event Registry: no-op.

## B3b-IDENTITY: OFFLINE continuity completion (2026-10-11)

Private port retains original target buffers after CREATE/receipt consumption,
with exact owner/session/operation/epoch/adapter/port/profile/CreatedIdentity binding.
Core foundation entropy remains separate; no public getter/callback/issuer added.
Revoke/failure/observed expiry zero buffers and clear material; cleanup evidence
retains only identities and marker digest, granting no delete authority.
Four allowed source/spec files only;15 adapter and1 harness cases added.
Focused240/240, harness912/912 in7 suites, full1936/1936 in39 suites PASS (+16).
TypeScript/ESLint/Prettier/whitespace PASS. Real Docker/SQL and JS-copy erasure remain
unverified; START/MARKER/teardown/B4 are not implemented. Production gate closed,
CONNECT/MIGRATE false; no commit/push. BLOCKED_LIVE_INFERENCE. Registry:no-op.
See C3.1b Plan completion for exact scope/lifecycle and separate future access gates.
Stop for review after IDENTITY.

## B3b-START/MARKER: OFFLINE completion (2026-10-11)

Six approved source/spec files implement fixed START and tar marker PUT, fresh B2
stopped/running/network/read-back verification, private external receipt and Core
EXTERNAL_VERIFIED transition. Actual daemon port/boot are pinned; original target
password remains private for B4. Receipt single-use/freshness, original deadline,
revocation/closing and no-retry unknown outcomes enforced. No CONNECT/MIGRATE,
DB_VERIFIED or real setup gate opening. Inspection/profile/guard/capability untouched.
Focused342/342 in3 suites; harness966/966 in7; full1990/1990 in39 PASS (+54:
19 mutation,6 adapter,29 Core cases). TypeScript/ESLint/Prettier/whitespace PASS.
Real Docker/SQL/daemon boot/TOCTOU remain UNVERIFIED. No teardown/B4/B5, business,
DataSource/migration, commit/push or live inference. BLOCKED_LIVE_INFERENCE retained.
Plan records exact routes/predicates, private material lifecycle, closure behavior,
test inventory and prerequisites for separately approved TEARDOWN. Registry:no-op.
Stop after START/MARKER for review.

## B3b-TEARDOWN-P0: cleanup authority review, PLAN ONLY (2026-10-11)

Post-revoke candidate lacks full expected env digests/db/user and strict accepted
CREATE/marker-stage lineage; operational observation admission is revoked.
Proposed cleanup-only evidence/authority retains nonsecret proof, separate bounded
grace and one-use mutation admission. No CONNECT/MIGRATE/session revival.
Existing B2 environment algorithm is digest-based, but record requires raw marker;
cleanup-specific strict expectation/validators require scope approval. Keep all
existing raw image/HostConfig/mount/label/network/Created/boot/exit checks unchanged.
Marker digest is SHA256(UTF8(lowercase64hex token)), not JSON/tar bytes.
Plan proposes six future files: inspection/spec, adapter/spec and harness/spec.
Cleanup transport remains private in adapter, with no generic delete/token export.
API1.48 statuses reviewed read-only; stopped marker retrieval is documented but
local behavior remains UNVERIFIED. Unknown/missing proof retains orphan.
T0/T1/T2 separate review gates; no TypeScript source or tests changed in this turn.
1990/39 remains historical baseline, not new test results. No Docker/SQL/migration,
business change, commit/push or provider call. BLOCKED_LIVE_INFERENCE retained.
Event registry:no-op. Stop for teardown-P0 review.

## B3b-TEARDOWN/T1: OFFLINE cleanup foundation (2026-10-11)

Six approved inspection/adapter/harness source/spec files implement nonsecret
pre-CREATE intent and frozen provenance snapshots, cleanup-only strict predicates,
private CleanupOwner and additive close cleanup result. No T2 STOP/DELETE source.
Full expected environment digests survive secret zeroing. Strict accepted CREATE
is distinct from candidate ID; late callbacks cannot revive operational authority.
Marker stage ledger is independent of TOKEN_HEX_UTF8_SHA256_V1 token digest.
Existing B2 raw security policies, operational guard, mutation helpers and profile
stay unchanged. Core owns the exact unexposed port; cleanup membership checks exact
session/operation/adapter/owner/port, separate epoch and pinned daemon.
Absolute grace is original tightened deadline+60000ms; no reset/extension. Quiescence
is bounded5seconds within grace and joins port work outside Core FIFO. Clock poison,
missing provenance or unsettled work fail closed with retained orphan evidence.
T1 reports PENDING/REFUSED/ORPHANED/OUTCOME_UNKNOWN or NOT_REQUIRED, never resource
COMPLETE; Core REVOKED stays terminal. No CONNECT/MIGRATE or operational revival.
Private future32-observation/one-use mutation accounting is tested offline only;
no accounting slot grants I/O permission or is issued by production cleanup.
Focused815/815 in3 suites, full2157/2157 in39 suites, harness1133/1133 in7 PASS
(+167, no test removal). Tracked/untracked whitespace checks PASS (18 untracked).
TypeScript/ESLint/Prettier PASS. Metadata10PK/12FK/10UNIQUE/81CHECK/27indexes unchanged.
SHA256 of54 Agent/harness files confirms six changes/48 unchanged, no new source.
Plan completion records exact contracts, tests, lifecycle and remaining T2 gates.
HEAD remains91730d7a46c18790396337b7440915705c0d1053; index empty; no commit/push.
Real Docker/Desktop/OS/post-stop/marker/TOCTOU and daemon boot remain UNVERIFIED.
Production setup gates remain closed. No real Docker/PG, migration, DataSource,
AppModule/business/dependency/provider change. BLOCKED_LIVE_INFERENCE retained.
RabbitMQ Event Registry:no-op. Stop after T1; T2 and B4 need separate approval.


### B3b-TEARDOWN/T2 completion — 2026-10-11 — OFFLINE ONLY

User approved guarded STOP/REMOVE after T1. Preflight verified accepted CREATE
lineage, cleanup predicates, private membership/epoch, original deadline +60000ms,
one-flight/quiescence/accounting, marker digest contract and operational revocation.
No dependency gap or out-of-allowlist source change was required.

Exact source scope (SHA-256 comparison of 54 Agent/harness files: four changed,
50 unchanged, no new/deleted source files):
- docker-engine-adapter.ts: private fixed cleanup collector, fresh proof composition,
  strict postcondition/absence reconciliation and fail-closed result classification.
- docker-engine-adapter.spec.ts: six T2 tests exercising revoked operational port
  isolation and rejection of caller cleanup overrides.
- owned-postgres-harness.ts: resource-bearing close/revoke immediately remains REVOKED;
  cleanup COMPLETE does not promote to CLOSED or restore operational authority.
- owned-postgres-harness.spec.ts: 107 T2 composed mocked-transport tests.

Fixed API 1.48 mutation inventory, derived only from private accepted IDs:
- POST /v1.48/containers/<exact-ID>/stop?t=2
- DELETE /v1.48/containers/<exact-ID>?force=false&v=false
- DELETE /v1.48/networks/<exact-ID>

No public route/ID/body/endpoint/mutation admission. Private cleanupExecutionAuthorized
and existing disposableSetupAuthorized remain false in production. Only isolated VM
fixtures instrument gates for mocked transport. No real Engine requests were made.

Cleanup dispatch requires private membership, independent epoch, fixed socket,
valid monotonic clock and remaining original grace. GET dispatch accounting includes
version/info/image/container/network/archive; dispatch 33 is denied. Mutation slots
are consumed synchronously before dispatch, never refunded or replayed. Proof age
uses earliest observation time and must remain <=1000ms. HTTP work is bounded by
5000ms and remaining grace; errors and results expose bounded sanitized codes.

Per-phase strict composition:
- NETWORK_ONLY: pinned daemon/image + exact owned empty network, DELETE, exact absence.
- CREATED_NEVER_STARTED: original Created/environment/profile/ownership + stopped
  container/network, no STOP, DELETE/absence, empty network DELETE/absence.
- RUNNING_PINNED: pinned actual port/boot + marker when applicable, STOP once,
  strict STOPPED_PINNED proof, container DELETE/absence, empty network DELETE/absence.
Nonrunning network evidence must satisfy either strict attached-network or strict
empty-network validator; RUNNING requires exact attachment. No fields are defaulted
to fabricate evidence. Normal happy paths use 7/15/22 actual GET dispatches respectively.

STOP 204/304 only acknowledge; stopped proof remains mandatory. Timeout/unknown STOP
permits one read-only reconciliation, never a second STOP. DELETE acknowledgment,
timeout/unknown or reviewed 404/500 error requires exact-ID trusted GET404 on freshly
pinned daemon before ABSENT_VERIFIED. Unsupported statuses fail closed. Complete
404 JSON framing/type/size is validated; mutation404 is not absence proof.
A still-present resource, mismatch, ambiguous response or expired grace yields
ORPHANED/refusal rather than false COMPLETE. No adoption/search/force/prune occurs.

Unknown CREATE/candidate-only ID, absent Created or unknown START without original
boot refuses cleanup. Marker NOT_SENT stays distinct from ACKNOWLEDGED,
READ_BACK_VERIFIED and OUTCOME_UNKNOWN. Unknown marker needs matching read-only digest
proof; no rewrite/downgrade. Pending operational work settles within bounded quiescence;
late replies cannot revive operational authority. Concurrent close/revoke shares one
cleanup flight. Tests cover late START/marker, in-flight STOP/DELETE, invalid/backward
clock, stale proof, grace expiry and all 32 admitted observation dispatches.

Executed verification:
- T2 focused: 113/113 PASS (two suites; 328 non-T2 tests skipped by focused filter).
- Full harness: 1246/1246 PASS — seven suites (baseline1133, +113).
- Full non-integration unit/regression: 2270/2270 PASS —39 suites
  (baseline2157, +113; existing suites preserved).
- TypeScript --noEmit, exact four-file ESLint/Prettier: PASS.
- Metadata unchanged:10PK/12FK/10UNIQUE/81CHECK/27indexes.
Existing Dispatcher regression logs include broker-unavailable warnings; these are
not Docker/PostgreSQL execution or proof of infrastructure integration.

HEAD91730d7a46c18790396337b7440915705c0d1053; index empty.
Working tree retains11 tracked modified/18 untracked files including earlier work.
No staging/commit/push. Required Plan/Progress/Dispatcher skill updated; Event Registry:no-op.

Remaining UNVERIFIED: real Engine/Desktop/OS/image/tmpfs/attachment/post-stop/archive
behavior, daemon boot-instance assurance, runtime latency and inspect/action TOCTOU.
Docker lacks an atomic ownership-check-and-delete CAS in this implementation.
Private ledger cannot survive process crash; no orphan adoption or automatic deletion.
Marker validation uses transient archive bytes; no promise of JavaScript memory erasure.
CONNECT/MIGRATE, PostgreSQL identity probes and real execution gate issuance remain
unimplemented and require separate approval. No B4/B5, Docker resources, PG connection,
DataSource/migration, AppModule/business/routing/dependency changes or inference.
BLOCKED_LIVE_INFERENCE retained. Stop after T2 for user review.

### B4 minimum SQL identity wiring — OFFLINE ONLY

Approved six-file increment creates fixed PostgreSQL probes and adds private
owner/Core wiring; Docker predicates/lifecycle/teardown and capability store stay
frozen. SQL_VERIFIED evidence leaves Core EXTERNAL_VERIFIED. Canonical password is
reused; a separate bounded probe-role secret is zeroed. Fixed identity/catalog/ACL
and ownership marker probes precede success; schema/role/ACL/marker bootstrap shares
one transaction. Unknown COMMIT is never retried. Clients close before private
receipt/cleanup; error, close failure, mismatch, expiry or stale proof fails closed.
Core failure calls existing cleanup outside FIFO; replay rechecks original deadline.
No public config, SQL client, generic query callback or CONNECT/MIGRATE issuer.
See C3.1b Plan B4 completion for exact operation inventory and runtime assumptions.

B4 final executed verification (2026-10-11):
- Focused B4:89/89 PASS across three suites (441 existing tests skipped only by focused filter).
- Full harness:1335/1335 PASS across eight suites; baseline1246/seven suites, +89/one suite.
- Full non-integration C1/C2/C3 + Dispatcher regression:2359/2359 PASS across40 suites;
  baseline2270/39 suites, +89/one suite. Existing181 Dispatcher regressions preserved.
- TypeScript --noEmit, six-file ESLint and Prettier:PASS.
- Metadata unchanged:10PK/12FK/10UNIQUE/81CHECK/27indexes.
- SHA256:54 existing Agent/harness files checked; four approved wiring files changed,
  50 unchanged, two approved SQL files added, no source deletion.
- HEAD91730d7a46c18790396337b7440915705c0d1053, branch
  feature/dispatcher-service/agent-c1-contracts; index empty;11 tracked modified/
  20 untracked files including prior work; no commit/push.
- SQL/catalog/role behavior is mocked evidence only. Production setup gate stays false,
  CONNECT/MIGRATE denied; no Docker/PG/DataSource/migration/B5/business/provider execution.
  BLOCKED_LIVE_INFERENCE retained. Stop after B4 for user review.

### B5 signed smoke wiring — OFFLINE ONLY (2026-10-11)

Approved eight-file increment reuses four fixed mutations and existing lifecycle,
SQL and guarded teardown. Ed25519 exact-byte approval checking binds a fresh one-use
challenge, pinned public SPKI fingerprint, profile,17 source/config hashes, operation
inventory and one-session/target scope. Production key pins intentionally remain empty:
KEY_NOT_PROVISIONED before infrastructure I/O. Default factories/gates remain denied.
Private mutation membership binds exact arguments and operation; no issuer/client/
credentials export. Same-session cleanup survives operational revoke within original
120s+60s bounds. CONNECT/MIGRATE denied; BLOCKED_LIVE_INFERENCE retained.

Created environment-spec and exact separate Jest config. Happy SQL identity/absence
precedes a second fresh signed SQL-admission-negative invocation. The negative case
opens no SQL client and is not a real SQL-error recovery test. Neither environment case
was executed. Existing SQL probes/ownership predicates/business logic were unchanged.

Executed:35 B5 focused PASS;1370/1370 harness PASS (8 suites);
2394/2394 full unit/regression PASS (40 suites,+35 versus2359);
TypeScript/ESLint/Prettier PASS. SHA-256 audit:6 existing files changed,2 added,
50 unchanged,none deleted. HEAD91730d7a46c18790396337b7440915705c0d1053/index empty.
No Docker/PG, migration, dependency, commit/push or inference execution.
See C3.1b Plan B5 completion for exact files, signed contract, hash inventory,
public-key provisioning, proposed NOT EXECUTED command and UNVERIFIED real-runtime facts.

### B5 approved public key provisioned — OFFLINE (2026-10-11)

The approved Ed25519 public SPKI/fingerprint are now pinned in exactly the two adapter
constants. Fingerprint:
`b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2`.
Two related specs isolate missing/test keys in mocked VMs and reject caller approval
claims before stdin. Actual post-pin verification:35 focused B5 PASS;1370 harness PASS
(8 suites);2394 full unit/regression PASS (40 suites);TypeScript/ESLint/Prettier PASS.
The17-file inventory has3 changed hashes and14 unchanged;profile hash is unchanged.
See C3.1b Plan provisioning section for old/new and complete current inventory.
Scan of936 tracked/untracked candidates found no private-key/signed-artifact patterns
(ignored files excluded). No real Docker/PG/environment smoke, signature issuance,
migration, CONNECT/MIGRATE, commit/push or inference. Key approval is NOT runtime approval.
BLOCKED_LIVE_INFERENCE retained; stop before real execution.


### B5 Engine 29 compatibility offline (2026-10-11)

Pinned manifest lookup and manifest identity checks replace config-digest lookup; strict ownership/config predicates remain. Config digest remains reviewed external provenance, not locally observed proof. Full regression 2396/40 PASS; detailed hashes and verification are in the C3.1b Plan. No Docker/SQL/commit/push; CONNECT/MIGRATE denied, BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op.

## Deterministic offline decision policy (2026-10-12)

`src/agent/contracts/offline-decision.schemas.ts` and
`src/agent/decision/offline-decision.ts`, with paired specs, implement a pure
normalized exhausted snapshot -> investigation -> supplied simulation -> draft/advisory/
SKIPPED policy. No AppModule registration, repository, worker, network, routing call,
broker event or offer write is introduced. Existing offer lifecycle remains authoritative.

Call `decideOfflineDispatch(input, context, clock)` only with trusted adapter facts and
a C1 server-minted execution context. JSON parsing/copying cannot mint context authority.
The private snapshot contains real UUIDs; public output exports only authorized aliases,
supplied aggregate metrics/checks and fixed generated prose. Missing facts remain null/
PARTIAL/UNKNOWN, not defaults. Contract/scope failures are errors; valid incomplete
facts are nonactionable advisories. SKIPPED requires proven ineligibility/exclusion.

Only one STANDARD physical OUTBOUND unit and one NEW_MANIFEST option/offer are supported.
No ADDON/RETURN/handoff/legacy/multi-offer execution path exists. Parent/unit coverage,
candidate identities and source counters must match. Actual source driver/vehicle and
explicit exclusions are enforced independently of a supplied PASS assertion.

Source checks: SOURCE_EXHAUSTED and SOURCE_TARGET_ALLOWED. Order checks: PAYMENT_CLEAR,
NOT_CANCELED, NOT_PICKED_UP and RESERVATION_CLEAR. Simulation checks: FLEET_ELIGIBLE,
PAIRING_VALID, LOCATION_FRESH, CAPACITY_FIT, PACKING_FIT, ROUTING_VERIFIED and UNIT_COVERAGE.
These are new slice policy codes, not existing internal APIs. Every required check must
be unique, mandatory and linked to the supplied stage evidence; unknown or missing
checks cannot produce a draft. Routing quality must be VERIFIED and metrics complete.

Use `offlineSnapshotFingerprint` on the Zod-validated normalized snapshot. ToolEvidence
inputFingerprint binds that snapshot; outputFingerprint is SHA-256 of JSON.stringify
of the C1 Zod-validated ToolResult. Match evidence aliases, run ID and lease token to
context; reject duplicate evidence/call identity and unsupplied references. Hashes are
consistency checks, not proof of source truth. Future adapters must obtain current
Order/unit/reservation/Fleet/routing facts and authenticate their identity/provenance.

Observation freshness is capped conservatively at120 seconds, equality stale;
sourceUpdatedAt must be known and <=observedAt, but may be older for unchanged data.
No current upstream freshness is inferred from fingerprints. Simulation completion
anchors expiresAt at+120 seconds. Resample injected trusted time before draft output;
remaining TTL <30 seconds yields advisory, with no extension. C1 lease/run deadline
checks remain mandatory. A draft is nonpersistent, has executionAuthority=false and
requires human approval; actionable means suitable for review, never authorized execution.

101 new offline focused tests are included in944/944 Agent tests across22 suites;
TypeScript and four-file ESLint pass. Import isolation is checked statically over the
production transitive graph (contracts/Zod/crypto only). No real integration is verified.
Only the four new files plus this skill/progress are in scope. B5 stays
BLOCKED_REAL_SMOKE / UNVERIFIED; BLOCKED_LIVE_INFERENCE remains. RabbitMQ registry:
no-op. Stop for review before adapters/persistence/worker/approval changes.

## Trusted investigation projection — offline ports (2026-10-12)

Four files under dispatcher-service/src/agent/adapters define strict private raw read
contracts and an injected-port investigation adapter with focused specs. No transport,
repository, network client, worker or AppModule registration is installed. Port
composition and selection are internal server responsibilities; parsing DTOs does not
attest upstream origin. C1 server-minted execution contexts and issued reference scopes
are checked before reads and after collection. Neither the output nor a copied parsed
object grants execution authority.

The adapter derives source exclusions, STANDARD physical-unit membership, payment,
parent/unit/local cancellation, pickup, live-manifest and pending-addon overlaps,
Fleet eligibility and bidirectional pairing. Pending addon facts use newOrderIds and
minimal newOrderSnapshots; incomplete reads cannot prove absence. Legacy whole-parent
reservations block overlapping units, while legacy source stops cannot prove the
selected physical unit. Private handoff coordinates are consumed for exclusion and
never returned. Strict raw DTOs reject contacts, plates, credentials and unknown fields.

Bundle observedAt means server completion of collection. Per-source observedAt,
sourceUpdatedAt, completeness and availability are retained separately. Observation
age >=120 seconds fails closed; unchanged old source timestamps do not alone make a
fresh read stale. Fleet has no general updatedAt field, so its sourceUpdatedAt stays
null and only observation freshness is asserted. Future/source/unit timestamp conflicts
and duplicate/conflicting read evidence are rejected. No composite source version,
atomic cross-service snapshot or database ownership is claimed.

Historical retry limit is accepted only from an injected trusted retained exhausted
event matching manifest/parent/attempt and C1 arithmetic. Such an event source is not
implemented in production. When unavailable, maxRedispatchAttempts stays null and
SOURCE_EXHAUSTED stays UNKNOWN. C1 case data requires a positive limit, so the adapter
returns an ERROR case tool result rather than fabricating it; independently proven
checks remain visible in the sanitized report. C1 PARTIAL order results explicitly
declare missing ORDER_STATE and unknown mandatory checks. Private output includes the
normalized snapshot and C1 tool results; only projection is the public alias-only
report. This is not a ToolEvidence persistence envelope or a complete decision input.

Verification: 64/64 focused tests across two suites, included in1008/1008 Agent tests
across24 suites (944 existing tests retained). TypeScript --noEmit, four-file ESLint,
Prettier and whitespace checks pass. Tests use synthetic server contexts and mocked
raw ports; they do not verify real Order/Fleet/PostgreSQL/broker integration, retained
event availability, transaction isolation or current repository ownership.

Simulation remains absent: LOCATION_FRESH, CAPACITY_FIT, PACKING_FIT, ROUTING_VERIFIED
and UNIT_COVERAGE are not asserted by this adapter. Routing/location endpoints are not
called. Routing fallback provenance, nonmutating location freshness reads, historical
retry-limit provenance and future C1 evidence-envelope composition remain dependencies.
No existing decision core, business writer, entity, migration or lifecycle changed.
RabbitMQ registry: no-op. B5 remains BLOCKED_REAL_SMOKE / UNVERIFIED. Human approval,
nonpersistent/no-execution-authority output and BLOCKED_LIVE_INFERENCE remain. No
Docker/SQL, runtime broker, inference, migration, commit/push. Stop for review.

### B5 disposable bridge compatibility amendment (2026-10-12)

Docker Engine 29.7.2 accepted a localhost publication request on the sole owned internal bridge but returned no effective `5432/tcp` host binding. A separately approved B5-only exception changes the session-owned dedicated bridge to `Internal: false`; the raw network, profile and target validators require that exact value. The host publication remains exactly one daemon-assigned TCP port on `127.0.0.1`. Missing or nonloopback effective bindings, wrong session/attachment, extra networks and all original ownership/marker/SQL/cleanup failures remain denied. The security trade-off is loss of the network's outbound-traffic block. B5 real smoke, CONNECT and MIGRATE remain unverified; a new signed B5 challenge and separate migration approval are required for those operations.

## Agent runtime integration and operator advisory reads (2026-10-13)

Current scope supersedes earlier per-file review/startup prohibitions only for the explicitly approved offline host wiring. B5, business ORM registration and migrations remain untouched. See D:/KLTN/project/acceptance-evidence/agent-runtime-integration-20261013.md for exact files, evidence and activation boundaries.

AgentModule is imported by AppModule, with both AGENT_RUNTIME_OPT_IN=true and AGENT_ENABLED=true required for Agent connections. Default disabled exposes authenticated unavailable status/503 without Agent connection creation. Separate Agent storage and SELECT-only producer connections use explicit AGENT_STORAGE_* / AGENT_PRODUCER_* settings; no DB_* defaults. All four unsafe TypeORM flags remain false. The three approved migrations are declared only; no automatic execution. Safety checks validate DB/session identity, non-superuser roles, producer write denial, Agent tables and enabled decision guards before broker topology changes.

AgentHostService owns startup, connection retirement, 5-second reconnect and shutdown drain. Failures emit codes/stages, not credentials or raw SQL. AgentCaseReader returns RETRY_EXHAUSTED case/source identity, minimal latest-run metadata and a validated durable advisory, omitting config, leases, evidence payloads and audits. GET /api/v1/agent/status, /cases?limit=1..10, /cases/by-manifest/:manifestId and /cases/:caseId reuse signed dispatcher JWT/RBAC verification for SUPER_ADMIN/DISPATCHER, with malformed-principal denial. No mutation endpoints exist.

An operator-invoked agent/host/agent-standalone.ts test entry imports only AgentModule, avoiding existing AppModule business migrations/writers/schedulers. It binds localhost and requires separately authorized activation. It is not a new deployed service. Runtime retains simulation=null, no inference, no actionable proposal and mandatory human approval. The full first real business event -> advisory -> UI scenario remains unverified. No Docker/SQL/business reads or deployment were performed in this integration batch.
## C1/C2/C4 dispatch eligibility consistency

- Reuse `fleetEligibilityError`, `freshDispatchLocation`, and `assertAcceptancePrerequisites` for automatic candidates, manual initial/addon offers, and acceptance. Initial assignment requires APPROVED/unlocked/AVAILABLE; addon requires BUSY on the same ASSIGNED/IN_PROGRESS STANDARD manifest. Reject other live driver/vehicle reservations and either direction of a changed pairing.
- Location's existing dispatch contract is a 60-second heartbeat (`lastSeenAt`, `ageSeconds`, `isStale`), distinct from 24-hour tracking retention. Read the internal driver endpoint with the internal key. Reject missing/unverifiable timestamps, stale flags/ages, driver mismatch and invalid coordinates; manual addon never substitutes the merchant's coordinates for live GPS.
- Manual full/subset and addon use the existing CREATED/DELAYED/partial-parent eligibility rules. Full orders with shipment units select only remaining CREATED units; explicit units must belong to the parent and remain CREATED. Legacy orders without units keep item x quantity calculations. Preserve dimensions, capacity and packing checks.
- Reload Order and Fleet eligibility after manual packing/insertion and after escrow hold before acceptance finalization. Resolve addon routing unit IDs through persisted parent/unit snapshots; validate only new pickups, never existing in-flight units on the active manifest.
- Preserve incident recovery using persisted crash-site handoff coordinates, or a canceled uncollected pickup on an ABORTED_INCIDENT manifest while Order's DELAYED event is pending. These exceptions never make terminal parents/units dispatchable. No Payment contract, escrow ownership/recovery or schema change is part of this batch.
- Verification is offline only. Real Location/Fleet/Order interoperability, DB constraints and concurrent cross-service updates require separate runtime/E2E verification. The addon escrow mapping baseline recorded during this eligibility batch is addressed by the subsequent mapping remediation below.

## C6 atomic new manifest persistence

- `persistNewManifest` and `manualAssignOrder` save manifest and its entire stop batch inside one `manifestRepo.manager.transaction`. All writes use repositories from the callback EntityManager. Stop package-name enrichment already reads local DispatcherOrder through `event.manager`; it makes no external call.
- Eligibility, Fleet/Order/Location calls, routing and packing stay outside the transaction. Existing partial unique indexes and offer/escrow contracts are unchanged. A write or commit failure rolls back the whole operation; retain auto skip/manual conflict handling for code 23505.
- `notifyCommittedManifestOffer` runs only after transaction resolution. Socket and offer announcement are independently attempted; synchronous failures log that the manifest has already committed, preserving the successful DB result. Existing asynchronous RabbitMQ publisher error handling remains unchanged. C8 event durability/retry is not implemented here.
- C6 tests use distinct transactional repositories and staged/committed state, injecting failure after the first stop and at commit. They verify actual service callback boundaries, rollback visibility and post-commit notifications offline, not PostgreSQL execution/concurrency.
- Atomic manifest/stops persistence does not reserve an order/unit uniquely across different manifests (C5/unit reservation gap). Addon unit-ID escrow hold mapping was subsequently addressed as documented below.

## Addon escrow unit/parent mapping remediation

- Inside the existing C3 durable claim, use `addonPickupStops(offer)` for escrow selection, matching C4 eligibility. Routing `newOrderIds` may be unit IDs; `newOrderSnapshots` supplies parent/unit identity and persisted pickup snapshots supply selected-unit declaredValue. Existing stopId pickups and deliveries are excluded.
- Keep `escrowHoldsFor` grouping by parent and summing new pickup values exactly once per stop; merged multi-unit snapshots already contain their aggregate. Do not multiply by unit count or substitute whole-parent declaredValue. Stable key remains ESCROW-HOLD:{manifestId}:{parentOrderId}.
- C3 operation ID, receipts, ownership checks, compensation and restart recovery are unchanged. Existing owned reservation keys cannot be extended/adopted by another operation; Payment rejects a conflicting receipt/amount. No Payment contract or schema change.
- Offline regressions cover single unit, merged/separate units sharing parent, multiple parents, mixed parent/unit IDs, existing same-parent pickup exclusion, completed retry, compensation after version conflict and zero/null values. Payment execution/PostgreSQL escrow balances remain unverified.

## C5 fail-closed local VRP fallback

- `callAiRoutingVrp` preserves successful remote responses and uses `AI_ROUTING_VRP_TIMEOUT_MS` (positive integer, default 30000ms), independent of the 8000ms insertion/packing timeout.
- Non-success, unavailable/timeout or unparsable VRP replies throw HTTP 503 `VRP_VALIDATION_UNAVAILABLE`. The auto radius loop rethrows this error instead of entering waiting/attention notification or offer persistence. No local fallback offer is produced.
- The existing private local heuristic remains diagnostic only; generated manifests carry `localFallbackUnverified: true`, rejected by `persistNewManifest` before any transaction. A physically plausible diagnostic route still cannot be committed.
- Existing check-packing validates parcels but not route precedence or optional time/shift windows. No existing Dispatcher validator certifies the whole local route, so local fallback commit is disabled rather than inventing constraints/solver or assuming feasibility.
- Routing schema supports pickupTimeWindow/deliveryTimeWindow and shiftTimeWindow; Dispatcher OrderInputDto has no window mapping and defines no EXPRESS deadline. No deadline/SLA contract is added here. Remote Routing solver modes are unchanged.
- Offline regressions cover normal remote response, timeout/unavailable/malformed reply, oversize/multi-parcel/missing dimension and time-window inputs, valid-looking local route rejection, no fallback persistence/offer/attention side effects and the persistence fence. C6 and all preceding dispatch regressions stay intact. Real Routing/packing/PostgreSQL failure injection remains unverified.

## C8 assignment delivery (2026-10-13)
- Initial and addon acceptance insert immutable `driver.assigned` parent/unit snapshots plus `manifest.created` into `assignment_event_outbox` inside the existing C3 finalization EntityManager transaction. The operation and acceptance cannot commit without their intents.
- `AssignmentEventPublisher` narrowly reuses `StopStatusEventPublisher` lease/SKIP LOCKED/confirm/retry mechanics with its own table/routing keys. Interval 2s, at most 10 claims/tick, lease 30s, exponential retry capped at 300s. Broker calls run outside DB transactions. `PUBLISHED` means broker-confirmed, not consumer-processed.
- Outbox UUID is the persistent AMQP messageId; retry/restart never recreates acceptance or escrow. Confirm/status uncertainty causes safe replay. Failed status writes leave lease-recoverable work.
- Addon assignment parents/units come from C4 `addonPickupStops`, excluding existing stop IDs. Fleet receives the complete accepted snapshot. No JSON event or Payment contract change.
- Migration file `1760000000003-AssignmentEventOutbox.ts` requires the existing C3 operation table. Never start services or execute migrations without the separately approved rollout.

## Isolated Agent-slice E2E verification (2026-10-18)

An approved local run used separate PostgreSQL databases/roles, a private RabbitMQ broker/vhost, and real isolated Order, Fleet, Location, AI Routing and OSRM containers. One injected `dispatch.redispatch_exhausted.v1` event matched the producer fixture outbox and produced a persisted `REDISPATCH_EXHAUSTED` case, SUCCEEDED/ADVISORY run and FEASIBLE VRP decision visible through Gateway in Admin UI with mocks off. Business Dispatcher was not restarted and LLM remained disabled. This is Agent-slice E2E, not verification of the business retry producer. Full native solver provenance is captured in HTTP evidence; the existing persisted decision retains the validated VRP summary, constraints and TTL, not the full native envelope.

Real PostgreSQL exposed `42883` in both Agent reservation queries: a UUID parameter was compared directly with JSON text. JSON `parentOrderId` comparisons now use `$1::text`; UUID column comparisons keep their native type. Evidence and test-only setup/rollback scripts are under `D:/KLTN/project/acceptance-evidence/agent-real-e2e-20261018/`. That folder also contains private runtime credentials and must not be published wholesale.

The separately approved Gemini Agent-slice E2E completed one real `gemini-3.5-flash-lite` request (HTTP 200, 1201 tokens, 1937 ms) and persisted Case `1fb5d21a-9664-4604-b955-4493a158e9a9` / Decision `fe9fcf63-2a8f-40b7-a340-eee9eba6893e`. Actual VRP runtime options were ranked; attempt/audit record requested and actual `gemini` provider and verified usage, with normal budget/fencing and immutable Decision checks. Browser verified the stored explanation, ranking, evidence and VRP through Gateway with mocks off. This does not verify the business retry event publisher.

The subsequent isolated business-producer test exercised unchanged `DispatchService.rejectManifest` at offer attempt four and native `StopStatusEventPublisher.drain`: business code created event `6d28bc9c-f0e5-4069-a0fa-c85e3ca8c471`, which produced Case `df5b9407-1672-48f3-92b5-02b2bc142cd1` / Decision `d37abf5b-872c-409c-947c-e58fb97a0cdb`, SUCCEEDED/FEASIBLE and visible through Gateway/UI. Queue publish/delivery/ACK were each one; rejection replay raised ConflictException 409 and further publisher drains did not republish. Three preceding offer attempts were synthetic history, so automatic execution of the entire four-offer chain and driver HTTP/WebSocket transport remain unverified. LLM stayed disabled and no assignment occurred.

This test reuses the private E2E services, with a new `agent_e2e_business_producer` database and `/` vhost on **agent-e2e-rabbit**, because the existing business publisher does not configure a vhost. No production publisher/configuration/migration changed and no event was injected by the glue. `agent-e2e-business-agent` currently serves the scoped test Case in the Gateway namespace; the historical Gemini viewing host is stopped to avoid a port conflict. See `business-handoff.md` and `business-results/business-e2e-evidence.json` in the evidence directory for isolation, test-only runner/schema setup, limitations and rollback. RabbitMQ event registry/contract is unchanged (existing event reused).

The complete retry lifecycle subsequently passed with a fresh Order/unit and no seeded offers/history. The real runtime policy allowed three redispatch attempts; native `planAutoDispatch` and rejection handling created four successive offers, rejected through the existing driver HTTP controller/guard with real Fleet ownership lookup. Duplicate rejection returned 409 for each offer; unauthenticated/wrong-owner requests returned 401/403. Event `7759b712-5721-4156-bcd9-edad3166dfc0` was created and published by native business code. A real `basic.get`/`nack(requeue)` before Agent processing exercised broker redelivery without event injection; one Case/Run/Decision resulted, with FEASIBLE VRP and matching DB/API/UI snapshots. Case `ed422504-a9fd-4fd5-85d6-fea4cc5764d0` / Decision `8a79a20a-dceb-48f5-977e-2544ce2f22c4` are now served by `agent-e2e-retry-agent`; the older business viewing host is stopped. LLM stayed off, no assignment/payment occurred, and existing E2E infrastructure/schema was reused. See `retry-handoff.md` / `retry-results/retry-e2e-evidence.json` for the real offer sequence and limits: IAM issuance, connected WebSocket/mobile delivery, timeout path and crash-after-commit-before-ACK were not tested. Native producer/publisher tests (228), TypeScript, Nest build and diff checks passed. No production source or event-registry contract changed.

Gemini uses a disposable, identity-guarded E2E source overlay/image built by `gemini-build.py` in the evidence directory, not production composition or whitelist changes. Only `ck_agent_model_attempts_provider` and `ck_agent_audit_log_model_details` were extended on `agent_e2e_storage`; actual-provider equality and all other constraints/triggers remain unchanged. The overlay uses an explicit non-ZDR configuration and a secret mounted read-only inside the live container. The viewing host `agent-e2e-gemini-view` now has LLM disabled and no provider secret, and scopes recent Cases to the completed live manifest to separate mocked HTTP validation history. The saved proposal TTL has expired and must be described as historical, advisory-only evidence. See `gemini-handoff.md` and the read-only `gemini-demo-preflight.py`; the older cleanup script predates Gemini hosts and must not be run blindly. No RabbitMQ event contract or registry change was made.

### Human Approval receipt readback and Admin UI integration (2026-10-18)

`GET /api/v1/dispatch/agent-proposals/:proposalId/approval?decisionId=<uuid>`
uses the same DispatcherAuthGuard as POST, reads only the authenticated JWT actor's
receipt for that exact proposal/Decision, and returns `{data:null}` when none is
accessible. A stored result returns `{data:{receipt,offerStatus,offerUpdatedAt}}`;
the immutable receipt outcome is separate from the manifest's current status.
Responses use Cache-Control: no-store. No Agent/TTL dependency is needed to read a
committed historical receipt. Invalid references are 400; storage failure is a
sanitized 503. No new migration or cross-database FK.

Admin UI carries persisted Decision IDs and sends only the approved request DTO,
with Idempotency-Key from sessionStorage scoped by actor/Decision/proposal.
It reads receipt state before retry and after POST, and never infers success from
local state. Mock mode cannot mount approval controls. Existing transaction,
reservation, route fidelity and immutable Decision checks are unchanged.

Isolated runtime: agent-e2e-approval-ui-api (18087, private) and
agent-e2e-approval-ui-gateway-v2 (127.0.0.1:18080) use real controllers/proxy/auth,
existing private DB/broker/services, no automatic migrations or business schedulers.
Only local auth session endpoints share IAM; all domain endpoints use test origins,
and unrelated routes are rejected by test-only bootstrap. Business containers
remain unchanged. Evidence: acceptance-evidence/agent-real-e2e-20261018/
approval-api-results-90000/approval-api-postgres.json (Gateway/HTTP/Postgres scope).
Browser interactive validation is reported separately, not implied by these tests.
RabbitMQ Event Registry: no-op; existing native offer notification behavior retained.
