# agent-cascading-rejection

Status: REVIEWED (2026-10-25, pt). Delivered as three sequential PRs on the same slug — see Notes / Constraints "Delivery split". Replaces incident recovery as the current feature priority.

## Service

- Owner: `vector-backend/dispatcher-service`, including its existing standalone agent host.
- Consumers: `vector-admin-web` dispatch board and `vector-driver-app` initial manifest offer interface.
- This file is inside the backend Git repository's existing `specs/dispatcher-service/` directory.

## Purpose

Detect repeated driver rejections before automatic dispatch exhausts its retries, warn admin promptly, and provide evidence-backed investigation suggestions. Distinguish driver-reported reasons from verified system facts; a repeated rejection pattern does not prove that a pickup, customer, fee, or escrow requirement is defective.

Default detection: two different drivers actively reject offers covering the same parent order and identical physical shipment-unit set within 15 minutes, without an intervening acceptance or timeout in that scope. Normal retry, driver exclusions, payment/security checks, and the existing exhausted-retry agent remain active.

### Verified baseline

1. `DispatchService.rejectManifest()` and the timeout path both use `closeOfferedManifest()`, which conditionally wins `OFFERED -> REJECTED`. Both then publish `manifest.rejected` and attempt redispatch.
   - Correction: `closeOfferedManifest()` is currently **not** transactional — the manifest update and the stop cancellation are separate statements. This feature wraps the close in one transaction (always, regardless of the producer flag): lock affected parent `dispatcher_orders` rows in sorted UUID order, then perform the conditional manifest transition, cancel pending stops, and (flag enabled) write outcomes/warning/outbox.
   - Correction: lock order is parent orders (sorted, `FOR UPDATE`) → manifest, matching acceptance, where `lockShipmentUnitReservations()` already locks `dispatcher_orders ... ORDER BY order_id FOR UPDATE` before the manifest row lock. Reuse that helper's parent-lock step.
2. `POST /api/v1/manifests/:id/reject` authenticates the driver and checks manifest ownership, but currently accepts no rejection reason. The driver app has callers in both `dispatchApi.ts` and `manifestApi.ts`.
3. Manifests retain `offerAttempt`, excluded driver/vehicle IDs, and `offerResolution`. Default configuration permits three redispatches after the first offer. `RETRY_EXHAUSTED` overwrites the final close reason, so this field alone is not immutable rejection evidence.
4. `findRecentlyDeclinedOffers()` already uses a 15-minute cooldown and deduplicates a parent's offer history, but combines rejection/timeout and initial/add-on offers. Its count cannot establish the specific active-rejection streak defined here.
5. The existing agent consumer uses a durable quorum queue, delivery limit three, dead-letter handling, durable admission and a separate worker. The dispatcher outbox publisher has an explicit supported-routing-key allowlist that must include the new event.

## API / Interface

Items marked **new** below are proposed interfaces, not existing APIs.

### Existing driver rejection endpoint — compatible extension

`POST /api/v1/manifests/:id/reject`

- Preserve `DriverAuthGuard`, ownership validation and existing response semantics. Missing body or `{}` remains valid.
- Optional body fields: `reasonCode` and `reasonNote`. Reject unknown fields and invalid types with HTTP 400.
- Codes: `UNSPECIFIED`, `PICKUP_ACCESS_DIFFICULT`, `PICKUP_TOO_FAR`, `DELIVERY_TOO_FAR`, `INSUFFICIENT_ESCROW`, `SCHEDULE_CONFLICT`, `VEHICLE_CARGO_MISMATCH`, `OTHER`. Missing code becomes `UNSPECIFIED`.
- Optional note: trimmed string, 1–500 characters when provided. `OTHER` requires a nonempty note. A note without a code is accepted as `UNSPECIFIED` commentary.
- Codes and notes are authenticated driver reports, not verified diagnoses. Timeout uses its own system outcome and never receives a driver rejection reason.
- Existing duplicate/late rejection requests retain their current conflict behavior. They cannot append or change a committed outcome or reason.

### Durable outcome and warning records — new

- Store immutable offer outcomes in a new `dispatch_offer_outcomes` table. One row per `(manifestId, parentOrderId)`; outcomes are `DRIVER_REJECTED`, `OFFER_TIMEOUT`, or `ACCEPTED`. Store ID, ordering sequence, manifest/parent IDs, normalized shipment-unit IDs, scope fingerprint, authenticated/source driver and vehicle IDs, outcome, reason code/note where applicable, and database outcome timestamp.
- Capture outcomes atomically with the successful initial-offer close or acceptance transaction. An unsuccessful conditional transition records nothing. Preserve rejection evidence when the manifest is later marked `RETRY_EXHAUSTED`.
- Scope fingerprint: SHA-256 of the normalized parent UUID plus sorted, unique physical shipment-unit UUIDs. Empty/incomplete legacy unit mappings are not merged with known scopes and are excluded from this feature's detection with `UNIT_SCOPE_UNKNOWN`.
- Store threshold warnings in a new `dispatch_rejection_warnings` table, unique by `(scopeFingerprint, streakStartOutcomeId)`. A warning stores its ID, source manifest, parent/unit scope, threshold outcome IDs, creation timestamp and immutable threshold snapshot. Subsequent rejection counts and lifecycle are current read projections, not edits to the original evidence.
- Serialize outcome insertion, streak calculation and warning creation using the existing dispatcher order row for that parent, locked transactionally. Multi-parent operations acquire parent locks in sorted UUID order, with a consistent lock order across acceptance and close paths. This also establishes outcome sequence order within each scope.

### Early-warning event — new

- Exchange: existing `vector.events`; routing key/type: `dispatch.cascading_rejection.v1`.
- Fields: `eventId` UUID, `eventVersion: 1`, `eventType`, `aggregateType: RejectionWarning`, `warningId` UUID, `manifestId` UUID, `parentOrderId` UUID, sorted unique `shipmentUnitIds` (1–100), `scopeFingerprint` SHA-256, `streakStartOutcomeId` UUID, `thresholdOutcomeIds` unique UUIDs (2–100), `rejectionCount` positive integer, `distinctDriverCount` integer at least two, `windowSeconds: 900`, `offerAttempt` positive integer, `maxRedispatchAttempts` positive integer, `occurredAt` UTC timestamp, `correlationId` UUID and nullable `causationId` UUID.
- Require `offerAttempt < maxRedispatchAttempts + 1`; this is an early warning only while a retry remains. A terminal attempt continues through existing retry-exhaustion handling without another early-warning event.
- Persist warning plus event in `stop_status_event_outbox` in the transaction that crosses the threshold. Use warning ID as aggregate ID; extend outbox constraints and publisher routing allowlists explicitly.
  - Correction: `stop_status_event_outbox` has no CHECK on `aggregate_type`/`event_type`; "extend constraints" means adding the key to the publisher allowlist in `stop-status-event-publisher.service.ts`. The agent producer reader currently hard-codes `aggregate_type='Manifest'`; add a separate reader for `aggregate_type='RejectionWarning'` instead of widening the existing query.
  - Correction: bind `dispatch.cascading_rejection.v1` to the **existing** agent queue (`dispatcher.agent.redispatch_exhausted.v1`), keeping delivery limit three and its DLQ; the consumer routes by `eventType`. Do not rename the queue.
- Event contains references and counts, with no driver free text or claimed root cause. Consumer attests it against the retained producer warning, immutable outcome ledger and outbox payload.

### Admin warning reads — new

`GET /api/v1/dispatch/rejection-warnings?limit=20&parentOrderId=<optional UUID>`

- Existing dispatcher auth/SUPER_ADMIN policy; `Cache-Control: no-store`. `limit` is an integer from 1–50, default 20. Invalid query values return HTTP 400. No business-state write endpoint is added.
- HTTP 200: `{ data: warnings }`, newest first. Return warning ID, source manifest ID, parent order/unit scope, creation time, immutable threshold snapshot, current rejection/distinct-driver/timeout counts for the recorded episode, reported-reason counts, current lifecycle, nullable agent case ID, diagnostic status and optional completed advisory.
- Lifecycle: `ACTIVE`, `RESOLVED`, `EXHAUSTED`, `SUPERSEDED`, or `STALE`. These are warning projections; they do not change order/manifest status. `RESOLVED` means affected units were accepted or the order became terminal; `EXHAUSTED` means their current recovery reached its retry boundary; `SUPERSEDED` means a newer rejection episode or changed unit scope; `STALE` means current database time is later than the recorded streak's first outcome time plus 900 seconds. Apply those rules in the listed priority order. If none applies and state reads are complete, use `ACTIVE`. An OFFERED retry alone does not resolve the warning.
  - Correction (definitions): **RESOLVED** = an `ACCEPTED` outcome with the same scope fingerprint exists after the streak start, or the parent's `dispatchStatus` is `CANCELED` (the only terminal value; `DISPATCHED`/`AWAITING_HANDOFF` do not resolve). **EXHAUSTED** = a manifest containing the parent has `offerResolution='RETRY_EXHAUSTED'` with `updated_at >= warning.created_at`. **SUPERSEDED** = a newer warning exists for the same parent, or a newer outcome exists for the same parent with a different scope fingerprint.
- Correction: the agent uses its own data source, so this dispatcher endpoint cannot join agent tables. It returns `agentCaseId: null` and `diagnosticStatus: 'UNKNOWN'`; admin-web fetches diagnostics separately from the agent host by episode key (`GET /api/v1/agent/cases/by-episode/cascading-rejection:<warningId>`, new read-only endpoint, PR C).
- Compute counts/lifecycle from bounded local dispatcher/ledger reads, without per-warning Fleet/Order HTTP calls on each poll. Missing facts produce `lifecycleVerified: false` with an observation timestamp, not an unsupported resolution claim. Storage failure returns a sanitized HTTP 503; the UI labels retained data as outdated rather than current.
- Correction: `agent_cases` has CHECK constraints on `case_kind` and on `episode_key` per kind. A migration adds `CASCADING_REJECTION`, a nullable `source_warning_id uuid` required only for that kind, and the rule `episode_key = 'cascading-rejection:' || source_warning_id`.
- `GET /api/v1/agent/cases/:caseId` supports the new `CASCADING_REJECTION` case discriminator and its stored advisory. Existing exhausted-case lookups and approval endpoints keep their behavior; no retry-exhaustion proposal is minted for this case.

### Advisory — new

- Use the existing immutable `ADVISORY` envelope, with `executionAuthority: false`, `actionable: false` and `requiresHumanApproval: true`. This feature exposes diagnostic suggestions, not executable assignment/payment proposals.
- Add a `cascadingRejection` section containing warning/order/unit references, evidence snapshot time, counted outcome IDs, rejection and distinct-driver counts, timeout count, reported reason counts, verified facts, unknown fields, investigation suggestions and evidence references.
- Every diagnosis has an evidence basis: `DRIVER_REPORTED`, `SYSTEM_VERIFIED`, or `UNKNOWN`. Missing reasons produce `REJECTION_CAUSE_UNKNOWN`. Different reported codes produce `MIXED_REPORTED_REASONS`; two matching non-UNSPECIFIED driver codes may produce `REPEATED_REPORTED_REASON` but cannot establish a verified root cause.
- Allowed investigation suggestions: `VERIFY_PICKUP_ACCESS`, `REVIEW_PICKUP_DISTANCE`, `REVIEW_DELIVERY_DISTANCE`, `REVIEW_ESCROW_REQUIREMENT`, `REVIEW_SCHEDULE`, `VERIFY_VEHICLE_CARGO`, `ASK_DRIVER_FOR_REASON`, `MANUAL_DISPATCH_REVIEW`. Map each driver code to its corresponding review suggestion; unspecified/OTHER reports use `ASK_DRIVER_FOR_REASON`. Include `MANUAL_DISPATCH_REVIEW` in each warning. Store evidence references for every suggestion.
- Current Order reads may verify recorded order attributes such as declared value; no wallet balance, customer rating, accessibility condition or financial defect is assumed from that. Missing financial evidence remains unknown. Do not recommend reducing declared goods value or bypassing escrow/security checks.

## Logic

1. With the new producer detection flag enabled, derive each parent's exact physical-unit scope from its initial manifest pickup stops. Deduplicate repeated stops/units for that parent. Ignore add-on offers in this version.
2. In the winning close/acceptance transaction, write one immutable outcome per parent scope. Preserve the true close cause independently of subsequent manifest resolution changes. Record ACCEPTED only when normal acceptance and its required payment checks succeed; an acceptance failure is not a rejection.
3. For each parent, read that scope's outcomes in committed sequence order within 900 seconds of the database detection timestamp. Bound the read to 100 outcomes; if a longer history is required to establish the episode, record `REJECTION_HISTORY_INCOMPLETE` and do not invent a threshold episode.
4. The current streak is the trailing uninterrupted sequence of `DRIVER_REJECTED` outcomes. An `ACCEPTED` or `OFFER_TIMEOUT` breaks it. Outcomes before the window do not count. Different or disjoint unit sets do not count toward one another.
5. Once the streak contains at least two distinct non-null source drivers, and a retry remains, create its single warning and outbox event. Use the earliest outcome in this current streak as episode identity. More rejections in the same streak update read projections without creating another warning or another agent run. A null source driver cannot help satisfy the distinct-driver threshold.
6. Commit, then continue current driver notifications, exclusions, cooldown, redispatch, and exhaustion behavior. The warning does not stop, slow down for investigation, or consume a remaining retry. Broker/LLM availability is not required for the committed warning to be readable.
7. The admin warning endpoint reads the durable threshold warning immediately after commit, so a disabled/busy agent does not hide the detected pattern. Admin polling refreshes every five seconds while the dispatch board is focused (Correction: RTK Query `pollingInterval: 5000` with `skipPollingIfUnfocused: true`; no new socket event). The guarantee is durable availability after commit, not that a human sees the alert before the next driver responds.
8. If the standalone agent and its cascade child flag are enabled, consume/attest the event, admit one case with episode key `cascading-rejection:<warningId>`, and ACK only after durable admission or duplicate/disabled disposition. Apply existing quotas, worker leases, fencing and deadlines.
   - Correction: "disabled" means the child flag `AGENT_CASCADING_REJECTION_ENABLED=false` while the agent itself runs: the consumer ACKs the cascading event with disposition `DISABLED` (logged, no case/run). With global `AGENT_ENABLED=false` the consumer does not start, so the event waits in the queue. The existing exhausted-case path keeps its current behavior (`AGENT_DISABLED` ⇒ requeue).
9. Investigation re-reads the producer warning/outcomes and current dispatch/order state using trusted authenticated reads. Summarize actual rejection reports, distinguish timeout, expose missing evidence, and generate the allowlisted review suggestions. Optional LLM text uses redacted codes/counts/verified projections; it cannot invent causality or replace deterministic counts and suggestions.
10. Re-read warning lifecycle before completing the fenced run. If already resolved, exhausted, superseded or stale, persist that observation and avoid presenting the historical advisory as an urgent active diagnosis. Existing retry-exhaustion cases remain authoritative for replacement proposals after the retry boundary.
11. Display the deterministic warning even while diagnostics are QUEUED, unavailable, quota-limited or disabled. An investigation failure leaves the warning and normal dispatch usable, with an explicit diagnostic status.

## Dependencies

- Existing dispatcher manifest rejection, timeout, successful acceptance, stop snapshots, order rows and reservation/locking boundaries.
- Existing PostgreSQL outbox publisher: confirmed delivery, retry/backoff, explicit supported keys. New outcome/warning tables and case discriminator require explicit migrations with integrity constraints.
- Existing `vector.events` agent quorum queue and DLQ: bind the new key; retain delivery limit three and durable admission. Extend authenticated producer attestation to the new warning aggregate.
- Existing agent run/decision/evidence/audit/quota foundation and authenticated Order reads. No new routing, map, wallet-writing or pricing integration is required.
- Driver `OrderAlertListener`, task store and both manifest-rejection API clients: offer an optional reason selector/note while retaining immediate `UNSPECIFIED` rejection and the current countdown/expired-offer handling.
- Admin dispatch page/API hook and agent display: separate repeated-rejection warning from manual-intervention/exhaustion messages, show counts/timeline and evidence labels. Use current React/Tailwind patterns and required loading/error states.

## Edge cases

- **Timeout vs reject:** A rejects, B times out, C rejects → no two-rejection streak. Never attribute the timeout to driver intent.
- **Split/batched orders:** One rejected manifest can create one outcome for each parent; repeated pickup stops do not multiply counts. Two disjoint parts or a regrouped unit set do not establish the same scope in this version.
- **Concurrent close/accept or repeated HTTP/broker requests:** Only the winning conditional manifest transition writes outcomes; warning uniqueness and admission receipts prevent duplicate alerts/runs. Replay cannot alter a recorded reason.
- **History before rollout:** Existing excluded-driver arrays and RETRY_EXHAUSTED rows cannot reconstruct active rejection reasons or a reliable streak. Detection uses new ledger facts only; do not backfill invented outcomes.
- **Final retry/quick acceptance:** If the threshold is reached only at exhaustion, use the current exhaustion flow. A retry accepted before investigation completes marks the warning resolved; no cancellation or reassignment is attempted.
- **Agent/broker outage:** Persist warning/event locally; publisher retries, agent poison messages use DLQ, and admin reads remain available. Existing retry handling stays independent.
- **Untrusted note:** Validate length, render as escaped text for authorized staff, and omit raw notes from logs, events and external model prompts. Driver text is never a system instruction.
- **Database failure:** Outcome/warning/event writes and their source close/accept transition roll back together; return the established sanitized failure response. Do not acknowledge a successful transition with missing required ledger facts when detection is enabled.

## Tests

1. A and B actively reject the same unit scope within 15 minutes, both nonterminal attempts → one durable warning/event after B; next retry still executes.
2. One rejection or two duplicate requests for the same manifest → no threshold warning and no duplicated outcome. Two offers to the same driver alone do not satisfy the distinct-driver threshold.
3. A rejects, B times out, C rejects → no cascade warning. A rejects, B accepts, C later rejects → new streak with one rejection. Payment failure during acceptance → no ACCEPTED or fabricated rejection outcome.
4. Rejections more than 900 seconds apart, unknown unit mappings, different parents or disjoint/regrouped unit sets → no combined cascade. Boundary at exactly 900 seconds is included.
5. Batched manifest with multiple parents/repeated pickup stops → one outcome per parent; independent scopes and at most one warning per threshold episode.
6. Third rejection in the same streak → one warning/agent run, updated current counts. New post-timeout/acceptance/window episode can create a new warning only after its own threshold is satisfied.
7. Final attempt reaches threshold → existing exhaustion event/manual handling; no extra early-warning event. Previously emitted warning projects EXHAUSTED when applicable.
8. Close/accept race and two concurrent closes → one committed outcome per parent; transaction rollback leaves no partial ledger/warning/outbox rows. RETRY_EXHAUSTED does not erase original rejection evidence.
9. Missing rejection body → compatible UNSPECIFIED outcome. Valid reason/note is stored; invalid code/type, unknown field, oversized note, or OTHER without note → HTTP 400 without closing the offer. Ownership failure records nothing.
10. Two INSUFFICIENT_ESCROW reports → driver-reported pattern and review suggestion, never a verified wallet shortfall or reduced-value recommendation. Unspecified reasons → REJECTION_CAUSE_UNKNOWN.
11. Publish retry, redelivery and ACK-then-restart → one durable warning/case/run; forged/mismatched producer event is rejected and repeated poison input reaches DLQ.
12. Agent disabled, quota exhausted, read timeout or LLM failure → deterministic warning stays readable, diagnostics explain unavailability, and normal retry/exhaustion still works.
13. Acceptance, cancellation, changed scope or 15-minute expiry before worker completion → correct lifecycle; unavailable dependency sets lifecycleVerified false instead of falsely resolving the warning.
14. Admin list validation/auth/no-store, driver countdown/late response, optional reason omission, duplicate-click loading, diagnostic loading/error and escaped note rendering behave as specified. Existing exhausted-case views/approval tests remain valid.
15. Worker loses lease/deadline or migrations encounter existing supported case kinds → fencing/integrity remains enforced, with no corrupt synthetic/split/exhausted case data. More than 100 relevant outcomes does not produce an invented complete-history claim.

## Notes / Constraints

- Proposed producer flag: `DISPATCH_CASCADING_REJECTION_ENABLED=false`; proposed standalone child flag: `AGENT_CASCADING_REJECTION_ENABLED=false`, requiring existing global agent enablement. Producer detection may remain enabled with agent diagnostics disabled. Add the child setting to the strict agent config allowlist.
- Fixed MVP threshold/window: two distinct rejecting drivers, 900 seconds. Do not add configurable escalation policies, automatic pause/resume, or extra admin write APIs in this feature.
- FinOps/availability: indexed parent/scope/time/sequence reads capped at 100, one warning and agent investigation per episode, existing agent hard budgets, at most one extra Order detail read per diagnosis. Deterministic detection and display require no model calls or new external service.
- Detection trade-off: exact unit scopes avoid false patterns from independently split deliveries, but deliberately miss a pattern spanning regrouped units or add-on offers. Durable evidence and explicit scope make that limitation defensible and leave room for later cross-scope analysis.
- Diagnostic trade-off: reason capture improves evidence but remains self-reported. This feature helps admin decide what to investigate; it makes no statistically established causal claim from two rejections.
- Scope excludes the deferred incident GPS/OSRM proposals, price/fee or declared-value changes, automatic escrow overrides, automatic customer/driver messaging, customer-rating inference, and alternate-vehicle execution.
- Workflow: review this spec first, then make its commit the first task commit on a correctly named branch and prepare `IMPL_PLAN.md` for Gate 1. After plan approval, deliver entities/contracts for review before incremental implementation.
- Delivery split (to respect the 3-day branch rule), sequential PRs on slug `agent-cascading-rejection`:
  - **PR A** `feature/pt-agent-cascading-rejection` — transactional offer close, reject reason API, outcome ledger, streak detection, warning + outbox event, publisher allowlist. Tests 1–9, 15 (ledger part).
  - **PR B** — admin warning read endpoint, admin-web warning panel, driver-app reason selector. Tests 13, 14.
  - **PR C** — agent case kind/migration, event consumer/attestation, deterministic advisory, by-episode read. Tests 10–12, 15 (agent part).
