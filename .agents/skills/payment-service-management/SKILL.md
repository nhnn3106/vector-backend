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

- Public Driver App API shape remains under `/api/v1/wallets/delivery-collection/*`; authorization compares JWT wallet access to `driverUserId` returned by Order.
- Payment calls `GET /api/v1/orders/internal/{orderId}/cod-collection?fleetDriverId=...` with `X-Internal-Api-Key`.
- Flyway uses baseline version `0`; `V1__create_cod_settlements.sql` must run on both clean databases and legacy non-empty schemas without history before Hibernate updates legacy entities.
- Read [payment-service/MIGRATION_RUNBOOK.md](../../../payment-service/MIGRATION_RUNBOOK.md) before rollout or rollback of Payment migrations.
