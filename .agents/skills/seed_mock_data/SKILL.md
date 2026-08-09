---
name: seed_mock_data
description: Bơm dữ liệu mẫu cho iam-service và fleet-service
---

# Hướng dẫn Bơm dữ liệu mẫu (Mock Data Seeder)

Kỹ năng này giúp AI hoặc người dùng có thể tự động tạo ra một bộ dữ liệu mẫu (mock data) đồng bộ giữa hai service `iam-service` và `fleet-service`.

## Cấu trúc dữ liệu
Script sẽ tự động tạo:
1. Một **User** (Role Freelancer Driver) và một **UserProfile** trong database của `iam-service`. Lấy được `user_id`.
2. Một **Vehicle Category** (Xe máy).
3. Một **Driver Profile** sử dụng `user_id` ở trên và một **Vehicle** liên kết với tài xế đó, lưu vào database của `fleet-service`.

## Cách sử dụng (cho AI)

Khi User yêu cầu "Hãy bơm dữ liệu mẫu", "Tạo mock data", AI cần làm các bước sau:
1. Đảm bảo file cấu hình `.env` của hệ thống đã đúng (script dùng `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`).
2. Mở terminal và chuyển hướng vào thư mục script của skill này:
   ```bash
   cd c:\Users\NHAN\Projects\vector\vector-backend\.agents\skills\seed_mock_data\scripts
   ```
3. Chạy lệnh cài đặt thư viện (nếu chưa cài):
   ```bash
   npm install
   ```
4. Thực thi file seeder:
   ```bash
   npm run seed
   ```
5. Đọc log kết quả và báo cáo lại cho người dùng.

> Chú ý: Script này dùng raw SQL `INSERT` trực tiếp qua thư viện `pg`. Đảm bảo database đang chạy (Docker hoặc Localhost) và cấu hình mật khẩu đúng trong `.env`.
