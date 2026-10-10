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
