# IAM service: development demo data

`docker compose` enables an idempotent development seed by default through
`SEED_DEMO_DATA=true`. Each startup creates any missing record below and leaves
existing accounts unchanged.

| Type | Accounts | Password |
| --- | --- | --- |
| Administrator | `admin@vector.com` | `admin` |
| Business | `business01@vector.test` to `business05@vector.test` | `VectorDemo123!` |
| Driver | `driver01@vector.test` to `driver05@vector.test` | `VectorDemo123!` |

The five business accounts receive approved enterprise profiles. The five driver
accounts receive approved driver KYC profiles and publish the normal IAM events
so Fleet and Dispatcher can build their own projections. No service database is
written directly by IAM.

This fixture is for local/development databases only. Disable it for any shared
or production-like database:

```powershell
$env:SEED_DEMO_DATA = 'false'
docker compose up -d --build
```

Schema changes are applied on startup in the compose development configuration
with `SPRING_JPA_HIBERNATE_DDL_AUTO=update` (Java services) and
`TYPEORM_SYNCHRONIZE=true` (Dispatcher). Use a migration-based deployment
strategy before production.
