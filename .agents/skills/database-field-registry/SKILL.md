---
name: database-field-registry
description: Quản lý và thay đổi schema/database field của Vector Backend. Dùng khi tạo, đổi tên, xoá, tách/gộp bảng hoặc cột; thêm entity/schema/model/migration; sửa kiểu dữ liệu, enum, constraint, quan hệ, index; hoặc cần giải thích ý nghĩa và quyền sở hữu dữ liệu của IAM, Fleet, Order, Payment, Dispatcher hay Location service. Tra cứu registry trước khi triển khai để tránh cột trùng nghĩa, sai owner hoặc sai định dạng dữ liệu.
---

# Database Field Registry

Đọc [database-field-registry.md](references/database-field-registry.md) trước khi thay đổi dữ liệu persistent. Đây là data dictionary theo source hiện tại, không phải hợp đồng cho phép truy cập chéo database.

## Quy trình bắt buộc

1. Xác định **service owner** và bảng/collection trước. Chỉ service owner được ghi dữ liệu gốc; service khác chỉ giữ `*_id` tham chiếu hoặc projection có lý do nghiệp vụ rõ ràng.
2. Tra cứu phần `Canonical concepts` và bảng của service trong registry. So sánh theo **nghĩa nghiệp vụ**, không chỉ theo tên. Ví dụ `user_id` và `driver_id` không thay thế được nhau; `status` của từng bảng là enum/state machine riêng.
3. Trước khi thêm field, kiểm tra theo thứ tự: có field hiện hữu phù hợp không; có thể mở rộng field đó không; có phải projection/snapshot từ owner khác không. Nếu hai field cùng lưu một sự thật nghiệp vụ trong cùng bounded context, dừng và hợp nhất thiết kế thay vì thêm cột mới.
4. Ghi rõ cho field mới: table/collection, tên property và tên column/key, type và đơn vị, nullable/default, allowed values/constraint, owner, ý nghĩa, lifecycle và nguồn đồng bộ nếu là projection.
5. Cập nhật registry **trong cùng thay đổi** với entity/schema, migration và event/API DTO liên quan. Nếu không thể xác định nghĩa hoặc owner, không tự đặt tên hay tạo cột; yêu cầu quyết định nghiệp vụ.
6. Xác minh bằng source/migration thực tế sau khi sửa. Không đoán tên column do ORM tự suy ra, kiểu identifier, enum hoặc số tiền.

## Quy tắc chống trùng và sai nghĩa

- Mỗi khái niệm có một owner: `users` là danh tính, `enterprises` là doanh nghiệp, `drivers` trong IAM là KYC, `drivers` trong Fleet là projection vận hành, `orders` là đơn hàng, `wallets` là số dư kế toán, `manifests` là kế hoạch điều phối, `location_histories` là lịch sử vị trí.
- Không dùng các cột tên chung (`name`, `type`, `data`, `value`, `metadata`, `status`) cho nghĩa mới. Dùng tên có ngữ cảnh; các cột chung đã tồn tại chỉ được dùng đúng nghĩa ghi trong registry.
- Không nhân bản PII hoặc số dư để tiện đọc. Tham chiếu bằng ID, gọi API/event của owner, hoặc ghi projection có owner/source/độ mới rõ ràng.
- Mọi ID xuyên service là **logical reference**, không là foreign key xuyên database. Giữ nguyên loại ID đã định nghĩa trong bảng; không giả định `Long` và `UUID` có thể thay thế nhau.
- Không đổi tên hoặc tái sử dụng giá trị enum/status. Thêm trạng thái phải cập nhật enum/state transition, API/event consumer và registry.
- Dữ liệu tiền dùng `BigDecimal` / `numeric(19,2)` theo field hiện hữu, không `float`; toạ độ dùng WGS84 với `lat`/`lng` riêng, còn Mongo GeoJSON dùng `[longitude, latitude]`; thời gian giữ nguyên semantic (`Instant`, `LocalDateTime`, `timestamp with time zone`).
- Không lưu secret, token, mật khẩu thô hoặc connection string trong entity, registry hay event payload.

## Phân biệt dữ liệu hợp lệ trông có vẻ trùng

Các bản sao sau được phép nhưng **không được xem là nguồn gốc thứ hai**:

| Cặp dữ liệu | Lý do | Quy tắc |
| --- | --- | --- |
| IAM `drivers` và Fleet `drivers` | KYC vs. vận hành điều phối | Fleet đồng bộ qua `user_id`; không ghi ngược KYC vào IAM. |
| Order `customer_id`, Fleet/Dispatcher `driver_id`/`vehicle_id` | Logical reference sang bounded context khác | Không tạo FK xuyên service; chỉ xác minh theo API/event owner. |
| Dispatcher `manifest_stops` và Order contact/item | Snapshot tối ưu hoá route | Không dùng snapshot để thay thế chi tiết đơn hàng gốc. |
| Dispatcher add-on offer JSONB | Đề xuất chưa được chấp nhận | Không ghi đè active manifest trước khi driver chấp nhận. |
| `created_at`/`updated_at` ở nhiều bảng | Audit lifecycle của từng record | Không suy diễn thời điểm nghiệp vụ từ audit timestamp. |

## Checklist trước khi hoàn tất

- [ ] Không có cột khác cùng nghĩa trong cùng service/table.
- [ ] Owner, nguồn dữ liệu và quan hệ ID đã xác định.
- [ ] Type, đơn vị, precision, null/default và enum/constraint đã xác định từ source.
- [ ] Thay đổi API/event, index và migration cần thiết đã được rà soát.
- [ ] `references/database-field-registry.md` đã cập nhật và còn khớp source.
- [ ] Không thay đổi nhầm bảng cùng tên giữa IAM `drivers` và Fleet `drivers`.

## Cách cập nhật registry

Ghi một row cho từng field persistent. Đánh dấu rõ `Source` nếu field là column/key khai báo trực tiếp hay do ORM mapping mặc định. Khi chưa có migration/schema materialized để xác nhận tên DB cuối cùng, ghi property nguồn và không khẳng định tên physical column suy diễn.

Mỗi row mới cần một mô tả có thể kiểm chứng: không chỉ “trạng thái”, mà là “trạng thái xử lý incident; `REPORTED | PROCESSING | RESOLVED`”. Với JSON/JSONB, liệt kê cấu trúc và vòng đời payload, không ghi “dữ liệu JSON” chung chung.
