---
name: storage-service-management
description: Quy trình và tiêu chuẩn quản lý DB, Controller, và Service layer cho storage-service
---
# Storage Service Management

Khi làm việc với `storage-service` (Quản lý lưu trữ file, hình ảnh, tài liệu), hãy tuân thủ các quy tắc sau:

1. **Database & Entity (DB Layer):**
   - Quản lý metadata của các file đã upload (File Metadata, URL, kích thước, định dạng).
   - Entity phải phản ánh rõ nơi lưu trữ (ví dụ: S3 bucket path, local path).

2. **Repository Layer:**
   - Lưu trữ lịch sử tải lên và siêu dữ liệu (metadata) của file.

3. **Service Layer:**
   - Chịu trách nhiệm tương tác trực tiếp với các cloud provider (như AWS S3, Cloudinary) hoặc hệ thống file cục bộ.
   - Interface tại `service`, triển khai tại `service.impl`.
   - Xử lý các logic nén ảnh, kiểm tra định dạng an toàn trước khi upload.

4. **Controller Layer:**
   - Chuyên xử lý Multipart file upload/download.
   - Cần cấu hình giới hạn dung lượng request (max-file-size) chặt chẽ.
   - Đảm bảo trả về URL truy cập hợp lệ cho client hoặc các service nội bộ.
