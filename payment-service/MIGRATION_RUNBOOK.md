# Payment Database Migration Runbook

## Scope

`V1__create_cod_settlements.sql` introduces the COD settlement state machine and indexes. It performs no inferred backfill and does not move wallet balances.

Flyway is configured with `baseline-on-migrate=true` and `baseline-version=0`. Therefore:

- a clean database applies V1 directly;
- a legacy non-empty database without `flyway_schema_history` receives a version-0 baseline and then applies V1;
- a restarted service validates V1 and executes no migration a second time.

Flyway runs during application startup before JPA/Hibernate schema update. Keep the existing `ddl-auto` value until all legacy entities have dedicated migrations.

## Pre-deployment checks

1. Back up the Payment database using the platform's normal snapshot mechanism.
2. Confirm no duplicate non-null `payment_transactions.reference_code` values exist before creating its unique index.
3. Run `PaymentFlywayMigrationTest` against PostgreSQL. It covers clean, legacy-without-history, and repeat migration cases.
4. Confirm the service account can create tables, indexes, constraints, and `flyway_schema_history`.

## Verification

After startup, verify:

```sql
SELECT version, description, success
FROM flyway_schema_history
ORDER BY installed_rank;

SELECT indexname
FROM pg_indexes
WHERE tablename = 'cod_settlements';
```

Expected state: one successful V1 row, the unique `(order_id, driver_user_id)` constraint, state/lookup indexes, and the partial unique winning-reference index.

## Rollback

Do not drop `cod_settlements` after the service has accepted COD traffic: its rows and ledger links are financial audit evidence. Roll back the application binary first and disable new COD collection traffic. Preserve the table for reconciliation.

For a failed pre-traffic deployment only, restore the database snapshot rather than editing Flyway history manually. Never delete a successful history row or infer terminal settlement states from legacy descriptions.
