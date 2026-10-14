---
name: dispatcher-service-management
description: Contracts and operational rules for Dispatcher manifests, route versions, stop ETA, and access control.
---

# Dispatcher Service Management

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
