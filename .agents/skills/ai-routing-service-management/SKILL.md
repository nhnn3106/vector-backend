---
name: ai-routing-service-management
description: Local OSRM routing boundaries used by pricing, VRP, and per-stop ETA.
---

# AI Routing Service Management

## Routing providers

- Local OSRM is the primary route and duration source.
- Existing quote/general route endpoints may retain their documented Mapbox fallback.
- `POST /api/v1/routing/route-durations` is the per-stop ETA boundary and intentionally
  never falls back to external Mapbox. It returns HTTP 503 when local OSRM is unavailable
  so Dispatcher can produce an explicitly labeled degraded estimate.
- **Internal-only endpoint**: requires `X-Internal-Api-Key` header. Gateway strips any
  client-supplied header before proxy. Dispatcher must send the internal key when calling.
- Request validation: max 100 locations (99 route legs), coordinates must be finite and
  within longitude `[-180, 180]` and latitude `[-90, 90]`.

## Route-duration contract

Request:

```json
{ "locations": [{ "longitude": 106.68, "latitude": 10.78 }] }
```

The request needs 2–100 valid coordinates. Longitude is bounded to `[-180, 180]` and
latitude to `[-90, 90]`.

Response:

```json
{
  "success": true,
  "data": { "durationsSeconds": [420] },
  "provider": "osrm"
}
```

There must be exactly one duration for every consecutive pair of request coordinates.
The endpoint reads the OSRM route's `legs`; it does not optimize or reorder waypoints.

## Operational rules

- OSRM is not a live-traffic source; never describe these durations as live traffic.
- Keep explicit HTTP timeouts at both the AI Routing and Dispatcher boundaries.
- Do not increase OSRM table limits as part of ETA work. The ETA endpoint uses sequential
  route legs, not an N x N distance matrix.
- Internal API key must be configured via `INTERNAL_API_KEY` environment variable.
- Missing or invalid internal key returns 401/403.
