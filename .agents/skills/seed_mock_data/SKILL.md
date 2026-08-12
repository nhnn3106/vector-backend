---
name: seed_mock_data
description: Làm sạch và bơm dữ liệu mẫu đồng bộ cho iam-service và fleet-service.
---

# Seed mock data đồng bộ

Skill này quản lý bộ dữ liệu phát triển dùng chung giữa `iam-service` và `fleet-service`.

## Dữ liệu được tạo

- IAM: 4 role (`BUSINESS`, `DRIVER`, `SUPER_ADMIN`, `DISPATCHER`), 10 user và 10 user profile.
- IAM: 5 enterprise dùng role `BUSINESS` và 5 driver dùng role `DRIVER`.
- Fleet: 5 driver có cùng `user_id` với 5 IAM driver, 5 vehicle và 2 vehicle category.
- Mật khẩu của toàn bộ tài khoản mẫu là `123456789`.

## Cấu hình

Script đọc file `.env` tại root repository và cần các biến:

- `IAM_DB_HOST`, `IAM_DB_PORT`, `IAM_DB_NAME`, `IAM_DB_USER`, `IAM_DB_PASSWORD`.
- `FLEET_DB_HOST`, `FLEET_DB_PORT`, `FLEET_DB_NAME`, `FLEET_DB_USER`, `FLEET_DB_PASSWORD`.
- Có thể đặt `IAM_DB_SSL` hoặc `FLEET_DB_SSL`; mặc định bật SSL cho host không phải local.

Không được in password hoặc connection string chứa password ra log.

## Quy trình bắt buộc cho agent

Chạy lệnh trong `.agents/skills/seed_mock_data/scripts`:

1. Kiểm tra chính xác database đích và số dòng hiện tại:

   ```bash
   npm run check
   ```

2. Nếu chỉ cần upsert bộ seed mà không xóa dữ liệu khác:

   ```bash
   npm run seed
   ```

3. Chỉ khi người dùng yêu cầu rõ việc xóa/reset dữ liệu, chạy:

   ```bash
   npm run seed:reset
   ```

`seed:reset` là thao tác phá hủy dữ liệu. Script từ chối database hệ thống (`postgres`, `template0`, `template1`), kiểm tra đủ schema, reset trong transaction và xác minh các `user_id` driver đồng bộ trước khi commit.

Sau khi chạy, báo cáo database đích (không kèm secret), số lượng record và kết quả đồng bộ.
