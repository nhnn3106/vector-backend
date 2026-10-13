# C3.1b Owned PostgreSQL Harness Architecture Plan

Date: 2026-10-11. Status: STEP 1 PLAN ONLY; implementation and environment execution require separate approvals.

## Scope and verified baseline

The accepted baseline is C3.1a: 88 pure guard tests and 1112 total tests in 33 suites. The ten-table metadata graph remains 10 PK, 12 FK, 10 UNIQUE, 81 CHECK and 27 indexes. Audited HEAD is `91730d7a46c18790396337b7440915705c0d1053`, branch `feature/dispatcher-service/agent-c1-contracts`; G1/G2/G3/C3.1a changes are uncommitted and the index is empty. This document changes no implementation, package, migration or configuration.

Reuse `test/agent-postgres/target-contracts.ts` and `target-guard.ts`. Their `CONSISTENT_NOT_VERIFIED` result is only a consistency predicate, with `connectionAuthorized=false`. C3.1b adds the provenance acquisition and private lifecycle around that predicate; it must never reinterpret a caller-created result as authorization. A future C3.2 factory and migration allowlist are separate components. C3.1b can verify a disposable database but cannot execute Agent migrations.

Source evidence: `src/app.module.ts` loads dotenv and DB_* settings, defaults synchronization on, includes business subscribers and runs existing migrations automatically. It is forbidden as a harness import. Installed `typeorm/data-source/DataSource.js` conditionally runs dropSchema/migrationsRun/synchronize during initialization, and `driver/postgres/PostgresDriver.js` defaults installExtensions on. The four flags must be explicitly false. `tsconfig.build.json` excludes `test`; all harness files stay there. The existing Compose file does not define a PostgreSQL server/version. Deployment server major/minor, Docker engine identity and platform remain UNVERIFIED; no business connection is permitted to discover them in this task.

## Trusted versus untrusted boundary

| Boundary | Trusted source after the corresponding gate | Untrusted input and rejection |
| --- | --- | --- |
| Harness session | Private factory closure; crypto.randomBytes-generated nonce, credentials and marker token; creation responses from the approved local daemon | Caller records, URLs, verified flags, snapshots, test fixtures, process environment and externally supplied credentials |
| Docker transport | Reviewed local Engine API adapter bound to one approved socket/Windows named pipe and daemon identity | DOCKER_HOST/context override, remote TCP daemon, shell command strings, caller-selected API paths or inspect JSON |
| Image profile | Reviewed immutable profile with registry manifest digest, config image ID, platform and expected image config | Floating tag, inferred digest, silent image substitution or host-architecture fallback |
| Observations | Fresh responses obtained internally from exact recorded IDs; raw-field checks precede normalization | Labels alone, suffixes, localhost alone, supplied normalized snapshots or omission of unsupported raw fields |
| Connection authority | Private session membership and external-ownership gate; credentials held by harness | C3.1a output, public constructor, serialized token, prototype clone or TypeScript assertion |
| Migration authority | Later explicit operation approval plus verified connection and reviewed immutable migration manifest | Any capability that only permits connection, arbitrary migration classes/globs/SQL or a new operation not approved |

Trust assumes an honest local Docker daemon and OS. A malicious host administrator with Docker access can inspect secrets and replace observations; neither labels nor an in-process capability can defend against that authority. Mocking a transport is permitted only inside offline tests. The production harness entry point must construct its transport internally; it must not export a global transport setter or accept dependency injection of caller-created inspection data. Test-only composition belongs to unexported/internal components tested directly.

## Image and PGDATA compatibility

Provisional candidate, subject to deployment-version and profile approval: Docker Official `postgres:17.11-bookworm`, Linux amd64. Official repo-info inspected on 2026-10-11 publishes these distinct identifiers:

- OCI index digest: `sha256:3645570cccdfa447589da9f57dd740faa29b30938e861289a5574b6ca6b03826`.
- Linux amd64 manifest digest: `sha256:66aafa11cf15800a3c94763f7e11d1e7b2e37e5e84bc4ce027cb6e1e4bfaf4df`.
- Config image ID: `sha256:589f742565e4f6d22149176b032974f55f8201a8a37b71ed587ec5c6902e689f`.

These are candidate publication metadata, not evidence of a local image or deployment compatibility. The profile proposes pulling only the platform manifest by digest after explicit setup/pull approval, then comparing local image ID, architecture, OS, entrypoint, command, labels, volumes and environment against the reviewed profile. An OCI index digest is not a config image ID: container.Image is compared to the config ID, while artifact provenance is checked separately. No auto-update of any digest is allowed. [Official artifact metadata](https://raw.githubusercontent.com/docker-library/repo-info/master/repos/postgres/remote/17.11-bookworm.md).

The candidate uses PGDATA `/var/lib/postgresql/data` and declares a VOLUME at that path. Configure one explicit tmpfs there to prevent an implicit anonymous volume; inspect the actual result and reject any volume. PostgreSQL 18+ uses a different layout, so selecting it requires a separately approved C3.1a profile revision, not an override. If deployment uses another major, choose a reviewed matching image before real setup; do not claim a PG17 test proves deployment compatibility. [Image layout reference](https://hub.docker.com/_/postgres), [PG17 Dockerfile](https://raw.githubusercontent.com/docker-library/postgres/master/17/bookworm/Dockerfile).

Initial proposal: 512 MiB PGDATA tmpfs (within the accepted 64 MiB..1 GiB cap), 2 GiB container memory and a bounded CPU/PID limit. No host bind, named/anonymous data volume, volumes-from, secrets mount, custom init scripts, extra WAL directory or additional user mount. Engine-managed `/proc`, `/dev` and `/dev/shm` are distinguished from user-configured mounts using the pinned engine/profile; the adapter must not strip an unexpected user mount. Tmpfs may use host swap, so this is disposable lifecycle storage rather than a secure-erasure guarantee. Fixtures remain synthetic. [Tmpfs behavior](https://docs.docker.com/engine/storage/tmpfs/).

Use a newly created, session-labelled internal bridge network; one container attachment, no links, extra hosts, host/overlay networks or external attachments. Publish only TCP5432 to `127.0.0.1` with daemon-assigned host port, then retain the inspected actual port. Do not choose a port by opening/closing a host socket. Require Engine >=28.0 for the initial profile because older engines have documented localhost publishing exposure. Internal bridge plus published-loopback reachability on the chosen Docker Desktop platform is an explicit real test gate. On failure, stop; do not switch to non-internal networking or a remote/host address. [Port/network behavior](https://docs.docker.com/engine/network/port-publishing/).

## Docker observation adapter

Use Node's existing HTTP support against a reviewed local Docker Engine socket: an explicitly approved Windows named pipe for Docker Desktop Linux containers, or `/var/run/docker.sock` on Linux. Do not discover an endpoint from DOCKER_HOST, CLI context or a caller URL. The exact Windows endpoint, daemon ID, Engine/API version and Linux/amd64 mode must be confirmed at setup; unsupported versions stop before resource creation. No CLI, shell, PowerShell, exec interpolation or new Docker package is required. Requests use fixed Engine routes and validated IDs encoded as path segments; resource JSON is produced by the harness, not concatenated command text. [Engine API reference](https://docs.docker.com/reference/api/engine/).

The adapter reads `/version`, `/info`, image inspection, container inspection, network inspection and a fixed ownership-marker archive. API compatibility is explicitly pinned after version review. Bound request timeout at 5 seconds, raw JSON response at 1 MiB and marker archive at 16 KiB; raw bytes are ephemeral and never attached to errors/logs. All observations have private monotonic capture time and daemon/boot identity. Credential-bearing Config.Env is parsed privately, compared and converted to digests; never returned. Duplicate/missing env names are rejected. Compare PGDATA, POSTGRES_DB and POSTGRES_USER values to generated identities before digest normalization, and compare POSTGRES_PASSWORD to the generated high-entropy password. The image's reviewed defaults supply the remaining environment inventory; no process.env spreading or password-file mechanisms.

Raw-field policy must validate at least:

| Observation | Exact comparisons or forbidden conditions |
| --- | --- |
| Image | Artifact/profile, config ID, platform, entrypoint/Cmd and reviewed env/volume declarations |
| Container | Full ID, image ID, ownership labels, running state, RestartCount, StartedAt, PID and stored creation identity |
| HostConfig | Binds, Mounts/Tmpfs, VolumesFrom, Privileged, CapAdd, devices, PID/IPC/network mode, extra hosts, restart policy and unsupported security/execution overrides |
| Ports | HostConfig.PortBindings and NetworkSettings.Ports agree; exactly one active 5432/tcp mapping, loopback only, valid actual host port; no extra protocol/IPv6 exposure |
| Mounts | Actual effective tmpfs destination and bounded size; no source volume, bind or unrelated configured mount; no unsafe links |
| Network | Exact ID, driver, Internal, ownership labels, approved gateway/options and exactly recorded container; no additional networks/endpoints |
| Marker | Exact fixed path, ordinary file, bounded content, nonce/token/container/database/user; no symlink/hardlink or path traversal |

Some raw Engine properties are defaults or version-specific. Define their reviewed baseline and explicitly reject unsupported non-default options before constructing the C3.1a normalized snapshot. Do not pretend absence of a Docker Secrets field proves absence of secret bind mounts: check mounts, environment-file options, executable/config overrides and complete raw config. Actual tmpfs size may be represented in HostConfig mount options rather than Mounts; read both and reject inconsistent or unknown representations. Never synthesize a missing size or networking observation from expected values.

## Private creation record and lifecycle

Only `createOwnedPostgresSession()` may generate and retain the record in a module-private closure. Public parameters are limited to a reviewed profile ID and separately gated test operation; callers cannot choose a DB URL/user/password/container ID/nonce or supply inspection. Store a 256-bit random nonce, independent marker token, high-entropy ephemeral bootstrap password, bounded generated database/user names, daemon ID, exact returned IDs, image identity, network/port and creation/boot clocks. A predictable database suffix is only a diagnostic label, never authority. Credentials stay private and in memory; JavaScript cannot promise byte-perfect secret zeroization, and Docker administrators can inspect container environment.

Lifecycle: NEW -> RESOURCE_CREATED -> EXTERNAL_VERIFIED -> CONNECTABLE -> DB_VERIFIED -> CLOSING -> CLOSED. Any mismatch/expiry/timeout moves to REVOKED. Revocation is permanent for that boot/session. Restart, tmpfs loss or target replacement requires a newly approved session, not record repair or marker recreation. A partially created resource with known ID has a narrowly scoped cleanup record; an uncertain create outcome without an exact returned ID is reported as an orphan requiring review, never adopted/deleted by broad label or name search.

## Container creation and verification sequence

```mermaid
sequenceDiagram
    participant U as Approved test entry
    participant H as Private harness
    participant D as Local Docker Engine
    participant P as Owned PostgreSQL
    U->>H: Reviewed profile + setup authorization
    H->>D: Verify daemon and pinned image
    H->>D: Create labelled internal network/container
    D-->>H: Exact creation IDs
    H->>D: Inspect created resource and start exact ID
    H->>D: Fresh full ownership inspection
    H->>D: Write/read fixed container marker
    H->>H: Pure guard + private provenance gate
    H->>P: Private bootstrap connection
    H->>P: Identity probes and harness marker bootstrap
    H->>P: Re-read marker/identity
    H->>H: Issue private connection capability
    U->>H: Separately approved future migration operation
    H->>D: Fresh ownership revalidation
    H->>P: Revalidate same checked-out connection
    H->>H: Future scoped migration permit
```

1. Verify local daemon/profile and approved immutable image before any resource creation. Pulling is a separate setup action; no automatic fallback or startup in the current PLAN.
2. Create the labelled internal network, then a stopped container attached by its returned full network ID, with explicit loopback publication, tmpfs and fixed command. Save each exact successful creation result immediately.
3. Inspect stopped container using a phase-aware predicate (C3.1a running=true guard cannot validate this stage), verify image/config/labels, then start only that ID. Bound total startup to 120 seconds without resetting its deadline; no SQL health check before ownership.
4. Inspect running container/network/image and retain its StartedAt/PID/RestartCount boot fingerprint. Only after this external gate may the adapter write a fixed ownership file `/tmp/vector-agent-ownership.json` via Engine archive API. Upload one bounded regular-file tar member with fixed name/mode; read it back without extracting to the host filesystem. The marker is outside PGDATA to avoid contaminating initdb's empty-directory requirement. It contains no password.
5. Compare the marker to the private record, normalize the complete observations and invoke the existing guard. Matching data plus trusted acquisition creates an internal external-verification state. The caller receives no record or administrative client.
6. Immediately reinspect before opening the first private bootstrap connection. Use exact loopback port and newly generated password; all targets/methods are fixed. Readiness retries are bounded to the same owned target and startup deadline, with fresh ownership checks; identity mismatch never retries/falls back. Only connection-refused/startup-not-ready on that same boot may be retried.

The Official Image performs its own internal initdb bootstrap, including a temporary local server. This is distinct from the harness opening a database connection; the external gate precedes every harness SQL connection. [Entrypoint source](https://raw.githubusercontent.com/docker-library/postgres/master/docker-entrypoint.sh).

## PostgreSQL bootstrap and identity probes

Use private `pg.Client` with an explicit complete host/port/database/user/password configuration; no connectionString, business defaults, PG environment fallback, .env, pooler or replication target. Set connection/query timeout 3 seconds and keep startup within the single 120-second deadline. Do not export the client or a generic arbitrary-query callback. Parameters handle values; any generated role/database identifier uses a closed identifier validator and correct quoting, never string concatenation from caller data.

Before bootstrap writes, read and strictly validate:

- `current_database()`, `current_user` and `session_user` match generated database/bootstrap user; database owner resolves to the expected role, with expected connection permission.
- `server_version_num` matches the approved major/minor (candidate17.11: 170011), `server_encoding` and catalog encoding are UTF8, `TimeZone` is UTC after explicit startup configuration, and `data_directory` matches PGDATA.
- `inet_server_port()` is 5432, backend PID and database/role OIDs are captured. Internal server address is not the host-published address and is not used as substitute target ownership proof.
- Initial database has no Agent tables, business objects, unexpected harness schema, user-installed extensions or unapproved init scripts. Built-in catalog/extension baseline must be enumerated from the pinned clean image rather than assuming no built-ins exist.

On the externally verified disposable database only, create the dedicated `agent_test_harness` schema and one private singleton ownership marker, using a transaction and bound values. The marker binds nonce, token digest, container/daemon/image/network identity, database/role OIDs and profile hash. Its existence alone never authorizes another session. Re-read and compare it to the private creation record before transitioning to DB_VERIFIED. No Agent tables or migration history are created here. Probes are fixed internal queries, not caller-provided SQL. [PostgreSQL identity functions](https://www.postgresql.org/docs/current/functions-info.html).

Keep the bootstrap superuser private; connection capabilities for ordinary tests must not expose it. Provision a separate generated NOSUPERUSER/NOCREATEDB/NOCREATEROLE login and record its identity privately after bootstrap. Its initial privileges cover only approved probes and marker SELECT. Runtime/cleanup/schema-owner role policy remains the separately approved C3.3 plan; do not silently grant DDL to the connection role. C3.1a checks the initial bootstrap identity; subsequent role-specific identity probes use private records, not a falsified replacement inspection user. Additional test/migration role contracts are an explicit C3.1b contract refinement for review.

## Capability issuance, permissions and revocation

Propose an opaque frozen handle with no enumerable payload, no constructor export and no credential fields. A module-private WeakMap keyed by the exact object stores session/daemon/container/boot, target, permission, role and expiry. Every consuming method performs runtime membership and identity checks; type annotations or an interface/brand are not authorization. A cloned object, JSON/structuredClone result, token from another process or another module instance has no membership. No handle contains serializable authority, and public methods never accept a caller-created verified flag. A holder must treat the handle as a bearer credential even though it contains no password.

CONNECT capability: issued only after DB verification; valid for at most 30 seconds to admit a connection. It permits harness-owned probe/test operations against the verified low-privilege role. It does not return credentials or allow migration execution. Expiry/revocation cancels managed operations and closes managed connections; no detached caller-owned pool.

MIGRATE permit: separate future handle, operation-specific and single-use, issued only after a connection capability, explicit execution approval, fresh Docker/SQL checks and a reviewed migration manifest. The manifest binds class identities/source hashes, allowed direction, namespace, migration history table and transaction policy; it is never supplied by the caller. C3.1b has an EMPTY execution manifest and issues no MIGRATE permit. C3.2/3 must define this consumer before migration execution is possible. Down/rollback requires an independently reviewed permit and non-destructive policy.

Revoke all handles on session close, deadline, daemon change, restart, marker/config mismatch, connection loss or observer failure. Do not recreate credentials/marker or resume a revoked boot. A private mutex prevents teardown racing capability issuance/operation admission. Tests use managed connections; each new connection repeats ownership and SQL identity checks.

## Revalidation and TOCTOU limits

Use private monotonic deadlines, not caller clocks. An external inspection used to admit a connection/operation must be at most one second old; perform it immediately before the action and compare both expected identity and boot fingerprint. Reinspect after connection establishment and before bootstrap or privileged SQL. Before each later migration transaction, acquire the harness operation mutex, revalidate Docker, then check identity/marker on the SAME checked-out SQL connection and execute through its same transaction/query runner. Never probe one pool connection and perform DDL on another. Concurrent tests need independently tracked, probed connections; no generic pool escape hatch.

Fresh inspection and pinned authenticated connections reduce stale-observation races; they cannot atomically lock Docker, the OS port mapping and PostgreSQL as one system. A stopped/replaced server breaks the old connection; the harness must abort rather than reconnect and continue an operation. Never blindly retry ambiguous commit outcomes. A local privileged adversary remains outside the guarantee. Test restart, port rebinding, capability expiry and teardown races explicitly; do not claim inspection timestamps eliminate TOCTOU.

## DataSource boundary for C3.2

C3.1b creates no migration DataSource. The future factory must require a privately recognized CONNECT handle and an internal explicit configuration; no AppModule/dotenv/config service imports, URL fallback, caller extra options, entity/migration globs, subscribers or production migration classes. Enumerate the ten approved Agent entities and reviewed Agent migration classes directly. Require `synchronize=false`, `migrationsRun=false`, `dropSchema=false`, `installExtensions=false`, empty subscribers and disabled sensitive SQL logging. Explicitly prohibit extension arrays and arbitrary extra callbacks/configuration.

Initialization is a connection/probe action, not migration approval. A factory-created DataSource must remain private because exposing it exposes runMigrations/synchronize/dropDatabase/query. Only a separate operation wrapper checks MIGRATE permits. Spy tests and actual least-privilege tests must prove initialize performs no schema/extension DDL; mock flags alone do not prove real driver behavior. G1/G2/G3 remain unchanged.

## Teardown safety

Revoke capabilities first, reject new operations, await/cancel bounded managed operations and close SQL handles. Reinspect the exact daemon/container/network IDs against the private session record before each destructive Engine action. Validate labels, image, original creation identity and marker where available. Teardown has a phase-aware predicate; a stopped container cannot satisfy C3.1a running=true and must not be normalized into a fake running snapshot. Closed/stopped/archive-read behavior must be tested; missing proof fails closed.

Stop only the exact owned running container, reinspect its stopped identity, then delete that exact ID without volume removal. Remove the exact owned network only after confirming its labels/ID and zero attachments. Never call prune, remove by broad labels/name, delete external volumes, remove the shared image, issue DROP DATABASE or remove host directories. Unexpected volumes or ownership uncertainty mean no destructive fallback; return a sanitized cleanup failure and retain resources for reviewed handling. Partial create/start failure uses the exact creation IDs and original labels; if those cannot be verified, leave an orphan rather than guessing. Do not adopt resources from a previous process/session after a crash. A later orphan lifecycle review is separate work.

## File-by-file implementation proposal

All entries below are TO-BE, not created by this PLAN. Each component has its own review stop; real setup approval is not implied by code approval.

| Component | Files | Responsibility and gate |
| --- | --- | --- |
| B1 profile/contracts | `test/agent-postgres/postgres-image-profile.ts`, paired spec; `target-contracts.ts`, `target-guard.spec.ts` only for explicitly reviewed refinements | Pin candidate/profile; add phase/boot/provenance and role boundaries without granting C3.1a output authority; offline only |
| B2 observation adapter | `docker-engine-adapter.ts`, paired spec; `docker-inspection.ts`, paired spec | Fixed local transport/route allowlist, raw inspection policy, bounded redaction, archive marker handling; mock responses only |
| B3 lifecycle/capabilities | `owned-postgres-harness.ts`, paired spec; `target-capability.ts`, paired spec | Private records, mutex, state transitions, membership/expiry/revocation and teardown; no caller inspection injection; offline tests |
| B4 SQL probes | `postgres-identity-probes.ts`, paired spec | Private pg client boundary, fixed bootstrap/marker/probes and low-privilege connection role; mock clients only until setup gate |
| B5 real-environment tests | `owned-postgres-harness.environment-spec.ts`, `jest-agent-harness.json`, `fixtures.ts` | Explicit runner requiring setup authorization; real create/probe/restart/teardown tests, no Agent migrations |
| Later C3.2 | Safe DataSource factory and migration source listed in the existing C3 plan | Separate approval; not implemented in C3.1b |

No new dependency is proposed: existing Node HTTP/crypto and pg suffice. The archive implementation must be deliberately bounded and reviewed or a dependency proposal made before use; no general archive extraction library is assumed. New source remains outside runtime build. Existing C3.1a contracts cannot express daemon/boot/phase/capability/multiple-role provenance; keep those private or propose explicit reviewed additional contracts. Do not alter accepted G1/G2/G3 metadata or public C1 APIs.

Offline commands after implementation: focused `npx --no-install jest --rootDir . --runInBand --forceExit --runTestsByPath <reviewed specs>`; full nonintegration tests with explicit rootDir and exclusion of both integration.spec and environment-spec; `npx --no-install tsc --noEmit`; ESLint/Prettier for `src/agent` and `test/agent-postgres`; tracked/untracked whitespace checks. The real runner is separate, has no default execution path and cannot be selected by ordinary unit tests.

## Offline and real-environment test matrix

| Scenario | Offline expectation | Real gate proof required |
| --- | --- | --- |
| Forged creation record/inspection | Public API rejects supplied record/transport/snapshot; mock positive remains non-proof | Only actual created IDs retained; inspect responses obtained from local daemon |
| Wrong container/image/network/nonce | Reject before connect; no target fallback | Independent owned container or modified labels cannot be adopted |
| Digest versus config ID | Validate profile relation; distinguish identifiers | Pull-by-digest and image config/platform match |
| Port/loopback mismatch | Reject extra/missing/IPv6/string binding | Actual loopback mapping and nonloopback exposure policy; internal network reachability |
| Unexpected mounts/secrets/config | Reject raw extra fields/non-default unsafe settings before normalization | No anonymous volumes despite image VOLUME; effective tmpfs size/layout match |
| Environment/credential contamination | No inherited DB/PG/DOCKER URLs; output/log redaction | Only generated password used, no production configuration loaded |
| Marker forgery/path traversal | Reject token/identity/archive shape/symlink/hardlink | Read-back file matches session and SQL marker separately |
| Stale observation/restart/replacement | Clock/boot mismatch revokes before action | Restart, stop/replace and port-rebinding tests terminate handles; no resumed operation |
| Wrong database/user/UTF8/timezone/version | Fixed mock probes reject before bootstrap/DDL | Catalog identities and exact profile match on every managed connection |
| Forged/expired/cross-process capability | WeakMap membership/expiry rejects clones/flags/serialization | Managed calls fail after expiry/revocation; no credential export |
| Unsafe migration request | Empty manifest, CONNECT cannot MIGRATE; raw classes/SQL/options rejected | No Agent migration in C3.1b; future permit/DDL tests require C3.2/3 execution approval |
| Teardown ownership mismatch | No stop/delete/prune call; unknown-ID failure retained | Unrelated container/network remains untouched; stopped/partial-create cleanup proven |
| SQL bootstrap failure | No verified handle; rollback/close; sanitized error | Harness marker bootstrap atomic, no success after failed transaction |
| Import isolation | No adapter connection at import, AppModule/dotenv forbidden | Start occurs only in explicit setup method |

Real tests operate only on resources created by that test session. They must not mutate or connect to a business target to create negative fixtures. Errors return bounded fixed codes (transport/profile/ownership/startup/identity/capability/cleanup failure); no raw HTTP bodies, SQL parameters, passwords, stack traces or inspect JSON. Adapters never stringify caught provider objects.

## Risks, unresolved decisions and acceptance gates

| Decision / risk | Status and required evidence |
| --- | --- |
| Deployment PostgreSQL version | UNVERIFIED. Obtain trusted deployment metadata separately; no business DB discovery here. Approve matching profile before real setup |
| Candidate digest/platform | Published metadata verified; local presence, pull availability and compatibility UNVERIFIED. Approve exact tuple or review another profile |
| Windows local daemon endpoint/API | UNVERIFIED. Explicit approved local pipe, Linux/amd64 daemon, Engine>=28 and API/profile inspection tests |
| Internal network plus loopback | UNVERIFIED on this machine. Real test required; failure does not permit broader networking |
| Effective tmpfs / anonymous-volume prevention | UNVERIFIED. Inspect actual mounts/options; enforce accepted path and size; no silent volume fallback |
| Marker archive/probe/capability contracts | Proposed only. Approve B1 refinements before source implementation |
| Scope of bootstrap role DDL | Harness schema/marker and isolated low-privilege test login only; Agent role policy belongs to C3.3 |
| Host/daemon trust and crash orphans | Cannot defend against privileged host substitution; fail closed, bounded diagnostics and manual orphan review |
| Business rollout equivalence | Local clean-image tests do not establish managed deployment permissions/pooler equivalence |

Approval gates: (1) review this PLAN and B1 exact contracts/files; (2) review B1-B4 source/mock results incrementally; (3) approve the exact image/platform/environment and explicit DISPOSABLE-SETUP operations; (4) review real ownership/identity/teardown report; (5) separately approve C3.2/3 source and PG-EXECUTION scope. No gate automatically advances to the next. Until those gates, C3.1a stays pure and all environment facts remain unverified.

C3.1b readiness acceptance: no caller record/inspection authority; no shell/URL fallback; full identity and raw-policy binding; no connection before external ownership; independent SQL identity/marker verification; no capability forging/serialization/reuse; CONNECT and MIGRATE strictly distinct; no migration permit in C3.1b; revocation/TOCTOU/teardown tests pass; no production configuration import; explicit four safety flags preserved; unit/regression/static checks pass; real tests are reported separately and never inferred from mocks.

This PLAN stops for review. No Docker call/container, PostgreSQL connection, migration, DataSource initialization, AppModule/business change, repository, C3.2/3 implementation or commit/push occurred. BLOCKED_LIVE_INFERENCE and human approval/privacy boundaries remain.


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

## B3b pre-implementation scope dependency review (2026-10-11)

Status: user authorized B3b offline implementation, but explicitly requires a stop
before changing approved B2 transport/inspection contracts. Source audit identifies
the following prerequisites. No B3b implementation, mutation adapter, environment
execution or B2 source modification has been performed in this review.

### Verified source gaps

| Source | Existing behavior | Required lifecycle predicate |
| --- | --- | --- |
| docker-inspection.ts, validateRawContainerInspection | Strict running=true/status=running, positive PID, complete TargetCreationRecord with known host port | CREATED_STOPPED before start; STOPPED_FOR_REMOVAL after a verified stop |
| docker-inspection.ts, validateRawNetworkInspection | Exactly one attachment matching the recorded container | OWNED_EMPTY before container creation and after confirmed removal |
| docker-engine-adapter.ts, inspectContainer/inspectNetwork | Only calls the above validators and returns normalized snapshots; raw safety schemas/transport are private | Fixed observations for creation, first running discovery and safe teardown |
| docker-engine-adapter.ts, getInfo | Requires an already known expected daemon ID | First internally acquired daemon identity, followed by exact-ID revalidation |
| target-contracts.ts, TargetCreationRecordSchema | Port and all identities required | Private pre-start record must distinguish not-yet-observed port from a verified actual mapping |

The existing target schemas remain valid for their running ownership purpose.
They must not be weakened to accept stopped/partial/empty states. Do not forge
running=true, substitute PID/port, copy expected tmpfs into missing observations,
invent placeholder records or duplicate B2's entire security policy in B3b.

### Requested prerequisite scope (not yet authorized)

Allow changes to exactly these four B2 files before B3b source implementation:

- test/agent-postgres/docker-inspection.ts
- test/agent-postgres/docker-inspection.spec.ts
- test/agent-postgres/docker-engine-adapter.ts
- test/agent-postgres/docker-engine-adapter.spec.ts

Factor shared, closed raw image/config/HostConfig/identity checks within the existing
inspection file. Keep current running validator behavior and existing APIs unchanged.
Add separate discriminated observations/predicates for:

1. CREATED_STOPPED: exact returned ID/image/labels/creation identity, non-running
   state and no active PID; exact configured tmpfs/resources/network and daemon-
   assigned-port request. No claim of effective mounted tmpfs or published port.
2. RUNNING_FIRST_DISCOVERY: after trusted start of the exact recorded ID, validate
   actual loopback mapping/range and effective mount; retain the daemon-assigned
   port and boot identity privately. Subsequent checks use the existing bound
   running predicate with that complete record.
3. STOPPED_FOR_REMOVAL: exact owned identity/config, non-running state and no live
   PID, plus the private lifecycle's stop/never-started provenance. The prior
   running boot is distinct from stopped PID=0; never normalize it into running.
4. OWNED_EMPTY_NETWORK: same exact ID/labels/internal-bridge/security policy,
   zero attachments, separately from the unchanged one-attachment predicate.
5. INITIAL_DAEMON_IDENTITY: internally obtained fixed /info response with strict
   bounded Engine/profile validation; retain its ID, then require exact match
   for later observations. Daemon ID remains insufficient to prove daemon boot.

Expose only corresponding fixed-purpose GET operations. Keep the B2 collector and
raw responses private; no generic public request, endpoint injection or caller
verification/proof setter. All new results remain observation descriptions with
connectionAuthorized=false. No change to B1/C3.1a target schemas or public C1 contracts.

This prerequisite does not require exporting the shared transport. The proposed
new mutation file can keep a private bounded fixed-route mutation transport;
transport consolidation into another file would require separate scope approval.
No assumption that B2's GET collector can already handle body-bearing POST/PUT
or empty-body DELETE/204 responses.

### Prerequisite acceptance gates

- Existing B2 248 tests continue to pass unchanged in intent; stopped/empty input
  still fails the original running/one-attachment entry points.
- New mock tests cover each phase, missing identities and port discovery, no
  synthetic running/PID/mount/port, wrong owner/image/network, unknown security
  fields, forbidden mounts/ports, restart/replacement and empty-network refusal.
- Existing timeout/byte/redaction/import isolation rules remain intact.
- Full baseline 1573 tests/38 suites is a previously accepted result, not a new
  execution claim for this documentation-only review.
- Actual pre-start/stopped raw defaults, mount and port representation remain
  UNVERIFIED until separately authorized real-environment tests. Source/API
  shape feasibility must be reviewed before selecting exact offline fixtures.
- No Docker/PostgreSQL/SQL proof, CONNECT issuer, MIGRATE permit or migration.

After this four-file prerequisite is approved and reviewed, resume only the
already authorized B3b files: docker-engine-mutations.ts/spec and
owned-postgres-harness.ts/spec. Trusted creation records, partial exact-ID cleanup,
mutation outcome classification, marker write/read, bounded teardown and close
barriers remain required. Unknown creation identity must leave the resource
unadopted; never search/delete by broad labels or names. B4 remains separate.

Git audit: HEAD 91730d7a46c18790396337b7440915705c0d1053, branch
feature/dispatcher-service/agent-c1-contracts, empty index, existing 11 tracked
modified/16 untracked paths. Only this plan document is updated by this review.
No commit/push or new test execution. BLOCKED_LIVE_INFERENCE retained.
Stop for approval of the prerequisite scope before any B3b implementation.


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


## B3b preflight: remaining observation-output dependency (2026-10-11)

Status: B3b was authorized for the mutation pair and harness pair only. Read-only
preflight identified two missed observation-output contracts in the accepted B2
lifecycle prerequisite. No B3b source, mutation file, test fixture, Docker resource,
PostgreSQL connection or migration was created. Stop before modifying approved B2.
The preceding 1763/38 accepted baseline is not a B3b end-to-end verification result.

### Verified evidence and source gap

1. docker-inspection.ts lifecycleExpectation requires createdAt before validating
   STOPPED_BEFORE_START. inspectCommon compares container.Created exactly with it.
   docker-engine-adapter.ts inspectLifecycleContainer validates that expectation
   before HTTP, and does not return raw Created. There is no initial observed-time
   discovery operation. A local wall clock or expected mock time is not the Docker
   creation timestamp and cannot be substituted.
2. Docker's official API1.48 ContainerCreateResponse declares required Id/Warnings
   and those two properties, without Created. The public OpenAPI document was read
   into memory for this contract review only:
   https://docs.docker.com/reference/api/engine/version/v1.48.yaml
   No Docker Engine endpoint was contacted; no downloaded file was written.
3. validateRawLifecycleContainerInspection RUNNING returns phase/containerId/
   actualBinding/boot, not the full sanitized snapshot. Existing normalized snapshot
   construction is inside validateRawContainerInspection, whose legacy HostConfig
   checks require the known actual port in both requested and actual bindings.
   The new lifecycle path correctly retains an empty requested HostPort and observes
   the actual assigned port separately. It therefore cannot simply reuse that
   legacy entry point to obtain the snapshot for the approved final pure guard.
4. checkTargetConsistency requires complete TargetInspectionSchema (including
   sanitized environment, mounts/security/network/marker), not a port/boot summary.
   Filling these fields from a profile or rewriting raw HostConfig to make the
   legacy predicate accept the request would invent observations and is forbidden.

This gap was missed in the preceding prerequisite. Passing synthetic phase tests
with an already-known timestamp does not establish initial real-resource observation
or final guard integration. The prior B2 predicate regression result remains valid.

### Concrete proposed amendment: same four B2 files, separate approval

- test/agent-postgres/docker-inspection.ts
- test/agent-postgres/docker-inspection.spec.ts
- test/agent-postgres/docker-engine-adapter.ts
- test/agent-postgres/docker-engine-adapter.spec.ts

A. Initial stopped-container discovery:

- Add a dedicated fixed GET observation inspectCreatedContainer(pendingRecord).
  Input is the strict pending identity description with port=NULL, no caller time,
  raw inspection, verified claim or boot override. Future harness supplies only
  exact successful create IDs and its private generated identities.
- Fetch the exact ID through the same already-captured/pinned local B2 adapter.
  Extract Created from that actual response using strict timestamp validation.
  Reuse the full STOPPED_BEFORE_START raw schema and common security comparisons
  against exact ID/image/nonce/env/network/requested binding/configured tmpfs.
- First Created acquisition is a trusted observation, not comparison with an
  invented expected timestamp. Return only the validated observed Created and
  descriptive stopped result; future harness pins it for all subsequent reads.
- Subsequent inspections retain exact timestamp matching. No local clock fallback,
  raw response/Config.Env export, caller-created provenance or authority issuance.
  All results retain connectionAuthorized=false.

B. Shared sanitized RUNNING normalization:

- Extract the current running snapshot builder inside docker-inspection.ts into a
  private pure helper operating only on fully raw-validated observed fields.
- Use that helper from both legacy running validation and lifecycle RUNNING after
  their respective unchanged requested-port predicates pass. Do not modify raw
  observations or copy expected profile fields into the snapshot.
- Add a sanitized snapshot (without network/marker) only to RUNNING lifecycle
  output. Stopped output stays distinct and cannot be parsed as a running snapshot.
  Environment comes from the complete observed inventory and is returned as digests,
  never values. Mount sizes come from validated inspected HostConfig, as in B2.
- Future harness combines this snapshot with independently acquired validated network
  and marker observations and invokes the existing pure guard. Consistency remains
  descriptive until private ownership/lifecycle gates pass; CONNECT/MIGRATE stay off.

### Prerequisite test matrix and acceptance

- Initial creation observation succeeds without caller Created or fabricated time.
- Missing/malformed observed Created, wrong exact ID/image/nonce/environment/network,
  unsafe HostConfig, mounts or pending binding fail closed.
- Caller timestamp/raw inspection/verified overrides and unknown fields are rejected.
- Pin the returned creation timestamp and reject a changed timestamp later.
- Lifecycle RUNNING returns actual sanitized fields with no raw credentials.
- Full snapshot + actual network + actual marker passes unchanged pure guard.
- Pending requested HostPort stays empty; assigned port comes only from observation.
- Legacy known-port running tests retain their original validation semantics.
- Stopped phases return no running snapshot; no fabricated PID/port/mount values.
- Import isolation, fixed routes, daemon pinning, redaction, freshness/deadline and
  no capability/SQL/migration boundaries remain required.
- Run focused B2 and full unit/regression/static/Git checks after amendment approval.
  No real environment execution is authorized by this proposal.

### B3b continuation after prerequisite review

Resume only the previously authorized two new mutation files and two harness files.
Mutations remain fixed-purpose/private, with validated exact create IDs, no ambiguous
retry/adoption, session-generated names/nonce/credentials and no public route/options.
The harness uses B2's acquired Created and sanitized snapshot; there is no second
inspection client or duplicated security/normalization policy in the mutation adapter.
RESOURCE_CREATED cannot precede both required create identities; EXTERNAL_VERIFIED
requires actual stopped/running/marker/network observations and the pure guard.
Teardown remains exact-ID, phase-aware, ownership-verified and no-volume deletion.

### Git and verification for this preflight

HEAD 91730d7a46c18790396337b7440915705c0d1053; branch
feature/dispatcher-service/agent-c1-contracts; index empty. Existing tracked/untracked
changes preserved. This preflight appends only this plan document. No new unit tests
were run because no implementation changed; accepted baseline remains 1763/38.
No B2/B3a/B1/C3.1a/G1/G2/G3/C1 or business source changed. No B3b mutation or resource
execution, Docker Engine request, PostgreSQL, migration/DataSource, dependency,
provider, commit or push. BLOCKED_LIVE_INFERENCE retained.
Stop for explicit approval of the four-file B2 output refinement before B3b.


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

## B3b-P0: trusted pending-handle producer integration (2026-10-11)

Status: PLAN ONLY. The user approved the preceding B2 output refinement, not B3b
implementation. This section proposes a six-source-file implementation allowlist;
it does not authorize that implementation or real Engine execution. All interfaces
below are TO-BE. No source, dependency, Docker resource or database changes were made.

### Direct source audit and root cause

| Source | Verified fact | Consequence |
| --- | --- | --- |
| docker-engine-adapter.ts:42-91 | One module-private PendingCreationStore instance owns a WeakMap; entries retain an exact per-adapter observationOwner, parsed draft, captured result, inFlight promise and rejected flag | A handle belongs to the creating module instance and exact adapter owner, not merely to a matching UUID or JSON description |
| docker-engine-adapter.ts:257-354 | createDockerObservationAdapter creates observationOwner and creationTimes privately; inspectCreatedContainer requires membership and a pinned daemon before GET | Another module cannot construct an acceptable handle, and a structural type cannot supply provenance |
| docker-engine-adapter.spec.ts:812-854 | instrumentedCreation compiles an isolated VM copy after inserting retainForTest into source; mocked create JSON and drafts reach that private copy only | Tests have synthetic access by deliberate source instrumentation. There is no production test hook or trusted CREATE acquisition |
| docker-inspection.ts:433-460 | Pending parsing is pure; initial Created is taken from raw inspection, then complete STOPPED_BEFORE_START inspectCommon checks apply | A valid description or timestamp alone must never establish ownership |
| docker-inspection.ts:557-679 | inspectCommon validates raw identity/image/labels/network/HostConfig/environment before private buildRunningSnapshot | No new raw-to-trusted mapper or changed security predicate is necessary |
| owned-postgres-harness.ts | SessionCore owns its identity, entropy, fixed 120-second deadline and FIFO admission; attestations has no production producer; no Docker import exists | Connecting the pending store alone would still leave phase attestation acquisition absent |
| target-capability.ts | CapabilityStore uses a different private WeakMap; its public boundary supplies current=null and no issuer | Pending and creation receipts must remain separate from CONNECT membership and cannot unlock SQL |
| target-contracts.ts / postgres-image-profile.ts | Descriptions have false authority; the profile is immutable/provisional with separate index, manifest and config identities | Public schemas and a matching profile ID are consistency data, not acquisition proof |

Root cause: producer and consumer were intentionally delivered under different
approval gates. B2 implemented a private consumer and synthetic test producer, while
B3a implemented private phase/capability state without actual resource acquisition.
The original mutation/harness-only four-file scope cannot call B2's private retain.
Exporting retain, accepting a supplied draft/response, or asserting an object as a
handle would remove the provenance boundary rather than integrate it.

### Current import graph

Arrows mean runtime imports; specs and platform/library imports are omitted.

```mermaid
flowchart TD
    H[owned-postgres-harness] --> C[target-capability]
    A[docker-engine-adapter] --> I[docker-inspection]
    A --> T[target-contracts]
    A --> P[postgres-image-profile]
    I --> T
    I --> P
    P --> Z[Zod]
    T --> Z
    G[target-guard] --> T
```

There is no production edge from harness to adapter and no mutation module yet.
The audited graph has no harness/adapter cycle. Making adapter import harness to
check private sessions, while harness imports adapter for observations, would
introduce a cycle and partially initialized state; that approach is rejected.

### Options and decision

| Criterion | A: private create/inspect composition | B: capability-scoped producer/consumer port |
| --- | --- | --- |
| Integration | Put fixed CREATE invocation, private retain and initial inspect in the same adapter closure; pending handle never crosses a module boundary | A shared internal broker issues a creation-operation capability; producer/consumer independently verify membership and bindings |
| Public minting | No exported retain/register, response ingestion, draft ingestion or pending constructor | Safe only with a private issuer; a public broker registration callback would be unacceptable |
| State and trust | Reuses existing store and predicates; one owner and one acquisition chain | Adds broker membership, issuer revocation, operation receipts and cross-module ownership checks before even initial inspect |
| Imports | Harness lazily imports adapter; adapter imports fixed mutations; no reverse imports | Requires a third lower-level broker module; cannot place broker in harness without a cycle |
| Tests | Mock node:http and exercise the production fixed CREATE-to-inspect path | Must additionally test broker forgery, issue/consume races, separate producer/consumer scopes and broker disposal |
| Trade-off | Adapter gains narrowly scoped lifecycle composition; keep its existing observation-only public factory unchanged | More separation, but more privilege-bearing interfaces and additional failure states |

**Select A.** SessionCore retains a private reference to exactly one owned creation
port; the port owns exactly one adapter/session scope. This is a composite ownership
relationship, not a caller-supplied session ID. The pending handle remains entirely
inside B2's closure: B3b-to-B2 transfer is an internal retain-to-inspect call, not an
exported object registration operation. A small consumed receipt crosses back to
SessionCore, whose membership is checked by that same port before phase advancement.
Option B remains an alternative only if later independent producers require it.

### Proposed imports and ownership graph

```mermaid
flowchart TD
    H[SessionCore: private FIFO/deadline] -. lazy setup import .-> A[Adapter: private owned creation composition]
    H --> C[Existing denial-only target-capability]
    A --> M[Fixed docker-engine-mutations]
    A --> I[Unchanged docker-inspection predicates]
    A --> P[Immutable profile]
    A --> T[Unchanged target-contracts]
    M --> P
    M --> T
    I --> P
    I --> T
    A -. private membership only .-> S[Pending store + receipt store + owner epoch]
```

Neither mutations nor adapter imports harness or target-capability. Mutations may
return a bounded transport result to the adapter, but it is not independently an
ownership capability. No public adapter method accepts that result for registration.
Existing observation factory keeps its exact ten-method inventory and semantics.
A module-private composition builder can expose extra methods only through the new
closed owned-creation factory; it is not a generic client or injectable transport.
Lazy import/setup preserves infrastructure-free harness import and construction.

### Exact proposed TypeScript interfaces

These types describe results; **membership in private maps is the authority check**.
No type, interface or factory success means a database connection is authorized.

```typescript
type CreationCode =
  | 'INVALID_REQUEST' | 'INVALID_STATE' | 'IDENTITY_MISMATCH'
  | 'STALE_OBSERVATION' | 'EXPIRED' | 'REVOKED' | 'CLOCK_INVALID'
  | 'OUTCOME_UNKNOWN' | 'DOCKER_REJECTED' | 'INTERNAL_FAILURE';

type CreationFailure = Readonly<{
  ok: false;
  code: CreationCode;
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;

// Private WeakMap identity; an arbitrary object of this type is rejected.
type CreatedReceipt = object;
type CreatedIdentity = Readonly<{
  phase: 'RESOURCE_CREATED';
  containerId: string;
  networkId: string;
  daemonId: string;
  createdAt: string;
  identityFingerprint: string;
  observedAtMonotonicMs: number;
  bootFingerprint: null;
}>;

type CreatedResult = CreationFailure | Readonly<{
  ok: true;
  receipt: CreatedReceipt;
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;
type ConsumedCreatedResult = CreationFailure | Readonly<{
  ok: true;
  value: CreatedIdentity;
  connectionAuthorized: false;
  migrationAuthorized: false;
}>;

interface OwnedDockerCreationPort {
  tightenDeadline(absoluteMonotonicMs: unknown): CreationFailure | Readonly<{
    ok: true; connectionAuthorized: false; migrationAuthorized: false;
  }>;
  createStoppedAndInspect(input?: unknown): Promise<CreatedResult>;
  consumeCreatedReceipt(receipt: unknown): ConsumedCreatedResult;
  revoke(): void;
}

// Exported internal module entry, no I/O at construction, no caller config.
// Defined in docker-engine-adapter.ts; never re-exported as a business API.
declare function createOwnedDockerCreationPort(input?: unknown):
  CreationFailure | Readonly<{
    ok: true;
    value: OwnedDockerCreationPort;
    connectionAuthorized: false;
    migrationAuthorized: false;
  }>;

// Module-private producer helper, never exported.
declare function createAndCaptureStoppedContainer(): Promise<CreatedResult>;
// Existing opaque-input adapter method; reused inside that same composition.
declare function inspectCreatedContainer(handle: unknown):
  Promise<ReturnType<typeof validateRawCreatedContainerInspection>>;

// Proposed private SessionCore entry, not caller proof/advance API.
declare function acquireCreatedPhase(): Promise<SessionResult>;
```

The public harness remains no-config; any future setup method accepts no target,
seeds, response, clock, transport or inspection. Factory non-undefined arguments
and create method non-undefined arguments fail before I/O. tightenDeadline accepts
only a finite nonnegative monotonic value and updates min(current, requested);
it can shorten admission, never reset or extend it. SessionCore supplies its original
absolute deadline before the first operation, then checks it before/after every await.
Calling the no-argument internal factory creates an unverified owned session; it
does not mint a pending handle until its own actual fixed CREATE succeeds.

Fixed mutation helpers use operation-specific functions, not a method/path/body
executor. For the producer increment their proposed internal signatures are:

```typescript
declare function createOwnedInternalNetwork(
  socketPath: string,
  intent: Readonly<{ name: string; sessionNonce: string }>,
): Promise<DockerResult<unknown>>;
declare function createOwnedStoppedContainer(
  socketPath: string,
  intent: Readonly<{
    networkId: string; sessionNonce: string;
    database: string; user: string; password: string;
  }>,
): Promise<DockerResult<unknown>>;
```

These DTOs are not trusted proofs: helpers strictly validate closed identifiers,
nonce, credentials and fixed local socket policy, build only the reviewed payload,
and return raw bounded results solely to the composition. Profile/options/HostConfig,
URL, remote socket, arbitrary routes or raw create payload are not configurable.
Only the closed adapter invocation can turn its awaited response into membership.
Password stays internal to request construction and is never in receipts/results.
Exact HTTP statuses and network CREATE response shape require their own offline
transport tests; existing container response requires full Id and Warnings=[].

### Runtime producer authorization and sequence

1. Under SessionCore FIFO, check original deadline/closing and NEW state; lazily
   construct one private owned port, keep its exact reference, tighten its deadline.
   Setup is single-flight; concurrent setup cannot allocate another port or POST.
2. Composition generates its own private owner/session objects and nonce/marker/
   password with crypto.randomBytes; no passed entropy, records or expected daemon.
   B3a's existing foundation entropy stays private and retains its zeroization
   semantics. It is not assumed to equal Docker labels: the ownership binding is
   exact SessionCore-to-port reference plus that port's private Docker session nonce.
   This incremental design adds at most three 32-byte secret buffers per session;
   consolidating the two existing/added entropy sets would need separate review.
3. Capture initial daemon through the fixed adapter, verify/pin supported identity,
   inspect the exact pinned image/profile. No pull or alternate image fallback.
4. Issue one fixed network CREATE; record only a validated full returned network ID.
   Verify the exact empty owned network with existing predicates before container CREATE.
5. Build fixed container intent privately with that network, labels, generated DB/
   user/password, profile and requested loopback publication with empty HostPort.
   Issue exactly one fixed CREATE; the raw response is a local variable obtained by
   awaiting that call, never an input to a public registration function.
6. After valid transport/status/schema and post-await daemon/deadline/epoch checks,
   retain the exact returned container ID with the internally generated pending
   description. The store additionally binds exact adapter owner, private session,
   operation object, nonce, daemon, profile fingerprint, network and intent digest.
   Do not store plaintext request/password in those integrity fields.
7. Pass the opaque handle directly to the same closure's inspectCreatedContainer;
   preserve complete STOPPED security validation and one-second freshness. Only
   observed Created is pinned. Requested port remains pending; no actual binding or
   boot is fabricated. RUNNING discovery remains a later independent operation.
8. Atomically consume the pending handle after successful initial pin and publish
   one private creation receipt. A consumed handle cannot be reused for capture;
   normal later observations use the pinned creation identity instead. Existing
   observation-only confirmation behavior need not change for legacy synthetic tests.
9. SessionCore consumes that receipt through its exact private port. Consumption
   validates private membership, operation, epoch, deadline and one-second freshness,
   then deletes membership synchronously before returning CreatedIdentity. Core maps
   it to its own private single-use phase attestation; no public proof setter exists.
   The sanitized receipt value alone cannot authorize advance or a connection.

Private state uses PENDING -> INSPECTING -> CAPTURED -> CONSUMED or REVOKED; receipt
state uses ISSUED -> CONSUMED or REVOKED. A safe integer epoch must fail closed rather
than wrap. WeakMap membership is non-enumerable; one in-flight handle/receipt per
scope is kept privately for explicit revocation, not a growing global registry.
Duplicate returned IDs or a reused operation object fail closed; the exact IDs must
be absent from an adapter-private used-ID set. Cross-module/session/adapter receipts,
spread/prototype/structured clones and JSON reconstructions have no membership.

identityFingerprint is SHA-256 of UTF-8 bytes of the domain prefix
`vector.agent.owned-create.v1\u0000` followed by JSON.stringify of one fixed-position
array: profileId, OCI index digest, platform manifest digest, config image ID,
sessionNonce, daemonId, networkId, containerId, observed Created, generated database,
generated user, marker-token SHA-256, and environment [name,valueDigest] pairs sorted
by ASCII name. This is a canonical typed array encoding, not arbitrary JSONB order.
No raw password/token or caller fingerprint enters the encoding. The private
operation object and exact owner/session references are checked separately by
membership; a matching fingerprint alone cannot grant authority.

### Failure, revocation and cleanup boundary

| Failure | Required behavior |
| --- | --- |
| Invalid request or forged handle/receipt | Reject before I/O; do not reveal record, credentials or provider exception |
| CREATE not dispatched | Known failure, no pending membership. No automatic setup retry in this increment |
| Request dispatched but timeout, truncation, disconnect, missing full ID or unsupported warnings | OUTCOME_UNKNOWN; revoke admission, mint nothing, do not retry/adopt/search by names or labels |
| Known CREATE ID but initial inspect/security/Created mismatch | Revoke pending/receipt/session admission; retain exact IDs as cleanup candidates, not verified deletion authority |
| Daemon/profile/network mismatch or rollback/invalid clock | Increment/revoke scope epoch, reject all later results; do not repin another daemon or reset deadline |
| Close during CREATE or inspect | Immediate closing/revocation barrier before awaiting FIFO drain; late callback may record only an exact cleanup candidate, never issue a handle/receipt/attestation |
| Receipt expires or is consumed twice | Reject; do not reacquire/generate another RESOURCE_CREATED receipt automatically |
| Unknown creation outcome without trustworthy ID | Leave possible orphan for a separately reviewed recovery policy; never delete a guessed resource |

Authority revocation and cleanup identity storage are separate. Erasing credentials
must not erase the minimum known IDs/labels/profile/Created needed for a later fresh
teardown proof. No destruction is authorized merely by holding an ID or expired
receipt. Future close must freshly validate STOPPED/EMPTY_OWNED_NETWORK before exact
delete; if proof is unavailable, report bounded cleanup failure rather than CLOSED
with a false claim that resources were removed. Full teardown remains B3b review
scope and is not implemented by this producer plan. Never delete image/volumes or
use prune. No audit payload contains passwords, raw environment or request/response.

### Exact proposed source modification allowlist

Only after explicit implementation approval; all paths under dispatcher-service/test/agent-postgres:

| File | Planned change |
| --- | --- |
| docker-engine-adapter.ts | Add closed owned-creation composition/factory, private operation/receipt bindings and retain-to-inspect chain; reuse observation builder and existing predicates |
| docker-engine-adapter.spec.ts | Mock trusted fixed CREATE acquisition; owner/epoch/replay/late-response/legacy inventory regression tests |
| docker-engine-mutations.ts (NEW) | Fixed local network/container CREATE helpers with reviewed closed payloads and bounded redacted transport; no generic client |
| docker-engine-mutations.spec.ts (NEW) | Mock-only fixed routes/status/body/limits/unknown-outcome/import/redaction tests |
| owned-postgres-harness.ts | Private port association, original deadline tightening, one-shot consumed attestation integration and closing barrier; no SQL or CONNECT issuance |
| owned-postgres-harness.spec.ts | Mock acquisition-to-phase tests, FIFO/close/deadline/cross-session/receipt forgery tests |

No changes to docker-inspection.ts/spec, target-capability.ts/spec, target-contracts.ts,
target-guard.ts/spec, postgres-image-profile.ts/spec, G1/G2/G3, C1 or AppModule.
No dependencies, DataSource, migration, Docker runner or SQL probe files.
If these unchanged predicates cannot accept the reviewed fixed payload, stop and
report the gap; do not normalize raw observations or widen this allowlist silently.
The proposed six-file scope is two more than the original mutation/harness-only scope.

For THIS PLAN turn, only this plan, PROJECT_PROGRESS_AND_FLOWS.md and Dispatcher
SKILL.md may change. No proposed source file is created or modified now.

### Offline positive/negative test matrix

| Group | Required assertions |
| --- | --- |
| Trusted producer positive | Mocked fixed local version/info/image -> network CREATE/empty inspect -> container CREATE -> stopped initial inspect -> exactly one consumed receipt -> RESOURCE_CREATED; no start/SQL/authority |
| B2 regression | Same ten observation methods and all accepted RUNNING/HostConfig/mount/env/network/Created predicates; full sanitized snapshot remains unchanged |
| Raw response forgery | No exported retain/register/producer setter; caller response/draft/transport/expected daemon rejected; strict Id/Warnings/status required |
| Owner binding | Wrong module, adapter, session/nonce/network/profile/daemon/operation rejected; forged/cloned/cross-session receipts cannot advance another Core |
| Duplicate acquisition | Concurrent create shares one operation; no second POST; duplicate completion/ID and repeated receipt consume cannot mint another attestation |
| Freshness and deadline | Exactly original Core deadline, tightening-only, no setup/retry reset; stale inspect/receipt, future/NaN/rollback clocks, expired scope and late callbacks fail closed |
| Close/revoke | Before send, during POST, during inspect, between capture and receipt consume; immediate barrier prevents late membership/phase writes; known IDs retained only for later guarded cleanup |
| Outcome uncertainty | Truncation, timeout/transport failure, malformed JSON, nonempty warnings and missing ID after dispatch mint nothing; no retry, name search, adoption or blind delete |
| Creation identity | PID=0 valid; observed Created pinned once; later changed Created or mismatched raw ID/image/labels/network rejected |
| Port and boot | Pre-start requested HostPort stays empty; no actual port/PID fingerprint inferred; later running receipt never uses requested port as actual |
| No escalation | Receipt rejected by existing CapabilityBoundary; CONNECT still SQL_PROOF_UNAVAILABLE, MIGRATE still disabled, public outputs carry both false flags |
| Import/redaction | Imports/construction make no requests/secret env reads; no AppModule/dotenv/pg/DataSource; errors/logs contain only bounded allowlisted codes and no password/marker/raw HTTP body |

Mock tests call the actual composition through mocked node:http; VM hooks may remain
for legacy private-state regression, but are not evidence of production acquisition.
The owned path requires a successful mocked POST before any initial GET/membership;
a standalone synthetic response never suffices. Tests must inspect actual outgoing
fixed payloads and route inventory, not just assert returned ok=true.

After a future approved increment: focused mutation/adapter/harness tests; full
793-test accepted harness baseline plus additions; full 1817/38 baseline plus
additions; TypeScript --noEmit, ESLint/Prettier and tracked/untracked whitespace.
State additions must be reported explicitly. Unit tests prove only offline behavior.
No tests are rerun or new PASS counts claimed for this documentation-only plan.

### Risks, assumptions and approval gates

- Local Docker honesty remains an assumption. Daemon ID is not daemon boot proof;
  post-await rechecks and epoch fencing cannot defeat a privileged host or eliminate
  all inspect/action TOCTOU. Actual Engine/image/network/tmpfs behavior is UNVERIFIED.
- Existing one-second freshness is strict; real Engine latency may reject valid
  resources. Do not increase the limit or skip predicates to make startup work.
- Mutations increase Engine privilege exposure. Keep the closed creation factory
  separate from the unchanged observation-only facade; no caller transport injection.
- B3a's unused foundation entropy remains separate from new Docker owner entropy to
  avoid silently altering accepted secret lifecycle. This bounded duplication and
  exact Core-to-port association must be approved as part of the integration design.
- Creation-response provenance depends on the trusted internal call chain, private
  operation state and map membership, not on Docker JSON shape or TypeScript branding.
- A possible orphan is preferable to deleting an uncertain target. Process crash
  recovery/adoption is not provided; real orphan lifecycle policy remains unresolved.
- Full running/marker verification, stop/delete transport and managed teardown need
  their reviewed B3b lifecycle increments; B4 supplies SQL identity before CONNECT.
  This producer increment alone must never be reported as full harness readiness.
- Approve option A, exact signatures/entropy/deadline ownership and six-file scope
  before source implementation. Any newly discovered predicate/contract gap requires
  a separate review. Real Docker execution requires a further independent gate.

### Plan-only verification and stop

Rechecked repository AGENTS.md/CODEX.md, Git workflow and Dispatcher skill; audited
the seven requested source/plan documents. HEAD remains
91730d7a46c18790396337b7440915705c0d1053 on
feature/dispatcher-service/agent-c1-contracts; index empty. Existing G1/G2/G3 and
harness work is preserved. Approved test counts 492/793/1817 are historical baseline,
not newly executed results. Preserve BLOCKED_LIVE_INFERENCE and all four false
DataSource flags. Stop after B3b-P0; no implementation, commit/push or real environment
operation is authorized by this plan.

Executed plan-only checks: SHA-256 aggregate over all 115 tracked/untracked
Dispatcher files is unchanged before/after documentation edits
(`55C1E234886DDABAD4CCDD517C57FD0E2823179CC51E76F8A507BFF906F56B97`).
Tracked and all 16 untracked whitespace checks PASS. Working tree remains 11
tracked modified / 16 untracked paths, with an empty index; these include prior
uncommitted work. This turn modifies exactly the three allowed documents.

## B3b-CREATE producer integration completion: OFFLINE ONLY (2026-10-11)

User approved option A and exactly six source files. This completion supersedes
the preceding PLAN-only status for the CREATE increment, not for START, MARKER,
TEARDOWN, SQL or real DISPOSABLE-SETUP. Production execution remains locked.

### Exact six-file implementation diff

| File under dispatcher-service/test/agent-postgres | Implementation delta |
| --- | --- |
| docker-engine-mutations.ts (NEW) | Two fixed CREATE operations; closed strict intents, approved payloads, fixed local socket, environment contamination rejection, bounded redacted POST collector and private closed setup gate |
| docker-engine-mutations.spec.ts (NEW) | 48 offline tests for route/payload, closed production gate, unknown fields/options, unsupported socket/env, status/body/encoding/size/truncation/timeout/redaction/import isolation |
| docker-engine-adapter.ts | Module-private observation internals; private owned port, deadline/epoch admission, trusted retain-to-initial-inspect chain, consumed receipt membership, canonical identity fingerprint and retained nonsecret cleanup candidates |
| docker-engine-adapter.spec.ts | 42 added tests; actual fixed POST composition with mocked transport, receipt forgery/replay/staleness, single-flight, identity/security/Created failures, closed setup gate, late responses and no mutation escape hatch |
| owned-postgres-harness.ts | Exact private port association; lazy fixed module load, original deadline tightening, single-flight acquisition, receipt consumption to private phase attestation, RESOURCE_CREATED and immediate close/revoke barrier |
| owned-postgres-harness.spec.ts | 13 added tests; mocked full production module chain to RESOURCE_CREATED, denied production setup, no caller producer, original deadline, repeated/concurrent acquisition, no CONNECT/MIGRATE and no false CLOSED |

No source outside this allowlist changed. SHA-256 comparisons against the retained
115-file baseline identify four edited existing files and two new files, with zero
deletions; the other 111 Dispatcher files are byte-identical. In particular B1,
docker-inspection predicates, C3.1a, target-capability, G1/G2/G3, C1, dependencies,
AppModule and business/routing source remain unchanged. Progress/skill/plan are the
only additional document updates. Untracked harness files have no HEAD version;
Git's HEAD comparison would describe whole-file additions rather than this increment.

### Fixed mutation route inventory and execution gate

| Operation | Exact request | Authority boundary |
| --- | --- | --- |
| Create internal owned network | POST /v1.48/networks/create | Private setup gate, fixed local socket, strict nonce/name and closed internal bridge/profile payload |
| Create stopped owned container | POST /v1.48/containers/create | Private setup gate, strict recorded full network ID/nonce/generated DB/user/password, pinned manifest and fixed tmpfs/resources/pending loopback publication |

There is no generic exported request method, path/body callback, transport injection,
remote connection, image pull, start, archive write, stop or remove implementation.
Each response requires HTTP201, identity encoding, complete bounded UTF-8 JSON,
maximum1MiB and a five-second deadline. Container response additionally requires
full Id and Warnings=[]; network response requires full Id and Warning="".
Unsupported responses fail closed and cannot trigger automatic retry/adoption.

Two module-private `disposableSetupAuthorized=false` constants close both owned
composition admission and fixed mutation transport. No environment flag, factory
call, caller argument or exported setter changes them. Factory/import/construction
do not issue a Docker request. The future real setup issuer is NOT implemented.
Offline specs compile isolated VM copies with only those private gates enabled,
and supply mocked node:http; the create/inspect/receipt code itself is the production
composition, not a fake producer. These tests do not establish real acquisition or
authorize Engine execution. Existing VM retain instrumentation remains test-only.

### Producer/consumer ownership and lifecycle

SessionCore privately holds one port. That port privately holds one observation
adapter, owner/session/operation/epoch, nonce/marker/password, profile identity and
recorded daemon/network/container identities. Observation internals and all member
stores are module-private; no retain/register/pending constructor is exported.
The existing ten-method observation-only facade is unchanged.

The closed chain is daemon capture -> pinned image observation -> fixed network
CREATE -> exact empty owned-network inspection -> fixed container CREATE -> daemon
recheck -> private pending retain -> same-owner stopped initial inspection -> pending
discard -> one receipt. Observed Created is pinned by the existing full raw security
path. No requested HostPort is treated as actual port and no boot is invented.
Receipt membership binds exact session/operation/owner/epoch/profile and its complete
identity, including daemon/network/container/Created and canonical fingerprint.
Fingerprint is integrity data, never ownership authority. Receipt consume deletes
membership synchronously and requires the existing one-second freshness window.

Core consumes only through its exact private port, creates/consumes its own private
single-use attestation and advances through the same internal phase-validation path
as B3a. Public createStopped accepts no input and returns only bounded SessionResult;
it never returns the port, receipt, record, secret or raw observation. Caller producer
claims are rejected. No CONNECT issuer exists; CONNECT remains SQL_PROOF_UNAVAILABLE
and MIGRATE remains MIGRATION_DISABLED even after RESOURCE_CREATED.

Original Core deadline remains120seconds from construction; port takes its minimum
with its own deadline and cannot extend it. Acquisition is single-flight at both
Core and port. Port never executes a second CREATE operation after the first one.
Private admission checks cover before/after awaited version/info/target observations
and outer creation operations. Revocation discards pending/issued membership; the
consumer also checks membership after GET before writing a late timestamp pin.
B3a foundation entropy lifecycle is retained; added Docker entropy is generated
privately only after profile validation and its three buffers are zeroed on completion
or revoke. Raw password/token are not in receipts, fingerprints or cleanup records.

### Failure and cleanup semantics

- Before real authorization: DISPOSABLE_SETUP_REQUIRED, no request or ownership claim.
- After potentially dispatched CREATE: timeout/truncation/malformed or missing-ID
  outcome is OUTCOME_UNKNOWN, with no retry, fallback, name search or label adoption.
- Security/identity/Created mismatch, stale receipt, invalid clock/deadline or revoke
  prevents membership, phase promotion and subsequent operation admission.
- A late successful CREATE may retain only a full returned ID as a cleanup candidate;
  it cannot mint a pending handle/receipt after the closing barrier. Unknown IDs are
  not guessed. Candidate contains only IDs, nonce/profile/daemon and valid Created
  where acquired, never password, marker token, Config.Env or raw HTTP bodies.
- Cleanup candidates survive revocation but do not authorize delete. Core conservatively
  records possible resource creation before admission. If resources may exist, close
  returns REVOKED/CLEANUP_REQUIRED; it cannot claim CLOSED without future guarded
  teardown. Known no-resource production gate rejection still permits normal CLOSED.
- Internal bounded codes DISPOSABLE_SETUP_REQUIRED and CLEANUP_REQUIRED implement
  the explicit gate/close requirements without changing C1/public business contracts.
  A fixed lazy local require preserves infrastructure-free imports under the installed
  Node16 TypeScript module resolution; it accepts no caller module/path/target.

### Executed verification

| Check | Result |
| --- | --- |
| CREATE-focused adapter/mutation/harness specs | 272/272 PASS, three suites |
| Entire Agent PostgreSQL offline harness | 896/896 PASS, seven suites |
| Full nonintegration C1/C2/C3 unit and Dispatcher regression | 1920/1920 PASS,39 suites |
| Baseline comparison | +103 tests and one suite versus1817/38;48 new mutation +42 adapter +13 harness tests; no removed tests |
| Existing subdivisions | C1=111, C2/G1/G2/G3=732, Dispatcher regression=181; unchanged and included in full run |
| TypeScript --noEmit | PASS |
| Six-file ESLint / Prettier | PASS |
| Metadata graph | Unchanged10PK/12FK/10UNIQUE/81CHECK/27indexes; offline only |

Commands: jest --rootDir . --runInBand --forceExit --runTestsByPath for the three
focused files/all seven harness specs; full jest excludes integration.spec.ts and
environment-spec.ts; tsc --noEmit; six-file eslint and prettier --check; Git tracked
and CRLF-aware untracked whitespace checks. Existing Dispatcher RabbitMQ connection
warnings remain baseline regression behavior; they are not Docker/SQL execution.

### Git, assumptions and remaining dependencies

HEAD stays91730d7a46c18790396337b7440915705c0d1053 on
feature/dispatcher-service/agent-c1-contracts. Index empty; working tree contains
11 tracked modified and18 untracked files, including the earlier uncommitted work.
No commit/push, dependency/runtime registration, DataSource/migration, PostgreSQL,
real Docker request/resource or OpenRouter call. BLOCKED_LIVE_INFERENCE retained.

Actual Engine/API response shapes, image/tmpfs/network behavior, latency and daemon
boot/TOCTOU remain UNVERIFIED; no predicate is weakened for presumed compatibility.
Private in-process receipts cannot defend against a privileged local host or provide
crash adoption. JavaScript strings used transiently in request construction cannot
be promised cryptographic memory erasure merely because buffers are zeroed.

To finish B3b requires separately reviewed real-setup authorization, START/RUNNING
verification, marker lifecycle and owned stop/remove/empty-network teardown. B4
provides SQL identity/probes and later CONNECT issuance. This CREATE increment is
not EXTERNAL_VERIFIED or a runnable real database harness. No scope deviation;
bounded internal gate/cleanup codes and lazy module loading implement required safety
behavior. Stop after CREATE integration for user review, before any subsequent phase.

Final tracked and all18 untracked whitespace checks PASS after documentation sync.
No source change followed the final1920/39 and896/7 test runs.

## B3b-START/MARKER STEP 0: identity continuity BLOCKED (2026-10-11)

Direct source audit found a mandatory-stop dependency gap. START/MARKER is NOT
implemented. This section qualifies the CREATE completion above: successful CREATE
proves the stopped observation/receipt path, not credential continuity into B4.

### Verified identity/entropy evidence

- owned-postgres-harness.ts:66-100: SessionCore allocates its own nonce, marker and
  password buffers. These are not passed into the Docker port.
- docker-engine-adapter.ts:711-716: the port separately allocates three random buffers;
  its nonce determines database/user and ownership labels, and its password enters
  the fixed container CREATE intent.
- docker-engine-mutations.ts:214-219: container labels and POSTGRES_DB/USER/PASSWORD
  use the port values, not Core entropy. The marker is not yet written.
- docker-engine-adapter.ts:801-823: private pending record includes the port marker,
  database/user and environment digests; it is discarded after initial inspection.
- docker-engine-adapter.ts:826-862: the receipt stores identity/fingerprint, not
  recoverable marker/password. All port entropy buffers are zeroed on success.
- owned-postgres-harness.ts:254-265: Core consumes only the identity fingerprint
  and observation time; it receives neither target credentials nor canonical record.
- docker-engine-adapter.ts:620-646: cleanup candidates retain IDs, nonce, daemon,
  profile and Created only. They survive revoke but grant no cleanup authority.
- target-contracts.ts: TargetCreationRecord is descriptive and has marker/digests,
  not password or runtime membership. target-capability.ts retains a denial boundary;
  neither types nor current receipts issue CONNECT/MIGRATE.

### Consequences and memory limitations

Core's surviving entropy cannot authenticate to the created target or reproduce its
marker. A hash cannot recover the original marker/password. Transient JavaScript
hex strings, request Env strings and encoded request buffers may survive GC; zeroing
the original buffers does not erase those copies. They are not an accessible,
session-bound canonical secret store and must never become a fallback recovery source.
Reading password back from Docker or generating replacement secrets is not approved.

### Proposed prerequisite, NOT implemented

Keep a single canonical target-material owner inside the exact private lifecycle
port, bound to Core association, session/operation/epoch, original deadline, adapter,
daemon, profile, network, container and pinned Created. Preserve original marker and
password through successful CREATE until their authorized consumers finish or the
session is revoked/expired/closed. Core foundation entropy must remain separate and
must never substitute for Docker target secrets. No public getters, mint/register
APIs, caller records or new CONNECT authority.

Future START/MARKER and B4 should consume fixed-purpose internal operations against
that owner; the B4 bridge needs its own approved contract. Revoke/failure must zero
owned buffers and prevent late access. Cleanup identifiers remain separate from the
secret vault and survive only for later verified teardown. Explicitly document
unavoidable JS/HTTP string-copy limitations; do not promise cryptographic erasure.

Review prerequisite scope before implementation: adapter/spec and harness/spec
within the existing six-file allowlist; mutation transport/spec only if bounded
request-buffer lifecycle needs refinement. No change to target-capability,
target-contracts, inspection predicates, public C1 or business source is proposed.
Tests must prove original CREATE credentials/marker continuity, no regeneration,
cross-session denial, revoked/expired/late access denial and cleanup separation.

### Verification and stop boundary

Source unchanged in this audit. No new test/compile PASS claim: 272 CREATE-focused,
896 harness and 1920 full /39 suites are the approved historical baseline, not
continuity proof. HEAD remains 91730d7a46c18790396337b7440915705c0d1053; index empty.
No START/archive operation, external receipt, teardown, B4/B5, real Docker/SQL,
DataSource/migration, commit/push or live inference. BLOCKED_LIVE_INFERENCE remains.
Real environment behavior remains UNVERIFIED. Stop at STEP 0 for prerequisite review.

## B3b-IDENTITY completion: canonical material continuity, OFFLINE ONLY (2026-10-11)

This supersedes the STEP 0 blocker for retaining original target material only.
START/MARKER, SQL bridge, teardown and real setup remain absent and unapproved here.

### Exact four-file delta and ownership

- docker-engine-adapter.ts: retain one immutable private material envelope after
  successful CREATE instead of zeroing buffers early. It owns the original nonce,
  marker and password buffers, database/user, exact adapter/owner/port, session,
  operation, epoch, profile and frozen CreatedIdentity. The latter binds exact
  daemon/network/container/Created and existing canonical fingerprint.
- docker-engine-adapter.spec.ts: 15 additional cases: original material/CREATE fixture
  equality and no regeneration, thirteen binding-mismatch cases, and expiry.
  Existing unknown/late-outcome tests now additionally assert no retained material.
  Secret inspection/corruption is injected only into isolated VM copies.
- owned-postgres-harness.ts: document foundation entropy separation and the exact
  Core-to-port private association. No new public API or Core secret transfer.
- owned-postgres-harness.spec.ts: one additional full mocked composition test:
  Core entropy occupies allocations1-3, target allocations4-6 remain unchanged
  through RESOURCE_CREATED, concurrent close/CONNECT denies authority and erases
  target buffers, without regeneration.

Core binding is transitive private composition: Core holds the exact unexposed port,
and only that port closure owns its material. There is no caller-set Core identity,
public material reference, getter, callback, register/mint API or serializable vault.
Port receipt membership and material envelope identity must both match at consume.
Future fixed-purpose consumers must preserve these private bindings and call the
existing monotonic deadline/epoch admission path; no future consumer is implemented.

### Lifetime, failure and cleanup evidence

Material survives receipt consumption. No target secrets are regenerated or recovered
from Docker/OS environment. Original Core deadline still tightens port deadline;
checks cannot extend it. Revoke/failure/observed expiry zero the owned buffers,
clear material and invalidate pending/issued membership. Expiry is detected on
admission/check, not by a new background cleanup timer. Late awaited responses
remain fenced by existing pre/post admission and cannot restore the envelope.

Cleanup candidates remain nonsecret identity evidence and now retain SHA256(marker)
after valid Created capture. The digest permits future proof comparison; it cannot
recover the marker or authorize deletion. Password and raw marker remain absent
from receipts, public SessionResult and cleanup candidates. Existing CREATE request
fields, inspection predicates, fingerprint construction and production gates are
unchanged. Neither CONNECT nor MIGRATE is issued. Resources-may-exist close still
reports REVOKED/CLEANUP_REQUIRED rather than unverified CLOSED.

The retained envelope has no public consumer. Any future START/MARKER/B4 operation
needs separately reviewed fixed-purpose access checks; this component does not prove
SQL usability or real Docker behavior. Buffer.fill(0) is verified for owned buffers,
not cryptographic erasure of transient JS strings, encoded request buffers or
Engine-side Config.Env. No mutation transport lifecycle change was needed here.

### Verification and boundaries

Focused adapter+harness:240/240 PASS (two suites); prior224 plus16 cases.
Entire offline harness:912/912 PASS (seven suites), versus896.
Full C1/C2/C3 and Dispatcher regression:1936/1936 PASS (39 suites), versus1920.
Unchanged subdivisions:111 C1,732 Agent persistence/G1-G3,181 Dispatcher regression.
TypeScript --noEmit, four-file ESLint/Prettier and tracked/untracked whitespace PASS.
Existing regression RabbitMQ refusal warnings are unchanged; harness HTTP is mocked.
Metadata stays10PK/12FK/10UNIQUE/81CHECK/27indexes; PostgreSQL remains UNVERIFIED.

SHA256 comparison against preflight source list identifies exactly the four allowed
files; no source file added/deleted or other source changed. Plan/progress/skill are
the only documentation changes. HEAD91730d7a46c18790396337b7440915705c0d1053,
index empty,11 tracked modified/18 untracked including earlier work. No commit/push.
No source scope deviation; no mutation transport changes, START/RUNNING/marker flow,
external receipt, teardown/B4/B5, Docker execution, PostgreSQL/DataSource/migration,
business/AppModule changes or provider calls. BLOCKED_LIVE_INFERENCE retained.
Stop after B3b-IDENTITY for user review.

## B3b-START/MARKER completion: OFFLINE ONLY (2026-10-11)

### Exact six-file delta

- docker-engine-mutations.ts: add fixed START/marker-write operations and a private
  bounded empty-response collector. START accepts only204/empty complete body;
  marker PUT only200/empty complete body. Timeout/error/truncation/encoding/nonempty
  response fails OUTCOME_UNKNOWN; no retry. Both helpers retain the closed setup gate.
- docker-engine-mutations.spec.ts:19 added mocked route/status/body/timeout cases;
  update export inventory from two to four fixed-purpose operations.
- docker-engine-adapter.ts: private no-input start/verify composition, single-flight,
  phase/provenance checks, fresh stopped/running/network/marker observations, boot/port
  pinning, consistency gate and single-use external receipt. Preserve material and
  nonsecret cleanup port/boot evidence; add admission checks around marker GET.
- docker-engine-adapter.spec.ts:6 added forged receipt/out-of-order/caller-input denial
  cases. Existing CREATE/IDENTITY/observation security tests stay included.
- owned-postgres-harness.ts: no-input verifyExternal façade; exact private port receipt
  consumption and Core attestation promote RESOURCE_CREATED to EXTERNAL_VERIFIED.
  Original deadline/FIFO/closing barrier and denial capability boundary remain.
- owned-postgres-harness.spec.ts:29 added full mocked composition, original entropy,
  receipt cloning/cross-session/replay/freshness, RUNNING/security/marker mismatches,
  boot/port changes, concurrent admission, close at START/PUT/GET, expiry and staleness.

Only these six source/spec files and Plan/Progress/Dispatcher skill are changed.
No inspection predicate, profile, target contract, guard, target capability, Agent
entity/business/AppModule or dependency change.

### Fixed routes and private sequence

START: POST /v1.48/containers/<recorded-full-ID>/start
Marker: PUT /v1.48/containers/<recorded-full-ID>/archive?path=%2Ftmp&noOverwriteDirNonDir=1
Read-back: existing fixed GET archive for /tmp/vector-agent-ownership.json.
Marker tar uses unchanged B2 encode/decode. No caller route/path/archive/body or
target argument on the port/session lifecycle APIs; no generic mutation transport.

Exact private CREATE/consumed receipt -> fresh STOPPED_BEFORE_START -> START ->
fresh B2 RUNNING discovery -> actual loopback host port and boot ->
independent exact attached owned-network observation -> pre-marker freshness ->
fixed marker write -> validated read-back -> B2 RUNNING reinspection with pinned
port/boot -> fresh independent network -> unchanged checkTargetConsistency.

Pre-start B2 checks container identity, labels, environment digests, configured tmpfs,
HostConfig and exact network binding. Independent current network labels/attachments
are checked after RUNNING and before marker, then again before external receipt.
Missing raw fields are handled by unchanged B2 predicates, not synthesized by this
composition. Requested empty HostPort remains distinct from actual discovered port.

Marker/read-back and final RUNNING/network observations must fit the reviewed
one-second freshness window; stale combinations fail closed. Boot fingerprint binds
creation fingerprint, StartedAt/PID/RestartCount and actual port. Daemon ID is compared
at each trusted observation; it still does not prove daemon boot instance.

### Material, receipt and failure boundaries

Original target password remains in the same private owner after marker verification
for future B4. Original nonce/marker bind the fixed marker; Core entropy is never
substituted. No material getter, SQL bridge or raw snapshot reaches public SessionResult.
Transient JS strings/HTTP buffers cannot be promised cryptographic erasure.

External receipt is opaque, private WeakMap-member, session/operation/epoch/material/
adapter/port/daemon/boot-bound, single-use and fresh <=1second. It exposes only
identity/boot fingerprint and observation time to the owning Core. Consistency result
alone grants no authority. Core retains the original CREATE identity and advances via
its existing private B3a attestation path. CONNECT/MIGRATE remain false; no DB_VERIFIED.

Unknown START/PUT outcome is not retried/adopted. Mismatch/failure/revoke/observed
expiry clears material and zeroes owned buffers. Closing places the immediate port
barrier before queued close terminalization; an in-flight result can report the
preceding phase with ok=false, but cannot promote, and close settles REVOKED/
CLEANUP_REQUIRED. Cleanup retains exact identifiers plus marker digest/validated
port/boot evidence without secrets or delete authority. Original120second deadline
is not reset. Production setup gates remain false.

### Executed verification

Focused three lifecycle specs:342/342 PASS (three suites).
Full offline harness:966/966 PASS (seven suites), versus912.
Full C1/C2/C3 and Dispatcher regression:1990/1990 PASS (39 suites), versus1936.
Increase54 cases:19 mutation,6 adapter,29 Core composition; no removed tests.
C1=111, persistence/G1-G3=732, Dispatcher regression=181 unchanged and included.
TypeScript --noEmit, six-file ESLint/Prettier, tracked/untracked whitespace PASS.
Metadata remains10PK/12FK/10UNIQUE/81CHECK/27indexes, offline metadata only.
All harness HTTP operations are mocked. Legacy regression RabbitMQ refusal warnings
remain baseline behavior; no real Docker/PostgreSQL/provider request occurs.

### Git, limitations and next gate

HEAD91730d7a46c18790396337b7440915705c0d1053; index empty;
11 tracked modified/18 untracked including prior approved work. No commit/push.
Exact source hash comparison identifies only the six allowed paths against the
retained preflight list; no other Dispatcher source changed.
No scope expansion or dependency change. Real Docker/API response shapes, effective
tmpfs/network behavior, daemon boot/TOCTOU, archive compatibility and latency remain
UNVERIFIED. Mock success does not establish real environment ownership.

TEARDOWN still needs separately approved fixed stop/remove operations, fresh stopped
identity/boot verification, exact owned empty-network verification and conservative
unknown-outcome handling. Nonsecret candidates are evidence only. Real setup issuer
and B4 SQL/bootstrap/role probes remain absent. No DataSource/migration or business
change. BLOCKED_LIVE_INFERENCE retained. Stop here for START/MARKER review.

## B3b-TEARDOWN-P0: Cleanup Authority & Evidence Review (2026-10-11)

PLAN ONLY. No source change, new tests, Docker/SQL execution or cleanup authority.
1990 tests/39 suites is the accepted historical baseline, not a new test result.

### Root cause and verified source evidence

| Source | Actual behavior | Consequence |
| --- | --- | --- |
| adapter.ts:678-714 | Candidate retains IDs, nonce/daemon/profile, optional Created/token digest/port/boot; revoke clears material and creationRecord | Candidate lacks complete cleanup expectation |
| adapter:755-756 | Observation admission bound to operational epoch/deadline | Existing adapter cannot perform post-revoke GETs |
| adapter:795-837 | Candidate ID extracted before strict complete CREATE response checks | ID-only candidate is not accepted CREATE provenance |
| adapter:868-883 | Expected env digests/db/user are in creationRecord | These inputs are lost on revoke |
| adapter:895-898 | Hash uses marker hex string with UTF8 | Hash does not prove marker existence or write completion |
| adapter:1121-1125 | Valid RUNNING supplies actual port and boot evidence | Useful cleanup evidence, not an authority |
| inspection.ts:433-481 | Lifecycle record structurally requires raw markerToken; full record requires port and post-stop boot | Current candidate cannot satisfy unchanged B2 input without fabrication |
| inspection:557-628 | Complete Config.Env inventory and value digests, image/Created/labels/network checks | Raw retained password is not needed for the comparison algorithm |
| inspection:777-883 | Strict stopped/running and empty-owned-network predicates | Reuse full policies, including mount/exit/boot and zero attachments |
| harness.ts:339-365 | Immediate closing/revoke barrier; resources close returns REVOKED/CLEANUP_REQUIRED | Cleanup must be independent of operational trust |
| target-capability.ts / target-contracts.ts | No production SQL capability issuer; descriptive record requires token/port | No CONNECT/MIGRATE borrowing; public contracts stay unchanged |

Source anchors refer to current test/agent-postgres files. Current post-revoke
cleanup is NOT implemented and its record is insufficient. Do not reconstruct
dummy token/port, read password back from Docker or retain the old secret record.

### Secret-dependent versus digest-verifiable checks

| Predicate | Retained nonsecret input | Feasible after zeroing? |
| --- | --- | --- |
| Image/config/platform | Approved pinned profile and image IDs | Yes, reuse raw image checks |
| ID/Created | Strict accepted CREATE ID and previously validated Created | Yes; missing validated Created refuses container cleanup |
| Labels/network | Original nonce, fixed ownership labels, exact IDs | Yes; labels alone never establish provenance |
| Config.Env | Complete expected names/value digests, db/user/PGDATA | Yes; unknown/duplicate/missing names reject |
| HostConfig/tmpfs/mounts | Approved profile and phase-specific B2 parsers | Yes; no skip, permissive fallback or fabricated fields |
| Boot/port | Pinned StartedAt/PID/RestartCount and actual binding | Yes when previously pinned; unknown boot refuses running cleanup |
| Marker | Strict decoded identity plus original token digest | Yes without retaining token; transient decoded token is discarded |
| SQL/probes | Password/roles/SQL proof | Forbidden and unnecessary for Docker cleanup |
| Authority | Private trusted CREATE lineage and cleanup membership | Cannot derive from public schemas, hashes or labels |

Marker digest contract is TOKEN_HEX_UTF8_SHA256_V1:
SHA256(UTF8(lowercase64hex encoding of the original32byte token)). It is not a hash
of raw32bytes, JSON, JSONB serialization or archive bytes. The existing computation
must retain its meaning. No password, token, Config.Env or raw response is logged.

### Proposed evidence/provenance retained before revocation

Pin a frozen nonsecret intent baseline BEFORE CREATE dispatch: exact private
Core/port/adapter/session/operation binding, daemon/profile, original deadline,
labels/nonce, db/user/PGDATA, complete env digests and configured resource policy.
Append immutable evidence checkpoints from trusted fixed operations only:

- CANDIDATE_ONLY: syntactically valid ID from uncertain/invalid response; no delete.
- CREATE_ACKNOWLEDGED: complete accepted201 response, strict ID and warnings fields.
- CONTAINER_IDENTITY_VERIFIED: full initial stopped validation and pinned Created.
- RUNNING_IDENTITY_VERIFIED: original actual port and pinned boot.
- Marker ledger: NOT_SENT, WRITE_IN_FLIGHT, OUTCOME_UNKNOWN, ACKNOWLEDGED,
  READ_BACK_VERIFIED. Having markerDigest does not imply any write/read stage.

A valid late CREATE reply can append nonsecret provenance after the operational
barrier; it cannot restore material, session trust or an operational receipt.
Missing original Created/boot is never repaired by assuming an arbitrary fresh
observation belongs to the original execution. Candidate-only/unknown IDs remain
orphans. Same name/labels on another full ID cannot be adopted. Process crash loses
in-process lineage; no automatic crash adoption or label/name scan is proposed.

### Cleanup-only authority and proposed bounds

Module-private CleanupOwner in exact lifecycle composition; no exported constructor,
token/getter/mint/register or arbitrary callback. Bind original Core association,
session/port/adapter, immutable CREATE lineage, daemon/profile and evidence version.
It authorizes only fixed inspection/STOP/REMOVE, never start/recreate/adopt/SQL.
Cleanup epoch is distinct from operational epoch and cannot reactivate it.

Proposed constants requiring approval:

- Absolute cleanup deadline = original tightened operational deadline +60000ms.
- One cleanup admission/flight; concurrent close calls join it, no renewed admission.
- Cleanup execution <=60000ms and never past that absolute deadline.
- Requests <=5000ms; STOP uses fixed t=2seconds to fit the request bound.
- Maximum32 observation HTTP dispatches, including version/info/archive, and one
  STOP, one container DELETE, one network DELETE. No mutation retry.
- Fresh proof-to-action <=1000ms; synchronous one-use permit consumption before
  dispatch; cleanup epoch/deadline checked before and after each await.
- Invalid/backward clock, grace expiry, missing lineage or daemon change refuses.

Existing no-input close() is the proposed trigger. revoke() remains immediate
operational denial; subsequent close may clean within the independent grace.
No expired CONNECT/session capability is reused. Production setup gates stay closed.

### Required cleanup-specific B2 refinement: separate scope approval

Propose adding strict cleanup-only expectations/validators in docker-inspection.ts
and tests. Existing exported B2 signatures/semantics remain unchanged. Factor the
internal identity/digest inputs of inspectCommon without relaxing raw schemas.
Cleanup expectation omits raw markerToken/password and preserves exact identity,
env inventory/digests, Created, configured publication and applicable boot/port.
Never manufacture a markerToken or actual port to satisfy the existing schema.

Phases: CREATED_NEVER_STARTED, RUNNING_PINNED, STOPPED_PINNED; network variants
ATTACHED_OWNED_NETWORK and existing EMPTY_OWNED_NETWORK. Attached-network validation
must not unnecessarily require a marker/actual port. Preserve all existing image,
labels, HostConfig/mount/env/network/Created checks. Post-stop PID0 is compared with
same StartedAt/restart count and FinishedAt>=StartedAt; prior PID stays pinned evidence.
Do not relax ExitCode0, OOM/dead/restart policy or unsupported raw-field handling.

If STOP kills PostgreSQL with nonzero exit, deletion is refused under this proposal.
If START outcome is unknown and no original boot was pinned, running cleanup is
refused. First-cleanup boot acquisition or broader safe exit-state support requires
separate decisions; do not silently add them. Pure schemas confer no authority.

### Marker policy after STOP

API1.48 GET archive does not specify a running-only requirement; Docker cp docs
explicitly support stopped containers. The marker is outside PGDATA tmpfs in the
approved profile. Read-after-stop is a documented candidate, not verified local
Desktop/overlay/tar behavior. No exec/alternate path/marker rewrite is proposed.

- NOT_SENT: full CREATE/Created/env/config/boot/network proof is sufficient; marker
  is not required, and its absence cannot bypass other predicates.
- WRITE_IN_FLIGHT: settle bounded in-flight work before cleanup admission.
- OUTCOME_UNKNOWN: fixed GET may confirm original token digest and identity; missing,
  malformed or mismatched result refuses, never downgrades ledger to NOT_SENT.
- ACKNOWLEDGED/READ_BACK_VERIFIED: matching marker required, including after STOP
  before DELETE; repeat strict identity/state proof immediately before action.
- Archive404 is container-or-path ambiguity. It is not deletion authority or proof
  of marker validity. Required probe failure retains orphan.

### Exact mutation contracts and documentary verification

Official API1.48 YAML was fetched read-only and the four endpoint definitions
inspected; no daemon request occurred:
[API reference](https://docs.docker.com/reference/api/engine/version/v1.48/),
[OpenAPI1.48](https://docs.docker.com/reference/api/engine/version/v1.48.yaml),
[stopped-container copying](https://docs.docker.com/reference/cli/docker/container/cp/).

| Fixed request | Documented statuses | Harness policy proposed |
| --- | --- | --- |
| POST /v1.48/containers/<exactID>/stop?t=2 |204;304 already stopped;404;500 |204/304 are acknowledgments, require strict stopped reinspection |
| DELETE /v1.48/containers/<exactID>?force=false&v=false |204;400;404;409 conflict;500 |Fresh stopped proof first;204 followed by exact absence check; never escalate force |
| DELETE /v1.48/networks/<exactID> |204;403 predefined network;404;500 |Fresh owned zero-attachment proof, then exact absence check |
| GET fixed marker archive |200;400;404 container/path;500 |Existing bounded tar/path/type checks plus token digest and identity |

No body/options supplied by caller, prune, broad delete, name/label lookup, volume
or image deletion. Fixed local socket and pinned daemon only. Transport validates
complete bounded responses, expected empty success bodies and redacted error codes.
Docker defines STOP timeout as time before killing, not a guarantee of graceful exit.

Unknown STOP: one bounded read-only strict post-stop reconciliation; still running
or mismatch -> orphan, no second STOP. Unknown/acknowledged DELETE: exact-ID inspect
on the same pinned daemon may establish absence404 for a privately known owned ID;
this proves absence, not who deleted it. Still present/ambiguous -> orphan, no replay.
404 on a mutation alone does not prove full teardown. Never adopt a resource while
reconciling. Unknown CREATE without accepted ID cannot be searched for cleanup.

### Lifecycle, concurrency and terminal states

Operational REVOKED remains terminal even if cleanup later completes. Report
REVOKED + cleanup COMPLETE, never REVOKED->CLOSED/EXTERNAL_VERIFIED. Additive cleanup
result shape needs review. Legal non-revoked CLOSING->CLOSED requires verified no
resources; current resource-bearing close already revokes, so stays REVOKED.

```mermaid
stateDiagram-v2
    [*] --> PENDING: trusted resources may exist
    PENDING --> QUIESCING: revoke operational authority and zero secrets
    QUIESCING --> VERIFYING: bounded in-flight settlement
    QUIESCING --> ORPHANED: unsettled or missing lineage
    VERIFYING --> STOP_ADMITTED: matching pinned running target
    VERIFYING --> STOPPED_VERIFIED: matching created or stopped target
    STOP_ADMITTED --> STOPPED_VERIFIED: strict post-stop reconciliation
    STOP_ADMITTED --> ORPHANED: unresolved or mismatch
    STOPPED_VERIFIED --> CONTAINER_DELETE_ADMITTED: fresh proof and required marker
    CONTAINER_DELETE_ADMITTED --> NETWORK_VERIFYING: exact absence verified
    CONTAINER_DELETE_ADMITTED --> ORPHANED: unresolved
    VERIFYING --> NETWORK_VERIFYING: network-only accepted creation
    NETWORK_VERIFYING --> NETWORK_DELETE_ADMITTED: owned zero endpoints
    NETWORK_VERIFYING --> ORPHANED: attached or mismatched
    NETWORK_DELETE_ADMITTED --> COMPLETE: exact absence verified
    NETWORK_DELETE_ADMITTED --> ORPHANED: unresolved
```

Order: immediate operational/capability revoke -> zero material -> settle outstanding
CREATE/START/PUT/GET under cleanup clock -> freeze evidence -> fresh daemon/profile/
container/network proof -> STOP if pinned running -> strict stopped/marker proof ->
container REMOVE and absence -> empty network proof -> network REMOVE and absence.
No worker cleanup capability depends on Core's expired operational check(). A new
cleanup observation path must enforce its private admission instead of resetting
admitted on the operational adapter or repinning a replacement daemon.

Use one private FIFO/single-flight owner. Do not hold Core FIFO while awaiting work
that must acquire that same FIFO to settle; join in-flight/cleanup outside that
dependency, then finalize Core result. Late callbacks can append only validated
nonsecret provenance, never operational material/phase/epoch. If work cannot settle
within grace, no destructive operation is dispatched. Immediate barriers win queued
operations; consumed permits are never refunded merely because outcome is unknown.

### Failure and unknown-outcome matrix

| Case | Proposed handling |
| --- | --- |
| Network acknowledged, no container created |Same daemon/original strict lineage and fresh empty-owned network; remove only network |
| Container created, not started |Accepted response + previously pinned Created/full digest/config proof; no STOP; remove only validated stopped target |
| Started before marker |Original known boot/port and NOT_SENT ledger; STOP, strict post-stop proof, then remove |
| Marker write unknown |Settle/read-back matching digest; no rewrite; missing/mismatch refuses |
| EXTERNAL_VERIFIED |Fresh full evidence; external receipt is not cleanup authority |
| REVOKED/expired session |Independent cleanup grace and membership; no operational revival |
| STOP reply lost |Strict stopped reconciliation once; otherwise orphan |
| Container DELETE reply lost |Exact absence reconciliation; no blind retry |
| Network has any/unknown attachments |Refuse network removal, never disconnect or delete attachments |
| Network DELETE reply lost |Exact absence reconciliation on pinned daemon |
| Daemon changes |Permanent refusal; do not repin |
| Replacement ID/Created/boot |Refuse; labels cannot authorize adoption |
| Candidate-only ID or unknown original Created/boot |Retain orphan; no guess |
| Process restart/private lineage lost |Manual review; no automatic scan/adoption |

### Proposed TypeScript signatures (TO-BE, no implementation)

```ts
type CleanupStatus = 'NOT_REQUIRED' | 'PENDING' | 'QUIESCING' | 'VERIFYING'
  | 'COMPLETE' | 'REFUSED' | 'ORPHANED' | 'OUTCOME_UNKNOWN';
type CleanupCode = 'INVALID_REQUEST' | 'MISSING_CREATION_PROVENANCE'
  | 'INCOMPLETE_EVIDENCE' | 'OWNERSHIP_MISMATCH' | 'DAEMON_MISMATCH'
  | 'BOOT_MISMATCH' | 'MARKER_MISMATCH' | 'NETWORK_ATTACHED'
  | 'STALE_OBSERVATION' | 'CLEANUP_EXPIRED' | 'CLOCK_INVALID'
  | 'IN_FLIGHT_UNSETTLED' | 'UNSUPPORTED_RESPONSE' | 'OUTCOME_UNKNOWN';
type CleanupResult = Readonly<{
  status: CleanupStatus; code?: CleanupCode;
  container: 'NOT_CREATED' | 'ABSENT_VERIFIED' | 'RETAINED' | 'UNKNOWN';
  network: 'NOT_CREATED' | 'ABSENT_VERIFIED' | 'RETAINED' | 'UNKNOWN';
  connectionAuthorized: false; migrationAuthorized: false;
}>;
interface OwnedDockerCreationPort {
  cleanupOwned(input?: unknown): Promise<CleanupResult>; // no target/token/options
}
// Module-private owner; no constructor, record, issuer or permit is exported.
class CleanupOwner {
  request(): Promise<CleanupResult>;
  revoke(): void;
}
function validateCleanupContainerInspection(
  raw: unknown, expected: unknown,
): DockerResult<CleanupContainerObservation>;
function validateCleanupAttachedNetworkInspection(
  raw: unknown, expected: unknown,
): DockerResult<CleanupNetworkObservation>;
// Fixed closures bound by private permit composition, not caller IDs/routes:
function stopOwnedContainer(): Promise<CleanupMutationResult>;
function removeOwnedStoppedContainer(): Promise<CleanupMutationResult>;
function removeOwnedEmptyNetwork(): Promise<CleanupMutationResult>;
```

Cleanup expectations/observations are strict phase unions containing only the
nonsecret fields listed above. Parsing them grants no authority. Final concrete
field-by-field schemas and permit cross-module wiring require T1 contract review;
do not implement arbitrary callback, public mint/register or generic HTTP interface.
The no-input cleanup method is on the privately held port; no public token/getter.

Concrete cleanup-only pure contract proposed for T1:

```ts
type CleanupBoot = Readonly<{
  startedAt: string; pid: number; restartCount: 0;
}>;
type CleanupIdentity = Readonly<{
  sessionNonce: string; containerId: string; networkId: string;
  imageId: string; profileId: string; daemonId: string;
  database: string; user: string; host: '127.0.0.1';
  dataDirectory: '/var/lib/postgresql/data'; createdAt: string;
  environment: readonly Readonly<{name: string; valueDigest: string}>[];
}>;
type CleanupInspectionExpectation =
  | Readonly<{phase:'CREATED_NEVER_STARTED';identity:CleanupIdentity;
      actualPort:null;boot:null}>
  | Readonly<{phase:'RUNNING_PINNED';identity:CleanupIdentity;
      actualPort:number;boot:CleanupBoot}>
  | Readonly<{phase:'STOPPED_PINNED';identity:CleanupIdentity;
      actualPort:number;boot:CleanupBoot}>;
type CleanupContainerObservation = Readonly<{
  phase: CleanupInspectionExpectation['phase']; containerId:string;
  createdAt:string; startedAt:string|null; finishedAt:string|null;
  actualPort:number|null; currentPid:number; restartCount:0;
  observedEnvironment:readonly Readonly<{name:string;valueDigest:string}>[];
}>;
type CleanupNetworkObservation = Readonly<{
  phase:'ATTACHED_OWNED_NETWORK'|'EMPTY_OWNED_NETWORK';networkId:string;
  attachedContainerIds:readonly string[];
}>;
type CleanupMutationResult =
  | Readonly<{ok:true;ack:'STOPPED_ACK'|'ALREADY_STOPPED_ACK'|'REMOVED_ACK';
      connectionAuthorized:false;migrationAuthorized:false}>
  | Readonly<{ok:false;code:CleanupCode;
      connectionAuthorized:false;migrationAuthorized:false}>;
```

All strings/numbers above require strict Zod boundaries, not plain TS trust: UUID
is NOT used for Docker IDs; full lowercase64hex IDs/digests, approved profile/config
identity, UTC Docker timestamps, actual port1024..65535, PID1..2147483647 for prior
boot/current running or0 when stopped. Env name allowlist and mandatory/unique
inventory remain identical to B2. No optional field can substitute for a mandatory
phase field. Bounds include full serialized observation if it is retained/exported;
raw env and token never appear in these contracts. Lifecycle facts such as START
never dispatched come from private ledger authorization, not a parsed caller flag.

Chosen mutation wiring: the three fixed cleanup transport functions/collector live
module-private inside docker-engine-adapter.ts, adjacent to the private CleanupOwner.
This avoids exporting a cleanup permit, issuer or arbitrary-ID destructive helper
across modules. They close over the exact private owner/socket/resource and consume
its one-use permit after fresh checks. Reuse existing HTTP bounds, socket policy and
redaction rules, but do not expose a generic request/delete method. Trade-off: a small
local empty-response transport adapter is required because the existing mutation
collector is private and cannot be reused through an exported generic API. Existing
docker-engine-mutations.ts CREATE/START/PUT helpers remain unchanged. Moving shared
transport internals across files would require a separate scope decision.

### Minimal proposed file allowlist and approval gates

Six existing files under test/agent-postgres, plus permitted documentation:

1. docker-inspection.ts/spec: cleanup-only strict contract/predicate parity tests;
   reuse internal parsers, keep all existing exported B2 semantics unchanged.
2. docker-engine-adapter.ts/spec: provenance ledger/nonsecret evidence, separate
   cleanup observation/authority, admission, quiescence and reconciliation tests.
3. owned-postgres-harness.ts/spec: separate cleanup completion, legal Core terminal
   semantics and full mocked close/revoke/grace/race tests.

Adapter specs include fixed STOP/DELETE status/body/query/no-force/no-volume tests.
No docker-engine-mutations.ts/spec, target-contracts/target-capability/target-guard/
B1/G1-G3/entities/AppModule change in this minimal design.
T0: approve authority/evidence policy, bounds, result shape and six-file scope.
T1: approve exact cleanup-specific pure contracts/internal factoring and private
permit composition; implement foundation OFFLINE only, stop for review.
T2: separately approve mutations/composed mocked teardown. Real Docker/setup gate
opening and B4 require separate approvals; never infer them from plan approval.

### Offline test matrix and unverified assumptions

- Complete digest inventory after zeroed secrets; no dummy marker/port; unchanged
  raw image/HostConfig/mount/env/labels/network/Created/boot policy; invalid nulls,
  unknown fields, UTF8 hash mismatch, duplicate or missing environment names.
- Accepted CREATE vs candidate-only/incomplete/late response; forged/cloned/cross-
  session/Core/adapter/epoch/daemon evidence; labels-only adoption rejected.
- All failure-matrix phases, wrong PID/time/restart/port, unsafe exit/OOM states,
  missing original Created/boot and stopped mount representations.
- Token-hex vs raw-byte/JSON/archive digest; strict path/file/tar; marker after STOP;
  unknown write cannot downgrade to NOT_SENT or trigger rewrite.
- One-use mutation admission;204 postcondition,304 strict stopped proof;400/403/404/
 409/500, unexpected/nonempty/truncated/encoded/timeout responses redacted.
- Unknown outcomes use bounded read-only reconciliation, never destructive retry;
  force/v=true/prune/name/label/volume/image/extra route or options rejected.
- Close/revoke/expiry during CREATE/START/PUT/GET/STOP/DELETE; late callbacks, bounded
  settlement, grace/backward clock, one flight, deadlock avoidance, no secret revival.
- REVOKED+cleanup COMPLETE stays REVOKED; no false CLOSED; no CONNECT/MIGRATE;
  import/construction isolation and zero real Docker/SQL I/O in mocks.
- Future focused/full harness/regression/static/Git checks, with actual counts only.

UNVERIFIED: local Docker/Desktop compatibility, archive after STOP, two-second STOP
exit behavior, effective tmpfs/post-stop fields, attachment shapes and latency.
Daemon ID does not prove boot instance. Engine has no atomic fingerprint-CAS
inspect+delete: freshness/force=false reduce risk but cannot defend against a
malicious privileged Docker administrator. In-process authority cannot survive
crash; preserve known orphan notices without treating them as deletion permission.

Acceptance for this PLAN: source audit and gaps explicit, secret-independent proof
and private authority separated, exact APIs/status/postconditions documented,
orphan-first behavior and legal terminal states defined, future scope/gates explicit.
Stop for user review. No implementation authorized by this document.

## B3b-TEARDOWN/T1 completion: cleanup evidence and authority foundation (2026-10-11)

T0 and T1 were explicitly approved in the user attachment. T2 STOP/REMOVE was not.
This increment changes exactly six existing harness source/spec files; no new source
file, mutation helper, public target contract, dependency or business file is added.

### Exact six-file scope

| File under dispatcher-service/test/agent-postgres | T1 changes |
| --- | --- |
| docker-inspection.ts | Nonsecret strict cleanup phase expectations; container/attached/empty-network/marker validators; internal inspectCommon accepts only the fields it actually uses |
| docker-inspection.spec.ts | Pure phase, raw security, digest/marker and malformed expectation regressions |
| docker-engine-adapter.ts | Private immutable snapshot ledger, pre-CREATE intent, checkpoint/marker lineage, private CleanupOwner and future accounting book; no-input cleanupOwned foundation |
| docker-engine-adapter.spec.ts | Mocked lineage, post-zero retention, late response, binding, deadline, quiescence, single-flight and accounting tests |
| owned-postgres-harness.ts | Close joins independent cleanup outside Core FIFO; immediate operational erase/revoke and additive cleanup result |
| owned-postgres-harness.spec.ts | Composed mocked close/revoke/CREATE/START/marker races, ledger continuity and terminal-state regressions |

Required documentation: this Plan, PROJECT_PROGRESS_AND_FLOWS.md and Dispatcher
skill. Existing B2 operational validators, marker tar parser, public guard, profile,
mutation helpers, G1/G2/G3 and target-capability remain unchanged.

### Ledger and provenance contract

The exact private port closure owns append-only, frozen evidence snapshots. Intent
is captured before the first network CREATE dispatch, not reconstructed after revoke.
It retains original tightened operational deadline and deadline+60000ms, pinned
daemon/profile/index/manifest/config identities and complete frozen resource/network/
port policy, ownership labels/nonce, generated database/user/PGDATA, all expected
environment names/value digests and original marker digest representation.
Private binding retains exact session/operation/adapter/observation owner/port objects;
Core association is transitive through its sole unexposed #creationPort reference.
No public Core registration or caller-supplied ownership draft is introduced.

Network/container response checkpoints distinguish CANDIDATE_ONLY from strict
CREATE_ACKNOWLEDGED (required Id and empty Warning/Warnings; unknown fields reject).
Container identity requires prior validated Created/raw config; running identity
requires the existing trusted RUNNING boot and actual daemon-assigned port. Late
CREATE or marker acknowledgments may append nonsecret evidence only inside the
already-dispatched fixed operation callback. Operational post-await admission still
rejects late results: no material, receipt, session trust or capability is restored.
No first-cleanup Created/boot acquisition or adoption is implemented.

Marker stages are independent: NOT_SENT, WRITE_IN_FLIGHT, OUTCOME_UNKNOWN,
ACKNOWLEDGED, READ_BACK_VERIFIED. The last stage is set only after the existing
trusted read-back and complete consistency validation. A failed/unknown write is
not upgraded to an acknowledgment, retried or downgraded to NOT_SENT.
TOKEN_HEX_UTF8_SHA256_V1 hashes UTF8(lowercase64hex original token), not original
bytes, JSON or archive. No password, token, raw environment values or HTTP body is
retained in cleanup evidence. Operational Buffer zeroing remains unchanged; JS
string-copy erasure cannot be promised by this foundation.

### Pure cleanup contracts and preserved security

validateCleanupContainerInspection(raw, expected) strictly parses a phase union:
CREATED_NEVER_STARTED uses null actualPort/boot; RUNNING_PINNED and STOPPED_PINNED
require original actualPort and boot. Identity omits raw marker/password and requires
full IDs, approved profile/config, Created, daemon description, DB/user/PGDATA and
complete digest inventory. None of these parsed descriptions is trusted authority.
inspectCommon reuses all original strict raw HostConfig/image/labels/environment/
mount/resource/network/state policy. RUNNING compares actual port to the retained
port while retaining requested HostPort="" semantics. Stopped output reports no
current actual port; the original port stays in evidence. PID0, original StartedAt,
restart0 and FinishedAt>=StartedAt are checked without relaxing ExitCode0/OOM/dead.

validateCleanupAttachedNetworkInspection requires exactly the original attachment,
owned internal bridge policy/labels/config and rejects alternate unknown top-level
attachment representations. validateCleanupEmptyNetworkInspection delegates to the
accepted strict EMPTY_OWNED_NETWORK predicate. Neither needs a dummy marker/port.
validateCleanupMarkerArchive reuses the bounded strict archive decoder, matches
identity plus retained token digest, then returns only a nonsecret projection.
All new pure results have connectionAuthorized=false and migrationAuthorized=false;
serialized output is bounded to16KiB UTF8 and is never silently truncated.

### CleanupOwner admission and terminal behavior

CleanupOwner is module-private and registered in a private WeakMap with exact
immutable composition binding. No public constructor/mint/record/getter/permit or
arbitrary callback is exported. Membership rechecks exact objects and pinned daemon.
It has its own epoch, monotonic clock, status and one cached cleanup flight. Expiry
and invalid/backward clock fail closed; observed operational clock corruption also
poisons cleanup admission. Grace derives only from the original pinned deadline;
later deadline tightening/extension is denied once intent exists.

close() immediately denies operational admission, revokes the port and erases Core
entropy. Cleanup joins existing port promises outside Core FIFO, avoiding a cycle
with Core acquisition holding that FIFO. Quiescence is conservatively bounded to
5seconds and the remaining absolute grace (within the approved60seconds maximum).
Unsettled work retains orphan evidence; missing CREATE/Created/boot never becomes
deletion authority. Cleanup proceeds independently after operational expiry/revoke.
QUIESCING and VERIFYING are private coordination states; T1 returns PENDING for
retained verifiable lineage, REFUSED/ORPHANED/OUTCOME_UNKNOWN for failures and
NOT_REQUIRED for no acquisition. It never returns COMPLETE for resources.
Core REVOKED remains terminal; cleanup does not restore CLOSED/EXTERNAL_VERIFIED.

Private CleanupAdmissionBook reserves future maximum32 observation accounting
slots and one nonrefundable slot each for STOP/container-remove/network-remove.
Opaque accounting token membership binds exact book owner/action/epoch; clone,
cross-owner, wrong epoch/action and replay reject. Accounting is NOT an I/O permit.
T1 never calls reserve/consume/observe in its production cleanup flow, issues no
destructive permission and dispatches no cleanup inspection/STOP/DELETE. T2 must
add separately approved fresh-proof checks and fixed transport integration.

### Verification and remaining gates

Final T1 focused:815/815 PASS,3suites. Full nonintegration unit/regression:2157/2157
PASS,39suites; harness1133/1133 PASS,7suites. Increase167 tests from1990/966; no existing tests removed or suite
added. C1=111, C2/G1/G2/G3=732, Dispatcher regression=181 unchanged. Metadata remains
10PK/12FK/10UNIQUE/81CHECK/27indexes. TypeScript --noEmit, six-file ESLint/Prettier
and tracked/untracked whitespace checks PASS (all18 untracked paths checked).
Negative coverage includes unsafe raw fields, missing/duplicate/unknown env, wrong
IDs/Created/boot/port, marker representations, accepted vs candidate/late CREATE,
forged/cloned/cross-owner binding, clock/grace/quiescence and no authority revival.
Tests use pure fixtures and isolated VM instrumentation/mocked node:http only.
VM-only book/ledger access is not exported by production modules or real proof.
Legacy Dispatcher regression still emits local RabbitMQ ECONNREFUSED warnings;
there is no new Docker or PostgreSQL request.

HEAD91730d7a46c18790396337b7440915705c0d1053, index empty; preserve preexisting
G1/G2/G3 changes. SHA256 comparison of54 Agent/harness files identifies exactly
six changed source/spec paths and48 unchanged paths, no deletion/new source path.
Working tree remains11 tracked modified/18 untracked files including prior work.

No scope deviation. T2 still needs separate approval for fixed destructive request
collectors, fresh daemon/profile/marker/container/network observations, one-use I/O
admission, absence reconciliation and composed teardown tests. In-process ledger
cannot survive crash; no label/name adoption or automatic orphan deletion.
UNVERIFIED: real Engine/Desktop/OS compatibility, daemon boot instance, effective
tmpfs/post-stop state, archive after STOP, STOP exit behavior, attachments, latency
and inspect/action TOCTOU. No real environment or atomic Docker CAS proof exists.
Production setup gates remain false; no Docker/PG/SQL, DataSource/migration,
AppModule/business/routing/dependency change, commit/push or inference call.
BLOCKED_LIVE_INFERENCE retained. RabbitMQ Event Registry:no-op. Stop after T1 review.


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

### B4 — Minimum PostgreSQL Identity Verification — OFFLINE completion

This increment is the approved six-file SQL wiring exception to the B3 freeze.
Docker lifecycle predicates, mutation operations, teardown authorization, profile,
guard/contracts/capability store and Agent entities remain unchanged. Core stays
EXTERNAL_VERIFIED; SQL_VERIFIED is a separate evidence status, not CONNECTABLE or
DB_VERIFIED. CONNECT/MIGRATE remain denied.

| File | Final responsibility |
| --- | --- |
| postgres-identity-probes.ts (new) | Fixed private pg consumer, strict identity/catalog/ACL/marker validation, harness bootstrap transaction, bounded client closure |
| postgres-identity-probes.spec.ts (new) | Mock pg identity, marker, role, rollback/unknown outcome, environment and serialization/error boundaries |
| docker-engine-adapter.ts | Owner-only request membership, original credential bridge, fresh Docker checks, one-use SQL receipt, client-close-before-T2 wiring |
| docker-engine-adapter.spec.ts | Production-gate denial and forged SQL request/receipt rejection |
| owned-postgres-harness.ts | Fixed verifyDatabase operation, private receipt consumption, independent SQL evidence and failure cleanup outside Core FIFO |
| owned-postgres-harness.spec.ts | Actual private composition with mocked Docker/pg, close races, exact ownership, replay and original deadline regression |

The owner creates a frozen request only after consumed trusted external receipt.
A private WeakMap binds request to exact material/session/adapter/port/operation,
epoch, deadline, pinned daemon/container/network/boot/profile/database/user.
isOwnedSqlProbeRequest is a membership predicate only; it cannot register or mint,
return credentials, accept Docker observations or authorize connections.
The fixed lazy module dependency avoids an initialization cycle. The SQL module
rejects unrecognized requests before entropy/client creation; it exports neither
client/pool nor generic query callbacks. No SQL I/O occurs at import/construction.

Original Docker CREATE password is reused, never regenerated. The independent
32-byte probe-role secret is private and zeroed in finally. SQL clients close before
a receipt is issued and before Docker cleanup. Fatal client errors, deadline/clock
failure, epoch change, mismatch or close failure refuse proof. JavaScript string/
driver copies cannot promise byte-perfect memory erasure; private buffers are zeroed
and owner references released on revoke.

Fixed SQL operation inventory:
1. Identity SELECT: current_database/current_user/session_user, database/owner/role
   OIDs, version170011, UTF8/catalog encoding, UTC, server port5432, PID, bootstrap
   attributes and CONNECT/CREATE/TEMP permissions.
2. Initial catalog SELECT: only public outside explicitly named built-in namespaces
   pg_catalog/pg_toast/information_schema; no user relations/functions; only plpgsql
   version1.0 in pg_catalog; approved data_directory. This candidate catalog baseline
   is enforced offline but remains UNVERIFIED against the exact real image until B5.
3. BEGIN; fresh Docker verification immediately before bootstrap writes.
4. CREATE SCHEMA agent_test_harness; REVOKE PUBLIC schema access.
5. Bound transaction-local set_config values for generated role name/password;
   fixed DO/format(%I,%L) creates LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
   NOREPLICATION NOBYPASSRLS NOINHERIT role. No secret is interpolated into SQL text.
6. REVOKE PUBLIC database privileges and public schema CREATE; GRANT only CONNECT
   and harness-schema USAGE to the probe role. These ACL writes affect only the
   exact owned disposable database. Closed generated identifiers are validated/
   quoted because PostgreSQL DDL identifiers cannot use value placeholders.
7. CREATE singleton harness ownership_marker table; revoke PUBLIC table access;
   grant probe-role SELECT; fixed role-OID SELECT; parameterized marker INSERT.
8. Strict marker SELECT/read-back; Docker revalidation; COMMIT once.
9. A separate private probe-role connection repeats identity/role/permission checks,
   validates no schema CREATE/membership/marker writes and required marker SELECT,
   then re-reads the exact marker binding and revalidates Docker.

All queries/connection admission are bounded to <=3000ms and the original session
deadline, with effective UTC/search_path startup options. Environment contamination
(PG*/POSTGRES*/DB_*/DATABASE_URL) fails closed; no URL/default/remote/TLS override.
There is no readiness retry in this minimum increment: connection failure is reported
and the owned target cleaned, rather than reconnecting or replaying DDL.

The marker transaction owns schema/role/ACL/table/insert operations together.
Identity/baseline mismatch precedes writes. Known pre-COMMIT failure attempts one
ROLLBACK when still admitted, then closes clients; dispatched ambiguous COMMIT is
SQL_OUTCOME_UNKNOWN and never retried. Failed close prevents destructive cleanup.
Core failure closes through existing independent T2 composition after releasing its
FIFO, preserving REVOKED and any cleanup refusal. Successful proof includes observation
time; late close/freshness/deadline failure cannot issue a receipt. SQL receipt is
bound to its exact private owner/epoch/boot, consumed once, and rejects clone/replay/
cross-session/revocation/expiry. Cached public success is rechecked against the original
deadline. No bearer permission is issued.

SQL syntax/privilege review references: [PostgreSQL17 identity/privilege functions](https://www.postgresql.org/docs/17/functions-info.html),
[CREATE ROLE](https://www.postgresql.org/docs/17/sql-createrole.html),
[schema privileges](https://www.postgresql.org/docs/17/ddl-schemas.html).
These references do not prove the real pinned Docker image or local PostgreSQL execution.

Real Docker/PG/image/catalog/role/ACL/DO compatibility, tmpfs/network/post-stop/archive,
daemon boot and inspect/action TOCTOU remain UNVERIFIED. B5 needs separate real-setup
approval and runner/gate review. No B5 runner, Docker request/resource, real SQL connection,
DataSource, Agent migration/DDL, business/AppModule/config/dependency change,
CONNECT/MIGRATE permission, commit/push or inference occurred. BLOCKED_LIVE_INFERENCE
remains; RabbitMQ Event Registry:no-op. Stop after B4 review.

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

## B5 signed smoke wiring completion — OFFLINE ONLY (2026-10-11)

The approved eight-file increment adds Ed25519 approval checking and reuses the existing
four fixed mutations and lifecycle/SQL/cleanup composition. It creates no Docker/SQL
resources, permissions service, repository, DataSource, Agent DDL or dependency.
The ordinary harness/creation factories and the legacy setup/cleanup constants remain
closed. CONNECT/MIGRATE stay denied and BLOCKED_LIVE_INFERENCE remains.

### Exact file scope and authorization boundary

Six existing files changed: `docker-engine-adapter.ts/.spec.ts`,
`docker-engine-mutations.ts/.spec.ts`, `owned-postgres-harness.ts/.spec.ts`.
Two files added: `owned-postgres-harness.environment-spec.ts` and
`jest-agent-harness.json`. All are under `dispatcher-service/test/agent-postgres/`.
SHA-256 comparison of 56 pre-existing Agent/harness files shows exactly six modified,
50 unchanged, no deletion, plus the two additions. Frozen inspection/profile/guard/
capability/SQL sources, G1/G2/G3 and business sources remain unchanged.

`runOwnedPostgresSmoke()` lazily delegates to the single fixed-purpose adapter smoke
flow. No caller configuration, target, public key, transport, session handle or grant
is accepted. The adapter generates a fresh 32-byte challenge before infrastructure I/O.
It prints only public approval material, then reads one bounded JSON envelope from
stdin. The signed payload uses canonical UTF-8 JSON bytes; Ed25519 verification runs
over the exact decoded bytes before parsing. Duplicate keys, alternate scalar encodings,
unknown/missing fields, invalid UTF-8/base64/signature, times or hashes are rejected.
The challenge expires after 60 seconds and is burned on the first admission attempt,
including rejection. A fresh invocation cannot replay the previous artifact.

The strict payload has version=1, purpose=B5_DISPOSABLE_POSTGRES_SMOKE, challenge
(64 lowercase hex), publicKeyFingerprint (SHA-256 of public SPKI DER), issuedAtMs and
expiresAtMs (safe nonnegative integer UTC epoch milliseconds), scope=ONE_SESSION_ONE_TARGET,
smokeCase=HAPPY_PATH or SQL_ADMISSION_FAILURE, profileSha256, an exact ordered seven-item
operation tuple and an exact ordered 17-file path/SHA-256 inventory. issuedAtMs cannot
precede challenge creation or lie in the future; expiry must be future and at most
120 seconds after issuance. The envelope contains only payloadBase64 (max32768 characters)
and signatureHex (exact64-byte signature as128 lowercase hex). Payload max16384 bytes,
stdin envelope max32768 bytes; no truncation or fallback.

Both production pin constants `APPROVED_SMOKE_PUBLIC_KEY_DER_HEX` and
`APPROVED_SMOKE_PUBLIC_KEY_SHA256` intentionally remain empty. Production returns
KEY_NOT_PROVISIONED without opening Docker/SQL or reading an approval artifact.
Provisioning requires user approval of the external Ed25519 public key's full 44-byte
SPKI DER and its SHA-256 fingerprint, followed by a separately reviewed change to both
constants and recalculation of source hashes. The fixed SPKI algorithm prefix,
Ed25519 key type and exact fingerprint are checked. Neither caller-selected keys,
environment flags, filenames, source hashes alone nor test keys grant authority.
The private signing key remains outside the repository/harness; the harness never signs
real approvals or generates a production key.

A private admission binds one owner session and the original monotonic120-second deadline.
Before CREATE it also requires same-session cleanup authority, whose original deadline
is operational deadline+60seconds. Operational expiry/revoke does not erase cleanup
authority; ownership predicates, bounded teardown and proof of absence still apply.
Private one-use mutation tokens bind operation, fixed local socket, exact payload hash
and live owner membership. The mutation module lazily calls the adapter's membership-only
consumer, avoiding an initialization cycle; there is no public mint/register API.
The default four mutation exports still deny unsigned/forged callers. Existing validators,
HTTP framing, timeouts, redaction, fixed routes and unknown-outcome handling are reused.

The signed operation inventory is:
- LOCAL_ENGINE_FIXED_INSPECTIONS.
- POST /v1.48/networks/create.
- POST /v1.48/containers/create.
- POST /v1.48/containers/<owned-id>/start.
- PUT /v1.48/containers/<owned-id>/archive?path=%2Ftmp&noOverwriteDirNonDir=1.
- B4_FIXED_SQL_IDENTITY_ROLE_ACL_MARKER_BOOTSTRAP_AND_PROBES.
- OWNED_STOP_REMOVE_AND_VERIFIED_ABSENCE.

Cleanup reuses T2 fixed STOP/DELETE routes; no new operation, force/prune, adoption or
volume deletion exists. Raw Docker responses/credentials/marker tokens are not exposed.

### Runner and proof limits

Happy invocation: CREATE/consume receipt -> EXTERNAL_VERIFIED/consume receipt ->
B4 SQL_VERIFIED/consume receipt -> revoke/close managed clients -> existing guarded
cleanup -> BOTH container and network ABSENT_VERIFIED. Sanitized output contains only
case/statuses and SQL database/bootstrap/probe OIDs, pinned version, marker/role proof
and pre-bootstrap catalog baseline. B4's baseline checks no user relations/functions,
including Agent tables/migration history; its only writes are the existing reviewed
harness marker/role/ACL bootstrap. No Agent migration is executed.

A second, independently signed invocation is admitted only after happy verified absence
in the same runner process. SQL_ADMISSION_FAILURE intentionally submits an unsupported
argument to the existing SQL admission guard and expects SQL_REJECTED, followed by
verified teardown of that second target. This is an admission-negative probe, NOT a
real SQL-error/post-COMMIT recovery experiment; it opens no SQL client. No B4 predicate
or query is changed. The second case is not automatically authorized by the first
signature. Any admitted failure/orphan blocks further targets in that process.
The runner selects exactly one environment-spec file, maxWorkers=1 and bail=true.
Its filename does not match normal package Jest's .spec.ts regex. The normal full
command explicitly excludes integration.spec.ts and environment-spec.ts.

Offline signature tests use only ephemeral test keys inside isolated mocked VM modules;
they do not provision production constants. Protocol tests mock the private completion
flow; mutation tests dispatch through the real fixed mutation code using mocked HTTP.
These are unit evidence, not a signed real-environment end-to-end test. Existing lifecycle,
SQL close/recovery and teardown regression tests remain in the full harness suite.

### Executed verification and remaining gate

- B5 focused:35/35 PASS across3 suites (527 pre-existing tests skipped only by focused filter).
- Full harness:1370/1370 PASS across8 suites, +35 versus1335.
- Full non-integration unit/regression:2394/2394 PASS across40 suites, +35 versus2359.
  The181 Dispatcher regressions and prior Agent tests remain included.
- TypeScript --noEmit, exact-file ESLint and Prettier checks:PASS.
- Initial regression caught signed cleanup admission incorrectly affecting legacy
  setup-only synthetic fixtures; it was restricted to signed sessions and final
  full suites passed with unchanged legacy test semantics.
- Metadata remains10PK/12FK/10UNIQUE/81CHECK/27indexes; no entities were modified.
- HEAD91730d7a46c18790396337b7440915705c0d1053; branch
  feature/dispatcher-service/agent-c1-contracts; index empty; no commit/push.
- Existing regression logs include RabbitMQ-unavailable warnings; no real Docker or
  PostgreSQL execution occurred. The environment-spec was not run.

The following command is PROPOSED ONLY, NOT EXECUTED, from dispatcher-service:

```powershell
npx --no-install jest --config test/agent-postgres/jest-agent-harness.json --runInBand
```

Before a real run: approve/provision the public key/fingerprint; recompute/review the
17-file inventory, exact image/profile and operation list; independently approve real
disposable execution; invoke the isolated command; externally review and sign the fresh
printed payload bytes and paste the one-line envelope. Sign the second fresh challenge
only after the first report proves SQL identity and both absences. No automatic signer,
approval token registry or environment enable flag is implemented.

Pinned profile SHA-256 (JSON.stringify reviewed frozen profile):
`923fb4d281173f72ab2950174543df3cc46138a092b09b18ea8387728ef2bdd1`.
Profile remains PostgreSQL17.11-bookworm linux/amd64, exact reviewed index/manifest/config IDs,
PGDATA /var/lib/postgresql/data, tmpfs512MiB, memory2GiB,1CPU,128PIDs, Engine>=28.0,
fixed local pipe/socket, internal owned bridge and127.0.0.1 daemon-assignedTCP5432.
Image availability, actual Docker/Desktop/OS/network/tmpfs behavior, PostgreSQL readiness,
bootstrap/catalog/role compatibility, interactive Jest stdin and real SQL/teardown latency
remain UNVERIFIED. Process-crash orphan recovery and Engine inspect/action TOCTOU limitations
remain unchanged. Approval verification is not proof of local environment compatibility.
Stop after B5 OFFLINE review; real execution still needs independent approval.

### Reviewed source/config SHA-256 inventory

Paths below are relative to dispatcher-service. These hashes describe this unprovisioned
offline implementation; key provisioning necessarily changes the adapter source hash.

| Path | SHA-256 |
| --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `e960ee289e46eba8b0ed8c4d7261c2b90d49156002300ce159e85ffabfb8b1c2` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `8dfcc8f5cd7539982a999c029c9d605a63b3272c6f1345b739f762f70b291e95` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `aae941ff439eb1992dd2ccf03cf43e277e97adc3cc41e5944dd7c6ea8eec6bf5` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `2b96427c339ec724fcbc6aaeba94c1301aa6e245030ed620b2cdcfb1dbaf8ffd` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `0c08fe6a194ed14c810c652a2055ee173b0556ab7387d28e72b4857561547c63` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

## B5 public-key provisioning — OFFLINE verified (2026-10-11)

The user explicitly approved public SPKI DER
`302a300506032b6570032100c40b0276f89ed50a086a9316d194cec998af0b2b910ae29e13ffa34d76064377`
and SHA-256 fingerprint
`b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2`.
Node crypto verified the44-byte SPKI as Ed25519 and recomputed the exact approved
fingerprint. Only APPROVED_SMOKE_PUBLIC_KEY_DER_HEX and APPROVED_SMOKE_PUBLIC_KEY_SHA256
changed in the adapter implementation. No private key was generated/read or signature
issued by the harness or this provisioning step.

Two directly related specs changed. The synthetic signature fixture replaces either
empty or provisioned pins only inside its isolated mocked VM, and explicitly clears
both pins for missing-key tests. The production entrypoint is called only with invalid
caller arguments in normal unit tests, which rejects before stdin. The harness wrapper
test now verifies rejection of caller approval claims instead of assuming an empty pin.
No environment smoke was executed; no normal unit test waits for approval stdin.

Executed after provisioning:35/35 focused B5 PASS;1370/1370 harness PASS (8 suites);
2394/2394 full non-integration unit/regression PASS (40 suites, unchanged test count).
TypeScript --noEmit, three-file ESLint and Prettier PASS. The full command excludes
integration.spec.ts and environment-spec.ts. Existing broker-unavailable regression
warnings remain unrelated to Docker/PostgreSQL smoke execution.

A content scan of936 Git tracked/untracked candidates found no PEM private-key block,
unencrypted Ed25519 PKCS#8 DER or stored payloadBase64/signatureHex signed-artifact
pair. Ignored files were not scanned; this is pattern-based verification, not proof
against every possible secret encoding. Git index remains empty; no commit/push.

The prior inventory above is the UNPROVISIONED historical baseline. The current
17-file inventory below supersedes it for any future signed approval. Exactly the
adapter source and two related specs changed;14 hashes remain identical.
Profile hash remains
`923fb4d281173f72ab2950174543df3cc46138a092b09b18ea8387728ef2bdd1`.

| Changed file | Old SHA-256 | Provisioned SHA-256 |
| --- | --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `e960ee289e46eba8b0ed8c4d7261c2b90d49156002300ce159e85ffabfb8b1c2` | `4959e72f78ae83dab98ca8c8ce758406aef771e9046d530da2f303c8b5821d76` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `8dfcc8f5cd7539982a999c029c9d605a63b3272c6f1345b739f762f70b291e95` | `0d5181e6b2ef2c3ccae0d5f9c1dafd0634959ded9c658ddb036953698e25d562` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `2b96427c339ec724fcbc6aaeba94c1301aa6e245030ed620b2cdcfb1dbaf8ffd` | `a1cb82eb8d27c0a3ca667137dd1b402b0864362973d5bf39bed6d34745f7e887` |

### Current provisioned source/config inventory

| Path relative to dispatcher-service | SHA-256 |
| --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `4959e72f78ae83dab98ca8c8ce758406aef771e9046d530da2f303c8b5821d76` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `0d5181e6b2ef2c3ccae0d5f9c1dafd0634959ded9c658ddb036953698e25d562` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `aae941ff439eb1992dd2ccf03cf43e277e97adc3cc41e5944dd7c6ea8eec6bf5` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `a1cb82eb8d27c0a3ca667137dd1b402b0864362973d5bf39bed6d34745f7e887` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `0c08fe6a194ed14c810c652a2055ee173b0556ab7387d28e72b4857561547c63` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

Pinning this public key DOES NOT approve real execution or issue a signed runtime
artifact. Default setup/cleanup gates remain false; only the reviewed fixed-purpose
flow may accept a fresh externally signed challenge after independent real-run approval.
No Docker Engine/PG call, image pull, environment runner, Agent migration, DataSource,
business change, CONNECT/MIGRATE grant or inference occurred. BLOCKED_LIVE_INFERENCE
remains. Stop after provisioning verification; real smoke still requires separate review.


## B5 Engine 29 image identity compatibility ? offline (2026-10-11)

User-supplied preflight reports Engine 29.7.2/API 1.48 accepts the pinned platform manifest reference, exposes that manifest digest as Image Inspect.Id, and rejects config-digest lookup. The user independently checked the OCI manifest config.digest. No live Engine verification was performed by this implementation.

All four image lookup sites now use the URL-encoded exact reviewed pullReference. Container and cleanup expectations independently require the pinned platform manifest digest; ContainerCreate.Image and Config.Image retain the exact pullReference. OCI index and config identifiers remain separate in the immutable profile and fingerprint. Strict image configuration, environment, mounts, platform and ownership predicates are unchanged. Config provenance is reviewed external evidence, not an independent config.digest observation from Image Inspect. No legacy config-ID acceptance or tag fallback was added.

Changed source/spec files: docker-engine-adapter.ts, docker-engine-adapter.spec.ts, docker-inspection.ts, docker-inspection.spec.ts, owned-postgres-harness.spec.ts. Mutation and harness implementation sources did not require changes. Two focused tests were added; existing negative config/index identity checks were preserved.

Verification: three focused suites 978/978 PASS; full regression 2396/2396 PASS, 40 suites (two additional tests); TypeScript and ESLint PASS. Full harness and final formatting/whitespace results recorded below after completion. Approved public key fingerprint remains b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2. Pattern scan found 0 private-key/signed-artifact candidates across 936 tracked/untracked files. This scan is not a comprehensive secret audit.

### Recomputed 17-file source/config inventory

| Path | Previous SHA-256 | Current SHA-256 |
| --- | --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `4959e72f78ae83dab98ca8c8ce758406aef771e9046d530da2f303c8b5821d76` | `b09d3d3cb892566ff2abe6a0de4a45a0406e89bd45d3e669272d14f7e80fc5c1` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `0d5181e6b2ef2c3ccae0d5f9c1dafd0634959ded9c658ddb036953698e25d562` | `2ec9155780c5ce081ad05bd2078ab72a4d834190cbd05a836320d3a2e545c58c` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `aae941ff439eb1992dd2ccf03cf43e277e97adc3cc41e5944dd7c6ea8eec6bf5` | `60ca665a37094212431e7236312cec89fc480c620504a641f220afc6180aa040` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `a1cb82eb8d27c0a3ca667137dd1b402b0864362973d5bf39bed6d34745f7e887` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `0c08fe6a194ed14c810c652a2055ee173b0556ab7387d28e72b4857561547c63` | `0c08fe6a194ed14c810c652a2055ee173b0556ab7387d28e72b4857561547c63` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

Profile SHA-256 remains 923fb4d281173f72ab2950174543df3cc46138a092b09b18ea8387728ef2bdd1. Actual local image/container identity across running/stopped/cleanup and encoded lookup route behavior remain UNVERIFIED by this harness on Docker. Signed runtime approval must cover the new hashes. Real execution is not authorized here; CONNECT/MIGRATE denied and BLOCKED_LIVE_INFERENCE retained.

Final verification: full harness 1372/1372 PASS across eight suites; full unit/regression 2396/2396 PASS across 40 suites, compared with 2394 (two new tests). TypeScript --noEmit, ESLint, Prettier, tracked git diff --check and 22 untracked-file whitespace checks PASS. HEAD remains 91730d7a46c18790396337b7440915705c0d1053; index empty; 11 tracked modified and 22 untracked files including approved prior work. Existing Dispatcher regression logs attempted unavailable RabbitMQ connections; no Docker/PostgreSQL requests were performed. No new files, commits or pushes.


## B5 environment test isolation offline (2026-10-11)

Only environment-spec.ts changed. Two test callbacks retain their respective assertions and each calls the fixed-purpose smoke entrypoint once. No session or authorization object is shared. The unchanged adapter process state still requires successful happy cleanup before negative admission; a negative-only fresh-process invocation is not supported.

Exact full names are `owned PostgreSQL environment smoke B5_HAPPY_PATH` and `owned PostgreSQL environment smoke B5_SQL_ADMISSION_FAILURE`. Static name inspection confirms the anchored happy filter matches exactly one test; no environment configuration was executed.

Proposed command (NOT EXECUTED): `npx --no-install jest --config test/agent-postgres/jest-agent-harness.json --runInBand --testNamePattern="^owned PostgreSQL environment smoke B5_HAPPY_PATH$"`

### Recomputed 17-file source/config inventory

| Path | Previous SHA-256 | Current SHA-256 |
| --- | --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `b09d3d3cb892566ff2abe6a0de4a45a0406e89bd45d3e669272d14f7e80fc5c1` | `b09d3d3cb892566ff2abe6a0de4a45a0406e89bd45d3e669272d14f7e80fc5c1` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `2ec9155780c5ce081ad05bd2078ab72a4d834190cbd05a836320d3a2e545c58c` | `2ec9155780c5ce081ad05bd2078ab72a4d834190cbd05a836320d3a2e545c58c` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `60ca665a37094212431e7236312cec89fc480c620504a641f220afc6180aa040` | `60ca665a37094212431e7236312cec89fc480c620504a641f220afc6180aa040` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `0c08fe6a194ed14c810c652a2055ee173b0556ab7387d28e72b4857561547c63` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

Only environment-spec hash changed. Public key and profile source hashes are unchanged; runtime fingerprint/profile hash remain the reviewed values. No Docker/SQL/challenge/environment test/commit/push occurred. CONNECT/MIGRATE denied; BLOCKED_LIVE_INFERENCE retained.

Offline results: full harness 1372/1372 PASS (8 suites); full unit/regression 2396/2396 PASS (40 suites), unchanged baseline counts. TypeScript --noEmit, ESLint, Prettier and tracked/untracked whitespace PASS. Pattern scan across 936 tracked/untracked files found no private-key/signed-artifact candidates. HEAD unchanged, index empty; pre-existing work retained. Environment configuration was not executed.


## B5 Image Inspect short-route compatibility offline (2026-10-11)

The separately approved real read-only diagnostic returned HTTP 200 for the fixed short manifest route (headers 45.36 ms, completed body 46.67 ms, 2386 bytes). The fully encoded route previously timed out after 5000 ms. Response identity was not evaluated by that diagnostic; this evidence does not prove complete harness compatibility. No real Docker/SQL request occurred during this implementation.

Only docker-engine-adapter.ts and its spec changed. All four lookup sites now build `/images/postgres@${immutableProfile.image.platformManifestDigest}/json`, with `/v1.48` retained at their existing transport boundary: observation adapter inspectProfileImage, CleanupOwner image observation, CREATE prepare observation, and B4 revalidation observation. No fallback/retry, caller-selected image, timeout change or ownership relaxation. ContainerCreate reference, Image Inspect raw validators, container identity, signed admission and cleanup are unchanged.

Five focused tests PASS: a four-site fixed-route source audit and four rejected caller overrides. Existing dynamic exact-route and lifecycle fixtures use the same revised expected route. Static source coverage does not itself prove Engine execution.

### Recomputed 17-file source/config inventory

| Path | Previous SHA-256 | Current SHA-256 |
| --- | --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `b09d3d3cb892566ff2abe6a0de4a45a0406e89bd45d3e669272d14f7e80fc5c1` | `15e4ad921e4d544b91229705e63e67ec21a696563144e415d652d02ef5edbda9` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `2ec9155780c5ce081ad05bd2078ab72a4d834190cbd05a836320d3a2e545c58c` | `7ab5eb9c9a094c21f37dbf9b09a8f324d2f923c133890c73dab788ff4d1ab282` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `60ca665a37094212431e7236312cec89fc480c620504a641f220afc6180aa040` | `60ca665a37094212431e7236312cec89fc480c620504a641f220afc6180aa040` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

Profile hash remains 923fb4d281173f72ab2950174543df3cc46138a092b09b18ea8387728ef2bdd1; public fingerprint remains b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2. New signed approval must bind this inventory. No challenge, environment test, resource, SQL, commit/push or inference. CONNECT/MIGRATE denied; BLOCKED_LIVE_INFERENCE retained. Stop after offline review.

Final offline verification: focused 5/5 PASS; full harness 1377/1377 PASS (8 suites); full unit/regression 2401/2401 PASS (40 suites), exactly five added tests versus 2396. TypeScript --noEmit, ESLint, Prettier and tracked plus 22-untracked whitespace checks PASS. HEAD 91730d7a46c18790396337b7440915705c0d1053 unchanged, index empty, 11 tracked modified and 22 untracked including approved prior work. No source file outside the two-file allowlist changed. Full existing regression logs include unavailable RabbitMQ connection attempts; no Docker/PostgreSQL request occurred in this implementation.


## B5 Image Inspect OCI config omission compatibility offline (2026-10-11)

Only docker-inspection.ts and its spec source changed. Raw Image Inspect Config uses a strict local shape overriding User, WorkingDir and Labels with optional versions of the existing exact-empty/null predicates. The shared imageConfigShape itself is unchanged, preserving ContainerInspect requirements. Missing values remain missing; no normalization creates unobserved values, and omission is not proof of runtime execution defaults. No profile/CREATE/adapter/transport/admission/cleanup change.

Focused 23/23 tests PASS, including omission/no mutation, explicit empty and null, invalid values/types, required fields, unknown fields and unchanged container requirements. Earlier real diagnostic established the three omitted fields; no Docker/SQL was used during this implementation.

### Recomputed 17-file source/config inventory

| Path | Previous SHA-256 | Current SHA-256 |
| --- | --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `15e4ad921e4d544b91229705e63e67ec21a696563144e415d652d02ef5edbda9` | `15e4ad921e4d544b91229705e63e67ec21a696563144e415d652d02ef5edbda9` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `7ab5eb9c9a094c21f37dbf9b09a8f324d2f923c133890c73dab788ff4d1ab282` | `7ab5eb9c9a094c21f37dbf9b09a8f324d2f923c133890c73dab788ff4d1ab282` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `60ca665a37094212431e7236312cec89fc480c620504a641f220afc6180aa040` | `e193263a9c7179c7a5ac02bb6fe03eb4ceb2b3f74c8d8bcd16c38aa89bc48e4e` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

Spec hash (outside signed 17-file inventory): `a68d43cba105de4469d61607c547ac22330fdd20623c2868aaf268845f503856`. Only docker-inspection.ts changes within the signed inventory. Public fingerprint remains b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2. Profile hash remains 923fb4d281173f72ab2950174543df3cc46138a092b09b18ea8387728ef2bdd1. Full real harness compatibility remains UNVERIFIED. CONNECT/MIGRATE denied, BLOCKED_LIVE_INFERENCE retained. No real requests, challenge, environment runner, commit/push or inference; stop for review.

Final verification: full harness 1400/1400 PASS across 8 suites; full unit/regression 2424/2424 PASS across 40 suites (23 new tests versus 2401). TypeScript --noEmit, ESLint, Prettier and tracked plus 22-untracked whitespace checks PASS. HEAD 91730d7a46c18790396337b7440915705c0d1053 unchanged; index empty. Existing approved prior work retained. No real Docker/PostgreSQL I/O in this component.


## B5 approved Ed25519 public-key rotation offline (2026-10-11)

Only the two reviewed public constants in adapter implementation changed; no fallback or dual-key acceptance. New public SPKI DER is 302a300506032b6570032100c2ae8d135c3f80e967ca0de5c955fb60cb82784fd8e0f0b8b4687fae0ba51c40, recomputed SHA-256 7e76f4d25f2dd3d8ea7c66c0ec95c3c0423b97d58de47c7c542bf49d04d67ed9. Old fingerprint b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2 is historical only, not a trust anchor.

Spec adds a reviewed-pin loader check and old-fingerprint rejection. Test-only VM can retain actual public pins, without access to the operator private key; other admission tests use ephemeral test signers. Focused 29/29 PASS. Public key loading is verified, but a valid signature from the new operator key is not asserted without a separately authorized manual admission. Exact-byte verification, expiry, source binding and one-use scope remain unchanged.

### Recomputed 17-file source/config inventory

| Path | Previous SHA-256 | Current SHA-256 |
| --- | --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `15e4ad921e4d544b91229705e63e67ec21a696563144e415d652d02ef5edbda9` | `c1b3cf39b142a8072f25e77e3cf4d5925a80fa2509069bcede1ebf6be9e0ede7` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `7ab5eb9c9a094c21f37dbf9b09a8f324d2f923c133890c73dab788ff4d1ab282` | `bc591793b7dd131437509aa3483c096d4745075e98c200eab6a2d65933b62a2c` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `e193263a9c7179c7a5ac02bb6fe03eb4ceb2b3f74c8d8bcd16c38aa89bc48e4e` | `e193263a9c7179c7a5ac02bb6fe03eb4ceb2b3f74c8d8bcd16c38aa89bc48e4e` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

Profile hash remains 923fb4d281173f72ab2950174543df3cc46138a092b09b18ea8387728ef2bdd1. Manual Sign-B5Payload must check the new fingerprint above. No key directory access, real Docker/SQL, real challenge, environment runner, commit/push or inference. CONNECT/MIGRATE denied; BLOCKED_LIVE_INFERENCE retained. Stop for review.

Final verification: focused approval/security 29/29 PASS; full harness 1402/1402 PASS (8 suites); full regression 2426/2426 PASS (40 suites), two additional rotation tests. TypeScript --noEmit PASS after adding the test-only KeyObject return type; final ESLint/Prettier PASS. Tracked and 22-untracked whitespace checks PASS. HEAD unchanged and index empty. No operator key directory access or production signing occurred.


## B5 minimal primary failure diagnostics offline (2026-10-12)

Three-file source scope: adapter, adapter spec and environment spec. performSignedSmoke retains closed stage/code before cleanup, including port initialization, CREATE/receipt, external verification/receipt and SQL verification/receipt. Cleanup result remains independent; existing ORPHANED/PASS postconditions are unchanged. Unexpected primary exceptions become INTERNAL_FAILURE without exporting raw exception text. Already collapsed lower-level transport failures remain collapsed; this change does not reconstruct unavailable evidence.

Private WeakMap tracks only whether control flow has reached the first CREATE mutation call. False means NOT_DISPATCHED; true or absent evidence means UNKNOWN, never DISPATCHED. This records a local call boundary, not HTTP dispatch or daemon outcome. No inference from token/ledger/cleanupOwner. No mutation transport or predicate changes.

Failed environment callback prints one bounded summary before assertion, with primaryFailureStage/code, createDispatchState and cleanup status/code/resource states; missing fields are UNKNOWN. Success report shape and success logging stay unchanged. Five mocked orchestration tests verify failure preservation across pre-CREATE, CREATE, external, SQL and cleanup exception. No environment test was executed.

### Recomputed 17-file source/config inventory

| Path | Previous SHA-256 | Current SHA-256 |
| --- | --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `c1b3cf39b142a8072f25e77e3cf4d5925a80fa2509069bcede1ebf6be9e0ede7` | `a4e009320b502c3d731b42f015aa0b7facead7d97324af70688a196f2187c459` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `bc591793b7dd131437509aa3483c096d4745075e98c200eab6a2d65933b62a2c` | `3bf8ed50b2ca7a16ceae301840ca0d40591f3120835d26354bec8945d6b0d48c` |
| `test/agent-postgres/docker-engine-mutations.ts` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` | `be4f82b7948fd26c73ffee886a53e387f16325d02854eef98665c04c6582731f` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` | `99e871b40de09580e72d14b61da023844f9f65f6a3110a4b707fb1a26f077e55` |
| `test/agent-postgres/docker-inspection.ts` | `e193263a9c7179c7a5ac02bb6fe03eb4ceb2b3f74c8d8bcd16c38aa89bc48e4e` | `e193263a9c7179c7a5ac02bb6fe03eb4ceb2b3f74c8d8bcd16c38aa89bc48e4e` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` | `0ec2f0f3e4a6b6dafe9611385d6ed372661a64e12cda1d15b1b890151f5cadac` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594` | `01d9cb532df9bc99a0f133cdf060141e22f9422754bef229ec345abceafd7321` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` | `2a72f2a19b87bd156c888553c98063f50a4f01632ed41e7291ce77108626b1ab` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` | `73eed7b983ff8746e67eb989984a8d46a63de7650ed2089bf9109ac9e5058299` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |

Profile SHA-256 remains 923fb4d281173f72ab2950174543df3cc46138a092b09b18ea8387728ef2bdd1; public fingerprint remains 7e76f4d25f2dd3d8ea7c66c0ec95c3c0423b97d58de47c7c542bf49d04d67ed9. No Docker/PostgreSQL I/O, real challenge/admission, cleanup, commit/push or inference. CONNECT/MIGRATE denied; BLOCKED_LIVE_INFERENCE retained. Stop for review, no real retry authorized by this offline change.

Final offline verification: focused 5/5 PASS; harness 1407/1407 PASS (8 suites); regression 2431/2431 PASS (40 suites), five added diagnostics tests versus 2426. TypeScript --noEmit, ESLint, Prettier, tracked and 22-untracked whitespace checks PASS. HEAD 91730d7a46c18790396337b7440915705c0d1053 unchanged; index empty. Existing unrelated approved prior work remains untouched. No real Docker/PostgreSQL I/O or environment execution occurred.

## B5 Docker Engine 29 bridge compatibility amendment (2026-10-12)

This separately approved amendment supersedes the `Internal: true` requirement above for the owned disposable B5 network only. The observed Docker Engine 29.7.2 container ran with `HostConfig.PortBindings` requesting `127.0.0.1`, but `NetworkSettings.Ports['5432/tcp']` was empty on its sole internal bridge attachment. The existing running inspection correctly rejected that missing effective publication. The exact session container and network were subsequently removed and absence verified.

The B5 profile now requires one newly created, session-labelled, local bridge with `Internal: false`, `Attachable: false`, and exactly the owned container attachment. It still requires exactly one effective `5432/tcp` host binding at `127.0.0.1` with a daemon-assigned port; absent, extra, IPv6, wildcard or mismatched bindings fail closed. Identity, marker, SQL proof, signed approval, teardown and separate migration authorization remain unchanged. This removes the bridge's outbound-traffic block; the disposable PostgreSQL container can initiate outbound connections in principle. No real B5 or PostgreSQL verification is claimed by this offline amendment, and a fresh signed challenge is required before a new real smoke.

Offline validation: six focused suites 1304/1304 PASS; all nine harness suites 1424/1424 PASS; TypeScript `--noEmit`, targeted ESLint and Prettier PASS. The running-inspection fixture explicitly rejects Docker's observed empty effective port-binding array. No Docker mutation, PostgreSQL connection, challenge or migration was run. The new profile SHA-256 is `be3003fbc72f873d25e5a78e709a24f1e42e43f5673a7b547747bcadc97412f1`.

Current B5 signed source inventory (SHA-256):

| Path | SHA-256 |
| --- | --- |
| `test/agent-postgres/docker-engine-adapter.ts` | `8a3338b12015c066a3c80bfd56bda7e684ce9ad9ea262949d49e69a42dda3f4d` |
| `test/agent-postgres/docker-engine-adapter.spec.ts` | `4ff30a228528628ced003894990ddde661eca13d25da358058cebfe793b79e96` |
| `test/agent-postgres/docker-engine-mutations.ts` | `8be48de5bfa329a61f32309c93dd8f138f27f0043a18c8ebc08c55ea376a95fc` |
| `test/agent-postgres/docker-engine-mutations.spec.ts` | `8351a14ae1598814e30c3424ea35f99778585191d5deae2935ca0d414bd074ba` |
| `test/agent-postgres/docker-inspection.ts` | `914fd5008c66cd3baf4e68042b35381cb0d50cb50d6a1fdc572479b78a953b72` |
| `test/agent-postgres/owned-postgres-harness.ts` | `e5fa62608c27124ed0b86f98c307474e49d066cdaa78aad6db89563a730e6bcf` |
| `test/agent-postgres/owned-postgres-harness.spec.ts` | `35b4fd6fe1a4065177457bec0b8130818aa51b8cc530db2c6fa8201f3c08eaa1` |
| `test/agent-postgres/owned-postgres-harness.environment-spec.ts` | `01d9cb532df9bc99a0f133cdf060141e22f9422754bef229ec345abceafd7321` |
| `test/agent-postgres/postgres-identity-probes.ts` | `e3f9e66150b16c97df1f24e6a2f4a1a7e9aa2a5a660e7a3444b59f6e1c107ecb` |
| `test/agent-postgres/postgres-image-profile.ts` | `9d5e1ac4d0a1ceac498f2a59a2676c6cba59f7790fb2aa76489e977e3b6a3b34` |
| `test/agent-postgres/target-capability.ts` | `2f7a9561c7f8d72775eaebf4e5e5456e64135ccbae9c1cd7ae8416c2672feb04` |
| `test/agent-postgres/target-contracts.ts` | `f6410fbb362ec3ed607b4f046b5b7224e0ed22d7c66551c67e51fa96e3400c0b` |
| `test/agent-postgres/target-guard.ts` | `5d89b3310a6e4463fd490d8539f4ca972192aec19fd951230cbadf88cd972022` |
| `test/agent-postgres/jest-agent-harness.json` | `332ac27020a3a61c03c1c7577f36677aef985c66dd1ed1a6e4069f2f8778bfdd` |
| `package.json` | `ce9f4cdbfc60fac66bd0022f0459fb4c4dfeb6e7c245cbd2048e124f41c7a570` |
| `package-lock.json` | `bed25b578f284be0eb6130bfa9661aabda5335dc7d2eabe74f2f141268f0129e` |
| `tsconfig.json` | `9f14a66ca5ada4e5f20a0c5d4a1a1d1d631aeb03a5940c737b73893c897a8dad` |
