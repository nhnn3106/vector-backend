---
name: seed_mock_data
description: Reset and verify development data through the current service owners and event contracts.
---

# Development reset and demo seed

Use this skill only for the Vector Backend development environment. It resets
IAM, Fleet, Dispatcher, and Order data, then relies on the application-owned
seeders and normal RabbitMQ events to rebuild projections.

## Seeded state

- IAM creates the four roles, `admin@vector.com`, five approved business
  accounts, and five approved driver-KYC accounts.
- Dispatcher creates its five merchant projections from IAM enterprise events.
- Fleet creates the five driver projections from IAM driver events, then creates
  five assigned vehicles and three vehicle categories for those demo drivers
  (van, truck, and a verified FROZEN reefer truck for driver05).
- Order starts empty. Test orders and their physical `shipment_units` must be
  created through the real order API or business UI.

The script does not insert a Fleet or Dispatcher projection directly. Cross-
service references are created only through existing events.

## Configuration

The script reads the repository root `.env`. It needs `DB_HOST`, `DB_PORT`,
`DB_USER`, `DB_PASSWORD` and `IAM_DB_NAME`, `FLEET_DB_NAME`,
`DISPATCHER_DB_NAME`, and `ORDER_DB_NAME`. Per-service `*_DB_HOST`,
`*_DB_PORT`, `*_DB_USER`, `*_DB_PASSWORD`, and `*_DB_SSL` overrides are
supported.

Never log a database password or connection string containing one.

## Required workflow

Run commands from `.agents/skills/seed_mock_data/scripts`.

1. Inspect targets and row counts first:

   ```bash
   npm run check
   ```

2. Only after explicit user approval to destroy the development data:

   ```bash
   npm run reset:dev
   ```

3. Purge RabbitMQ queues and Redis cache, then start the affected services with
   `SEED_DEMO_DATA=true`:

   ```bash
   docker compose up -d --build iam-service fleet-service dispatcher-service order-service
   ```

4. Once the IAM events have been consumed, verify the expected empty-order
   baseline and five ready drivers:

   ```bash
   npm run verify
   ```

`reset:dev` refuses PostgreSQL system databases and requires an explicit
confirmation flag internally. It is destructive and must not be used for a
shared or production database. `npm run seed` is deliberately non-mutating and
only directs the operator to the native service seed.
