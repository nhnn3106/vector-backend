---
name: payment-service-management
description: Maintain Payment wallet, Sepay, escrow, and COD settlement flows; use for ledger changes, provider webhooks, financial idempotency, or Payment migrations.
---

# Payment Service Management

## Financial sources of truth

- `wallets.user_id` is the canonical IAM user ID stored as a string. A Fleet driver profile ID must be resolved server-side before it is used as a wallet key.
- `payment_transactions` is the structured ledger. Use `orderId`, `referenceId`, `referenceType`, type, status, and provider `referenceCode`; descriptions are display text, never matching keys.
- `cod_settlements` is the mutual-exclusion record for COD collection. Its business key is `(order_id, driver_user_id)` and its terminal states are `CASH_SETTLED`, `QR_SETTLED`, and `CANCELLED`.
- Redis delivery sessions route Sepay content to an order/driver. They have a TTL and are neither a payment record nor an idempotency source.

## COD invariants

- `OPEN` is the only state from which cash, QR, or cancellation can win. Lock the settlement row and update balances, hold balance, ledger, and state in one database transaction.
- A QR `PENDING` ledger entry is only collection intent. Only a matched incoming Sepay webhook with the exact amount can produce `QR_SETTLED`.
- Cash settlement remits driver escrow to the business wallet. QR settlement refunds the driver's escrow into available balance and credits the business wallet from the bank transfer.
- A terminal state never changes to another terminal state. A late real bank transfer becomes `UNMATCHED_SEPAY_TRANSFER/NEEDS_REVIEW`; it must not credit the business twice.
- Provider `referenceCode` is globally unique in the current Sepay contract. Duplicate references are no-ops; two different late references remain two review records.
- Never trust order code, business owner, driver owner, or amount from the Driver App. Obtain them from Order's internal COD collection contract.

## Cancellation and returns

- Cancellation before pickup may atomically change `OPEN -> CANCELLED` and refund escrow once.
- `RETURNING` is not a refund state. Hold escrow until Order confirms its existing successful return terminal or Operations performs reconciliation.
- A cancellation arriving after cash or QR settlement creates one structured review record and does not reverse ledger entries automatically.

## Interfaces and migrations

- C3 internal escrow contract: `hold-batch` accepts a canonical UUID `operationId` and returns owner-aware reservation receipts; the legacy operation-less batch remains for pickup safeguards and grants no compensation ownership. Order Service's single-hold API and stable `ESCROW-HOLD:{manifestId}:{orderId}` remain unchanged.
- `release-holds` requires `operationId`. A reservation ID alone is not authority. The endpoint cancels **all** reservations owned by that operation; supplied IDs must match the corresponding owned rows. Omit IDs only for an uncertain/lost hold response. Foreign-owned rows are never refunded.
- No Payment schema/table is added. Existing `payment_transactions` stores a zero-value `ESCROW-ATTEMPT:{UUID}` marker (`referenceType=ESCROW_ACCEPTANCE_OPERATION`, `referenceId=SHA-256` of immutable batch inputs), and owned hold rows use `referenceType=DRIVER_ESCROW:{UUID}`. Canonical wallet ownership remains the wallet relation; monetary rows retain driver `referenceId`. Marker descriptions are display text, never matching keys.
- Resolve Fleet-to-IAM identity before entering the ledger transaction. Lock canonical wallet before all reservation reads/writes; hold/release/fencing/refund are atomic. Cancellation marks the operation CANCELLED even when hold has not arrived, preventing delayed hold after compensation. Shortfall or reservation mismatch rolls the transaction back and leaves Dispatcher compensation durable for reconciliation.
- Refunded hold rows are renamed `ESCROW-CANCELLED:{ledgerId}`, freeing the stable key. Old operation tombstones must be retained: delayed compensation cannot affect a newly owned reservation. Do not delete fencing markers as routine cleanup.
- Nonmonetary markers remain in the ledger but are hidden from driver history and do not publish wallet notifications. Existing monetary `wallet.transaction.recorded` events are unchanged (registry no-op).
- Deploy this Payment contract before Dispatcher C3, with a coordinated stop/drain of old acceptance requests: old key-only release requests now fail closed. Legacy owner-less holds require reconciliation, never ownership reassignment by a new attempt.
- Offline tests exercise actual ledger methods with mocked repositories/transaction serialization; real PostgreSQL atomic rollback/concurrency remains unverified until an isolated DB run is separately approved.

- Public Driver App API shape remains under `/api/v1/wallets/delivery-collection/*`; authorization compares JWT wallet access to `driverUserId` returned by Order.
- Payment calls `GET /api/v1/orders/internal/{orderId}/cod-collection?fleetDriverId=...` with `X-Internal-Api-Key`.
- Flyway uses baseline version `0`; `V1__create_cod_settlements.sql` must run on both clean databases and legacy non-empty schemas without history before Hibernate updates legacy entities.
- Read [payment-service/MIGRATION_RUNBOOK.md](../../../payment-service/MIGRATION_RUNBOOK.md) before rollout or rollback of Payment migrations.
