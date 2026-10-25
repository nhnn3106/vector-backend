# fresh-db-bootstrap

> Trạng thái: **ĐÃ DUYỆT (Nhân, 25/10/2026): phương án A, dự phòng C.** Kiểm trên bản sao Neon ở local
> trước; nếu V0 không được bỏ qua sạch trên DB đã baseline 0 thì chuyển sang C.

## Service
vector-backend/order-service

## Purpose
order-service phải khởi động được trên một Postgres trống (stack local `docker-compose.local-db.yml`,
CI, DB demo mới) mà không cần áp tay V1–V13 bằng psql, và không được làm hỏng các DB đã chạy
V1–V13 (Neon dùng chung, EC2).

### Hiện trạng (develop, 25/10/2026)
- `spring.jpa.hibernate.ddl-auto=update`, `spring.flyway.baseline-on-migrate=true`, `baseline-version=0`.
- Spring Boot chạy Flyway **trước** Hibernate. Trên schema trống, Flyway không baseline (schema rỗng)
  mà chạy từ V1; `V2__cancellation_policy_contract.sql` `ALTER TABLE shipment_units` khi bảng chưa có → app chết.
- Bảng Flyway phụ thuộc mà chỉ Hibernate tạo: `orders` (FK của V3 `order_create_operations`, ...),
  `shipment_units` (V2, V9 ...). Cần rà đủ khi implement (`grep -E "ALTER TABLE|REFERENCES|UPDATE"`).
- Tắt Flyway (`SPRING_FLYWAY_ENABLED=false`) thì thiếu bảng chỉ Flyway tạo (vd `fee_policy_schedules` V11)
  → `POST /orders` trả 500. Bật lại Flyway sau khi Hibernate đã tạo bảng thì V3/V5 `CREATE TABLE` trùng
  bảng entity (`order_create_operations`, `prepaid_hold_intents`, ...) → lỗi `already exists`.

### Ràng buộc cứng
- **Không sửa nội dung V1–V13.** Flyway lưu checksum từng file; sửa nội dung (kể cả thêm `IF NOT EXISTS`)
  làm `validate` fail ở lần khởi động tiếp theo trên mọi DB đã chạy chúng (Neon, EC2) → order-service
  production không lên. (Khác TypeORM của dispatcher: TypeORM không lưu checksum.)
- Không đổi `baseline-version` của DB đang chạy.

## API / Interface
Không đổi HTTP/AMQP. Chỉ thêm file trong `src/main/resources/db/migration/` (hoặc callback) và có thể một
thuộc tính `spring.flyway.*`. Phương án: A (`V0__baseline_hibernate_tables.sql`), dự phòng C.

## Phương án

### A. `V0__baseline_hibernate_tables.sql` (CREATE TABLE IF NOT EXISTS)
Tạo `orders`, `shipment_units`, ... ở dạng tối thiểu đủ cho V1–V13 chạy; Hibernate `update` bổ sung cột còn lại.
- DB trống: không có baseline → Flyway chạy V0, V1…V13 theo thứ tự. ✔
- DB cũ: lịch sử có dòng BASELINE version 0. V0 trùng version baseline → theo tài liệu Flyway sẽ được coi là
  `BELOW_BASELINE`/bỏ qua, không chạy và không làm `validate` fail. **Phải kiểm thực tế** (bên dưới) vì
  hành vi khi version *bằng* baseline phụ thuộc phiên bản Flyway; nếu Flyway báo "resolved migration not
  applied" hoặc trùng version thì phương án này không dùng được.
- Ưu: không đụng file cũ, không cấu hình thêm, chỉ chạy một lần. Nhược: phải giữ V0 khớp đủ với entity
  (thiếu cột NOT NULL mà V2+ cần → lỗi); hai nguồn định nghĩa bảng (V0 và entity).

### B. Version giữa (vd `V0_1__...`) + `spring.flyway.out-of-order=true`
- DB cũ: V0_1 < V13 đã chạy → chỉ được áp nếu bật out-of-order; khi đó nó **chạy trên DB cũ** (IF NOT EXISTS
  nên vô hại về bảng, nhưng có ghi một dòng vào `flyway_schema_history` của Neon/EC2).
- Ưu: không phụ thuộc hành vi "bằng baseline". Nhược: out-of-order bật vĩnh viễn che lỗi đặt version sai
  về sau; ghi vào DB production.

### C. Callback `beforeMigrate.sql` (hoặc Java `Callback`)
Chạy mọi lần migrate, trước mọi migration; nội dung `CREATE TABLE IF NOT EXISTS ...`.
- Ưu: không có version, không checksum, không đụng lịch sử. Nhược: chạy mỗi lần khởi động trên cả production
  (phải tuyệt đối idempotent, không ALTER); dễ bị quên khi entity đổi; khó thấy trong lịch sử.

### D. `R__` (repeatable migration)
Repeatable chạy **sau** mọi versioned migration → không giải quyết được V2 cần bảng trước. Loại.

### E. Bỏ `ddl-auto=update`, để Flyway sở hữu toàn bộ schema (V14 baseline đầy đủ + `ddl-auto=validate`)
Đúng nhất về lâu dài nhưng là thay đổi chiến lược lớn, rủi ro cao ở giai đoạn cuối KLTN; ngoài phạm vi
fix này, chỉ ghi để Nhân cân nhắc.

**Đề xuất của người viết spec:** A nếu bước kiểm xác nhận V0 được bỏ qua sạch trên DB đã baseline 0;
nếu không, C.

## Logic (phương án A)
1. Thêm `V0__baseline_hibernate_tables.sql`: `CREATE TABLE IF NOT EXISTS` cho từng bảng entity mà V1–V13
   ALTER/REFERENCES/UPDATE, với PK + đúng các cột mà V1–V13 dùng (kiểu khớp entity).
2. Không sửa V1–V13, không đổi `application.properties`.
3. Hibernate `update` chạy sau Flyway, thêm phần cột/bảng còn lại như hiện nay.

## Cách kiểm trên Neon mà không ghi dữ liệu
1. Chỉ đọc: `SELECT installed_rank, version, type, script, checksum, success FROM flyway_schema_history
   ORDER BY installed_rank;` → xác nhận dòng `BASELINE` version `0` (hoặc không có, nếu Neon được migrate
   từ trống) và V1–V13 thành công.
2. Dump schema + lịch sử về local: `pg_dump --schema-only` và `pg_dump --data-only -t flyway_schema_history`
   từ Neon (chỉ đọc), restore vào Postgres local.
3. Trên bản local: chạy `mvn flyway:info` / khởi động order-service có V0 trỏ vào DB local → kỳ vọng V0 hiện
   `Below Baseline`/`Ignored`, `validate` pass, không có dòng mới trong `flyway_schema_history`.
4. Không chạy `flyway:migrate`/`repair` hay khởi động service bản mới trực tiếp vào Neon trước khi bước 3 pass.

## Kết quả kiểm (25/10/2026)
- Postgres 16 trống: Flyway chạy V0→V13, Hibernate bổ sung phần còn lại, app khởi động.
- Giả lập DB cũ (thay dòng V0 bằng `BASELINE` version 0): `Successfully validated 15 migrations`,
  không migration nào chạy, `flyway_schema_history` không đổi (so md5 trước/sau). → Chọn A, không cần C.
- Neon (SELECT chỉ đọc, `default_transaction_read_only=on`): dòng 1 là `BASELINE` version 0, đã chạy tới V7.
  V8–V13 còn chờ, sẽ chạy như hiện nay khi deploy, không liên quan V0.

## Dependencies
Postgres, Flyway (spring-boot-starter-flyway + flyway-database-postgresql), Hibernate `ddl-auto=update`.

## Edge cases
- DB trống: V0→V13 chạy, Hibernate bổ sung; `POST /orders` qua gateway trả 201.
- DB cũ đã baseline 0 (Neon/EC2): không migration nào chạy, `validate` pass, không đổi lịch sử.
- DB local đã vượt lỗi bằng tay (Flyway tắt + psql V1–V13, không có `flyway_schema_history`): schema không
  rỗng → `baseline-on-migrate` tạo baseline 0 rồi chạy V1… → **trùng bảng**. Cách xử lý: xoá volume local
  (chỉ local) — ghi vào README local-db.
- Entity thêm cột NOT NULL mà V0 không có: Hibernate `update` tự thêm; V0 chỉ cần cột Flyway dùng.

## Tests
1. Postgres trống + `docker compose -f docker-compose.yml -f docker-compose.local-db.yml up` → order-service
   healthy, `flyway_schema_history` có V0..V13, `POST /orders` qua gateway → 201.
2. Restore schema + lịch sử Neon về local → khởi động bản mới → healthy, lịch sử không đổi (diff trước/sau rỗng).
3. Khởi động lần hai trên DB của test 1 → không migration nào chạy.
4. `mvn test` của order-service vẫn pass.

## Notes / Constraints
Phát hiện 25/10/2026 khi chạy PR nhnn3106/vector-backend#99 trên DB local. Spec dispatcher tương ứng:
`specs/dispatcher-service/fresh-db-bootstrap.spec.md` (đã sửa ở cùng branch).
