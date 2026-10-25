# fresh-db-bootstrap

## Service
vector-backend/dispatcher-service

## Purpose
dispatcher-service phải khởi động được trên một Postgres trống (stack local, CI, DB demo mới)
mà không cần chạy synchronize tay hay chèn dòng vào bảng `migrations`. Hiện TypeORM 1.1 chạy
`migrationsRun` trước `synchronize`, nên migration 0003/0004 tham chiếu `manifests` khi bảng chưa có
và service retry mãi; ngược lại nếu synchronize chạy trước thì 0001/0002 lỗi `already exists`.

## API / Interface
Không đổi HTTP/AMQP. Chỉ đổi cách khởi tạo DataSource:
- Biến môi trường giữ nguyên: `TYPEORM_SYNCHRONIZE` (mặc định bật).
- `TypeOrmModule.forRoot` dùng `dataSourceFactory` thay cho `migrationsRun: true`.

## Logic
1. Tạo `DataSource` với cùng options nhưng `synchronize: false`, `migrationsRun: false`, rồi `initialize()`.
2. Nếu `TYPEORM_SYNCHRONIZE !== 'false'`: gọi `dataSource.synchronize()` trước (tạo bảng từ entity, gồm `manifests`).
3. Sau đó gọi `dataSource.runMigrations()` (transaction mặc định `all`).
4. Migration 0001 (`arrival_exception_requests`) và 0002 (`escrow_acceptance_operations` + index) dùng
   `CREATE ... IF NOT EXISTS`, vì hai bảng này cũng là entity và có thể đã được synchronize tạo ở bước 2.
   0001 thêm `CREATE EXTENSION IF NOT EXISTS "uuid-ossp"` vì dùng `uuid_generate_v4()`.
5. Nếu bước 1–3 lỗi: `destroy()` DataSource vừa mở rồi ném lỗi để cơ chế retry của Nest chạy lại.

## Dependencies
Postgres (TypeORM 1.1, @nestjs/typeorm 11). Không đụng RabbitMQ/Mongo.

## Edge cases
- DB trống: synchronize tạo bảng entity, 5 migration chạy, ghi đủ 5 dòng vào `migrations`.
- DB đã có (Neon dùng chung, các migration đã ghi): synchronize như trước, không migration nào chạy lại.
- DB đã sync nhưng chưa có dòng 0001/0002 trong `migrations` (cách vượt tay trước đây): 0001/0002 bỏ qua
  bảng/index đã có và được ghi nhận, không lỗi.
- `TYPEORM_SYNCHRONIZE=false` trên DB trống: không được hỗ trợ (0003 vẫn cần `manifests`); ghi rõ, không đổi.
- Lỗi mạng giữa chừng: DataSource bị destroy, Nest retry theo `DB_RETRY_*`.

## Tests
1. Unit: factory gọi `synchronize` trước `runMigrations` khi bật sync; không gọi `synchronize` khi tắt.
2. Unit: lỗi ở `runMigrations` → `destroy()` được gọi và lỗi được ném lại.
3. Tay: `docker compose -f docker-compose.yml -f docker-compose.local-db.yml up` trên volume trống →
   dispatcher-service healthy, bảng `migrations` có 5 dòng; restart lần hai vẫn healthy.
4. `npm test` của dispatcher-service vẫn pass.

## Notes / Constraints
Phát hiện 25/10/2026 khi chạy PR #99 trên DB local. Lỗi tương tự của order-service (Flyway V2 chạy trước
Hibernate) nằm ở spec riêng `specs/order-service/fresh-db-bootstrap.spec.md`, cần Nhân duyệt hướng.
