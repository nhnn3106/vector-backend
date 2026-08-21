---
name: RabbitMQ Connection Tracer
description: Hướng dẫn tiêu chuẩn để dò tìm, theo dõi và phân tích luồng sự kiện RabbitMQ (Producer và Consumer) giữa các microservices trong hệ thống.
---

# RabbitMQ Connection Tracer Skill

Skill này cung cấp quy trình chuẩn để dò tìm các kết nối RabbitMQ (exchanges, queues, routing keys, publishers, và consumers) nhằm tạo ra bức tranh tổng thể về luồng sự kiện giữa các service.

## 1. Dò tìm Event Publishers (Bên phát sự kiện)

Để tìm các nơi phát sự kiện lên RabbitMQ, hãy sử dụng công cụ `grep_search` với các từ khóa sau trên toàn bộ thư mục backend:

- Tìm các lệnh gửi message: `rabbitTemplate.convertAndSend`
- Tìm các class cấu hình/chứa từ khóa: `RabbitTemplate`

**Mục tiêu cần xác định:**
- Tên service đang phát sự kiện.
- Tên Exchange và Routing Key được sử dụng.
- Object/DTO (payload) được gửi đi.

## 2. Dò tìm Event Consumers (Bên nhận sự kiện)

Để tìm các nơi lắng nghe và nhận sự kiện từ RabbitMQ, hãy sử dụng `grep_search`:

- Tìm annotation: `@RabbitListener`
- Tìm cấu hình binding: `BindingBuilder.bind`

**Mục tiêu cần xác định:**
- Tên service đang lắng nghe sự kiện.
- Tên Queue được cấu hình trong `@RabbitListener`.
- Exchange và Routing Key mà Queue đó được bind (thông qua file cấu hình `RabbitMQConfig.java` của service đó).
- Logic xử lý chính sau khi nhận được sự kiện (cập nhật database, gửi noti, v.v.).

## 3. Phân tích cấu hình (Configuration Analysis)

Luôn luôn kiểm tra file `RabbitMQConfig.java` của cả bên phát và bên nhận để đảm bảo sự khớp nối về mặt định tuyến (Routing).

- Kiểm tra xem Queue có được tạo (`new Queue(...)`) và bind đúng vào Exchange (`new TopicExchange(...)`) với Routing Key tương ứng hay không.
- Đối chiếu Routing Key bên Publisher gửi đi với Routing Key cấu hình ở Binding bên Consumer.

## 4. Tổng hợp và Báo cáo

Sau khi dò tìm, cần tổng hợp kết quả theo định dạng sau (có thể dùng markdown table hoặc list) để báo cáo cho người dùng:

- **Sự kiện (Event / Payload):** [Tên sự kiện / DTO]
- **Routing Key:** [Routing Key]
- **Publisher (Service gửi):** [Tên service gửi] -> [Tên file/class]
- **Consumers (Các service nhận):**
  - [Tên service nhận 1] -> [Tên file/class] -> [Hành động thực hiện]
  - [Tên service nhận 2] -> [Tên file/class] -> [Hành động thực hiện]
  - *Nếu không có consumer nào, ghi rõ là KHÔNG CÓ (Unconsumed).*

## 5. Lưu ý quan trọng
- Đôi khi Routing Key hoặc Queue Name được định nghĩa ở các hằng số (constants) trong file `RabbitMQConfig`. Cần truy xuất giá trị thực tế của hằng số đó để trace chính xác.
- Nếu dự án có dùng CodeGraph (`.codegraph/`), hãy ưu tiên gọi `codegraph_explore` để trace nhanh các usages của biến hằng số thay vì chỉ dùng `grep_search`.
