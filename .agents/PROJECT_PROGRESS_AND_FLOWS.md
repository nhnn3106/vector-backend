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
