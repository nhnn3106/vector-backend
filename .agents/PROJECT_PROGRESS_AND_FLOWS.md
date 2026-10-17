# Tình hình tiến độ và luồng nghiệp vụ dự án Vector (Backend)

Tài liệu này lưu trữ và đối soát tiến độ triển khai các luồng nghiệp vụ cốt lõi trong hệ thống `vector-backend`.

## LAST VERIFIED: 2026-09-26

**Source of truth cho snapshot này:** source hiện tại -> Git hiện tại -> build/test chạy ngày
26/09 -> runtime hiện tại -> tài liệu lịch sử. Các mục cũ bên dưới được giữ để bảo toàn lịch sử,
nhưng không được dùng thay cho snapshot này khi có mâu thuẫn.

| Repository | Branch | HEAD | `origin/develop` | Ahead/behind | Working tree trước audit |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Backend | `develop` | `062931645c6424eba37149abd567764f0afd409e` | cùng HEAD | `0/0` | clean |
| Admin Web | `develop` | `cb7ccec552d8e5c094c1ec31ba744be5bfe63114` | cùng HEAD | `0/0` | clean |
| Driver App | `develop` | `1be5892785f28345d25639e09297038b60f13c3a` | cùng HEAD | `0/0` | clean |

`git fetch origin`, `git diff --check` và so sánh `HEAD...origin/develop` đều đã chạy cho cả
ba repo. Không có tracked modified/untracked file trước audit. Audit không sửa source, không
commit/push/merge/rebase/stash/reset/clean.

### Current verification và giới hạn runtime

- Đã đọc source của 11 backend service (`api-gateway`, IAM, Fleet, Order, Payment, Location,
  Dispatcher, AI Routing, Storage, Notification, Chat), Admin Web và Driver App; đối chiếu các
  flow dispatch, packing, add-on, ETA, geofence, incident, cancellation/return, session, COD,
  POD/history và offline outbox.
- Docker Desktop đã được khôi phục; **14/14 Compose service healthy** với PostgreSQL, MongoDB và
  RabbitMQ local. Migration Order, Payment và Dispatcher đã được xác nhận trên database runtime.
- Đã seed chín scenario và chạy pickup/delivery qua Gateway. Order đại diện đạt `DELIVERED`, có sáu
  history entry và các outbox row đạt `PUBLISHED`.
- Authorization runtime qua Gateway từ chối Business quản trị incident, Driver đọc evidence tùy ý
  và request giả `driverId`, đồng thời giữ đúng đường operator/owner.
- Chưa kiểm chứng Android device/emulator, Expo provider thật, ngân hàng/VietQR/Sepay thật, eSMS hay
  S3 thật. Máy hiện không có Android SDK, ADB hoặc emulator.

### Build/test evidence tại current HEAD

| Scope | Kết quả 26/09/2026 | Evidence |
| :--- | :--- | :--- |
| Admin/Business production build | **PASS** cả hai surface; redirect chéo surface và trang Payment Review runtime pass | L2/L5 |
| Driver App `npx tsc --noEmit` + Expo web export | **PASS** | L2 |
| Driver App `npm run test:outbox` | **9/9 PASS** | L3 |
| Dispatcher TypeScript + Jest | compile pass; **114 pass, 5 skip**; Jest còn force-exit/open-handle warning | L2/L3 |
| API Gateway TypeScript + Jest | compile pass; **38/38 PASS**; Jest còn force-exit/open-handle warning | L2/L3 |
| Location TypeScript + Jest | compile pass; **3/3 PASS**; Jest còn force-exit/open-handle warning | L2/L3 |
| AI Routing full discovery trên host Python 3.8 | 38 test chạy pass, nhưng suite **FAIL** vì 2 module dùng annotation chỉ tương thích Python mới hơn | L3 partial |
| IAM Maven | main/test compile pass; **47 pass, 1 error** do PostgreSQL managed quota | L2/L3 partial |
| Fleet/Order/Storage changed packages | compile/package pass; Fleet full context vẫn thiếu `app.jwt.secret` trong test profile | L2; L3 partial |
| Dispatcher PostgreSQL/RabbitMQ outbox integration | **5/5 PASS** gồm broker recovery, confirm và concurrent worker lock | L4/L5 |
| Payment PostgreSQL COD concurrency | **7/7 PASS**; focused Payment regression tổng **9/9 PASS** | L4 |
| Storage Maven | **1/1 PASS** | L2/L3 |

Test pass chỉ chứng minh phạm vi assertion của suite, không đồng nghĩa toàn bộ flow runtime ổn định.

### Kiến trúc hiện hành

- Backend vẫn là microservice polyglot: Spring Boot cho IAM/Fleet/Order/Payment/Storage; NestJS
  cho Gateway/Dispatcher/Location; Notification và Chat là Node/Nest; AI Routing là Python.
  PostgreSQL chứa transactional state chính, MongoDB chứa một số document/history/chat/notification,
  Redis phục vụ GEO/cache/session revoke, RabbitMQ cung cấp at-least-once event delivery.
- Public ingress chính là Gateway `:8080`; Compose không công khai các port service nghiệp vụ.
  Swagger Dispatcher/Storage chỉ bật theo cấu hình development.
- `vector-admin-web` vẫn dùng chung một Next.js source package, không phải monorepo `apps/admin` và
  `apps/business`. Tuy nhiên Admin và Business đã có build/runtime surface riêng, output `.next-admin`
  và `.next-business`, port/origin riêng và middleware redirect route chéo surface.
- Các khóa `localStorage` hiện được cô lập nhờ origin triển khai riêng. Deployment phải giữ ranh giới
  origin này; chạy cả hai persona trên cùng origin sẽ tái tạo session-collision risk.
- Storage gọi internal Order evidence contract để kiểm owner/role trước khi cấp signed read URL;
  Fleet Incident kiểm role và ánh xạ JWT subject sang driver owner.
- Driver App là Expo/React Native. Offline queue dùng **AsyncStorage**, không phải SQLite.

### Core flow matrix tại current HEAD

| Flow | Status | Current evidence | Ghi chú chính |
| :--- | :--- | :--- | :--- |
| Auto Dispatch + OR-Tools | **IMPLEMENTED** | L1/L2/L3 | API auto-dispatch, candidate order/unit, Fleet vehicle/driver + Redis GEO, OSRM/AI Routing, pickup-delivery precedence, kg/m3 và manifest/offer đều có source/test. Runtime current HEAD chưa chạy. |
| Capacity + 3D Packing | **IMPLEMENTED** | L1/L3 partial | 6 rotations, extreme-point placement, box boundary, collision, >=50% support, fallback cube từ volume và `unassignedOrders`. Đây là heuristic hợp lệ theo mô hình, **không phải global optimum**. Full suite host bị lệch Python. |
| Route insertion / Add-on | **IMPLEMENTED** | L1/L2/L3 | Proposal `PENDING`, accept/reject/expire/supersede, `baseManifestVersion`, transaction/version increment, unique pending offer, `ARRIVED` pinned, race tests. Runtime current HEAD chưa chạy. |
| ETA | **IMPLEMENTED** | L1/L2/L3 | Current GPS, internal OSRM duration, Haversine fallback, cache theo manifest version + stop fingerprint, `actualArrivalAt`, viewer filtering BUSINESS/Dispatcher/Admin. |
| Server-side ARRIVED geofence | **IMPLEMENTED** | L1/L2/L3 | Pickup 150m; delivery/return 100m; GPS max age mặc định 60s; missing/stale/outside/location failure fail-closed; ownership trước geofence; CAS/idempotency. Các số lấy trực tiếp từ source/env fallback hiện tại. |
| Accident recovery | **PARTIAL** | L1/L2/L3 | Driver self-report hoặc silence confirmation -> `ABORTED_INCIDENT`; unpicked redispatch; picked/RETURN cần GPS handoff, thiếu GPS chuyển manual attention; driver `INCIDENT`, vehicle `BROKEN`, resolve đưa driver `OFFLINE`. **Không có endpoint Admin riêng để confirm accident**; Admin chỉ cập nhật processing/resolved. |
| Cancellation / Return | **IMPLEMENTED** | L1/L2/L3 | Before pickup -> `CANCELED`; after pickup -> `RETURNING` + RETURN stop; delivered giữ terminal; prepaid refund chỉ khi huỷ toàn bộ trước pickup; late/terminal guards có source/test. |
| Single session | **IMPLEMENTED** | L1/L2/L3 | JWT `sid`, Redis `revoked:sid:*`, Gateway REST reject, Dispatch/Location WS subscribe và disconnect, refresh-session revoke. Gateway vẫn **fail-open khi Redis unavailable**. |
| COD cash / QR / Sepay | **IMPLEMENTED** | L1-L5 | Lock/dedup/escrow và PostgreSQL concurrency pass; `NEEDS_REVIEW` có API/UI list/dismiss audit-safe. Provider thật chưa verify. |
| POD + Order History | **IMPLEMENTED** | L1-L5 | Stable operation ID, outbox/dedup/history, private signed URL và Order-backed ownership authorization. |
| Offline First / Outbox | **PARTIAL** | L1-L5 | TypeScript, outbox unit và PostgreSQL/RabbitMQ integration pass; còn thiếu Android device/emulator acceptance. |

Thuật ngữ chính xác của đường status event là **at-least-once delivery + idempotent processing +
transactional outbox**. Không gọi hệ thống là exactly-once hoặc zero-data-loss.

### UI status

**Business (`/dashboard`)**

| Capability | Status | Evidence |
| :--- | :--- | :--- |
| Login, Create Order, Pricing, Tracking, History, Wallet, Cancellation, POD Viewer, ETA | **IMPLEMENTED** | Route/component/API integration có trong source; Admin Web production build pass. |
| Browser runtime với backend current HEAD | **VERIFIED** | Gateway core flow và Admin/Business surface redirect đã chạy. |

**Dispatcher/Admin (`/admin`)**

| Capability | Status | Evidence |
| :--- | :--- | :--- |
| Dispatch Board, Map, Auto Dispatch, Manual Assign, Add-on, Unassigned Orders, Capacity, ETA | **IMPLEMENTED** | `/admin/dispatch`, DnD order/unit -> vehicle/manifest, capacity preview, ETA timeline. |
| Incidents/Accident Recovery operations | **PARTIAL** | List/detail/process/resolve có; không có Admin-confirm-accident contract riêng. |
| Finance/withdrawals | **IMPLEMENTED** | Wallet/ledger/advance/withdrawal UI + APIs. |
| Payment review (`NEEDS_REVIEW`) | **IMPLEMENTED** | List/dismiss API + Admin UI; dismiss lưu reviewer/reason và không credit wallet. |

**Driver App**

| Capability | Status | Evidence |
| :--- | :--- | :--- |
| Login, manifest offer, route, stop detail, ARRIVED, pickup/POD/delivery/RETURN, add-on, incident, COD cash/QR, offline sync | **IMPLEMENTED** | Screen/API/store/outbox source + 9 outbox tests. |
| Device acceptance | **NOT VERIFIED** | TypeScript/outbox pass nhưng host không có Android SDK/ADB/emulator. |

### Security, reliability và distributed-system risks

| Severity | Risk | Architectural impact / defense rationale |
| :--- | :--- | :--- |
| **HIGH** | Các endpoint Fleet/Storage ngoài phạm vi incident/evidence vẫn có thể nhận resource ID từ client | Incident và evidence/document path đã khóa; cần audit có hệ thống các endpoint còn lại bằng subject-to-resource policy. |
| **MEDIUM** | Chưa có Android device acceptance | Compile/unit không chứng minh đầy đủ airplane mode, local POD, reconnect/restart và account switching trên runtime native. |
| **MEDIUM** | Admin/Business split ở mức deployment, vẫn chung source/route tree | Phải giữ origin riêng ở production; cấu hình deploy sai về cùng origin sẽ tái tạo session collision. |
| **MEDIUM** | Gateway single-session fail-open khi Redis lỗi | Giữ availability nhưng token đã revoke có thể tiếp tục dùng tới expiry; cần quyết định SLA/risk và cân nhắc local deny cache/fail-closed cho route nhạy cảm. |
| **MEDIUM** | Sepay/VietQR, S3 và eSMS thật/sandbox chưa verify | Fixture local không chứng minh callback signature, timeout/retry, provider compatibility hay SLA. |
| **MEDIUM** | `NEEDS_REVIEW` mới có safe-dismiss | Cần business matrix cho refund/reassignment/escalation và SLA; không được tự động credit tiền chưa đối soát. |
| **LOW** | Fleet full context test thiếu `app.jwt.secret` | Source/package và runtime path pass nhưng test harness chưa cho regression signal đầy đủ. |
| **LOW** | Seed helper hard-code mật khẩu demo `VectorDemo123!` và Node publisher có RabbitMQ fallback credential | Chỉ phù hợp local/dev; nếu account/default lọt vào shared environment sẽ mở rộng blast radius. Dùng env-only và vô hiệu hóa demo account ngoài dev. |
| **LOW** | Jest Dispatcher/Gateway/Location phải `--forceExit` | Timer/socket handle chưa đóng sạch có thể che leak và làm CI không ổn định, nhưng assertion hiện pass. |

### WHAT CHANGED AFTER LATEST PULL

Mốc so sánh chính là snapshot 20/09 trong tài liệu (`0cca761` / `a2179f3` / `da0d318`) và
phần offline-outbox ngày 23/09.

| Classification | Feature | Old state | Current state/evidence |
| :--- | :--- | :--- | :--- |
| **NEW/FIXED** | Offline status/POD outbox | In progress, integration/device chưa verify | Dispatcher transaction/outbox/publisher, Order dedup và Driver queue đã qua unit cùng PostgreSQL/RabbitMQ integration; còn device acceptance. |
| **FIXED** | POD viewer private bucket | S3 URL có thể 403/public-read ambiguity | Storage cấp signed read URL sau khi Order xác nhận role/ownership của evidence. |
| **FIXED** | Order IDOR | Chưa có defense đầy đủ ở tài liệu cũ | `OrderController` scope list/detail/history/cancel theo JWT owner/driver và privileged roles; access tests pass. |
| **NEW** | Membership tier + driver rating + business report | Chưa có | Order entities/services/controllers/tests; Admin/Driver cards, rating, report routes. |
| **NEW** | Phone OTP/eSMS | Chưa có | IAM registration/current-phone verification + Admin/Driver UI. External eSMS chưa verify. |
| **NEW** | Demand heatmap | Chưa có | Dispatcher grid endpoint/cache + Driver Demand screen; current unit tests pass. |
| **NEW** | Chat đa tài xế / business-order chat | Chưa có hoặc single-driver assumption | Chat participant resolution được mở rộng; Admin/Driver widgets/screens có. Runtime current chưa verify. |
| **CHANGED** | Add-on delay | Mặc định cũ 2 phút trong snapshot 20/09 | Env/source hiện đặt `ADDON_MAX_DELAY_MINUTES=3`. |
| **CHANGED** | Manifest stop display | Chưa có package names | Dispatcher snapshot/subscriber và Web/Driver UI hiển thị tên kiện. |
| **FIXED** | Current runtime evidence | 14/14 healthy ở historical snapshot | Docker đã khôi phục; 14/14 healthy, migrations và seeded Gateway core flow đã reverify. |
| **FIXED** | Driver compile | Snapshot cũ ghi 5 lỗi | `tsc --noEmit`, Expo web export và outbox 9/9 đều pass; còn Android acceptance. |
| **CHANGED** | Frontend split | Admin/Business chung app và origin | Vẫn chung source package nhưng có build/runtime surface, output và origin riêng. |
| **UNCHANGED** | Redis revoke policy | REST fail-open | Source current vẫn fail-open khi Redis lỗi. |

### Demo readiness tại thời điểm audit

Runtime current đã chạy lại. `YES` chỉ áp dụng cho đường đã có runtime evidence; các capability
không được scenario hiện tại chạm tới vẫn giữ `NO/PARTIAL` và không được suy diễn từ build xanh.

| Scenario | Backend | Web UI | Driver UI | Runtime current | Demo Ready |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Create Order | Implemented | Implemented | N/A | Seed/Gateway verified | **YES** |
| Auto Dispatch | Implemented | Implemented | Offer UI | Manifest/core flow verified | **YES** |
| 3D Packing | Implemented | Capacity feedback | N/A | Not verified | **NO** |
| Driver Offer | Implemented | Dispatch visibility | Implemented | Not verified | **NO** |
| Pickup | Implemented | Tracking | Implemented | Nine pickups verified | **YES** |
| Geofence | Implemented | Indirect | Implemented | Not verified | **NO** |
| ETA | Implemented | Implemented | Route UI, no equivalent stop ETA contract | Not verified | **NO** |
| POD | Implemented | Implemented | Implemented | Not verified | **NO** |
| Delivery | Implemented | Implemented | Implemented | Representative delivery reached `DELIVERED` | **YES** |
| Add-on | Implemented | Implemented | Implemented | Not verified | **NO** |
| Cancellation | Implemented | Implemented | Return route | Not verified | **NO** |
| Return | Implemented | Tracking | Implemented | Not verified | **NO** |
| Accident | Partial | Incident operations | Implemented | Not verified | **NO** |
| Single Session | Implemented | Uses shared session | Uses session | Not verified | **NO** |
| COD Cash | Implemented | Finance visibility | Implemented | COD concurrency verified; external cash handling not observed | **PARTIAL** |
| COD QR | Implemented | Finance visibility | Implemented | External blocked | **NO** |
| Offline First | Partial | N/A | Implemented | Device not verified | **NO** |

### Core business closure và ưu tiên tiếp theo

- Seeded `Business Create Order -> Dispatch -> Driver -> Pickup -> Delivery -> Delivered` đã chạy qua
  Gateway tại current changes. POD upload/provider thật vẫn cần device/S3 acceptance riêng.
- Exception flow Add-on/Cancellation/Return/COD: implemented; Accident và Offline còn partial.
- Mobile acceptance: **chưa hoàn thành** vì chưa device/emulator test; TypeScript và outbox unit đã pass.
- Không được mô tả dự án là “100% hoàn thành”.

Top 5 task theo thứ tự:

1. Cài Android SDK/ADB và nghiệm thu Offline First trên emulator/device: offer, geofence, POD local,
   airplane mode, reconnect/restart và account switching.
2. Viết regression test tập trung cho Fleet Incident, Order evidence và Storage signed URL; mở rộng
   authorization audit sang mọi endpoint còn nhận resource ID từ client.
3. Nghiệm thu Sepay/VietQR, S3 và eSMS trong sandbox có kiểm callback/signature, timeout, retry và
   reconciliation.
4. Chốt business matrix/SLA cho `NEEDS_REVIEW`: dismiss, refund, reassignment, escalation và immutable audit.
5. Hardening production: giữ origin Admin/Business riêng, quyết định Redis revoke failure policy, sửa
   Fleet test profile và đóng sạch Node/Jest open handles.

## Bổ sung — xác nhận đến điểm dừng bằng server-side geofence (13/09/2026)

- Nguồn quyết định vận hành là `ManifestStop` của Dispatcher. Driver App chỉ gọi `PATCH /api/v1/manifests/stops/{stopId}/status` với trạng thái và metadata; không gửi tọa độ hay khoảng cách để quyết định `ARRIVED`.
- `DriverAuthGuard` xác minh JWT và ánh xạ `sub` sang Fleet driver; `assertStopOwner` chạy trước lời gọi Location. Dispatcher chỉ kiểm tra geofence khi trạng thái đích là `ARRIVED`.
- Dispatcher gọi `GET /api/v1/locations/internal/drivers/{driverId}` trong mạng nội bộ với `X-Internal-Api-Key`. Endpoint Location tự kiểm tra key; Gateway xóa key giả do client gửi. GPS thiếu, sai driver, sai tọa độ, lỗi/timeout Location hoặc cũ quá `ARRIVAL_GPS_MAX_AGE_SECONDS` đều fail-closed.
- Khoảng cách Haversine được tính server-side theo mét và chỉ chấp nhận `distanceMeters <= allowedRadiusMeters`. Mặc định: pickup 150m; delivery/return 100m; cấu hình bằng `ARRIVAL_GEOFENCE_*`, `ARRIVAL_GPS_MAX_AGE_SECONDS`, `ARRIVAL_LOCATION_TIMEOUT_MS` trong `.env` gốc/Compose.
- Ghi `ARRIVED` dùng conditional update theo `stopId + previousStatus`; request trùng thấy stop đã ARRIVED là idempotent, không phát event/history trùng. `task.status.changed` hiện có được phát sau DB update thành công; không có event, migration, hay Gateway route mới.
- ETA không đổi thuật toán: `ManifestStop.updatedAt` vẫn nằm trong cache fingerprint nên trạng thái ARRIVED tự làm cache countdown cũ mất hiệu lực và `actualArrivalAt` hiển thị đúng timestamp arrival.
- Endpoint Fleet task legacy bị từ chối nếu yêu cầu `ARRIVED`, để không bypass luồng ManifestStop đã xác minh geofence. Đây không phải admin override; admin override vẫn là backlog riêng có audit contract.

### Nghiệm thu runtime (13/09/2026)

- `docker compose up -d --build` chạy đủ **14/14** container `healthy` (Redis, RabbitMQ, 11 service và OSRM); smoke đi qua `api-gateway:8080` với dữ liệu demo thật.
- GPS ở điểm dừng cho `ARRIVED` thành công (`200`); GPS ngoài bán kính trả `409 OUTSIDE_ARRIVAL_GEOFENCE`; bản ghi Redis GEO có `last_seen` hơn 60 giây trả `409 DRIVER_LOCATION_STALE`; xóa GEO/heartbeat trả `409 DRIVER_LOCATION_UNAVAILABLE` (fail-closed).
- JWT của tài xế khác trả `403 This manifest belongs to another driver` trước khi có log `arrival_geofence_decision`; Location internal endpoint trả `401` cho cả thiếu key và key sai. Không ghi nhận đường client nào có thể đưa `X-Internal-Api-Key` qua Gateway.
- Hai `ARRIVED` đồng thời cùng nhận `200` theo idempotency, nhưng log Dispatcher chỉ có **một** `task.status.changed` với `Status: ARRIVED` cho order smoke. Wallet không token qua Gateway trả `401`.
- Tạo một Fleet task legacy thật rồi gọi `PATCH /api/v1/tasks/{id}/status` với `ARRIVED`: trả `409`, thông báo bắt buộc dùng manifest-stop endpoint; task vẫn `ASSIGNED`.
- Chưa có Android SDK/ADB hoặc emulator trên máy nghiệm thu, nên chưa thể xác nhận trực quan thông báo Driver App trên thiết bị. Code path hiện chỉ cập nhật UI sau `await updateStopStatus` thành công; cần chạy lại phần này trên thiết bị/emulator trước demo.

### Nghiệm thu runtime: Offline Outbox, PostgreSQL Transaction, RabbitMQ Publisher & Gateway E2E (23/09/2026)

- **Runtime Stack**: Khôi phục Docker daemon trên Windows; toàn bộ 14/14 container (API Gateway, Dispatcher, Order, Storage, IAM, Fleet, Payment, Location, Notification, Chat, AI Routing, OSRM, Redis, RabbitMQ) đều đạt trạng thái `healthy`.
- **PostgreSQL Transaction & Outbox (`stop_status_event_outbox`)**:
  - Migration TypeORM `1760000000000-StopStatusEventOutbox` tạo bảng `stop_status_event_outbox` kèm chỉ mục partial index trên `(next_attempt_at, created_at) WHERE status <> 'PUBLISHED'`.
  - Atomic commit: Stop status và outbox record nằm trong cùng transaction. Khi lỗi xảy ra, transaction rollback sạch, không stop update nửa vời, không outbox event.
  - Idempotency: Gửi cùng `Idempotency-Key` + cùng payload trả 200 idempotent (1 business transition, 1 logical event). Cùng key nhưng khác payload trả `409 Conflict`.
- **RabbitMQ Transactional Outbox Publisher**:
  - Normal flow: Outbox row `PENDING` -> publisher claim -> broker confirm -> mark `PUBLISHED`.
  - Broker outage: RabbitMQ không khả dụng -> DB transaction vẫn commit, event lưu bền vững `RETRY_WAIT` với exponential backoff. Khi RabbitMQ online trở lại, publisher tự động drain và mark `PUBLISHED`.
  - Concurrent workers: Xác minh cơ chế `FOR UPDATE SKIP LOCKED` và `lease_token` (lease 30s) ngăn chặn đa luồng tranh chấp cùng record. Khi lease hết hạn, record được nhả cho worker tiếp theo.
- **Order Consumer Dedup (`processed_task_status_events`)**:
  - Flyway migration `V1__processed_task_status_events.sql` tạo bảng `processed_task_status_events` với khóa chính `event_id`.
  - Duplicate delivery / crash window: Gửi lặp cùng `eventId` nhiều lần -> `ON CONFLICT DO NOTHING` kích hoạt dedup, `OrderHistory` và trạng thái `ShipmentUnit` chỉ được ghi đúng 1 lần duy nhất. Event legacy không có `eventId` vẫn vận hành qua lifecycle regression guard.
- **API Gateway E2E (`http://localhost:8080`)**:
  - Baseline: `GET /api/v1/wallets/user/test` không Bearer token trả `401 Unauthorized`.
  - Normal PATCH: Gửi `PATCH /api/v1/manifests/stops/{stopId}/status` với JWT hợp lệ và `Idempotency-Key` trả `200 OK`.
  - Replay request: Cùng request trả `200 OK` (idempotent).
  - Key conflict: Cùng key khác payload trả `409 Conflict`.
  - Wrong owner: Tài xế khác thao tác lên stop trả `403 Forbidden`.
  - Invalid transition: Trạng thái không hợp lệ trả `409 Conflict`.
  - ARRIVED geofence: `ARRIVED` không có GPS tươi trên server bị từ chối `409 Conflict` (bảo toàn server-side geofence, không thể bị bypass qua offline queue).
- **Swagger Runtime (`SWAGGER_ENABLED=true`)**:
  - `http://localhost:8080/swagger` -> 200 OK (Swagger UI hoạt động).
  - `http://localhost:8080/swagger-json` -> 200 OK (OpenAPI spec đầy đủ `Idempotency-Key`, `StopStatusUpdateDto`, security bearer, các mã phản hồi 200, 400, 401, 403, 404, 409, 500).
  - `http://localhost:8080/dev/storage/v3/api-docs` -> 200 OK (Storage OpenAPI spec qua Gateway).
- **Driver App Outbox Unit Tests (`vector-driver-app`)**:
  - 9/9 unit tests đạt PASS (`tsx --test src/outbox/*.test.ts`): cô lập tài khoản IAM + Fleet driver, offline persistence, deduplication POD, retry policy, ARRIVED online-only.
  - UI `OutboxSyncLab` được bảo vệ bằng cờ `{__DEV__ && ...}` trong `ProfileScreen.tsx`, không bị lộ ở bản build release.
  - Device/Emulator: Không tìm thấy Android SDK/ADB trên máy host -> phân loại `NOT RUN`.

## 1. Đăng ký và KYC
### Tài xế (Drivers)
- **Tiến độ**: Đã triển khai.
- **Chi tiết**: `iam-service` đã có module xác minh danh tính (KYC) cho tài xế. Admin có API (`/v1/admin/kyc/drivers`) để xem và duyệt hồ sơ (`verifyDriver`). Bước đăng ký tài xế bao gồm việc nộp giấy phép, sau đó hệ thống sẽ chuyển sang trạng thái chờ duyệt (Pending KYC) để Admin xử lý.

### Doanh nghiệp (Enterprises)
- **Tiến độ**: Đã triển khai.
- **Chi tiết**: `iam-service` có API đăng ký tài khoản dành riêng cho doanh nghiệp (`/v1/auth/register-enterprise`), yêu cầu các thông tin pháp lý như `companyLegalName`. Tương tự tài xế, tài khoản doanh nghiệp cũng được đưa vào hệ thống duyệt KYC của Admin (`verifyEnterprise`) trước khi được cấp phép hoạt động.

## 2. Tiến trình Đặt xe của Doanh nghiệp
Luồng từ lúc khai báo đến khi giao hàng thành công đã được liên kết thông qua nhiều microservices:

1. **Khởi tạo và Báo giá**: 
   - `order-service` cung cấp API tạo đơn (`POST /api/v1/orders`) và lấy báo giá (`POST /api/v1/orders/quote`).
2. **Thanh toán**: 
   - Tích hợp `payment-service` với Ví (Wallet) và Webhook (Sepay).
3. **Tìm kiếm tài xế (Dispatching)**: 
    - Xử lý bởi `dispatcher-service`. Hệ thống gom các đơn `CREATED` theo cụm điểm lấy: mỗi cụm có bán kính mặc định 3 km (`DISPATCH_PICKUP_CLUSTER_RADIUS_KM`) và tâm quét là centroid của các điểm lấy trong cụm. Các cụm được lập kế hoạch tuần tự để xe/tài xế đã được giữ cho cụm trước không thể bị offer ở cụm sau. Đây là phân vùng động theo batch, chưa phải ô lưới H3/geohash cố định. Mỗi cụm chỉ lấy xe `ACTIVE` gắn đúng tài xế Fleet `AVAILABLE` hoặc tuyến `BUSY` hợp lệ cho add-on. Danh sách này được giao với Redis GEO từ `location-service`: GPS phải còn heartbeat dưới 60 giây và nằm trong bán kính đang quét; thiếu hoặc cũ GPS bị loại, không bao giờ được gán tọa độ điểm lấy mặc định. Sau đó Dispatcher gọi AI (`ai-routing-service` qua mô hình VRP) để tối ưu lộ trình thành các chuyến xe (`Manifests`).
   - Dispatcher publishes `driver.assigned` for the Order projection and `manifest.created` as the sole Fleet task-creation contract. Fleet creates the complete pickup/delivery task set idempotently from the manifest snapshot.
    - An initial manifest offer is durable: `offer_expires_at` is checked every 5 seconds. `OFFERED`, `ASSIGNED`, and `IN_PROGRESS` reserve one Fleet driver and vehicle exclusively, preventing a second initial offer. On acceptance Dispatcher synchronizes that driver to `BUSY`; after all stops finish it synchronizes back to `AVAILABLE`. Reject or timeout cancels only its pending stops and immediately re-runs routing while excluding the previous Fleet driver and vehicle. After three re-dispatch attempts (four offers in total), the chain is marked `RETRY_EXHAUSTED` and emitted as a manual-intervention alert rather than looping forever.
    - Fleet cargo dimensions are stored in centimetres and payload in kilograms. Dispatcher converts cm to metres/m³ at the AI Routing boundary, so capacity and 3D checks use the same `kg`/`m³` contract as order shipment units.
   - Add-on routing for an active freelancer manifest is stored as a durable proposal. The current route is kept unchanged until the driver accepts; reject/expiry releases only the newly proposed orders for re-dispatch.
4. **Tiến trình giao hàng**: 
   - Các trạng thái của đơn hàng được triển khai theo chuỗi: `CREATED` -> `ASSIGNED` -> `PICKING_UP` -> `PICKED_UP` -> `IN_TRANSIT` -> `DELIVERED`.
   - Khi tài xế chấp nhận manifest, dispatcher tự chuyển các điểm lấy của các đơn vừa nhận thành `IN_PROGRESS` và phát `task.status.changed`; order-service chuyển đơn thành `PICKING_UP`.
   - **Ánh xạ trạng thái task → đơn** (nguồn sự thật: `order-service/.../listener/FleetEventListener.mapTaskStatusToOrderStatus`, cập nhật 27/08/2026):

     | Trạng thái task | Điểm lấy (`PICKUP`) | Điểm giao (`DELIVERY`) | Điểm trả hàng (`RETURN`) |
     | :--- | :--- | :--- | :--- |
     | `EN_ROUTE`, `IN_PROGRESS` | `PICKING_UP` | `IN_TRANSIT` | `RETURNING` |
     | `ARRIVED` | `PICKING_UP` | `IN_TRANSIT` | `RETURNING` |
     | `SUCCESS`, `COMPLETED` | `PICKED_UP` | `DELIVERED` | `CANCELED` |
     | `FAILED` | `DELAYED` | `DELAYED` | `DELAYED` |
     | `CANCELLED` / `CANCELED` | `CANCELED` | `CANCELED` | `CANCELED` |

     Trước 27/08, `ARRIVED` tại điểm lấy đẩy đơn thẳng sang `PICKED_UP` và `SUCCESS` đẩy sang `IN_TRANSIT`. Cách hiện tại đúng hơn: đến nơi thì vẫn đang lấy hàng, giao xong hàng lấy mới là đã lấy, và `IN_TRANSIT` bắt đầu khi tài xế lên đường tới điểm giao.
   - Sau khi tải evidence, tài xế xác nhận bàn giao (`SUCCESS`). URL ảnh và ghi chú evidence được lưu ở `manifest_stops`, sau đó snapshot vào `order_histories` cùng event chuyển trạng thái; không chỉ nằm trong bộ nhớ mobile hoặc log.
   - **Huỷ đơn và trả hàng**: `POST /api/v1/orders/{id}/cancel` duyệt từng shipment unit — kiện chưa lấy thì `CANCELED`, kiện đã lên xe thì `RETURNING`, kiện đã giao thì giữ nguyên. Đơn phát `order.cancellation.requested`; dispatcher huỷ các điểm dừng tương ứng và chèn một điểm `RETURN` về đúng địa chỉ lấy hàng. Tiền giữ của đơn `PREPAID` chỉ được hoàn khi **cả đơn** bị huỷ trước lúc lấy hàng; đơn chuyển `RETURNING` thì phần tiền đó để đối soát tay vì chuyến đã phát sinh chi phí.

## 3. Theo dõi tiến trình (Processing)
- **Tiến độ**: Đã có hệ thống lưu vết lịch sử (Timeline).
- **Chi tiết**: API `GET /api/v1/orders/{id}/histories` trong `order-service` trả về lịch sử thay đổi trạng thái của đơn hàng (`OrderHistoryResponse`). Frontend có thể sử dụng API này để render thanh timeline một cách trực quan, giúp doanh nghiệp và người dùng theo dõi toàn bộ quá trình xử lý đơn.

## 4. Quỹ (Ví) Tài xế & Thanh toán
Hệ thống xử lý thanh toán qua `payment-service` kết hợp thực thể `Wallet` và `Transaction`.

### Luồng nghiệp vụ COD vs Banking
* **Thanh toán BANKING (Ví Hệ Thống)**:
  - Khi doanh nghiệp chọn `paymentMethod = "BANKING"` hoặc `"WALLET"`.
  - Cước phí vận chuyển bị trừ trực tiếp từ Ví của doanh nghiệp (`PaymentService.processOrderPayment`).
  - Nạp tiền tự động qua Sepay. Trừ tiền thành công, trạng thái thanh toán chuyển thành `PAID` và đơn bắt đầu được điều phối.

* **Thanh toán COD (Tiền mặt / Thu hộ)** — *đổi thiết kế 03/09/2026, commit `877182a`*:
  - Doanh nghiệp chọn `paymentMethod = "COD"`; **không còn khai `codAmount` riêng** — số tiền thu hộ chính là tổng `declaredValue` của các kiện hàng (hai khái niệm đã gộp làm một). Trạng thái thanh toán của đơn là `UNPAID`.
  - Tài xế thu tiền mặt từ người nhận cuối (cước phí + `declaredValue`).
  - **Ký quỹ tài xế**: khi tài xế nhận đơn COD, hệ thống giữ một khoản ký quỹ (`holdBalance`) đúng bằng `declaredValue` của phần kiện mình phụ trách (`WalletService.holdDriverEscrow`). Đơn nhiều tài xế được chia ký quỹ theo đúng phần `declaredValue` của từng người — trước đây cộng 100% cho một tài xế "chính", có thể sai người.
  - **Đối soát khi `DELIVERED`**: khoản ký quỹ `holdBalance` được **chuyển thẳng vào Ví doanh nghiệp** (bút toán `COD_REMITTANCE_TO_BUSINESS`), vì tài xế đã cầm tiền mặt của khách. Nguồn sự thật: `OrderDeliveredEventListener` → `WalletService.settleOrderDelivery` → `remitEscrowToBusiness`; an toàn khi gọi trùng (redeliver). Đơn không-COD (prepaid) thì escrow hoàn về ví tài xế (`refundDriverEscrow`).
  - **⚠️ Đã GỠ BỎ (03/09)**: toàn bộ hệ thống nợ COD của tài xế — các trường `codHoldingBalance`/`codLimit`/`isCodLocked` trên `Wallet`, luồng QR/webhook nộp COD, và cổng chặn điều phối theo COD. Tài xế **không còn** bị ghi công nợ âm hay phải tự chuyển khoản nộp lại tiền hàng.
  - **Bảo vệ chủ ví (05/09)**: khi tạo đơn, order-service gọi IAM với Bearer token gốc để xác minh `enterpriseId → userId` và chỉ lưu khi `customerId` đúng bằng IAM user ID chủ doanh nghiệp. Nhờ đó `OrderDeliveredEvent.businessUserId` cho COD không thể là null hoặc bị client thay bằng ID khác. Đơn lịch sử COD thiếu chủ ví không tự đoán lại; order-service không phát settlement event cho chúng và ghi lỗi để đối soát/chỉnh dữ liệu có kiểm toán rồi replay an toàn.

## 5. Xác thực và phân quyền
- **Tiến độ**: Đã triển khai (26/08/2026). Chi tiết đầy đủ ở `.agents/AGENT_HANDOVER.md`.
- **Mô hình**: `api-gateway` xác minh chữ ký JWT rồi truyền danh tính xuống qua `X-User-Id` / `X-Roles`; đồng thời `fleet-service`, `order-service`, `payment-service`, `storage-service` mỗi service có một `JwtAuthenticationFilter` riêng tự kiểm chữ ký. Gateway **xoá** `x-user-id`, `x-roles`, `x-internal-api-key` khỏi mọi request từ ngoài vào trước khi xử lý.
- **Lời gọi service-to-service**: dùng header `X-Internal-Api-Key` với giá trị `INTERNAL_API_KEY` dùng chung. Áp dụng cho dispatcher → fleet/order/location, location → fleet, order → payment, payment → fleet/dispatcher.
- **WebSocket**: `location-service` và `dispatcher-service` xác thực ngay ở bước bắt tay. Toạ độ tài xế phát theo phòng `driver:{id}` thay vì broadcast toàn hệ thống; tài xế chỉ ghi được toạ độ của chính mình.
- **Cổng nội bộ (28/08/2026)**: ánh xạ 8081–8089 trong `docker-compose.yml` đã đóng, chỉ còn `api-gateway` 8080 (cùng redis/rabbitmq hạ tầng). Cả ba client — driver app, admin-web, driver-simulator — đều đi qua gateway. Khối `ports` được comment lại kèm hướng dẫn, ai cần gọi thẳng service để debug thì mở trong bản local.
- **Đường public duy nhất ngoài `auth` và webhook Sepay**: `/v1/upload/registration/**` của storage-service, dành cho giấy phép kinh doanh nộp lúc đăng ký (chưa có tài khoản nên chưa thể có token). Thư mục cố định, không nhận `userId` từ client, chỉ nhận ảnh JPEG/PNG/WebP hoặc PDF. **Không mở rộng thành `/v1/upload/**`** — các nhánh còn lại nhận `driverId` từ client.
- **Gateway cắt tiền tố cho IAM**: `iamProxy` có `pathRewrite: { '^/api/v1': '/v1' }` vì IAM khai báo `/v1/auth` và `/v1/admin/kyc`. Thiếu bước này thì `/api/v1/admin/kyc/*` rơi vào 404.

## 6. Khoá ví thống nhất
- **Khoá chuẩn**: id người dùng **IAM** (chính là `sub` của JWT), cho cả tài xế lẫn doanh nghiệp.
- **Chuẩn hoá tại cửa ngõ**: `payment-service/service/WalletKeyResolver` đổi id hồ sơ Fleet sang id chủ sở hữu (hỏi fleet-service, có cache), các id khác giữ nguyên. Client cũ không phải sửa.
- **Đã loại bỏ**: `Math.abs(customerId.getMostSignificantBits())` trong `order-service` — hàm băm mất mát, một chiều, có thể đụng độ, khiến cổng doanh nghiệp không tra ra được ví của chính mình.
- **Lưu ý vận hành**: ví tạo trước thay đổi này bị mồ côi, phải `docker compose down -v` và seed lại.

## 7. Rút tiền và tài chính tài xế
- **Vòng đời lệnh rút**: tạo lệnh thì `balance` → `holdBalance` (tiền chưa rời ví); duyệt thì trừ `holdBalance`; từ chối thì trả lại `balance`.
- **Chặn**: tối thiểu 50.000 đ; phí 5.500 đ; mỗi lúc chỉ một lệnh chờ duyệt; khoá Redis chống bấm liên tục. *(Điều kiện "còn dư nợ COD thì không được rút" đã bỏ từ 03/09 cùng đợt gỡ hệ thống nợ COD — xem mục 4.)*
- **Vay ký quỹ**: điều kiện xét theo số liệu thật từ `GET /api/v1/drivers/:id/stats` của `dispatcher-service` (số manifest `COMPLETED` và số ngày kể từ chuyến đầu). Ngưỡng mặc định 30 ngày / 50 chuyến.
- **Điều phối (~~cod-locked~~ — GỠ BỎ 03/09)**: cổng `POST /api/v1/wallets/cod-locked` và bước loại tài xế bị khoá COD khỏi vòng chọn **đã bị gỡ** cùng đợt bỏ hệ thống nợ COD. Nay COD được chuyển thẳng về ví doanh nghiệp khi giao xong nên không còn khái niệm tài xế bị khoá vì ôm tiền hàng.
- **Bảng giá cước (28/08/2026)**: `ai-routing-service/app/config/pricing_config.py`. Cước mở cửa, đơn giá/km, hệ số EXPRESS, hệ số giờ cao điểm và các khung giờ cao điểm đều đọc từ biến `PRICING_*` (khai báo ở `.env` **gốc** của `vector-backend`, không phải `.env` của service — khối `environment` trong compose ghi đè `env_file`). Giá trị sai định dạng làm service không khởi động được, có chủ ý. Xem bảng đang áp dụng bằng `GET /api/v1/pricing/config`. Đây là cấu hình theo môi trường, chưa phải bảng giá sửa được từ giao diện admin.
- **~~Đối soát COD~~ (thêm 28/08, GỠ BỎ 03/09)**: endpoint `GET /api/v1/wallets/cod-outstanding` và trang `/admin/cod-outstanding` **đã bị gỡ** khi hệ thống nợ COD được thay bằng cơ chế chuyển thẳng escrow về ví doanh nghiệp (mục 4). Không còn "ví còn giữ tiền thu hộ" để đối soát vì tiền được quyết toán ngay lúc `DELIVERED`.

## 8. Tiến độ theo lộ trình 7 giai đoạn (đối chiếu code 09/09/2026)

Đối chiếu kế hoạch P0–P6 trong `Lộ Trình Hoàn Thiện Vector.html` (lập 26/08) với
mã nguồn thật trên nhánh `develop`: backend `2a7aa19`, admin-web `53fad11`, driver-app
`e92712f`. Đã fetch cả ba repo và xác nhận local `develop` khớp `origin/develop` ngày
09/09; không có PR mở. Kết quả kiểm thử mới và phạm vi còn thiếu được ghi ở mục 9.
Nhóm đã làm **P2 (bảo mật) và P4 (tài chính) sớm hơn
lịch** ngay từ 26/08, nên thứ tự thực tế lệch với kế hoạch.

| GĐ | Nội dung | Kế hoạch | Trạng thái | Ghi chú |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | Gỡ chặn & đồng bộ nền | 26–28/08 | ✅ **Theo nghiệm thu trước** | `paymentApi`/payment types đã có, driver-simulator dùng 9091. Đợt 09/09 chưa build lại cả ba repo; không coi rà source là nghiệm thu build. |
| **P1** | Đóng checklist mobile | 29/08–11/09 | 🔶 **Đang làm** | Xem chi tiết bên dưới. |
| **P2** | Bảo mật & phân quyền | 12–25/09 | 🔶 **Nền đã có, còn nợ** | Gateway JWT + 4 filter Spring + khoá nội bộ + phòng socket theo tài xế + **chat-service đã xác thực bắt tay**. Web hiện giới hạn cổng doanh nghiệp cho `BUSINESS`, cổng admin cho `SUPER_ADMIN`/`DISPATCHER`; ghi chú cũ về admin vào cổng doanh nghiệp đã lỗi thời. Còn cần rà quyền từng chức năng admin và xác thực HTTP tại location-service. |
| **P3** | Offline-first & thông báo | 26/09–09/10 | 🔶 **Một phần** | **Thông báo đã có code Expo Push** thay Firebase FCM: `DeviceToken`, `ExpoPushService`, consumer RabbitMQ. Mobile đã lưu **một GPS fix lỗi gần nhất/tài xế** bằng AsyncStorage để gửi lại; chưa có chuỗi GPS offline hoặc outbox bền vững cho trạng thái chuyến/POD. Chưa kiểm chứng push trên thiết bị trong đợt 09/09. |
| **P4** | Khép vòng tài chính | 10–23/10 | ✅ **Xong sớm** (26/08, "S4") **+ đổi thiết kế COD 03/09** | Rút tiền đầu-cuối (`WithdrawalController`), vay ký quỹ dùng số liệu thật, ví doanh nghiệp trên web, bảng giá cấu hình qua `PRICING_*`. ⚠️ **COD đã đổi mô hình** — xem mục 4: gộp `codAmount`→`declaredValue`, escrow chuyển thẳng về ví doanh nghiệp, **gỡ** nợ COD/cod-locked/cod-outstanding. |
| **P5** | Trải nghiệm B2B | 24/10–06/11 | ✅ **Hoàn thành** | **Sổ địa chỉ đã có**. Backend chat đã có API lịch sử `GET /api/v1/chat/orders/:orderId/messages` và đánh dấu đã đọc, có kiểm tra người tham gia. ETA từng điểm đã hoàn thành (route-durations internal, cache fingerprint, actualArrivalAt). UI chat web/mobile, đánh giá tài xế và nhập đơn Excel/CSV còn thiếu. |
| **P6** | Ổn định, đo lường & bảo vệ | 07–20/11 | 🔶 **Một phần** | **Chưa có CI** trong ba repo. Dispatcher có **19 test**; AI Routing có **20 test** screening/capacity/fallback và **6 test chạy OR-Tools thật** trong image Python 3.11 ngày 09/09 (mục 9). Order/payment đã có test, chưa chạy lại trong đợt này. Dashboard tài nguyên/incident đã có; chưa có bộ báo cáo doanh thu, đúng hạn, hiệu suất tài xế, benchmark VRP hoặc kịch bản demo một lệnh đã được kiểm chứng trọn vẹn. |

### Chi tiết P1 (đang làm)
- 🔶 Màn **"Nhận đơn"** cho tài xế: `AppNavigator.tsx` vẫn chỉ có tab Home/Wallet/History/Profile — icon `Discovery` có nhưng **không có `Tab.Screen`**. Backend **đã có** `GET /api/v1/manifests/open` (05/09 — trả các manifest `OFFERED` chưa hết hạn); còn thiếu tab + màn mobile để tài xế chủ động nhận. **Người dùng đã yêu cầu TẠM BỎ QUA hạng mục này (05/09).**
- ❌ **Xác nhận đến nơi phía server**: chưa thấy `updateStopStatus` đối chiếu toạ độ Redis GEO với điểm dừng — vẫn tin khoảng cách app tự tính.
- 🔶 **Test luồng từ chối**: dispatcher đã có `dispatch.service.spec.ts` (19 test), gồm nhánh hết retry và đối soát Fleet. Còn thiếu chuỗi reject/expire/redispatch đầy đủ, xử lý cạnh tranh và event trùng; chưa hoàn thành E2E.
- 🔶 **Test capacity/VRP**: `test_capacity_constraints.py` có 20 test cho screening kích thước/thể tích, fallback kg/m³ và validation; `test_ortools_routing.py` có 6 test chạy solver OR-Tools thật, khóa fallback và kiểm tra pairing, precedence, tải trọng/thể tích tại từng stop, unassigned và không gán trùng. `dispatcher-service` vẫn thiếu test `splitLargeOrder`; chưa chứng minh xếp hàng hình học 3D không chồng lấn.
- ✅ **Hiển thị evidence POD trên Admin Web (09/09)**: backend lưu và trả một URL ảnh qua `OrderHistoryResponse.evidenceImageUrl`; ghi chú POD nằm trong `description`. `OrderProgressDetails.tsx` nay hiển thị thumbnail, trạng thái tải/lỗi và dialog xem ảnh lớn, đồng thời giữ nguyên timeline khi history không có evidence. Đã type-check, build, kiểm tra component bằng fixture local và kiểm tra runtime qua Gateway với dữ liệu thật. Ảnh delivery mẫu tải/mở được; object S3 pickup lưu bằng URL không ký hiện trả **403**, UI cô lập lỗi đúng một thumbnail. Chưa chạy lại trọn chuỗi upload→RabbitMQ→timeline trong đợt này.

### Việc đã làm NGOÀI kế hoạch (02/09–05/09)
Những mục này không có trong lộ trình gốc nhưng đã vào code:
- **Điều phối thủ công**: kéo-thả gán tài xế trên dispatch board, panel re-dispatch, live fleet map, batch driver-location lookup (`f4707c4`, admin `e6fa9d5`).
- **Điều phối linh hoạt hơn (05/09)** — xem `DESIGN_DISPATCH_FLEXIBLE_2026-09-05.md`. `POST /api/v1/dispatch/manual-assign` mở rộng: (a) nhận `shipmentUnitIds[]` để gán **từng kiện** thay vì cả đơn (stop mang đúng id kiện, chặn cứng quá tải/khổ); (b) nhận `targetManifestId` để **thả vào chuyến đang chạy** — tạo add-on offer thủ công tính lại tuyến qua VRP rồi dùng lại nguyên luồng `ManifestAddonOffer` (accept/reject/expire/redispatch); (c) chỉ `DISPATCHER`/`SUPER_ADMIN` gọi được (`DispatcherAuthGuard` — trước đó không kiểm vai trò). **Không thêm** RabbitMQ event mới, **không** đổi gateway (đã route sẵn). Merchant projection nay **idempotent** (upsert / `ON CONFLICT DO NOTHING`) — hết log "duplicate key" khi nhận trùng verification event. Dispatcher có **spec đầu tiên** (`dispatch.service.spec.ts`, 15 test).
- **Khả năng phục hồi vận hành (05/09)**: dispatcher giới hạn timeout gọi Fleet, đối soát mỗi 5 phút các manifest terminal để trả `AVAILABLE` chỉ khi không có manifest active và Fleet vẫn `BUSY` trên đúng xe cũ. TypeORM/pg pool cho Neon có timeout, keepalive, xoay connection và retry khởi động giới hạn; Docker dành 120 giây cho dispatcher phục hồi DNS/TLS tạm thời trước khi đánh dấu healthcheck fail. Không retry thao tác ghi nghiệp vụ ở application layer.
- **Siết đăng ký tài xế**: check trùng SĐT/CCCD, quét/chọn ảnh giấy tờ từ thư viện, tự chữa `vehicle` sau đăng ký (`2e03d36`, `b135f25`).
- **Hạ tầng**: gộp toàn bộ env vào `.env` gốc cho docker compose (`1752ff6`); driver-app nâng **Expo SDK 54 → 57**; gộp waterfall thành 1 bút toán payout/chuyến (`53f9e00`); nâng đơn giá 2.000→5.000đ/km (`f178d14`).

### Smoke-test runtime (05/09 — một phần)
Đã dựng lại toàn hệ thống bằng `docker compose up`: **14/14 container healthy**; cổng nghiệm thu
`curl -i localhost:8080/api/v1/wallets/user/1` = **401** (auth còn nguyên). Xác minh feature điều
phối linh hoạt ở mức API: `GET /api/v1/manifests/open` → **200** `{success,count,data}`;
`POST /api/v1/dispatch/manual-assign` không token → **401**, vai trò BUSINESS → **403**
(`DispatcherAuthGuard`), admin thiếu đích → **400** (đúng thông điệp 1-đích). **CHƯA** chạy
happy-path Path A/B đầy đủ (cần seed order+vehicle qua `scripts/seed-test-scenarios.js` +
`driver-simulator` cổng 9091). ⚠️ Đăng nhập dùng field **`username`** (không phải `email`);
tài khoản admin `admin@vector.com` / `admin` (role `SUPER_ADMIN`).

> **Lưu ý cập nhật tài liệu**: mục "3 file `.env` local phải kiểm" trong `DEMO_RUNBOOK.md`
> đã lỗi thời sau khi env được gộp về `.env` gốc (03/09). Xem ghi chú bổ sung ở cuối
> `DEMO_RUNBOOK.md`.

## 9. Rà soát ba repo và đợt kiểm thử AI Routing — 09/09/2026

### Nguồn kiểm tra và tránh trùng công việc

- Đã đọc các `AGENTS.md`, tài liệu tiến độ/bàn giao/thiết kế điều phối và Git Workflow.
  Không có skill riêng cho `ai-routing-service` trong `.agents/skills/` ở snapshot này.
- Đã `git fetch origin` thành công ở **cả ba repo độc lập**. `develop` bằng
  `origin/develop`: backend `2a7aa19`, admin-web `53fad11`, driver-app `e92712f`.
  Working tree cả ba sạch trước khi bắt đầu. GitHub không có PR mở; không thấy commit
  từ 01/09 trên các nhánh remote nằm ngoài `origin/develop` tại thời điểm kiểm tra.
- Dựa trên tác giả `nhnn3106` và các commit 05–08/09, tạm tránh các phần Nhân vừa sửa:
  giấy phép PDF/KYC (`888c6c6`, `b3678b6`, `6c88d1c`), tai nạn/INCIDENT
  (`e2b4977`, `e28e3f5`, `d542158`, `8333836`), dispatch recovery/vị trí
  (`298fff3`, `380fec8`, `938cd35`) và thông báo mobile (`19fb309`).
  Lịch sử push không chứng minh được công việc chưa push trên máy Nhân.
- Chọn test AI Routing vì chưa có regression suite cho bin-packing và ít trùng các
  vùng sửa gần đây: `bin_packing_service.py` đổi lần cuối ở `fc81c63` (22/08,
  DarkThinh); `vrp_service.py` ở `7a2ec6e` (28/08, nhnn3106).

### Hiện trạng đã đối chiếu với source

| Phần việc | Kết luận và source tham chiếu |
| :--- | :--- |
| Dispatcher | Đã có 19 test tại `dispatcher-service/src/dispatch/dispatch.service.spec.ts`. Còn thiếu test trực tiếp cho `splitLargeOrder`, reject/expire/add-on, cạnh tranh và retry/duplicate resolution; `updateStopStatus` chưa kiểm tra khoảng cách/GPS freshness phía server. |
| Mobile offline | `vector-driver-app/src/services/locationService.ts` lưu một GPS fix lỗi gần nhất để gửi lại. `src/store/useTaskStore.ts` và `src/screens/manifest/ProofOfDeliveryScreen.tsx` chưa có outbox bền vững cho trạng thái/POD. |
| Mobile nhận đơn | `src/navigation/AppNavigator.tsx` chưa có `Tab.Screen` Discovery. Giữ quyết định tạm bỏ qua từ bàn giao 05/09. |
| Chat | `chat-service/src/chat/chat.controller.ts` đã có API lịch sử và đánh dấu đã đọc, kiểm tra người tham gia. Chưa có UI chat tương ứng trong web/mobile; không tạo lại endpoint đã có. |
| Web phân quyền | `vector-admin-web/src/app/dashboard/layout.tsx` chỉ nhận `BUSINESS`; admin layout nhận `SUPER_ADMIN`/`DISPATCHER`. Chưa coi gate trang là bằng chứng quyền mọi hành động backend. |
| Evidence POD | `order-service` đã lưu/trả `evidenceImageUrl`. `vector-admin-web/src/components/ui/OrderProgressDetails.tsx` chưa render ảnh evidence. |
| B2B và vận hành | Sổ địa chỉ, ví và dashboard tài nguyên/incident đã có. ETA từng stop đã hoàn thành và nghiệm thu code/test; còn thiếu rating, nhập CSV/Excel, báo cáo doanh thu/đúng hạn/hiệu suất, CI và benchmark VRP. |
| Casing mobile | Git theo dõi cả `src/services/LocationService.ts` và `src/services/locationService.ts`, cùng blob tại snapshot này. Đây là nợ tính di động Windows/Linux cần xử lý phối hợp với Nhân; chưa sửa hoặc chạy type-check mobile để kết luận lỗi build. |

### Thay đổi đã thực hiện trong đợt này

- Nhánh backend: `chore/ai-routing-service/bin-packing-regression-tests`, từ
  `develop` `2a7aa19`. Thay đổi đang ở working tree, **chưa commit/push/merge**.
- Đổi tên suite cũ thành `ai-routing-service/test_capacity_constraints.py`: **20 test methods**
  dùng stdlib `unittest` và model/service thật; một số method có nhiều ca qua `subTest`.
  Bao phủ cm→m, xoay kiện, biên vừa khít, quá khổ dù thể tích nhỏ, tổng thể tích vượt
  thùng, tải rỗng, kg/m³ còn lại khi xe đã có hàng, hàng nhẹ cồng kềnh/nặng gọn,
  không xe phù hợp, không mất/gán trùng đơn giữa nhiều xe, pickup trước delivery và
  validation âm/zero theo schema hiện hành. Tên file không còn ngụ ý đây là solver xếp 3D.
- Thêm `ai-routing-service/test_ortools_routing.py`: **6 test** chạy OR-Tools thật trong
  image Python 3.11; chỉ mock OSRM matrix để kết quả ổn định, không mock `pywrapcp`,
  `RoutingModel` hoặc `_solve_with_ortools`, đồng thời khóa fallback để suite không thể pass
  nhờ heuristic.
- Sửa `VrpService`: bỏ sàn capacity 100 kg/100 L, làm tròn demand lên và capacity xuống;
  buộc pickup/delivery cùng xe và cùng active state; loại xe không vừa kích thước của kiện;
  giữ kết quả OR-Tools khi toàn bộ đơn hợp lệ nằm trong `unassignedOrders` thay vì chạy fallback
  rồi gán lại sai. Không đổi DTO, trạng thái nghiệp vụ hoặc cơ chế tài chính.
- **Migration/DTO/API: no-op. API Gateway: no-op. RabbitMQ/Event Registry: no-op.**
  Không có thay đổi publisher/consumer hay service runtime nào. Tài liệu service
  trong các SKILL khác không cần sửa vì không đổi entity/API/luồng nghiệp vụ.

### Kiểm thử thực tế và giới hạn

| Lệnh / phạm vi | Kết quả ngày 09/09 |
| :--- | :--- |
| `docker compose run --rm --no-deps ai-routing-service python -m unittest test_capacity_constraints test_ortools_routing -v` | **26/26 pass**, Python 3.11, OR-Tools 9.15.6755, exit 0; 20 test capacity/fallback và 6 test OR-Tools thật. |
| `npx --no-install tsc --noEmit` tại `dispatcher-service` | **Pass**, exit 0; kiểm tra nền trước thay đổi. |
| `npx --no-install jest dispatch.service.spec --runInBand --forceExit` tại `dispatcher-service` | **19/19 pass**, exit 0; repo/external collaborators được mock trong suite có sẵn. |

- Chỉ `FallbackRoutingCapacityTests` ép `ORTOOLS_AVAILABLE=False`. Suite OR-Tools xác nhận
  import `ortools.constraint_solver.pywrapcp`, theo dõi `_solve_with_ortools` được await và
  làm test fail ngay nếu `_solve_with_heuristic` chạy. OSRM được thay bằng matrix xác định;
  chưa benchmark solver hoặc kiểm tra chất lượng tuyến với OSRM thật.
- `BinPackingService` chỉ screening kích thước từng kiện và tổng thể tích, **không
  chứng minh bố trí 3D không chồng lấn**. OR-Tools nay không gán một kiện có kích thước
  không vừa thùng, và vẫn chặn tổng thể tích tại từng điểm, nhưng đây chưa phải bài toán
  geometric bin-packing chính xác cho nhiều khối.
- Không có event hoặc dữ liệu lưu trữ mới nên không có bài toán duplicate event,
  transaction/concurrency mới trong đợt test này. Kiểm tra không gán trùng đơn ở
  fallback không thay thế test redelivery RabbitMQ hoặc tranh chấp DB.
- Không sửa Spring Boot/web/mobile nên không chạy lại build/test các phần đó trong đợt
  OR-Tools. Đã build lại image và recreate riêng `vector_ai_routing_service`; container healthy,
  import OR-Tools 9.15.6755. Smoke API thật qua Gateway trả **200**: hai kiện 60 kg được một xe
  100 kg phục vụ tuần tự `pickup→delivery→pickup→delivery` mà không vượt tải; ca 101 kg và kiện
  dài 2,5 m với thùng dài 2 m trả `totalManifests=0` và cả hai ID trong `unassignedOrders`.

### Admin Web — evidence POD trên timeline

- Contract nguồn giữ nguyên: `GET /api/v1/orders/{id}/histories` trả
  `ApiResponse<List<OrderHistoryResponse>>`; mỗi history có tối đa một
  `evidenceImageUrl`, còn ghi chú evidence được map vào `description`. API chi tiết đơn
  cũng nhúng danh sách histories nên các màn hiện tại không cần gọi endpoint mới.
- `vector-admin-web/src/types/order.ts` đã đồng bộ các field history nullable theo DTO.
  `OrderProgressDetails.tsx` chỉ tạo vùng ảnh khi URL khác rỗng và dùng component mới
  `EvidenceImage.tsx`: thumbnail cố định tỉ lệ 4:3, skeleton, fallback cục bộ, alt text,
  dialog xem lớn, đóng bằng nút/backdrop/Escape và trả focus về đúng thumbnail.
- Ảnh được tải trực tiếp từ URL S3 trong history với `referrerPolicy="no-referrer"`;
  không dùng `authFetch`, không gửi Bearer của Vector sang S3 và không đổi public access.
  Repository tạo `fileUrl` không ký; bucket policy không nằm trong source nên quyền GET
  thực tế vẫn cần xác minh ở runtime.
- `npx --no-install tsc --noEmit --incremental false`: pass.
  `npm run build`: pass, Next.js 16.3.4 tạo 23 static routes. Targeted ESLint chưa chạy
  được vì cấu hình có sẵn không resolve được `eslint-config-next/core-web-vitals` dưới
  ESLint 10.10.0; không đổi dependency/config trong task POD.
- Fixture local dùng component production đã kiểm: history không evidence; một/hai ảnh;
  ghi chú; loading chậm; URL 404/không hợp lệ; mở đúng ảnh của từng history; đổi URL cùng
  history; refetch không nhân bản mốc; dialog bằng chuột/Escape và viewport 375 px.
  Đây là kiểm thử UI cô lập, không phải E2E backend hoặc S3 thật.
- Runtime 09/09: Docker **14/14 healthy**; wallet không token qua Gateway trả **401**.
  Đăng nhập BUSINESS trên Admin Web, mở đơn `ORD-22990-74ED` có 6 history và 2 evidence:
  ảnh delivery `placehold.co` tải đúng 640×480, mở dialog và trả focus sau Escape; ảnh pickup
  ở `vector-iam-bucket.s3.ap-southeast-2.amazonaws.com` trả **403** và hiển thị fallback cục bộ.
  Sau refetch 10 giây vẫn đúng 6 mốc/2 evidence; đơn `ORD-701980-FD4C` không evidence không
  tạo vùng ảnh. Bề mặt Browser plugin đã dùng để kiểm tra; provider Microsoft Edge không được
  cấp trong phiên Codex (`Browser is not available: edge`), vì vậy không tuyên bố đã chạy bằng Edge.
- **Migration: no-op. API: no-op. Gateway: no-op. RabbitMQ/Event Registry: no-op.**

### Benchmark VRP-PDP OR-Tools (09/09/2026)

- Bộ benchmark được phát triển trên nhánh `test/ai-routing-service/vrp-benchmark`,
  tách từ `develop` sạch `2e87d3f`. Chỉ **thêm** bộ benchmark, **không sửa** production.
- Bộ benchmark ở `ai-routing-service/benchmarks/vrp/` (dataset xác định theo seed
  `20260909`, matrix adapter tách thời gian, kiểm bất biến, xuất JSON+CSV). Gọi
  thẳng code production: OR-Tools qua `_solve_with_ortools` thật (có pass xác minh
  spy `optimize_routes` để chắc chắn không rơi fallback), fallback qua
  `_solve_with_heuristic` thật. Không gọi Mapbox.
- **Hai mode tách biệt.** `solver-only` dùng matrix haversine cục bộ xác định;
  `local-integration` dùng OSRM thật (`vector_osrm`). OSRM `max-table-size=100` nên
  chỉ kịch bản 10 đơn (26 node) chạy được integration; 50 đơn (120 node) và 100 đơn
  (240 node) bị đánh **SKIPPED** đúng lý do, không giả pass, không âm thầm rơi về
  haversine nội bộ.
- **Time limit OR-Tools giữ nguyên 3s** (`vrp_service.py`), không sửa để làm đẹp số.
  Hệ quả: thời gian solver bị chặn ~3s bất kể số đơn; điểm khác biệt theo quy mô là
  **chất lượng lời giải**, không phải thời gian.
- **Kết quả thật đã chạy** (Python 3.11.16, OR-Tools 9.15.6755, trong container
  `vector_ai_routing_service`, warmup 2 + 10 lượt đo, seed 20260909):

  | Đơn | Mode | Solver | solver p50 (ms) | matrix p50 (ms) | assigned | unassigned | manifests | tổng km | valid |
  | ---: | :-- | :-- | ---: | ---: | ---: | ---: | ---: | ---: | :-- |
  | 10 | solver-only | ortools | 3002 | 1.1 | 8 | 2 | 1 | 53.6 | yes |
  | 10 | solver-only | fallback | 0.29 | 0 | 9 | 1 | 2 | 103.4 | yes |
  | 10 | local-integration | ortools | 3002 | 48.0 | 8 | 2 | 1 | 85.7 | yes |
  | 50 | solver-only | ortools | 3017 | 23.1 | 42 | 8 | 5 | 163.7 | yes |
  | 50 | solver-only | fallback | 1.86 | 0 | 46 | 4 | 8 | 443.0 | yes |
  | 50 | local-integration | ortools | SKIPPED (OSRM 120>100) | | | | | | |
  | 100 | solver-only | ortools | 3064 | 92.4 | 85 | 15 | 10 | 363.9 | yes |
  | 100 | solver-only | fallback | 3.64 | 0 | 92 | 8 | 16 | 942.0 | yes |
  | 100 | local-integration | ortools | SKIPPED (OSRM 240>100) | | | | | | |

  Nhận xét: OR-Tools gán ít đơn hơn fallback nhưng tổng quãng đường ngắn hơn nhiều
  (100 đơn: 364 km / 10 xe so với 942 km / 16 xe) và dùng ít manifest hơn — đánh đổi
  tối ưu quãng đường lấy độ phủ. **Không** khẳng định solver nào tốt hơn từ một lần chạy.
  Mọi lượt đều qua kiểm bất biến (0 vi phạm capacity/precedence/trùng/tách cặp).
- Kết quả mẫu (đã lược timestamp/hostname) ở `benchmarks/vrp/sample_results/`; kết quả
  chạy sống ghi vào `benchmarks/vrp/output/` (đã gitignore). Đây là **sample**, chưa phải
  baseline chính thức; p50/p95 không phải SLA; một máy không đại diện production.
- Regression sau khi thêm benchmark: `python -m unittest test_capacity_constraints
  test_ortools_routing -v` trong container → **26/26 pass**, không đổi (không sửa production).
- **Đây là benchmark solver-only + local-integration (chỉ 10 đơn), CHƯA phải E2E qua
  Gateway/Dispatcher.** Migration/API/Gateway/RabbitMQ/Event Registry: **no-op**.

### ETA từng điểm dừng của manifest (10/09/2026)

- Nhánh backend `feature/dispatcher-service/stop-eta` từ `develop` `8812091`; nhánh
  Admin Web `feature/admin-web/stop-eta` từ `develop` `57c74f6`.
- **Mô hình:** Dispatcher tính ETA on-demand, cache 30 giây theo
  `manifestId:Manifest.version:fingerprint` (fingerprint = trạng thái + `updatedAt` của các stop) và gộp request đồng thời. Sau network call service đọc lại
  version; route đổi giữa lúc tính thì kết quả cũ bị bỏ và tính lại một lần, không thể ghi
  đè/cache dưới version mới. Không gọi OSRM ở mỗi GPS heartbeat.
- **Nguồn route:** `ManifestStop.sequenceOrder` là thứ tự chính thức;
  `Manifest.version` là route version. Add-on `PENDING/REJECTED/EXPIRED` không đổi ETA;
  chỉ `ACCEPTED` thay pending stops trong transaction và tăng version.
- **Nguồn vị trí:** ưu tiên snapshot Redis GEO của Location Service, gồm
  `lastSeenAt/isStale`. GPS cũ được đánh dấu `FALLBACK` + stale. Thiếu GPS chỉ dùng stop
  `ARRIVED/SUCCESS/COMPLETED` gần nhất làm origin `ROUTE_PLAN`; nếu chưa có origin đáng tin
  cậy thì trả ETA `UNAVAILABLE`, không giả pickup/delivery là vị trí tài xế.
- **Nguồn duration:** endpoint AI Routing mới
  `POST /api/v1/routing/route-durations` đọc duration từng `leg` từ OSRM local và không gọi
  Mapbox. Endpoint **chỉ nội bộ (internal-only)**: yêu cầu header `X-Internal-Api-Key`, Gateway
  xóa header do client gửi trước khi proxy. Dispatcher gửi internal key khi gọi. Validation:
  tối đa 100 locations / 99 route legs, tọa độ finite trong giới hạn [-90,90] / [-180,180].
  Dispatcher có timeout riêng; OSRM lỗi thì dùng Haversine theo tốc độ cấu hình,
  trả rõ `etaSource=FALLBACK`, `routingProvider=HAVERSINE`, `etaStale=true`. Đây không phải
  ETA có live traffic.
- **Service duration cấu hình:** pickup 600 giây, delivery/return 300 giây mặc định;
  cấu hình bằng `ETA_*` trong `.env` gốc/docker compose. Duration của stop trước được cộng
  vào ETA stop sau; stop `ARRIVED` không còn countdown đến nơi; stop terminal không có ETA
  mới; stop `CANCELED` bị loại khỏi response.
- **actualArrivalAt:** chỉ dùng timestamp của sự kiện `ARRIVED` thật (set khi chuyển trạng thái
  sang `ARRIVED`), không dùng `updatedAt`. Nếu chưa có timestamp arrival đáng tin cậy, trả `null`.
- **Cache phân quyền:** key cache không chứa viewer. Response đầy đủ được cache, lọc theo
  viewer khi trả về. Business A gọi trước, Admin sau thấy toàn tuyến, Business B sau chỉ thấy
  stop của B, Business không liên quan nhận 404 trước khi gọi Location/OSRM.
- **API public qua Gateway:** `GET /api/v1/manifests/{manifestId}/etas` →
  `{success,data:{manifestId,routeVersion,etaCalculatedAt,etaSource,etaStale,
  routingProvider,gpsLastSeenAt,stops[]}}`. `DISPATCHER/SUPER_ADMIN` xem toàn tuyến;
  `BUSINESS` chỉ nhận stop có `businessUserId` đúng JWT `sub`. Dispatcher tự kiểm chữ ký
  JWT, không tin identity header từ client.
- **Admin Web:** component `ManifestEtaTimeline` dùng RTK Query, polling 30 giây và dừng
  khi tab mất focus. Hiển thị ETA/remaining time, nhãn ước tính, GPS/route/fallback/stale,
  trạng thái đã đến; có skeleton và lỗi cục bộ không làm mất stop list. Được dùng tại
  Dispatch Board và Order Tracking của doanh nghiệp.
- **Nghiệm thu (13/09):** Dispatcher `tsc --noEmit` pass; Jest **46/46 pass**. AI Routing:
  ETA + capacity **28/28 pass** trên Python 3.12, OR-Tools **6/6 pass** trong virtualenv Python
  3.12 có dependency từ `requirements.txt`, và `compileall` pass. Admin Web
  `tsc --noEmit --incremental false` và `next build` pass, tạo 23 static routes. Image AI Routing
  mới cũng chạy đủ ETA/capacity/OR-Tools **34/34 pass** trong container Python 3.11.
- **Security/integration smoke qua Gateway:** test proxy chạy qua `AuthMiddleware` +
  `ProxyMiddleware` thật: client không token bị `401` trước proxy; client có JWT nhưng tự gửi
  `X-Internal-Api-Key` bị Gateway xóa, AI upstream nhận header rỗng và trả `401`. AI Routing
  HTTP tests xác nhận thiếu key `401`, key sai `403`, key Dispatcher đúng `200`, payload hơn
  100 locations/99 legs và tọa độ ngoài giới hạn bị `422`. Dispatcher gắn key khi gọi trực tiếp
  AI Routing. Docker Compose **14/14 healthy** sau rebuild/recreate AI Routing, Dispatcher và
  Gateway. Runtime smoke qua port Gateway xác nhận wallet không token `401` và route-durations
  không token `401`; request có JWT hợp lệ nhưng tự gắn internal key vẫn tới AI với header đã bị
  xóa và nhận `401`. Từ Dispatcher container, key môi trường đúng gọi AI Routing/OSRM thành công
  (`200`, có leg duration); key sai `403`, payload 101 locations và tọa độ sai đều `422`.
- **Cache và phân quyền:** test cache xác nhận cùng `manifest.version`, stop đổi
  `IN_PROGRESS → ARRIVED` trong TTL vẫn trả stop `ARRIVED` với ETA `null` (không lặp OSRM cho
  GPS heartbeat). Cache chứa response toàn tuyến rồi mới lọc sau cache: Business A gọi trước,
  Admin vẫn thấy toàn tuyến, Business B chỉ thấy stop B; business không liên quan nhận `404`
  trước Location/OSRM. `actualArrivalAt` chỉ trả giá trị event `ARRIVED` đã lưu; `updatedAt`
  không được suy diễn thành thời điểm đến.
- **UI smoke:** Admin Dispatch hiển thị timeline ETA cạnh thứ tự stop; Business Order
  Tracking hiển thị timeline của manifest đang theo dõi trên desktop và viewport mobile
  390x844. Khi GPS hết freshness, cả hai UI chuyển sang nhãn `DỮ LIỆU CŨ`/không đủ dữ
  liệu, không dựng ETA giả.
- **Migration: no-op. API Gateway routing matcher: no-op** (matcher `/manifests` và `/routing`
  đã có; `AuthMiddleware` xóa internal header của client). **RabbitMQ/Event Registry: no-op.
  Driver App: no-op.** Không có publisher/consumer/event
  mới và không thay shared mobile contract.

## 10. Đối chiếu source hiện hành — 20/09/2026

### Mốc source và trạng thái workspace

- Backend đang ở nhánh `develop`, HEAD `0cca761` (`Check real 3D packing (with rotation)
  instead of only the volume sum`). Trước khi cập nhật tài liệu, working tree sạch, không có
  thay đổi chưa commit.
- So với mốc geofence đã merge ngày 13/09 (`ec7feaa`), source hiện tại thay đổi **80 file**,
  thêm 4.323 dòng và xoá 447 dòng. Phần thay đổi chính nằm ở Dispatcher/AI Routing, xử lý sự
  cố, single-session, thông báo offer và thanh toán Sepay.
- Docker Desktop không chạy tại thời điểm kiểm tra nên `docker compose ps` không kết nối được
  Docker Engine. Vì vậy mục này **không tuyên bố 14/14 container healthy** và không thay thế các
  kết quả runtime ngày 13/09 ở trên.
- Compose hiện cảnh báo bốn biến `COMPANY_BANK_ID`, `COMPANY_BANK_NAME`,
  `COMPANY_ACCOUNT_NO`, `COMPANY_ACCOUNT_NAME` chưa có trong `.env` đang dùng. Mẫu cấu hình đã
  có trong `.env.example`; cần điền tài khoản nhận tiền thật trước khi nghiệm thu VietQR/Sepay.

### Ghép đơn mới vào chuyến đang chạy và sắp lại tuyến

- Dispatcher ưu tiên thử các xe/tài xế `BUSY` ở gần điểm lấy hàng mới qua AI Routing endpoint
  nội bộ `POST /api/v1/routing/insert-orders`; đơn không ghép được mới đi tiếp sang luồng xe
  rảnh. Bán kính và giới hạn ứng viên được cấu hình bằng `ADDON_SEARCH_RADIUS_KM` (mặc định
  15 km) và `ADDON_MAX_CANDIDATES` (mặc định 5).
- Solver chèn cặp `PICKUP → DELIVERY`, giữ precedence, tải trọng kg, thể tích m³ và tải đang có
  trên xe. Stop `ARRIVED` được ghim đầu; stop cũ có thể đổi thứ tự nếu vẫn thỏa độ trễ delivery
  tối đa. Dispatcher dùng mặc định `ADDON_MAX_DELAY_MINUTES=2` (độ trễ do đi vòng, gửi sang
  router là `2 + thời gian lấy hàng` vì dừng lấy hàng luôn tốn đủ service time — nếu không, điểm
  lấy tiện đường không bao giờ được xếp trước điểm giao cũ) và `ADDON_MAX_EXTRA_MINUTES=30`; OSRM lỗi thì thuật toán đánh dấu provider `haversine` thay vì
  âm thầm báo là OSRM.
- Kết quả chỉ được lưu dưới dạng `ManifestAddonOffer` trạng thái `PENDING`; tuyến thật và
  `ManifestStop` chưa đổi cho đến khi tài xế chấp nhận. Mỗi manifest chỉ có tối đa một proposal
  pending bằng unique partial index. Khi accept, Dispatcher kiểm tra `baseManifestVersion`, thay
  route trong transaction, tăng version và làm cache ETA cũ mất hiệu lực; proposal cũ/xung đột
  chuyển `SUPERSEDED`. Reject/expire không phá tuyến đang chạy và chỉ giải phóng đơn mới.
- Gán tay đã chặn thêm race với auto-dispatch: ngoài kiểm tra xe/tài xế bận, Dispatcher tra trực
  tiếp stop thuộc manifest `OFFERED/ASSIGNED/IN_PROGRESS`. Không còn cửa sổ một đơn/kiện bị đưa
  vào hai chuyến trong lúc trạng thái shipment unit ở Order Service chưa kịp đổi.

### Capacity và xếp hàng 3D

- VRP hiện chặn cả tổng tải kg và tổng thể tích m³ tại mọi thời điểm trên tuyến; đường scheduled
  dispatch đã truyền đủ `lengthCm/widthCm/heightCm` sang AI Routing, không chỉ truyền volume.
- Giới hạn cũ trong mục 9 về việc “chưa chứng minh bố trí 3D không chồng lấn” đã được **khắc phục
  một phần** tại HEAD: `BinPackingService` dựng một bố trí hình hộp trục song song thật, thử đủ
  sáu hướng xoay, kiểm tra nằm trong thùng, không giao nhau và có ít nhất 50% mặt đáy được đỡ.
  VRP loại các kiện không xếp được rồi solve lại, nên trường hợp tổng volume vừa nhưng hình học
  không vừa không còn được nhận chỉ vì phép cộng thể tích.
- Đây vẫn là **heuristic extreme-point**, thử một số thứ tự tham lam và chọn phương án đặt được
  nhiều thể tích nhất; kết quả “fit” có bố trí hợp lệ theo mô hình, nhưng kết quả “không fit” có
  thể bảo thủ. Chưa mô hình hóa tải trọng chồng lớp, hàng dễ vỡ, thứ tự bốc dỡ vật lý hay cân bằng
  trục xe. Đây là đánh đổi hợp lý cho thời gian điều phối, nhưng chưa phải chứng minh tối ưu 3D.

### Xử lý tai nạn và điều phối lại

- Fleet phát `accident.confirmed` kèm driver, vehicle, các order đang chạy và GPS sự cố nếu có.
  Dispatcher chuyển manifest đang `ASSIGNED/IN_PROGRESS` sang `ABORTED_INCIDENT`, huỷ các stop
  chưa hoàn tất và loại tài xế/xe cũ khỏi lần điều phối lại đầu tiên.
- Hàng chưa pickup được điều phối lại từ địa chỉ lấy ban đầu. Hàng đã pickup hoặc đang trên
  chặng RETURN chỉ tự động điều phối lại khi event có GPS: vị trí tai nạn trở thành điểm bàn giao
  cho tài xế mới, còn đích giữ là delivery/return phù hợp. Thiếu GPS thì fail-safe sang cảnh báo
  can thiệp thủ công, không giả định hàng vẫn ở điểm lấy.
- Source hiện giữ snapshot trạng thái stop **trước khi abort** để phân biệt đúng ba trường hợp
  trên; sửa lỗi trước đó khi mọi stop đã bị đổi thành `CANCELED` rồi mới suy luận. Lệnh return đến
  trễ cũng không tạo điểm RETURN cho kiện đã `SUCCESS/COMPLETED`, tránh quay lại thu hàng đã giao.
- Fleet đã xử lý trường hợp report không có `vehicleId`: vẫn tìm xe gắn với tài xế để chuyển
  `BROKEN`; khi Operations xử lý xong incident, tài xế về `OFFLINE`, không tự trở lại nhận đơn.

### Single-session và kênh realtime

- Đăng nhập thường/social mới thu hồi toàn bộ session cũ trong cùng transaction. Access token
  mới mang claim `sid`; IAM xoá refresh session cũ, ghi `revoked:sid:{sid}` vào Redis với TTL bằng
  phần đời access token còn hiệu lực và publish kênh `session:revoked`.
- API Gateway từ chối access token có `sid` đã revoke. Dispatch và Location WebSocket kiểm tra
  revoke khi handshake, đồng thời subscribe pub/sub để ngắt ngay socket đang mở khi người dùng
  đăng nhập thiết bị khác hoặc đổi/reset mật khẩu. REST Gateway đang chọn **fail-open khi Redis
  lỗi**: chữ ký và hạn JWT vẫn được kiểm tra, nhưng hiệu lực single-session tức thời bị giảm cho
  đến khi Redis phục hồi — đánh đổi availability lấy khả năng thu hồi tức thời.
- Driver Simulator có endpoint cấp access token riêng, không tạo `Session` và không đá phiên
  mobile thật; endpoint được khóa bằng cờ môi trường và `X-Internal-Api-Key`, chỉ dành cho dev.

### Thông báo offer và thanh toán nhận hàng

- Ngay khi tạo manifest offer hoặc add-on offer, Dispatcher vừa emit Socket.IO vừa publish
  `dispatch.offer.created`. Notification Service gửi Expo push cho app nền/đã đóng; lỗi RabbitMQ
  hoặc push được log nhưng không rollback offer, nên offer bền vững vẫn là nguồn sự thật.
- Payment Service đã có QR thu tiền lúc giao (`GET /api/v1/wallets/delivery-collection/qr`) và
  endpoint polling trạng thái tương ứng. Sepay webhook nhận giao dịch tiền vào, khớp nội dung
  `VEC GIAO {orderCode}`, chống xử lý trùng theo reference và chỉ chuyển transaction
  `COD_REMITTANCE_TO_BUSINESS` từ `PENDING` sang `SUCCESS` khi tiền thật đã về.
- Chuyển khoản Sepay không khớp không bị bỏ im lặng: hệ thống ghi transaction
  `UNMATCHED_SEPAY_TRANSFER/NEEDS_REVIEW` để Operations đối soát. Đây là hàng đợi nghiệp vụ trong
  DB, chưa phải DLQ RabbitMQ; vẫn cần màn hình/quy trình xử lý vận hành nếu đưa vào production.

### Kiểm tra thực tế ngày 20/09

| Phạm vi | Kết quả |
| :--- | :--- |
| `python -m unittest test_bin_packing test_vrp_total_capacity test_route_insertion -v` | **29/29 pass** trên Python 3.8 cục bộ; các test có chủ đích dùng Haversine khi OSRM không chạy. |
| Dispatcher `npx --no-install tsc --noEmit` | **Pass** sau `npm ci`; Node 22.12.0. |
| Dispatcher `jest dispatch.service.spec --runInBand --forceExit` | **36/36 pass**. |
| API Gateway `npx --no-install tsc --noEmit` | **Pass** sau `npm ci`. |
| API Gateway `jest auth.middleware.spec --runInBand --forceExit` | **29/29 pass**. |
| IAM Maven: `AuthServiceImplTest` và hai `AuthControllerSimulatorToken*Test` | **9/9 pass**, không failure/error/skip. |
| Docker Compose/E2E | **Chưa chạy được** vì Docker Engine không hoạt động; chưa nghiệm thu lại RabbitMQ, Redis pub/sub, PostgreSQL transaction, Expo push, OSRM và Sepay webhook thật. |

- `npm ci` cảnh báo Node hiện tại `22.12.0` thấp hơn engine mà một số dependency mới yêu cầu
  (`>=22.13.0` hoặc `>=22.15.0` tùy package). Compile/test mục tiêu vẫn pass, nhưng CI/runtime nên
  nâng Node ít nhất lên **22.15.x** hoặc pin dependency tương thích để tránh sai khác môi trường.
- Đợt đối chiếu này chỉ cập nhật tài liệu; không sửa entity, API contract, migration, publisher,
  consumer hay business logic.

## 11. Nghiệm thu Docker và E2E tổng hợp — 20/09/2026

> Mục này thay thế kết luận "Docker Engine không hoạt động" ở cuối mục 10. Docker Desktop đã
> hoạt động trở lại và các kết quả dưới đây được chạy trên container/service thật, không dùng mock
> để tuyên bố E2E pass.

### Snapshot, công cụ và cấu hình

- Cả ba repo ở nhánh `develop`, trước/sau nghiệm thu không đổi commit:
  backend `0cca761621afd83a46abb6ce6c32bdb66e00ccfc`, Admin Web
  `a2179f3d63185d1bc8034cc7ad381393d73b6974`, Driver App
  `da0d318aa8e4a821c9daa95c5400b13fc4d9f470`; ba HEAD đều bằng `origin/develop` sau `git fetch`.
- Phiên bản máy nghiệm thu: Docker Engine `29.7.2`, Compose `5.4.0`, Node `22.12.0`, npm
  `11.8.0`, Java `23`, Python host `3.8`; image AI Routing dùng Python `3.11`. Node host thấp
  hơn engine `>=22.13/22.15` của một số dependency mới, dù các suite backend Node vẫn chạy được.
- `docker compose config` hợp lệ. `INTERNAL_API_KEY`, JWT, Redis, RabbitMQ, PostgreSQL và Sepay
  webhook key đều **present**; `EXPO_ACCESS_TOKEN` và bốn biến `COMPANY_BANK_ID`,
  `COMPANY_BANK_NAME`, `COMPANY_ACCOUNT_NO`, `COMPANY_ACCOUNT_NAME` **missing**. Không ghi giá trị
  secret vào tài liệu hoặc source.
- PostgreSQL managed ban đầu từ chối kết nối với SQLSTATE `53000` (quota hạ tầng). Đợt nghiệm thu
  dùng một PostgreSQL 16 cô lập trong cùng Docker network, database riêng có hậu tố `_e2e`, thông
  qua override local tạm thời; không xoá volume/dữ liệu cũ và file override đã được gỡ sau test.
- Kết thúc đợt test: **14/14 service của Compose healthy**; PostgreSQL E2E cô lập cũng healthy.
  `GET /api/v1/wallets/user/1` không token trả `401` đúng yêu cầu.

### Ma trận kết quả

| Chức năng | Unit/contract | Container integration | E2E qua Gateway | External/device |
| :--- | :--- | :--- | :--- | :--- |
| Route insertion/add-on | **PASS** | **PASS** | **PASS** | N/A |
| Accident recovery | **PASS** | **PASS** | **PASS** | N/A |
| Single-session/WebSocket | **PASS** | **PASS** | **PASS** | N/A |
| Expo Push | **NOT_EXECUTED** — không có suite unit riêng | **PASS** — RabbitMQ → Notification DB và nhánh Expo error | **PASS** — offer được tạo qua Gateway, lỗi push không rollback | **BLOCKED** — thiếu Expo credential/token thật; thiết bị **NOT_EXECUTED** |
| VietQR/Sepay | **PASS** — fixture contract `transferType=in` | **PASS** — duplicate/unmatched trên Payment DB thật | **PASS** — QR/webhook local qua Gateway | **BLOCKED** — thiếu cấu hình tài khoản ngân hàng thật |
| 3D packing | **PASS** | **PASS** | **PASS** — Gateway → Dispatcher → AI → manifest | N/A |

`PASS` ở cột E2E chỉ áp dụng cho các ca đã nêu dưới đây. Những biến thể chưa chạy được liệt kê
riêng, không được suy rộng thành pass.

### Dataset và bằng chứng chính

- Seeder chính thức tạo 9 đơn từ `business01@vector.test` (user
  `301896f0-4f1b-4b77-ad6b-fb4e5e47d040`, enterprise
  `d227e2e9-...`). Các order ID đại diện:
  `e3b3158c-...` (COD cash), `dbf7e0c5-...` (COD QR), `31d30822-...` (PREPAID),
  `f8303291-...` (incident), `e02d02db-...` (add-on base). Dữ liệu test được thêm qua API/script,
  không insert trực tiếp DB và không xoá dữ liệu có sẵn.
- Fleet driver ID dùng khi chạy thật: driver01 `e54db660-...`, driver02 `4b116869-...`,
  driver03 `2962910f-...`, driver04 `0032f0af-...`, driver05 `69b00a33-...`.
- **3D/E2E:** Order events kích hoạt Dispatcher gọi AI Routing thật và lưu manifest
  `MNF-381673-LQWN`, sau khi offer đầu hết hạn hệ thống re-dispatch thành
  `MNF-447369-DT19` (`85defe94-8183-4bb7-ae60-ec1749123f43`), 10 order/20 stop, 32 kg,
  0,156 m³, 13,14 km. Accept đầu tiên trả `409` do ví ký quỹ không đủ; sau top-up qua Sepay trả
  `201` và manifest sang `IN_PROGRESS`. Điều này chứng minh đường Gateway → Dispatcher → AI → DB,
  không chỉ gọi riêng `BinPackingService`.
- **Add-on:** order `ORD-534476-F482` (`b7d9d306-...`) tạo offer
  `edd6ce94-91a0-47d9-a285-daa728363ba0`. Hai request accept đồng thời cho kết quả đúng một
  `201` và một `409`; manifest version `3 → 4`, tổng order `10 → 11`, không nhân đôi stop/unit.
  Offer `93ef1b72-9372-40e2-8c08-39c76aa37f9c` đạt `REJECTED`; offer
  `1b2a0931-cb46-4d37-b4e7-28b6bad67995` đạt `EXPIRED`; route cũ không bị thay ở hai nhánh này.
- **Accident/GPS:** manifest driver02 sang `ABORTED_INCIDENT`; recovery cuối cùng tạo
  `MNF-928531-2D7F` (`427a618c-a85e-46be-b2f6-8c09ef360902`). Kiện đã pickup có handoff stop
  tại đúng GPS sự cố `10.7801,106.6702`, địa chỉ snapshot “Vị trí xảy ra sự cố — bàn giao từ tài
  xế cũ”, còn delivery giữ nguyên. Lần sự cố tiếp theo không có GPS ghi log `10 auto-redispatchable,
  1 need manual handoff` và phát cảnh báo can thiệp thủ công cho parent order `1a42344f-...`, không
  giả định hàng đã pickup vẫn nằm ở điểm lấy.
- **Single-session:** socket A của driver05 đang kết nối bị server ngắt ngay khi login phiên B
  (`io server disconnect`). Token A gọi API Gateway được bảo vệ trả `401` với thông báo phiên đã bị
  thu hồi; token B trả `200`. Redis có key `revoked:sid:55ed2072-...`. Route alias công khai
  `/v1/auth/me` của IAM không phải bằng chứng kiểm tra revoke; kết luận dùng route `/api/v1/**` được
  Gateway bảo vệ.
- **Notification/Expo:** ba event add-on `dispatch.offer.created` được RabbitMQ chuyển thành ba
  notification `DISPATCH_OFFER` đúng driver/offer trong Notification DB. Token giả hợp lệ về cú pháp
  `ExponentPushToken[...]` đi qua provider code path; Expo trả ticket error “token not valid”, và
  offer vẫn tồn tại. Đây là container integration pass, **không** phải thiết bị nhận push pass.
- **Sepay:** reference `E2E-SEP-DUP-20260920` gửi hai lần; lần đầu trả `200 Deposit Processed`,
  lần hai trả `200 Deposit Code Not Found`, số dư chỉ tăng đúng `123456` một lần và DB chỉ có một
  `DEPOSIT/SUCCESS`. Reference `E2E-SEP-UNMATCH-20260920` trả `200 Received` và tạo đúng một
  `UNMATCHED_SEPAY_TRANSFER/NEEDS_REVIEW` số tiền `654321`, không gán nhầm order.
- **VietQR local contract:** Gateway trả `200`, transfer content đúng định dạng; tuy nhiên bank/account
  rỗng làm URL provider thành `/image/--compact2.png`. Vì bốn biến ngân hàng thiếu, chỉ contract và
  authorization local được nghiệm thu; QR dùng được với provider thật là **BLOCKED**, không pass.
- **Biên 3D trực tiếp qua Gateway → AI:** kiện đúng kích thước thùng `3 × 1,6 × 1,6 m` cho một
  manifest và utilization 100%; kiện dài `3,01 m` bị đưa vào `unassignedOrders`; kiện thiếu dimensions
  dùng fallback cube từ volume `0,125 m³` và fit. Heuristic extreme-point xác nhận placement hợp lệ
  theo mô hình, không phải chứng minh tối ưu hình học toàn cục.

### Test/build regression thực tế

- AI Routing: **48/48 pass** cho bin packing 3D, total capacity, OR-Tools và route insertion trong
  container Python 3.11.
- Dispatcher: TypeScript pass; Jest **73/73 pass**. Jest còn cảnh báo worker buộc thoát do timer/handle
  chưa đóng sạch, nhưng không có assertion fail.
- API Gateway: TypeScript pass; Jest **37/37 pass**. Location: Jest **3/3 pass**.
- IAM Maven: **33 pass, 0 failure, 1 error**; error duy nhất là `contextLoads` do PostgreSQL managed
  báo quota `53000`. `AuthServiceImplTest` single-session **6/6 pass**.
- Fleet Maven: **0 pass, 0 failure, 3 error** vì test context thiếu `app.jwt.secret`; đây là lỗi cấu
  hình test baseline, không phải kết quả runtime Fleet (container Fleet vẫn healthy và luồng incident
  đã chạy thật).
- Order Maven: các test nghiệp vụ **16/16 pass**; riêng `contextLoads` có **1 error** vì test không có
  JDBC local. `OrderServiceImplCancellationTest` sau sửa **6/6 pass**. Image Order mới build thành
  công và smoke qua Gateway: `ORD-156786-9C85` (`bbca32ed-e389-40ac-bc04-6f39bd7daa0c`)
  chuyển `CREATED → CANCELED`, publish `order.cancellation.requested`, Dispatcher nhận đúng parent ID.
- Payment Maven: test nghiệp vụ **13/13 pass**; `contextLoads` có **1 error** vì test trỏ
  `localhost:5432` không tồn tại. Runtime Payment dùng DB E2E vẫn healthy và các ca Sepay ở trên pass.
- Script contract Sepay: Node test **1/1 pass**.
- Admin Web lint **FAIL baseline**: Next `16.3.0` nhưng `eslint-config-next` bị ghim ở `0.2.4`, ESLint
  không resolve được `eslint-config-next/core-web-vitals`. Driver App `tsc --noEmit` **FAIL baseline**:
  TypeScript `6.0.3` từ chối `baseUrl` cũ (`TS5101`). Không nâng dependency hay sửa UI ngoài phạm vi
  sáu luồng backend này.

### Lỗi phát hiện và sửa tối thiểu

1. Fixture Sepay dùng `transferType: 1`, trong khi contract provider/service nhận chuỗi `"in"`, nên
   webhook bị ignore mà script vẫn tiếp tục. Đã sửa `scripts/lib/vectorApi.js`, thêm
   `scripts/lib/vectorApi.test.js`, bỏ fallback API key hard-code và cập nhật guide dùng placeholder.
2. `OrderServiceImplCancellationTest` không mock các dependency/history được thêm trước đó nên toàn
   bộ cancel test lỗi setup. Đã hoàn thiện fixture test.
3. Khi mọi shipment unit bị hủy trước pickup, event vẫn phát `cancelWholeOrder=false`; Dispatcher chỉ
   đối chiếu parent order ID nên offer cũ tiếp tục re-dispatch. Đã tính lại cờ từ trạng thái toàn bộ
   unit, thêm regression test và smoke container. Đồng thời không auto-refund PREPAID khi order đã sang
   `RETURNING`, vì hàng đã pickup cần đối soát thủ công thay vì hoàn tiền sớm.
4. Seed IAM phát `user.driver.verified` trước `user.driver.created` trong một lần khởi động, làm Fleet
   projection còn `PENDING`. Đợt test replay đúng event bị mất qua RabbitMQ để phục hồi projection;
   đây là gap ordering/idempotent upsert cần xử lý riêng, chưa sửa lớn trong đợt nghiệm thu.

Các sửa đổi trên không đổi schema DB, public API, Gateway route, RabbitMQ event name/schema hay Event
Registry. Không có migration. Không commit, push, merge hoặc tạo PR.

### Phần chưa kiểm chứng hoặc bị chặn

- Expo provider success và notification xuất hiện trên điện thoại/emulator: **BLOCKED_EXTERNAL_CREDENTIAL**
  và **NOT_EXECUTED_DEVICE** (`adb` không cài, không có token thiết bị thật).
- VietQR provider với tài khoản nhận tiền thật: **BLOCKED_EXTERNAL_CREDENTIAL** do thiếu bốn biến ngân hàng.
- Accident recovery cho kiện đang `RETURN`, duplicate incident event và incident không có `vehicleId`
  có coverage source/unit nhưng chưa chạy E2E riêng trong dataset này.
- Add-on với stop đang `ARRIVED` được pin, ca hình học add-on không fit, đổi/reset password và Redis
  outage fail-open chưa chạy E2E phá huỷ/gián đoạn; không dừng Redis vì môi trường đang giữ dữ liệu test.
- Mười biến thể packing trong checklist không phải tất cả đều chạy qua toàn chuỗi Gateway; E2E đầy đủ
  chứng minh happy path manifest, còn exact-fit/oversize/missing-dimensions là Gateway → AI contract và
  các biên collision/rotation/support/capacity còn lại được chứng minh bằng 48 unit/container tests.

## 12. COD atomic settlement và IAM → Fleet order independence — 20/09/2026

> Mục này là nguồn sự thật mới nhất cho COD và thay thế mô tả lịch sử ngày 03/09 rằng mọi QR/webhook
> COD đã bị gỡ. Phần **công nợ tài xế** (`codHoldingBalance`, `codLimit`, `isCodLocked`, trang
> cod-outstanding) vẫn đã bị gỡ; QR hiện hành là lựa chọn thanh toán của **người nhận tại lúc giao**,
> không phải tài xế chuyển khoản nộp công nợ sau chuyến.

### Luồng COD hiện hành

- Doanh nghiệp tạo đơn `paymentMethod=COD`; tổng `declaredValue` của các shipment unit do một tài xế
  phụ trách đồng thời là số tiền người nhận phải trả cho phần giao đó. Phí vận chuyển được xử lý riêng
  qua payout/waterfall của chuyến, không cộng vào settlement COD này.
- Khi nhận phần hàng, ví tài xế giữ escrow bằng đúng declared value. Fleet driver profile ID chỉ dùng
  để xác minh unit; khóa ví luôn là IAM `driverUserId`. Order cung cấp contract nội bộ gồm cả hai ID,
  `businessUserId`, order code, trạng thái, amount và eligibility; Payment không tin các giá trị tài
  chính do Driver App gửi.
- Người nhận có thể trả **tiền mặt** hoặc quét **VietQR**. QR chuyển vào tài khoản ngân hàng công ty đã
  cấu hình; Redis session chỉ định tuyến nội dung `VEC GIAO {collectionCode}` tới settlement và có TTL.
  QR `PENDING` chỉ là ý định, không chứng minh tiền đã về.
- `cod_settlements` dùng khóa `(order_id, driver_user_id)` và state
  `OPEN → CASH_SETTLED | QR_SETTLED | CANCELLED`. Payment khóa row, ví và ghi ledger trong cùng
  transaction PostgreSQL, nên cash/QR đồng thời chỉ có một nhánh thắng.
- Cash: trừ driver `holdBalance`, ghi `DRIVER_ESCROW_REMITTED`, cộng business balance và hoàn tất
  `COD_REMITTANCE_TO_BUSINESS`. QR matched đúng amount: trừ hold, hoàn escrow vào driver balance,
  cộng business balance từ tiền ngân hàng và gắn Sepay reference thắng.
- Webhook trùng cùng reference là no-op. Webhook đến sau cash hoặc reference thứ hai sau terminal không
  ghi có lần hai; mỗi giao dịch ngân hàng thật được lưu `UNMATCHED_SEPAY_TRANSFER/NEEDS_REVIEW` để
  Operations refund/đối soát. Description chỉ để hiển thị, không phải khóa matching.
- Hủy trước pickup có thể `OPEN → CANCELLED` và hoàn escrow đúng một lần. `RETURNING` chỉ chặn QR mới,
  chưa hoàn escrow. Return `SUCCESS/COMPLETED` hiện được Order/Fleet ánh xạ về terminal `CANCELED` mới
  gọi refund; return thất bại về `DELAYED`, không được xem là đã trả hàng.
- Public Driver App API không đổi. Internal Order contract bị Gateway trả 404 và Order yêu cầu
  `ROLE_INTERNAL`; Gateway vẫn xóa mọi `X-Internal-Api-Key` do client tự gắn.

### Migration và kiểm thử PostgreSQL trước merge

- Payment nhận Flyway với `baseline-version=0`; `V1__create_cod_settlements.sql` chỉ tạo schema,
  constraint/index, không backfill suy đoán. Testcontainers xác nhận DB sạch, schema legacy chưa có
  history và lần migrate/restart thứ hai: **2/2 pass**.
- `CodSettlementConcurrencyTest` trên PostgreSQL 16 thật: **7/7 pass**, bao phủ race cash/QR, QR trước
  delivery, cash trước late webhook, duplicate event/reference, hai reference, mất Redis, session hợp
  lệ khi row chưa tồn tại, sai amount, cancel idempotent, số dư/hold và số ledger.
- Order contract/cancellation: **11/11 pass**; Gateway internal-route regression: **8/8 pass**.

### IAM → Fleet

- Event name/schema không đổi: `user.driver.created` và `user.driver.verified` trên `user.exchange`.
  Fleet xử lý cả hai bằng PostgreSQL `INSERT ... ON CONFLICT` trong transaction. Verified đến trước
  tạo projection tối thiểu `APPROVED`; created đến sau chỉ lấp profile field còn trống và không thể
  hạ `APPROVED` về `PENDING`.
- Duplicate/redelivery không tạo row thứ hai nhờ unique `drivers.user_id`; concurrency created/verified
  được serialize bởi unique-index conflict + conditional update. Event thiếu user ID hoặc sai
  `role/verifyStatus` bị từ chối; listener retry hai lần sau lần đầu rồi republish vào
  `fleet.listener.dlx` / `fleet.listener.dlq`.
- Testcontainers PostgreSQL chạy created→verified, verified→created, duplicate/redelivery, profile fill,
  invalid event và 10 race gần đồng thời: **5/5 test pass**. IAM publisher contract: **2/2 pass**.

### Ảnh hưởng contract

- Database migration: có, chỉ Payment V1. Public API: không đổi. Internal API: thêm Order COD contract.
- Gateway: thêm deny rule cho `/api/v1/orders/internal/**`, không thêm route public.
- RabbitMQ payload/name: không đổi; Event Registry cập nhật Fleet là consumer thật của
  `DriverVerifiedEvent`. Fleet bổ sung retry/DLQ hạ tầng, không đổi payload nghiệp vụ.
- Admin Web và Driver App: no-op.
# Offline Driver status/POD outbox (in progress, 2026-09-22)

Driver App persists each replayable status/POD operation under IAM user ID and Fleet driver ID. ARRIVED is online-only and continues to use the server's fresh GPS/geofence decision. A successful Dispatcher status HTTP response means the stop transition and `task.status.changed` outbox row committed in one PostgreSQL transaction; it does **not** mean Order has already consumed the event. POD upload uses a stable operation UUID for the object key, and the mobile app retains the local photo until HTTP confirmation.

Dispatcher migration `1760000000000-StopStatusEventOutbox` creates `stop_status_event_outbox`. The publisher claims rows with `FOR UPDATE SKIP LOCKED`, a 30-second lease, durable RabbitMQ messages, mandatory routing, publisher confirms, and exponential retry (up to 300 seconds). A crash after broker confirm but before marking PUBLISHED may send the same `eventId` again. Order migration `V1__processed_task_status_events.sql` creates the PostgreSQL dedup table. The Order listener inserts the ID in its SQL transaction and uses deterministic MongoDB history IDs for each event/unit pair. Older events without `eventId` remain readable.

Development Swagger is opt-in with `SWAGGER_ENABLED=true` through Gateway `/swagger` (Dispatcher) and `/dev/storage/v3/api-docs` (Storage). Status PATCH accepts an optional UUID `Idempotency-Key`; retries must reuse the same key and body. A reused key with a different request returns 409. Swagger routes are disabled by default. Both migrations run at service startup; neither outbox table relies on ORM schema synchronization.

Verification status: Dispatcher unit tests and TypeScript compile pass; targeted Order listener test and Maven compile pass; mobile outbox unit tests pass. PostgreSQL/RabbitMQ integration, Gateway E2E, Swagger runtime, and device scenarios remain unverified until a disposable stack and Android emulator/device are available. Do not describe this flow as production verified on unit results alone.

# Runtime implementation verification (2026-09-26)

- Local Docker runtime restored: 14/14 Compose services healthy with PostgreSQL, MongoDB and RabbitMQ.
- Order, Payment and Dispatcher migrations verified in their live databases.
- Seeded nine test scenarios and completed pickup/delivery through Gateway; the representative order
  reached `DELIVERED`, retained six history entries and its outbox rows reached `PUBLISHED`.
- Fleet incident and Storage upload/view authorization were hardened and verified through Gateway against
  cross-role and spoofed-identity requests.
- Disposable PostgreSQL plus live RabbitMQ Dispatcher outbox suite: **5/5 pass**. Payment PostgreSQL COD
  concurrency suite: **7/7 pass**.
- Payment `NEEDS_REVIEW` list/dismiss workflow was exercised through Gateway with an unmatched Sepay
  transfer; dismissal records the reviewer and does not mutate wallet balances.
- Driver TypeScript compile, web export and outbox tests (**9/9**) pass. Physical/emulated Android Offline
  First acceptance remains blocked by the missing Android SDK, ADB and emulator on this workstation.
- Admin and Business now have separate build/runtime surfaces and origins from one shared source package;
  both production builds pass and middleware prevents cross-surface page access.

## Proactive Dispatcher Agent — C1 contracts (10/10/2026)

The approved P0/P1 design has reached C1 only. Dispatcher now has pure strict Zod contracts
for run states, read-tool arguments/results, sanitized projections, exhausted-event
declarations and server-bound reference authorization, plus validated configuration hard
caps. Zod is pinned to 4.6.5. The contracts are not imported into AppModule and introduce
no business-flow changes, TypeORM entities/migrations, RabbitMQ wiring, worker or live
inference. The source exhausted condition is preserved: `(offerAttempt||1)+1` exceeds
`maxRedispatchAttempts+1`; RETRY_EXHAUSTED remains offerResolution on a REJECTED manifest.

Execution deadlines and model counters cannot reset on retry. Trusted context construction
and snapshot checks are separate from the future PostgreSQL fencing/atomic quota checks.
Evidence policy is 30 days and history/audit policy is 90 days, protecting active workflows
and admission guarantees. C1 does not implement cleanup. The OpenRouter pair remains
BLOCKED_LIVE_INFERENCE and configuration cannot enable live calls while that gate is closed.

The disposable PostgreSQL environment is not verified. No migration, integration test,
seed or application startup was run for C1. Existing TypeORM startup still uses explicit
entity/migration lists, no autoLoadEntities, default-on synchronization and migrationsRun
for existing migrations; disabled Agent schema safety must be demonstrated before C6.
RabbitMQ registry update is a no-op because C1 declares schemas without adding a publisher
or consumer. C2–C6 await review and are not implemented by this change.

Current C1 verification on 10/10/2026: Dispatcher TypeScript (`--noEmit --incremental false`)
passes; targeted Agent ESLint and Prettier checks pass. Full unit discovery excluding
`stop-status-event-outbox.integration.spec.ts` passes 16 suites and 292 tests: 181 existing
regression tests plus 111 C1 tests. The excluded integration suite was not run. Existing
Jest force-exit and RabbitMQ connection-refused logs remain; these results do not establish
broker availability or PostgreSQL concurrency safety. npm reports existing Node-engine
warnings for TypeORM/ESLint on host Node 22.12.0; their versions were not changed.

## Proactive Dispatcher Agent — C2 component 1 (10/10/2026)

C1 is preserved in checkpoint commit `54876b6`; nothing was pushed. C2 has started
with `AgentCase` only, plus offline entity metadata tests. Mapping includes named
identity/source uniqueness, null-safe lifecycle checks, string bigint cursor and
compact tombstone fields; it contains no payload/evidence and no business-table FK.
The entity is not registered in AppModule. There is no migration, PostgreSQL
connection, repository, worker or inference implementation. Metadata tests do not
prove PostgreSQL CHECK execution or concurrent generation allocation.

Component verification: 12 new metadata tests plus 111 C1 and 181 existing regression
tests pass (304 tests, 17 suites; outbox integration excluded). TypeScript, targeted
ESLint/Prettier and git diff checks pass. Existing unit suites still emit broker
connection-refused and Jest force-exit warnings; no infrastructure availability is claimed.
The next entity requires component review under the incremental-delivery workflow.

## Proactive Dispatcher Agent — C2 component 2 (10/10/2026)

AgentRun metadata and a pure run persistence mapper are implemented after AgentCase
approval. AgentCase and C1 public contracts are unchanged. Run mapping declares a named
RESTRICT case FK, case/generation uniqueness, active-case uniqueness including RETRY_WAIT,
string bigint generation/fences, 18 named checks and bounded config/history persistence.
The mapper validates hydrated state against C1, validates explicitly loaded configuration,
rejects timestamp precision loss and does not expose persistence-only fields as contracts.
No AppModule registration, migration, PostgreSQL connection or runtime business change
was introduced. Other C2 entities are not implemented. PostgreSQL execution/races and
transactional deadline/counter/fencing invariants remain gates for C3/C4, not unit claims.
Review of AgentRun precedes AgentEvidence.

AgentRun verification: 74 new metadata/mapper tests pass. Full non-integration unit
discovery passes 19 suites / 378 tests (74 AgentRun, 12 AgentCase, 111 C1, 181 existing
regressions); TypeScript --noEmit, targeted ESLint/Prettier and diff checks pass.
The outbox integration suite remains excluded. Existing Jest force-exit/broker logs
do not prove infrastructure availability. AgentRun changes remain uncommitted.

## Proactive Dispatcher Agent — C2 component 3 (10/10/2026)

AgentEvidence entity and a separate pure evidence mapper are implemented after AgentRun
review. Named FK/unique/index/check declarations cover identity, UTF-8 envelope size and
retention/purge shape. Business evidence columns are ORM-immutable; a pure purge validator
rejects identity/fingerprint changes, early purge, resurrection and marker rewrites.
Full content and purged metadata are distinct mapper variants, with explicitly loaded
projection required. Persistence created_at anchors eligibility; active holds/receipts
must be checked by future transactional cleanup. No migration, PostgreSQL connection,
repository/worker, application registration or other C2 entity was added. C1, AgentCase
and AgentRun source are unchanged. Metadata/unit tests do not prove SQL immutability,
fencing or safe concurrent cleanup. Live inference remains BLOCKED_LIVE_INFERENCE.

AgentEvidence verification: 42 new tests pass, including all ToolResult variants,
exact 8192-byte / rejected 8193-byte envelopes, UTF-8 limits, content/tombstone mapping
and immutable purge transitions. Full non-integration discovery passes 21 suites /
420 tests (42 Evidence, 74 Run, 12 Case, 111 C1, 181 existing regressions). TypeScript,
targeted ESLint/Prettier and tracked/untracked diff checks pass. No integration test ran.
Evidence mapper is kept in its own file; created_at is explicit to anchor retention.
The next component remains gated on review. AgentEvidence changes are uncommitted.

## Proactive Dispatcher Agent — C2 component 4 (10/10/2026)

AgentBudgetDay, AgentBudgetReservation and AgentModelAttempt are mapped in one entity
file with named PK/FK/unique/index/CHECK declarations. A five-column reservation FK
binds each attempt to the same reservation/run/pool/day/lease. Daily quota snapshots
are immutable in ORM metadata; attempts retain consumed admission identity for all
outcomes including timeout, HTTP 429 and unknown. Pure mappers validate UTC dates,
accounting, strict provider/usage/cost metadata and sanitized input retention. Nonzero
observed cost is a policy error, not permission to use paid models. No C1 contract or
previous entity/mapper source changed. No database, migration, service, worker, provider
integration or startup registration was added. AgentWorkerControl awaits review.

PostgreSQL enforcement, cross-row sums, atomic reservation/consumption/release, request
idempotency, live fencing, UTC rollover and multi-connection races remain C3/C4 gates.
Unit metadata and pure transition checks do not establish these guarantees.

AgentBudget verification: 99 new tests pass (offline metadata and pure mappings).
Full non-integration discovery passes 23 suites / 519 tests: 99 Budget, 42 Evidence,
74 Run, 12 Case, 111 C1 and 181 existing regressions. TypeScript --noEmit, targeted
ESLint/Prettier and tracked/untracked diff checks pass. Integration remains excluded;
existing Jest force-exit/broker logs do not establish infrastructure availability.
Four Budget source/test files are new and uncommitted; only the two required Agent
documentation files were modified. No commit/push was made; HEAD remains C1 54876b6.

## Proactive Dispatcher Agent — C2 component 5 (2026-10-10)

AgentWorkerControl maps one model-worker-v1 singleton slot, an explicit string-bigint
fence, nullable UUID owner/RESTRICT run FK and complete-or-empty ownership. Seven named
CHECKs constrain singleton identity, fence, ownership, persisted clocks, lease <=120s
and bounded admission pacing. A partial unique active-run index is declared. UTC
timestamps use millisecond precision. Current control state has no history expiry;
cleanup must exclude this table and release its active-run FK transactionally before
deleting run history. Entity metadata alone cannot prevent privileged SQL deletion.

Pure mappers validate strict internal snapshots without changing C1 public contracts.
Pacing fields are attempts_per_minute (1..10), last_model_admitted_at and
next_model_admission_at; minimum spacing is ceil(60000/rate) milliseconds. This is
conservative persisted pacing state, not a scheduler, rolling counter or quota service.
Future atomic admission must check server time, retain pacing across worker release,
and coordinate both worker/run fences with the model-attempt ledger and daily quota.
Worker heartbeat has no run-deadline field; repositories must preserve the original
90-second execution deadline and reject late writes even with a valid 120-second lease.

Offline tests recheck the Budget five-column FK against its exact referenced UNIQUE.
62 new tests and all 581 non-integration tests in 25 suites pass. TypeScript, targeted
ESLint/Prettier and tracked/untracked diff checks pass. Real PostgreSQL CHECK/FK/index
execution, atomic singleton claim, monotonic fencing, retention cleanup and races remain
C3/C4 verification gates. No migration, database connection, registration, worker,
provider or business-flow changes. Live inference remains BLOCKED_LIVE_INFERENCE.
Four WorkerControl files were added; earlier approved source was preserved. No commit
or push. AdmissionReceipt and remaining C2 components are not implemented in this step.

## Proactive Dispatcher Agent — C2 component 6 (2026-10-10)

AgentAdmissionReceipt declares a named UUID PK, immutable compact identity, strict
ADMIT_RUN operation, schema/hash versions, SHA-256 digests and admitted generation as
a decimal-string bigint within C1's safe-generation range. Unique lookup is
(operation, scope_hash, key_hash), deliberately excluding request fingerprint so a
changed request cannot silently create another receipt. Case FK and composite case/run
FK both use RESTRICT, non-null columns and no cascade. The composite FK targets existing
AgentRun UNIQUE(case_id,id); TypeORM normalizes its join-column order. Metadata tests
verify positional source/target pairs. Five named CHECKs and two indexes are declared.

Guarantee is at least 90 absolute UTC days after receipt creation (2160 hours in SQL),
not a fresh deadline on replay. Run references must remain replayable inside that
window, including terminal runs. Pure replay classification returns original identity,
fingerprint conflict, expired or nonmatching lookup; it never allocates a generation.
An expired receipt does not itself authorize new admission or cleanup. Existing-key
conflict persists while the receipt is retained. Cleanup must check active workflows,
holds and recovery protections, delete eligible receipts before referenced run history,
and preserve the case tombstone/cursor. No deletion or admission repository exists here.

Hash construction uses fixed-order JSON string tuples, UTF-8 SHA-256 and distinct
versioned scope/key/request domains. Scope contains trusted case/principal UUIDs;
UUID spelling is canonicalized to lowercase for hashing. Opaque keys are 1..256 UTF-8
bytes, well-formed, nonblank and without ASCII control characters, never trimmed or
Unicode-normalized. Fingerprint contains trigger, INITIAL/REANALYSIS intent, policy
version and config fingerprint. Helpers return only digests and operation, not raw
scope/key/request input. Hashing is not authorization; caller must enforce server scope
and must not log raw arguments. Hash/version evolution needs coordinated compatibility
and lookup strategy; changing domains silently would break replay guarantees.

C1 public contracts and earlier components are unchanged. Internal ADMIT_RUN naming
and hash input representation concretize persistence details absent from C1; no API
endpoint or event admission contract is introduced. P2 inbox/outbox dedup remains separate.
Generation equality with referenced run, scope-to-case authorization, atomic cursor/run/
receipt insertion, unique-race replay and SQL retention protection remain C3/C4 gates.
No migration, DB connection, AppModule registration, worker, provider, business changes,
RetentionHold or AuditLog implementation. Live inference is BLOCKED_LIVE_INFERENCE.

Verification: 77 AdmissionReceipt tests and all 658 non-integration tests in 27 suites
pass, including 111 C1 and 181 existing Dispatcher regressions. TypeScript --noEmit,
targeted ESLint/Prettier and tracked/untracked whitespace checks pass. Offline metadata
does not replace disposable PostgreSQL FK/CHECK/index/concurrency tests. Four source/test
files added and the two required docs updated; no commit/push. Stop before RetentionHold.

## Proactive Dispatcher Agent — C2 component 7 (2026-10-10)

AgentRetentionHold maps a named UUID PK, required RESTRICT AgentRun FK, owner UUID,
strict internal holder allowlist WORKFLOW/ADMISSION_RECEIPT/RECOVERY, and ACTIVE/RELEASED
lifecycle. Named unconditional UNIQUE(run_id,holder_type,holder_id), five CHECKs and
three partial indexes cover active protection, review signals and released-history
eligibility. Nullable released/history fields are explicitly guarded against SQL UNKNOWN.
UTC timestamps use millisecond precision; identity/creation/review deadline are immutable
ORM metadata. Controlled lifecycle fields alone are updateable; direct-SQL transition
authorization remains a repository/security concern.

One holder tuple has one irreversible lifecycle. Repeated acquisition while ACTIVE must
replay the existing row; RELEASED cannot become ACTIVE or change its release timestamp.
A new workflow lifecycle requires a new server-issued holder UUID, not a resurrected
owner. A workflow needing continued protection across retries must retain its ACTIVE
hold instead of release/reacquire. UNIQUE protects retained rows, not deleted history;
server owner lifecycle/UUID nonreuse after cleanup is an explicit C3/C4 invariant and
cannot be proven by this metadata. No existing workflow implementation proves a need to
reacquire the same owner; any future requirement must be reviewed before changing UNIQUE.

Review_deadline is optional initial review scheduling metadata, >= created_at; it is
not lease/TTL and may precede or follow explicit release. Passing it never releases a
hold. ACTIVE rows have no history expiry. RELEASED rows anchor history_expires_at to
released_at + 2160 hours (90 absolute UTC days); replay cannot refresh that clock.
Cleanup must delete eligible released holds before referenced run history, after checking
remaining active workflow, receipt guarantee and recovery dependencies. ACTIVE holds
must block evidence/projection purge and dependent metadata cleanup, not only run deletion.
No cleanup/acquisition/release worker or transaction is implemented in this component.

Pure strict discriminated mapping validates owner identity, lifecycle and clocks. A
release-candidate helper returns a new row without mutating/persisting the input; pure
transition validation forbids identity mutation, reactivation and history extension.
Holder UUID is an owner resource identity, not proof of principal authorization or owner
existence. Repository must validate holder ownership/source lifecycle and serialize
cleanup/acquire/release using run-scoped locking; FK alone cannot protect evidence purge.

85 focused tests and 743 total non-integration tests in 29 suites pass, including 111 C1
and 181 existing Dispatcher regressions. TypeScript, targeted ESLint/Prettier and all
tracked/untracked whitespace checks pass. Actual PostgreSQL CHECK/FK/index execution,
concurrent cleanup/acquire/release and AdmissionReceipt admitted_generation consistency
remain disposable PostgreSQL C3/C4 gates. Four new files and two required docs only;
prior components/public contracts unchanged. No migration, connection, registration,
business changes, provider calls, background jobs, proposal/approval or AuditLog. Live
inference remains BLOCKED_LIVE_INFERENCE. No commit/push; stop before AgentAuditLog.

## Proactive Dispatcher Agent — C2 component 8 / final review (2026-10-10)

AgentAuditLog is the final C2 table: named UUID PK, required Case FK, optional composite
case/run RESTRICT FK, seven CHECKs and three indexes. Seven internal foundation event
codes use strict per-event details; no public C1 event or execution contract changed.
Actor pseudonyms are domain-separated hashes of trusted actor kind/UUID, never raw
principal data. Model metadata distinguishes configured and actual provider, requires
complete usage, and records nonzero cost only as COST_POLICY_VIOLATION. Timeout/unknown
cannot claim actual usage/provider. No free text, arbitrary JSONB, sensitive payloads,
raw prompts/responses or hidden reasoning. Entire serialized audit snapshot is bounded
to 8192 UTF-8 bytes; SQL independently bounds JSONB text and exact required/allowed keys.
SQL shape checks do not replace backend scalar/refinement validation.

Audit history expires exactly 90 absolute days from occurred_at, not creation/read/replay.
Immutable ORM flags and pure semantic comparison are NOT proof of PostgreSQL append-only
permissions. Case-only admission replay avoids a new run FK. Explicit server run binding
is required by mapper when present; PostgreSQL optional MATCH SIMPLE plus independent
required Case FK must still be verified. No audit repository or cleanup implementation.

Final C2 joint offline review verifies all ten tables, ten named PKs, twelve RESTRICT
FKs, nine UNIQUE constraints, seventy-three CHECKs and twenty-seven indexes. Composite
FKs have complete referenced keys; identifiers fit PostgreSQL limits without collisions.
Static AppModule AST confirms business-only explicit registration, no autoLoadEntities,
no Agent imports. Existing synchronize default-on/migrationsRun=true remain a pre-C6
startup safety gate; no application or database startup was attempted.

Detailed final assessment: `.agents/C2_AGENT_PERSISTENCE_FINAL_REVIEW_2026-10-10.md`.
It records all ten mappings, audit taxonomy/privacy, cleanup dependencies, transactional
gates and C3 prerequisites. C2 is ready for user review only. Disposable PostgreSQL is
UNVERIFIED; migration/integration execution remains gated. AdmissionReceipt generation
equality, quota races, worker/run fencing, hold ownership/nonreuse, concurrent purge and
SQL immutability are not established by unit tests. No prior component was modified.

98 AuditLog tests plus nine final-readiness tests pass; all 850 non-integration tests
in 32 suites pass (111 C1, 558 C2, 181 Dispatcher regressions). TypeScript and Agent
ESLint/Prettier plus tracked/untracked checks pass. Legacy broker/force-exit diagnostics
do not establish infrastructure availability. Five source/test files and one final-review
document added; two required docs updated. No commit/push, migration, connection,
registration, dependency/runtime/business change or C3 work. Live inference stays blocked.

## Agent P1/C3: migration and persistence planning (2026-10-10)

The user accepted C2 and authorized C3 STEP 1 PLAN ONLY. The review document is
`.agents/C3_AGENT_MIGRATION_PERSISTENCE_PLAN_2026-10-10.md`. It proposes deterministic
ten-table DDL ordering, guarded rollback, an owned disposable PostgreSQL harness,
privilege profiles, small transactional repository components and integration gates.
Receipt generation binding, typed SQL audit details and a case-only retention audit
event are proposed amendments requiring approval; existing C2 mappings remain intact.
Installed TypeORM also defaults automatic extension installation on connection, so the
planned harness explicitly disables installExtensions in addition to synchronization
and automatic migrations. AppModule stays unchanged and is never imported by the harness.

850 nonintegration tests in 32 suites, TypeScript, Agent ESLint/Prettier and whitespace
checks pass again. Disposable PostgreSQL is UNVERIFIED; live inference remains
BLOCKED_LIVE_INFERENCE. No migration, database connection, repository implementation,
Docker startup, dependency/runtime/business change or commit/push. A local C2 checkpoint
is proposed only; C3 documentation hunks must be excluded from that checkpoint.
Stop here for user review before C3 implementation. Event Registry: no-op.

### C3 plan refinement after design acceptance (2026-10-10)

The user accepted generation binding, important audit SQL scalar defenses, internal
RETENTION_ACTION and disabled harness DDL options in principle, but explicitly withheld
C3 implementation/execution. The plan now identifies five G1 files, separate G2/G3
metadata/mapper refinements, planned 10 UNIQUE/81 CHECK totals and distinct offline,
disposable setup and PostgreSQL execution approval gates. Actual C2 metadata remains
unchanged. The next proposed component is G1 offline metadata only.

`.agents/C2_CHECKPOINT_PREPARATION_2026-10-10.md` lists 32 exact C2 new paths and hashes,
plus C2-only snapshots of two shared docs. It excludes C3 docs/hunks from the proposed
34-path local checkpoint. HEAD/index were rechecked; no staging, commit or push.
This turn changes documentation only; the preceding 850-test baseline is preserved,
not represented as a new run. Disposable PostgreSQL remains UNVERIFIED and inference
BLOCKED_LIVE_INFERENCE. Stop for refined-plan/component approval. Event Registry: no-op.

### C3.0/G1 completed: offline generation binding (2026-10-10)

The user approved the refined plan, the local C2 checkpoint and G1 only. Before source
edits, HEAD/branch/empty index, 32 raw-file SHA-256 hashes and both C2-only shared-document
snapshot hashes matched the checkpoint manifest. Commit
`91730d7a46c18790396337b7440915705c0d1053` records exactly 34 paths: those 32 files and
the two C2-only documentation snapshots. C3 plan/preparation and C3-only hunks were
excluded. Staged blobs/paths/whitespace and secret-pattern boundaries were checked.
No push; G1 changes remain uncommitted for review.

AgentRun now declares `uq_agent_runs_case_id_generation` over case_id/id/generation,
retaining case/generation, case/id and the active-case partial unique index. Existing
`fk_agent_admission_receipts_case_run` now binds case_id/run_id/admitted_generation
positionally to case_id/id/generation. All source columns remain NOT NULL; ON DELETE
RESTRICT, bigint decimal strings and absence of transformers/defaults are preserved.
The old case/id key remains available to AuditLog. Only the two entities and their
three approved metadata/readiness specs changed. No C1 schema, mapper or other entity
change. The graph now has 10 PKs, 12 FKs, 10 UNIQUEs, 73 CHECKs and 27 indexes.

Four new metadata tests cover the complete triple key, independently reordered target
pairs, nonnull reuse of the declared bigint generation column and joint graph/audit-key
compatibility. Existing no-cascade/eager/default and offline isolation tests still pass.
G1 focused: 51/51 tests, three suites. Full nonintegration: 854/854 tests, 32 suites
(C1 111, C2 562, existing regression 181), up four from the accepted 850 baseline.
TypeScript --noEmit, Agent ESLint/Prettier and tracked/untracked whitespace pass.
Legacy broker/force-exit diagnostics remain unrelated to Agent database verification.

No migration, database connection, Docker, AppModule registration, repository, worker,
provider call or business change. Existing offline metadata fixtures remain uninitialized;
no new DataSource/factory was added. Actual FK/NULL enforcement, bigint round trips,
admission atomicity and concurrent fencing/quota/retention remain UNVERIFIED for later
separately approved PostgreSQL gates. G2/G3 and OFFLINE-DDL have not started.
BLOCKED_LIVE_INFERENCE remains. No deviation. Stop after G1. Event Registry: no-op.

### C3.0b/G2 completed: audit SQL scalar metadata (2026-10-10)

The user approved G2 offline metadata only. Four source/spec files changed in this
component: agent-audit-log.entity.ts, its metadata spec, agent-audit-log.mapper.spec.ts
and agent-c2-readiness.spec.ts. Production mapper, C1 contracts and all G1 entity/spec
edits remain unchanged, except the readiness total explicitly permitted for G2.
No G3 RETENTION_ACTION is present; the same seven audit codes remain.

Seven additional named checks are registered from pure AGENT_AUDIT_SCALAR_CHECKS.
Each uses CASE WHEN event_code differs THEN TRUE; for its own event it guards the
object shape with CASE, requires all/exact keys, validates typed predicates and ends
in IS TRUE. The existing generic exact-key check also uses an object CASE guard so
JSONB subtraction is never protected merely by AND evaluation order. Names/counts
of existing checks remain unchanged. This is a defensive expression refinement,
not a change to valid audit payload semantics.

| Added CHECK | Predicate / invariant |
| --- | --- |
| ck_agent_audit_log_case_details | JSON string caseKind in REDISPATCH_EXHAUSTED/SYNTHETIC |
| ck_agent_audit_log_admission_details | Canonical decimal string generation, bounded 0..9007199254740991 with lexical CASE before numeric conversion; trigger allowlist |
| ck_agent_audit_log_state_details | Both statuses in C1 allowlist, fromStatus differs from toStatus |
| ck_agent_audit_log_budget_details | Strict UUID string, pool allowlist, Gregorian YYYY-MM-DD regex including leap years, integer grantedCalls 1..2 |
| ck_agent_audit_log_model_details | Attempt 1..4, fixed model/provider pairs, actual pair null/equal, complete-or-null integer usage and sum, decimal cost, outcome/reason and unconfirmed-metadata conditions |
| ck_agent_audit_log_hold_details | Strict holderType, UUID holderId, ACTIVE/RELEASED state |
| ck_agent_audit_log_replay_details | UUID receiptId, REPLAY/CONFLICT/EXPIRED outcome |

Numeric conversions of JSONB numbers occur only inside a jsonb_typeof='number' CASE;
integer bounds use numeric/trunc without JavaScript number conversion. Generation's
numeric cast is inside a bounded string-regex CASE. Date/UUID/cost validation uses
explicit lexical patterns instead of permissive PG casts. Nil/max UUID and year 0000
follow pinned C1/C2 validators. Successful attempts still permit null actual provider,
usage and cost; nonzero cost requires PROVIDER_ERROR/COST_POLICY_VIOLATION, never paid
execution. JSON null is distinguished from missing fields using mandatory-key checks
and explicit 'null'::jsonb comparisons. Backend authorization remains mandatory.

Graph after G2: 10 PKs, 12 FKs, 10 UNIQUEs, 80 CHECKs, 27 indexes; AuditLog has 14
CHECKs. Eighty new tests comprise 29 metadata/lexical-guard tests and 51 backend
fixture tests. They cover event bypass construction, CASE casts, missing/null/wrong
primitive values, unknown/sensitive UTF-8 data and generation/date/usage/cost bounds.
Lexical tests use the supported JavaScript regex subset; they do NOT execute SQL or
prove PostgreSQL CHECK/NULL/bypass/regex behavior. Full SQL fixture execution remains
required after a separately approved disposable database gate.

Verification: 188 focused tests in three suites; 934 total nonintegration tests in 32
suites (C1 111, C2/G1/G2 642, regression 181), up 80 from 854. TypeScript --noEmit,
Agent ESLint/Prettier and tracked/untracked whitespace pass. An unnecessary test type
assertion flagged by lint was removed; production semantics did not change.

Expression construction was reviewed against PostgreSQL documentation for
[CASE](https://www.postgresql.org/docs/current/functions-conditional.html) and
[JSON operators](https://www.postgresql.org/docs/current/functions-json.html).
Actual target major version, expression parsing/planning, constraints/permissions,
JSONB numeric normalization, regex engine and SQL NULL execution remain UNVERIFIED.
No DataSource/factory/migration, Docker, PostgreSQL connection, AppModule, repository,
worker, provider or business change. HEAD remains C2 checkpoint 91730d7; G1/G2 changes
are uncommitted and index empty. No push. BLOCKED_LIVE_INFERENCE remains.
No scope deviation; stop after G2 for review. Event Registry: no-op.


## Agent C3.0b/G3: internal retention audit metadata (2026-10-10)

G3 adds only the internal RETENTION_ACTION event at schemaVersion=1. Existing seven
codes and their payload semantics remain unchanged. The audit entity and pure mapper,
their two specs, and the C2 readiness spec are the five source files changed. No public
C1 schema, HTTP API or RabbitMQ domain event changes. Event Registry: no-op.

Strict details contain operationId (UUID), action, target, evidenceCount, attemptCount
and deletedRowCount. CONTENT_PURGE/EVIDENCE requires evidenceCount 1..1000 and the other
counts zero; CONTENT_PURGE/MODEL_INPUT requires attemptCount 1..1000 and the other counts
zero; HISTORY_DELETE/RUN_HISTORY requires deletedRowCount 1..1000 and the other counts
zero. No-op success events, unknown fields, sensitive payloads and coercion are rejected.
The mapper uses strict discriminated unions for event and target. The named
ck_agent_audit_log_retention_details CHECK uses the existing event-bypass/object/exact-key
IS TRUE wrapper, UUID lexical validation, CASE-guarded numeric conversion, integer bounds
and the same three action branches. UUID equality uses case-insensitive canonical text
without casting untrusted text to uuid. case_id is required and run_id must be NULL.

operationId equals the audit PK UUID. Future repositories must allocate one stable UUID
per case-scoped action and retain it across retries; a multi-case cleanup batch must not
reuse one audit UUID for all cases. This component validates identity equality but does
not generate identities or implement atomic/idempotent cleanup. It adds no target run or
evidence FK. Existing optional composite Run FK remains for other event types. Audit
history remains occurred_at + 90 days, without read/replay extension. Expiring retention
audit rows is bookkeeping: future cleanup must not emit retention events recursively.
Atomic action+audit, actual row counts, eligibility, permissions and concurrent cleanup
remain future transactional repository responsibilities. Old readers reject the new
internal code; upgrade readers before enabling future writers.

Verification: 278/278 focused tests in three suites and 1024/1024 full nonintegration
tests in 32 suites, up 90 from G2's 934. The additions include all 48 binary count/action/
target combinations, upper/invalid bounds, missing/null/unknown/sensitive fields, required
case, null run, UUID equality, serialization, immutable semantic comparison and retention
clock checks. C1 remains 111, Agent C2/G1/G2/G3 totals 732, Dispatcher regression 181.
TypeScript --noEmit, Agent ESLint/Prettier and tracked/untracked whitespace checks pass.
Metadata totals: 10 PK, 12 FK, 10 UNIQUE, 81 CHECK, 27 indexes (AuditLog: 15 CHECKs).
Existing offline metadata fixtures are reused without initialization; none were created
for G3. SQL parsing, CHECK NULL/UNKNOWN execution, FK enforcement, SQL permissions and
concurrency are UNVERIFIED on PostgreSQL. Metadata tests assert declarations only.

No migration, database connection, Docker, DataSource creation/initialization, AppModule,
cleanup worker/repository, routing or business changes. No commit/push. Existing G1/G2
working-tree changes are retained; HEAD remains checkpoint 91730d7. No scope deviation.
BLOCKED_LIVE_INFERENCE remains. Stop after G3 for review before C3.1 Target Guard.


## Agent C3.1a: pure disposable-target guard (2026-10-11)

C3.1a adds `dispatcher-service/test/agent-postgres/target-contracts.ts`,
`target-guard.ts` and `target-guard.spec.ts`. These files are outside the runtime build
and reuse the installed exact Zod version. No dependency, package script or G1/G2/G3
source changes were made. Tests use an explicit Jest rootDir override to include the
harness directory; default package tests still discover only src tests.

The guard accepts an unknown value with exactly three keys: creationRecord, inspection
and request. All three are descriptions; none establishes trusted provenance. The future
C3.1b adapter must generate the nonce, marker token and ephemeral credentials privately,
create and retain the exact container/image/network IDs, and acquire complete real
inspection observations itself. Callers must not supply the creation record or replace
an inspected snapshot with JSON. Unknown input fields are rejected, including verified,
DATABASE_URL, password and unsupported DataSource options. Environment overrides must
be empty. Environment values are represented only by digests, with exact allowlisted
names and matching inventories. Digests must never be logged; the adapter must hash all
observed values without filtering unknown names, never import production configuration,
and explicitly isolate launch environment from inherited secrets. Pure tests do not
prove that a real launcher or inspection adapter follows these rules.

The strict contract binds nonce and labels to an exact 64-hex container ID, pinned image
ID, owned internal bridge network, database/user, a single 127.0.0.1 mapped TCP port and
nonce/token ownership marker. Network mode/attachment must match the created network
and container, without shared attachments. No host binds, named/anonymous volumes,
volumes-from, secrets, privileges, added capabilities, devices, external host overrides
or shared PID/IPC modes are accepted. The initial storage profile allows one bounded
64 MiB..1 GiB tmpfs at /var/lib/postgresql/data; no disk volume fallback is possible.
This is a proposed narrow inspection profile, not a claim that an unverified PostgreSQL
image or Docker environment supports it. Other PGDATA/image environment layouts require
review before setup. Inspect normalization must preserve extra bindings/mounts/networks
and unsupported security fields so they cannot be silently dropped before validation.

The container-level marker is a pre-connection ownership observation, not the later
PostgreSQL harness marker table. C3.1b must establish the marker's acquisition/provenance
and then separately bootstrap and probe current_database/current_user, database marker,
UTF8, version, timezone and Agent namespace. Guard agreement is insufficient for SQL.
The pure function returns an immutable CONSISTENT_NOT_VERIFIED or REJECTED result with
connectionAuthorized=false in both branches. It returns no URL, credential, identity,
DataSource options, verified-target constructor or capability. Error classifications
are closed: INVALID_CONTRACT, CONTAINER_MISMATCH, OWNERSHIP_MISMATCH,
DATABASE_IDENTITY_MISMATCH, PORT_MAPPING_MISMATCH, MARKER_MISMATCH,
ENVIRONMENT_MISMATCH. Parser issues, stacks, causes and hostile getter messages are
not exposed. There is no target fallback.

The four required explicit flags remain synchronize=false, migrationsRun=false,
dropSchema=false and installExtensions=false. Unknown options and missing, true,
string or null flags are rejected. This contract does not create a DataSource or prove
startup behavior; real privilege/startup tests remain gated.

Verification completed: 88 focused pure tests; full 1112/1112 tests PASS in 33 suites,
up 88 tests and one suite from the accepted 1024/32 baseline. Existing C1 (111), Agent
C2/G1/G2/G3 (732), Dispatcher regression (181) and metadata graph (10 PK, 12 FK,
10 UNIQUE, 81 CHECK, 27 indexes) remain unchanged. TypeScript --noEmit, Agent/harness
ESLint and Prettier pass. Import-isolation mocks forbid infrastructure/configuration,
filesystem and shell module imports; a process.env proxy rejects secret-field access
while loading/evaluating the pure guard. All fixtures contain synthetic identities and
digests only. Tests cover wrong IDs/nonces/labels, database/user, host/port, nonloopback
bindings, unexpected mounts/volumes/secrets/network attachments, missing/forged marker,
unsafe flags/options, environment contamination, duplicate/missing inventories,
unknown fields, trailing newlines, redaction, bounded results and hostile getters.
Even a fully matching forged fixture returns no connection authorization.

Before C3.1b, review and approve the real observation adapter, private creation record,
image version/digest and PGDATA profile, isolated launch environment, marker provenance,
owned network/port/storage behavior, probe sequencing, teardown ownership checks and
in-process capability issuance after verification. The issuer must be private and use
runtime membership validation rather than public constructors or unchecked casts.
Reinspect ownership immediately before privileged actions to address stale observations;
a mismatch aborts without another target. Real Docker/PostgreSQL identity, ownership,
loopback reachability, marker authenticity, permissions and TOCTOU handling remain
UNVERIFIED. No C3.1b execution or capability issuer exists in C3.1a.

Tracked/untracked whitespace checks pass. HEAD remains C2 checkpoint 91730d7, index
empty; existing G1/G2/G3 changes and two planning documents are preserved. No commit/push,
Docker command, database connection, migration, DataSource initialization, AppModule,
repository, worker, business/routing or OpenRouter changes. BLOCKED_LIVE_INFERENCE
remains. Event Registry: no-op. No scope deviation; stop after C3.1a for review.


## Agent C3.1b STEP 1: owned PostgreSQL harness plan (2026-10-11)

The detailed proposal is `.agents/c3-1b-owned-postgres-harness-plan-2026-10-11.md`.
It is PLAN ONLY and changes no harness/source implementation. Accepted C3.1a remains
88 focused tests and 1112 total tests in 33 suites; no tests were rerun for this
documentation-only update. Metadata remains 10 PK, 12 FK, 10 UNIQUE, 81 CHECK, 27 indexes.

The proposed adapter uses fixed local Docker Engine HTTP routes through a reviewed
socket/named pipe, without CLI/shell interpolation, caller inspection or DOCKER_HOST.
Private session creation records bind nonce, exact IDs, profile, ephemeral credentials,
boot identity and marker. Raw inspection policy precedes normalization; labels/ports/
mounts/network/environment cannot be synthesized from expected values. C3.1a outputs
still confer no authorization. External ownership precedes private SQL bootstrap/probes;
SQL database/user/UTF8/timezone/version and a separate harness marker must then match.
Opaque capability membership is private and revocable; CONNECT is distinct from future
single-use MIGRATE permits. C3.1b's migration manifest is empty. Fresh same-connection
revalidation reduces TOCTOU but does not defeat a hostile privileged local daemon/host.
Teardown re-inspects exact owned IDs, performs no volume deletion/prune/DROP DATABASE
and fails closed on uncertainty.

A provisional Linux/amd64 PG17.11-bookworm digest/config-ID tuple is recorded from
Official Image metadata. PGDATA /var/lib/postgresql/data fits C3.1a, whereas PG18+
requires an approved layout revision. Deployment PG version and actual Docker daemon/
image/tmpfs/internal-network/loopback behavior remain UNVERIFIED. Four DataSource flags
stay explicitly false. Runtime AppModule/dotenv/business configuration remain forbidden.
The plan separates offline component implementation, disposable setup and later
migration execution gates. No Docker/container, PostgreSQL, migration, DataSource,
repository, business/provider change or commit/push occurred. BLOCKED_LIVE_INFERENCE
remains. Event Registry: no-op. Stop at C3.1b STEP 1 for review.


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

## B3b-P0 trusted pending-handle integration: PLAN ONLY (2026-10-11)

Direct audit confirms B2 owns a module-private pending WeakMap, scoped by exact
adapter owner; only isolated VM tests call retain. Production CREATE and B3a phase
attestation acquisition remain absent. The updated C3.1b Plan compares private
composition with a scoped broker and selects private composition for review.
Pending handles stay inside the adapter create-to-inspect closure; SessionCore
receives only an owner-bound, single-use receipt after successful validation.
The proposed source allowlist is adapter/spec, NEW mutations/spec and harness/spec
(six files). All predicates, public C1 contracts and capability boundary stay unchanged.
Deadline tightening, separate private Docker entropy, membership/epoch fencing,
unknown-outcome handling, revocation and offline test matrix are documented TO-BE.
Only plan/progress/skill documents change in this turn. No source implementation or
new test PASS claim; 492 B2 / 793 harness / 1817 total tests in 38 suites are the
accepted historical baseline. No Engine request, SQL, migration, commit or push.
BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op. Stop for B3b-P0 approval.

## B3b-CREATE producer integration: OFFLINE completion (2026-10-11)

User approved option A and the six-file scope. Implemented fixed network/container
CREATE helpers plus private adapter create/retain/initial-inspect/single-use receipt
composition and SessionCore consumption to RESOURCE_CREATED. Initial Created is
observed; original120-second deadline, private owner/epoch checks and close barrier
remain mandatory. No public arbitrary producer, raw response setter or generic client.
Production composition AND mutations have private closed DISPOSABLE-SETUP gates.
Tests instrument only those gates in isolated VM copies and mock HTTP; no real proof.
Core close reports REVOKED/CLEANUP_REQUIRED when resources may exist, preserving
nonsecret candidates rather than falsely claiming CLOSED without teardown.
Six source files only; SHA-256 confirms111 other existing Dispatcher files unchanged.
Focused272/272 PASS; harness896/896 PASS in7 suites; full1920/1920 PASS in39 suites
(+103/+1 vs1817/38:48 mutations,42 adapter,13 harness). C1=111, C2/G1/G2/G3=732,
regression=181 unchanged; metadata10PK/12FK/10UNIQUE/81CHECK/27indexes unchanged.
TypeScript, ESLint and Prettier PASS. No source changes to predicates/profile/capability,
AppModule, business/routing, dependencies or G1/G2/G3. HEAD unchanged, index empty;
11 tracked modified/18 untracked includes prior work. No commit/push or real Engine,
PostgreSQL/DataSource/migration/provider calls. START/MARKER/TEARDOWN/B4/B5 absent.
Actual environment and daemon boot remain UNVERIFIED; real setup issuer still missing.
BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op. Stop for CREATE review.

## B3b-START/MARKER preflight: BLOCKED at STEP 0 (2026-10-11)

Direct audit found independent Core and Docker-port entropy. CREATE uses port
credentials, then discards its pending record and zeroes port buffers on success.
Core receives only a fingerprint; no canonical marker/password owner survives for
START/MARKER/B4. Core entropy cannot replace the original target values. A separately
reviewed private target-material continuity prerequisite is required; no source
implementation in this turn. Full evidence and proposed boundary are in the C3.1b
Plan STEP 0 section. Historical1920/39 baseline is not continuity proof.
No Docker/SQL/migration/START/marker/teardown/commit/push. Both authority flags remain
false; BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op. Stop for review.

## B3b-IDENTITY: OFFLINE continuity completion (2026-10-11)

Private port retains original target buffers after CREATE/receipt consumption,
with exact owner/session/operation/epoch/adapter/port/profile/CreatedIdentity binding.
Core foundation entropy remains separate; no public getter/callback/issuer added.
Revoke/failure/observed expiry zero buffers and clear material; cleanup evidence
retains only identities and marker digest, granting no delete authority.
Four allowed source/spec files only;15 adapter and1 harness cases added.
Focused240/240, harness912/912 in7 suites, full1936/1936 in39 suites PASS (+16).
TypeScript/ESLint/Prettier/whitespace PASS. Real Docker/SQL and JS-copy erasure remain
unverified; START/MARKER/teardown/B4 are not implemented. Production gate closed,
CONNECT/MIGRATE false; no commit/push. BLOCKED_LIVE_INFERENCE. Registry:no-op.
See C3.1b Plan completion for exact scope/lifecycle and separate future access gates.
Stop for review after IDENTITY.

## B3b-START/MARKER: OFFLINE completion (2026-10-11)

Six approved source/spec files implement fixed START and tar marker PUT, fresh B2
stopped/running/network/read-back verification, private external receipt and Core
EXTERNAL_VERIFIED transition. Actual daemon port/boot are pinned; original target
password remains private for B4. Receipt single-use/freshness, original deadline,
revocation/closing and no-retry unknown outcomes enforced. No CONNECT/MIGRATE,
DB_VERIFIED or real setup gate opening. Inspection/profile/guard/capability untouched.
Focused342/342 in3 suites; harness966/966 in7; full1990/1990 in39 PASS (+54:
19 mutation,6 adapter,29 Core cases). TypeScript/ESLint/Prettier/whitespace PASS.
Real Docker/SQL/daemon boot/TOCTOU remain UNVERIFIED. No teardown/B4/B5, business,
DataSource/migration, commit/push or live inference. BLOCKED_LIVE_INFERENCE retained.
Plan records exact routes/predicates, private material lifecycle, closure behavior,
test inventory and prerequisites for separately approved TEARDOWN. Registry:no-op.
Stop after START/MARKER for review.

## B3b-TEARDOWN-P0: cleanup authority review, PLAN ONLY (2026-10-11)

Post-revoke candidate lacks full expected env digests/db/user and strict accepted
CREATE/marker-stage lineage; operational observation admission is revoked.
Proposed cleanup-only evidence/authority retains nonsecret proof, separate bounded
grace and one-use mutation admission. No CONNECT/MIGRATE/session revival.
Existing B2 environment algorithm is digest-based, but record requires raw marker;
cleanup-specific strict expectation/validators require scope approval. Keep all
existing raw image/HostConfig/mount/label/network/Created/boot/exit checks unchanged.
Marker digest is SHA256(UTF8(lowercase64hex token)), not JSON/tar bytes.
Plan proposes six future files: inspection/spec, adapter/spec and harness/spec.
Cleanup transport remains private in adapter, with no generic delete/token export.
API1.48 statuses reviewed read-only; stopped marker retrieval is documented but
local behavior remains UNVERIFIED. Unknown/missing proof retains orphan.
T0/T1/T2 separate review gates; no TypeScript source or tests changed in this turn.
1990/39 remains historical baseline, not new test results. No Docker/SQL/migration,
business change, commit/push or provider call. BLOCKED_LIVE_INFERENCE retained.
Event registry:no-op. Stop for teardown-P0 review.

## B3b-TEARDOWN/T1: OFFLINE cleanup foundation (2026-10-11)

Six approved inspection/adapter/harness source/spec files implement nonsecret
pre-CREATE intent and frozen provenance snapshots, cleanup-only strict predicates,
private CleanupOwner and additive close cleanup result. No T2 STOP/DELETE source.
Full expected environment digests survive secret zeroing. Strict accepted CREATE
is distinct from candidate ID; late callbacks cannot revive operational authority.
Marker stage ledger is independent of TOKEN_HEX_UTF8_SHA256_V1 token digest.
Existing B2 raw security policies, operational guard, mutation helpers and profile
stay unchanged. Core owns the exact unexposed port; cleanup membership checks exact
session/operation/adapter/owner/port, separate epoch and pinned daemon.
Absolute grace is original tightened deadline+60000ms; no reset/extension. Quiescence
is bounded5seconds within grace and joins port work outside Core FIFO. Clock poison,
missing provenance or unsettled work fail closed with retained orphan evidence.
T1 reports PENDING/REFUSED/ORPHANED/OUTCOME_UNKNOWN or NOT_REQUIRED, never resource
COMPLETE; Core REVOKED stays terminal. No CONNECT/MIGRATE or operational revival.
Private future32-observation/one-use mutation accounting is tested offline only;
no accounting slot grants I/O permission or is issued by production cleanup.
Focused815/815 in3 suites, full2157/2157 in39 suites, harness1133/1133 in7 PASS
(+167, no test removal). Tracked/untracked whitespace checks PASS (18 untracked).
TypeScript/ESLint/Prettier PASS. Metadata10PK/12FK/10UNIQUE/81CHECK/27indexes unchanged.
SHA256 of54 Agent/harness files confirms six changes/48 unchanged, no new source.
Plan completion records exact contracts, tests, lifecycle and remaining T2 gates.
HEAD remains91730d7a46c18790396337b7440915705c0d1053; index empty; no commit/push.
Real Docker/Desktop/OS/post-stop/marker/TOCTOU and daemon boot remain UNVERIFIED.
Production setup gates remain closed. No real Docker/PG, migration, DataSource,
AppModule/business/dependency/provider change. BLOCKED_LIVE_INFERENCE retained.
RabbitMQ Event Registry:no-op. Stop after T1; T2 and B4 need separate approval.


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

### B4 minimum SQL identity wiring — OFFLINE ONLY

Approved six-file increment creates fixed PostgreSQL probes and adds private
owner/Core wiring; Docker predicates/lifecycle/teardown and capability store stay
frozen. SQL_VERIFIED evidence leaves Core EXTERNAL_VERIFIED. Canonical password is
reused; a separate bounded probe-role secret is zeroed. Fixed identity/catalog/ACL
and ownership marker probes precede success; schema/role/ACL/marker bootstrap shares
one transaction. Unknown COMMIT is never retried. Clients close before private
receipt/cleanup; error, close failure, mismatch, expiry or stale proof fails closed.
Core failure calls existing cleanup outside FIFO; replay rechecks original deadline.
No public config, SQL client, generic query callback or CONNECT/MIGRATE issuer.
See C3.1b Plan B4 completion for exact operation inventory and runtime assumptions.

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

### B5 signed smoke wiring — OFFLINE ONLY (2026-10-11)

Approved eight-file increment reuses four fixed mutations and existing lifecycle,
SQL and guarded teardown. Ed25519 exact-byte approval checking binds a fresh one-use
challenge, pinned public SPKI fingerprint, profile,17 source/config hashes, operation
inventory and one-session/target scope. Production key pins intentionally remain empty:
KEY_NOT_PROVISIONED before infrastructure I/O. Default factories/gates remain denied.
Private mutation membership binds exact arguments and operation; no issuer/client/
credentials export. Same-session cleanup survives operational revoke within original
120s+60s bounds. CONNECT/MIGRATE denied; BLOCKED_LIVE_INFERENCE retained.

Created environment-spec and exact separate Jest config. Happy SQL identity/absence
precedes a second fresh signed SQL-admission-negative invocation. The negative case
opens no SQL client and is not a real SQL-error recovery test. Neither environment case
was executed. Existing SQL probes/ownership predicates/business logic were unchanged.

Executed:35 B5 focused PASS;1370/1370 harness PASS (8 suites);
2394/2394 full unit/regression PASS (40 suites,+35 versus2359);
TypeScript/ESLint/Prettier PASS. SHA-256 audit:6 existing files changed,2 added,
50 unchanged,none deleted. HEAD91730d7a46c18790396337b7440915705c0d1053/index empty.
No Docker/PG, migration, dependency, commit/push or inference execution.
See C3.1b Plan B5 completion for exact files, signed contract, hash inventory,
public-key provisioning, proposed NOT EXECUTED command and UNVERIFIED real-runtime facts.

### B5 approved public key provisioned — OFFLINE (2026-10-11)

The approved Ed25519 public SPKI/fingerprint are now pinned in exactly the two adapter
constants. Fingerprint:
`b3455759fa1f55333f02ce449debc3c1ff683c1475fcca35d85f1d6813a0d9c2`.
Two related specs isolate missing/test keys in mocked VMs and reject caller approval
claims before stdin. Actual post-pin verification:35 focused B5 PASS;1370 harness PASS
(8 suites);2394 full unit/regression PASS (40 suites);TypeScript/ESLint/Prettier PASS.
The17-file inventory has3 changed hashes and14 unchanged;profile hash is unchanged.
See C3.1b Plan provisioning section for old/new and complete current inventory.
Scan of936 tracked/untracked candidates found no private-key/signed-artifact patterns
(ignored files excluded). No real Docker/PG/environment smoke, signature issuance,
migration, CONNECT/MIGRATE, commit/push or inference. Key approval is NOT runtime approval.
BLOCKED_LIVE_INFERENCE retained; stop before real execution.


### B5 Engine 29 compatibility offline (2026-10-11)

Pinned manifest lookup and manifest identity checks replace config-digest lookup; strict ownership/config predicates remain. Config digest remains reviewed external provenance, not locally observed proof. Full regression 2396/40 PASS; detailed hashes and verification are in the C3.1b Plan. No Docker/SQL/commit/push; CONNECT/MIGRATE denied, BLOCKED_LIVE_INFERENCE retained. Event Registry: no-op.


### B5 environment scenario isolation (2026-10-11)

Only the environment spec source changed: separate B5_HAPPY_PATH and B5_SQL_ADMISSION_FAILURE callbacks. The anchored full-name filter statically selects happy only. Updated 17-file inventory changes only environment-spec SHA-256 to ce6e57c187f83f5abc61572336dba3690b634b5188a05dd1250705137137b594. Offline harness 1372/8 and regression 2396/40 PASS; TypeScript/lint/format/whitespace PASS. No environment runner, Docker/SQL/challenge/session/commit/push. Stop for inventory review; BLOCKED_LIVE_INFERENCE retained.


### B5 short Image Inspect route compatibility (2026-10-11)

Only adapter and adapter spec source changed. Four lookups use the profile-bound short postgres@platform-manifest route that returned HTTP 200 during the earlier separately approved diagnostic; no Docker/SQL requests occurred in this offline fix. Raw validators, CREATE reference, signed admission, timeout and cleanup remain unchanged. Focused 5 PASS, harness 1377/8 PASS, full regression 2401/40 PASS; TypeScript/lint/format/whitespace PASS. Updated 17 hashes are in the C3.1b Plan; only the two allowed file hashes differ. Profile/public pin unchanged. Real harness identity and cleanup remain UNVERIFIED. No commit/push or challenge; CONNECT/MIGRATE denied; BLOCKED_LIVE_INFERENCE. Stop for review.


### B5 Image Inspect optional OCI metadata (2026-10-11)

Only raw Image Inspect overrides User, WorkingDir and Labels as optional, preserving exact empty/null validation when present and strict unknown-field rejection. Shared container shape and ownership predicates unchanged; omission is preserved, not proof of runtime defaults. Only inspection implementation/spec source changed. Focused 23 PASS; harness 1400/8 PASS; regression 2424/40 PASS; TypeScript/lint/format/whitespace PASS. Updated 17-file inventory and separate spec hash are in C3.1b Plan; profile/public pin unchanged. No Docker/SQL/challenge/commit/push. Stop for review; CONNECT/MIGRATE denied, BLOCKED_LIVE_INFERENCE retained.


### B5 approved public-key rotation offline (2026-10-11)

Adapter pins only new public fingerprint 7e76f4d25f2dd3d8ea7c66c0ec95c3c0423b97d58de47c7c542bf49d04d67ed9; old key has no fallback acceptance. Two-file source scope, profile unchanged. Focused 29 PASS, harness 1402/8 PASS, regression 2426/40 PASS; TypeScript/lint/format/whitespace PASS. Updated 17 hashes in C3.1b Plan. Actual new operator signature remains untested pending separate manual real admission; no key directory, Docker/SQL/challenge/environment test/commit/push. CONNECT/MIGRATE denied, BLOCKED_LIVE_INFERENCE retained. Stop for review.


### B5 bounded failure diagnostics offline (2026-10-12)

Three allowed source files changed. Primary failure stage/code survive cleanup failures; cleanup and pass/absence conditions unchanged. Private evidence yields NOT_DISPATCHED only before the first CREATE mutation call, UNKNOWN otherwise; no HTTP dispatch assertion. Environment failure prints one sanitized summary before assertions, with UNKNOWN for absent evidence. Focused 5, harness 1407/8, regression 2431/40 PASS; TypeScript/lint/format/whitespace PASS. Updated 17 hashes in C3.1b Plan, profile/new public fingerprint unchanged. No Docker/SQL/challenge/environment test/commit/push. CONNECT/MIGRATE denied, BLOCKED_LIVE_INFERENCE retained. Stop for review; no real smoke retry.

## Dispatcher Agent deterministic offline decision slice (2026-10-12)

Implemented only four new source/spec files: `src/agent/contracts/offline-decision.schemas.ts`,
its paired spec, `src/agent/decision/offline-decision.ts`, and its paired spec, under
`dispatcher-service/`. The pure entry point `decideOfflineDispatch(input, context, clock)`
consumes trusted normalized facts and externally supplied C1 ToolEvidence. It performs
no reads, solver calls, persistence, notifications, inference or offer execution.

Scope is one STANDARD physical outbound unit, source REJECTED/RETRY_EXHAUSTED with
captured positive exhaustion counters, and one NEW_MANIFEST candidate. RETURN,
handoff, ADDON, legacy whole-order and multi-unit scope produce nonactionable advisory.
Supplied simulation must cover exactly that unit, leave none remaining, and represent
one offer and one option. Proven order/payment/cancellation/pickup/reservation failures
or actual source target exclusions produce SKIPPED; missing/UNKNOWN facts produce
advisory. Final source driver and vehicle are excluded even when explicit arrays are
empty; UUID comparisons are case-insensitive. Missing arrays are unknown, not empty.

Contracts reuse C1 identifiers, UnitRef, ToolEvidence, simulation projection, recommendation,
byte limits and server-minted context authorization. Required slice policy codes are
declared in the new contract, not inferred from existing API names. Each check is
mandatory and backed by its supplied stage evidence; duplicate/missing checks fail
closed. Evidence run/lease, aliases, identities, snapshot SHA-256 and Zod-validated
projection SHA-256 must match. Fingerprints establish consistency, not upstream truth.
The trusted adapter must verify and bind source/unit identity, target exclusions,
eligibility, routing provenance and candidate checks before supplying these facts.

Observation freshness has a conservative 120-second offline ceiling (equality is
stale). sourceUpdatedAt is required and must not follow observation; an old unchanged
source timestamp does not make a fresh read stale. Simulation clocks are ordered and
bounded by the C1 10-second cap. TTL is exactly simulationCompletedAt +120 seconds;
clock is sampled again before draft output, and less than30 seconds remaining yields
advisory. Time rollback or expired C1 execution authority is rejected. Malformed
contracts/cross-scope inputs throw validation/authorization errors, never become draft.

Public output contains aliases, bounded supplied metrics/checks, fixed generated prose
and preserved PARTIAL missingFields/allowlisted unknown constraints. No raw UUID/contact/
address/GPS is exported. PROPOSAL_DRAFT is actionable only for human review, explicitly
nonpersistent and without execution authority; it is not a stored proposal or approval.

Verification in this slice: 101 new focused tests in two suites, included in944/944
Agent tests across22 suites (843 existing tests unchanged); TypeScript --noEmit and
four-file ESLint pass. Tests include TTL boundaries and time advancement, exclusions,
unknown/malformed/stale evidence, coverage/scope, privacy and a static transitive-import
isolation assertion. These are offline policy/metadata tests, not PostgreSQL, RabbitMQ,
solver, Fleet/Order or end-to-end integration verification. Harness/Dispatcher tests
were not rerun in this slice. No production registration, source writer, migration,
dependency, Docker harness or frontend changed. RabbitMQ Event Registry: no-op.

B5 remains BLOCKED_REAL_SMOKE / UNVERIFIED: real HAPPY_PATH has not passed. The user's
handover confirms orphan network cleanup; it was not rechecked or executed here.
Human approval and BLOCKED_LIVE_INFERENCE remain. No commit/push. Stop for review;
next dependency is a separately reviewed trusted normalized-read/simulation adapter,
not automatic worker, persistence, approval or live inference activation.

## Trusted investigation projection — offline ports (2026-10-12)

Four files under dispatcher-service/src/agent/adapters define strict private raw read
contracts and an injected-port investigation adapter with focused specs. No transport,
repository, network client, worker or AppModule registration is installed. Port
composition and selection are internal server responsibilities; parsing DTOs does not
attest upstream origin. C1 server-minted execution contexts and issued reference scopes
are checked before reads and after collection. Neither the output nor a copied parsed
object grants execution authority.

The adapter derives source exclusions, STANDARD physical-unit membership, payment,
parent/unit/local cancellation, pickup, live-manifest and pending-addon overlaps,
Fleet eligibility and bidirectional pairing. Pending addon facts use newOrderIds and
minimal newOrderSnapshots; incomplete reads cannot prove absence. Legacy whole-parent
reservations block overlapping units, while legacy source stops cannot prove the
selected physical unit. Private handoff coordinates are consumed for exclusion and
never returned. Strict raw DTOs reject contacts, plates, credentials and unknown fields.

Bundle observedAt means server completion of collection. Per-source observedAt,
sourceUpdatedAt, completeness and availability are retained separately. Observation
age >=120 seconds fails closed; unchanged old source timestamps do not alone make a
fresh read stale. Fleet has no general updatedAt field, so its sourceUpdatedAt stays
null and only observation freshness is asserted. Future/source/unit timestamp conflicts
and duplicate/conflicting read evidence are rejected. No composite source version,
atomic cross-service snapshot or database ownership is claimed.

Historical retry limit is accepted only from an injected trusted retained exhausted
event matching manifest/parent/attempt and C1 arithmetic. Such an event source is not
implemented in production. When unavailable, maxRedispatchAttempts stays null and
SOURCE_EXHAUSTED stays UNKNOWN. C1 case data requires a positive limit, so the adapter
returns an ERROR case tool result rather than fabricating it; independently proven
checks remain visible in the sanitized report. C1 PARTIAL order results explicitly
declare missing ORDER_STATE and unknown mandatory checks. Private output includes the
normalized snapshot and C1 tool results; only projection is the public alias-only
report. This is not a ToolEvidence persistence envelope or a complete decision input.

Verification: 64/64 focused tests across two suites, included in1008/1008 Agent tests
across24 suites (944 existing tests retained). TypeScript --noEmit, four-file ESLint,
Prettier and whitespace checks pass. Tests use synthetic server contexts and mocked
raw ports; they do not verify real Order/Fleet/PostgreSQL/broker integration, retained
event availability, transaction isolation or current repository ownership.

Simulation remains absent: LOCATION_FRESH, CAPACITY_FIT, PACKING_FIT, ROUTING_VERIFIED
and UNIT_COVERAGE are not asserted by this adapter. Routing/location endpoints are not
called. Routing fallback provenance, nonmutating location freshness reads, historical
retry-limit provenance and future C1 evidence-envelope composition remain dependencies.
No existing decision core, business writer, entity, migration or lifecycle changed.
RabbitMQ registry: no-op. B5 remains BLOCKED_REAL_SMOKE / UNVERIFIED. Human approval,
nonpersistent/no-execution-authority output and BLOCKED_LIVE_INFERENCE remain. No
Docker/SQL, runtime broker, inference, migration, commit/push. Stop for review.
## VRP response provenance v1 — offline implementation (2026-10-12)

OptimizeVrpResponse now has optional provenance. Legacy constructors and serialization
omit it when absent; other legacy fields, null values, plans, metrics, retries and
ordering remain unchanged. Golden payloads and HTTP compatibility tests compare the
legacy body with provenance removed. The endpoint still returns HTTP 500 and the same
detail string on execution errors; traced errors additionally carry bounded provenance.
No auth enforcement was added to optimize-vrp in this component.

The service records a fresh invocation-local ContextVar trace, server UUID and UTC
execution times, SHA-256 of canonical parsed request values, actual final solver
engine/outcome, matrix sources/completeness, returned metric sources, modeled packing
outcome, input completeness and routing-ID accounting. The trace is reset in finally;
concurrent tests verify different matrix paths do not leak between invocations. A
fingerprint binds parsed values, not authentication, source freshness, original field
presence or an Agent snapshot. Request extras containing provenance, verified status,
execution IDs or shipmentUnitId do not become trusted metadata.

Matrix provenance describes the selected result path. Failed earlier solver attempts
are retained as reason codes. OSRM completeness checks solver-relevant cells, excluding
model zero-cost self/end arcs. Missing/unreachable cells, estimated matrix times and
Haversine fallback are distinguished. Returned estimatedMinutes is STILL the original
30 km/h plus handling formula, including on OR-Tools/OSRM results. The algorithm and
reported metric values were not changed to produce VERIFIED.

Quality is FAILED for fatal execution, invalid accounting/metrics or observed final
packing rejection. UNKNOWN covers absent plans, incomplete/ambiguous accounting,
unknown instrumentation/packing or incomplete inputs. Otherwise plans are DEGRADED
because returned duration is estimated. Provenance v1 cannot issue VERIFIED; its
contract rejects that unsupported quality. Physical-unit coverage is always UNKNOWN
because the existing request model has no such identity. COMPLETE coverage means all
routing inputs are accounted for exactly once, including unassigned inputs; it does
not mean all units are assigned or routes are feasible. Missing inputs yield PARTIAL;
duplicates, foreign IDs, overlap, split/reversed/missing stop pairs, inconsistent
vehicles/drivers/sequences and provable pending-stop loss yield INVALID. Ambiguous
pending/new identity overlap stays UNKNOWN. No output is repaired by these checks.

Packing metadata observes existing evaluations/repair outcomes without adding packing
algorithm calls. Repair exhaustion is recorded even when the legacy algorithm returns
the last plan. Input completeness requires explicit positive parcel/box/capacity
values, location and explicit nonnegative initial load; existing default assumptions
remain in the solver and block verification. Metadata contains no raw IDs, coordinates,
addresses, plates, credentials or exception messages. Legacy response/error fields
retain their existing behavior and are outside the provenance privacy projection.

Verification: 33 new focused tests pass. Explicit selected unittest execution totals
71 tests:64 PASS and7 SKIPPED (real OR-Tools total-capacity tests; package unavailable).
The31 existing passing tests cover fallback capacity and packing. No broad discovery,
external provider request, Docker or runtime service was run. New tests guard the
HTTP provider send boundary and assert it was never called. OR-Tools execution paths
and matrix recording are tested with mocked solver/provider seams; real OR-Tools/OSRM
integration remains UNVERIFIED. Python syntax and whitespace checks pass. Six legacy
algorithm methods also pass AST parity against HEAD after excluding instrumentation.
Black/Ruff are unavailable locally; no dependencies were installed.

Before Agent trusts this evidence, separately review internal authentication for
optimize-vrp, trusted input composition, physical-unit identity, routing duration
verification, nonmutating location freshness reads, historical exhaustion provenance,
capacity/packing facts and C1 evidence-envelope binding. This component creates no
Agent consumer or actionable proposal and changes no Dispatcher/business writer,
OSRM client, packing algorithm, reservation or offer lifecycle. RabbitMQ registry:
no-op. B5 remains BLOCKED_REAL_SMOKE / UNVERIFIED; human approval and
BLOCKED_LIVE_INFERENCE remain. No migration, SQL, broker, inference, commit/push.
Stop for review.

### B5 disposable bridge compatibility exception (2026-10-12)

Approved offline profile change: the single session-owned B5 bridge now uses `Internal: false` because Docker Engine 29.7.2 did not publish the requested localhost port on a sole internal bridge attachment. Effective `5432/tcp` publication must still be exactly one daemon-assigned `127.0.0.1` binding; all owner, marker, SQL proof, signature and cleanup checks remain. This removes outbound network isolation from the disposable PostgreSQL container. B5 HAPPY_PATH and PostgreSQL migration verification remain UNVERIFIED until separately approved real runs. No Docker mutation or PG-EXECUTION is authorized by this source change.

## Dispatcher Agent runtime integration — offline milestone (2026-10-13)

Approved AgentDecision PostgreSQL 17.11 verification is accepted; no migrations/B5/disposable harness were revisited. Dispatcher now imports an opt-in AgentModule, default off, with separate storage/producer connections and explicit no-automigration flags. Authenticated GET-only operator case/result endpoints and Gateway routing are implemented. Admin Dispatch Board uses RTK Query for stored advisories and unavailable/loading/pending states; DEMO is retained only as an existing test fixture, never a production fallback. Connection retirement/reconnect and in-flight drain are covered offline. An isolated AgentModule bootstrap avoids business AppModule startup while preparing the first advisory scenario.

Evidence: D:/KLTN/project/acceptance-evidence/agent-runtime-integration-20261013.md. Offline results: Agent/publisher 1,157 tests; Gateway auth/proxy 56; frontend 44; all relevant TypeScript compilers and backend lint pass. Optional DISPATCHER_AGENT_SERVICE_URL routes only Agent reads to an isolated host; existing business routing is preserved. Frontend Next ESLint is blocked by its existing eslint-config-next/core-web-vitals resolution failure. Real broker, IAM service credentials, read-only producer permissions and isolated target activation remain unverified/unapproved. No runtime E2E, business mutation, deployment, commit or push is claimed.
