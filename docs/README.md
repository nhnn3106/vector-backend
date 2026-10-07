# Vector Backend Documentation

Thư mục `docs/` là điểm vào cho tài liệu kiến trúc, contract liên service và vận hành của Vector Backend. Bộ tài liệu hướng đến developer, reviewer kiến trúc và người vận hành cần hiểu hệ thống từ source hiện tại thay vì dựa vào ghi chú triển khai lịch sử.

## Nguồn sự thật

Khi có khác biệt, sử dụng thứ tự ưu tiên sau:

1. Source code và validation đang được thực thi.
2. Database migration, `docker-compose.yml`, `.env.example` và cấu hình service.
3. Test tự động và bằng chứng runtime có thể tái lập.
4. Tài liệu trong `docs/` và README chuyên biệt của service.
5. Ghi chú tiến độ hoặc handover trong `.agents/`; đây là ngữ cảnh làm việc, không phải contract runtime độc lập.

Không suy rộng kết quả unit test thành xác nhận E2E hoặc production. Mọi tuyên bố về runtime phải ghi rõ môi trường và phạm vi đã kiểm chứng.

## Bản đồ tài liệu

| Tài liệu | Trạng thái | Mục đích |
| :--- | :--- | :--- |
| [Repository overview](../README.md) | Hiện hành | Điểm bắt đầu, thành phần hệ thống và khởi động local tối thiểu |
| [Backend architecture visual](architecture/backend-architecture.html) | Bổ trợ | Sơ đồ HTML để duyệt nhanh; source vẫn là chuẩn cuối cùng |
| `architecture/system-architecture.md` | Dự kiến ở Step 3 | Ranh giới service, data ownership, giao tiếp đồng bộ/bất đồng bộ và trust boundary |
| `architecture/core-runtime-flows.md` | Dự kiến ở Step 3 | Luồng tạo đơn, điều phối, add-on, giao nhận, sự cố, COD và offline outbox |
| `reference/service-contracts.md` | Dự kiến ở Step 3 | API, event, storage và cấu hình quan trọng giữa các service |
| `operations/local-development.md` | Dự kiến ở Step 3 | Thiết lập local, kiểm tra sức khỏe, test, chẩn đoán và giới hạn môi trường |

Các tài liệu chuyên biệt vẫn được giữ tại vị trí gần source mà chúng phục vụ:

- [Integration test scenarios](../scripts/TEST_SCENARIOS_GUIDE.md)
- [Payment migration runbook](../payment-service/MIGRATION_RUNBOOK.md)
- [Driver simulator guide](../driver-simulator/README.md)
- [AI routing VRP benchmarks](../ai-routing-service/benchmarks/vrp/README.md)

## Contract duy trì tài liệu

Tài liệu phải được cập nhật trong cùng thay đổi khi có một trong các tác động sau:

- Thêm hoặc đổi public API, internal API, Gateway route hoặc quy tắc authorization.
- Thêm hoặc đổi event name, exchange, routing key, payload, retry, idempotency hay DLQ.
- Đổi ownership dữ liệu, entity, migration, trạng thái nghiệp vụ hoặc transaction boundary.
- Đổi biến môi trường, cổng, health check, dependency hạ tầng hoặc lệnh vận hành.
- Đổi flow xuyên service làm ảnh hưởng tính nhất quán, khả năng phục hồi hoặc trải nghiệm client.

Tên class, endpoint, event, biến môi trường và trạng thái phải giữ nguyên identifier từ code. Secret, token thật, thông tin ngân hàng thật và dữ liệu định danh không được xuất hiện trong tài liệu.

## Vòng đời tài liệu

- **Hiện hành:** đã đối chiếu với source và có chủ đích sử dụng rõ ràng.
- **Bổ trợ:** hữu ích để quan sát hoặc minh họa nhưng không đủ để làm contract duy nhất.
- **Dự kiến:** đã chốt phạm vi nhưng chưa được tạo; không được trích dẫn như tài liệu hoàn tất.
- **Ngừng sử dụng:** phải xóa khi chỉ còn boilerplate, lặp lại tài liệu khác hoặc mô tả sai source. Nếu vẫn cần giá trị lịch sử, Git history là nơi truy xuất thay vì giữ một bản dễ gây hiểu nhầm trong cây source.

## Tiêu chuẩn hoàn tất

Một tài liệu được xem là hoàn tất khi:

- Mọi link tương đối đều tồn tại.
- Mọi identifier quan trọng đã được kiểm tra bằng source hoặc cấu hình.
- Giới hạn, failure mode và phần chưa kiểm chứng được nêu rõ.
- Không lặp nguyên văn contract đã có ở nơi khác nếu chỉ cần liên kết.
- `git diff --check` không phát hiện lỗi whitespace và phạm vi thay đổi không chạm business logic.
