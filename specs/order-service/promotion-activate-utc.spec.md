# promotion-activate-utc

## Service
vector-backend/order-service

## Purpose
`PromotionIssuanceIntegrationTest.aBulkCampaignEnteredInVietnamTimeCanGrantImmediatelyAndRoundTrips` lỗi
trên máy đặt giờ Việt Nam ("Chương trình đã quá ngày kết thúc…"). Lỗi có sẵn trên develop
(đối chiếu `87877d6` và `d9affdf`, comment ở PR #100). Production không bị: bộ test chạy JVM ở múi giờ
khác production.

## API / Interface
Không đổi API. Chỉ đổi cấu hình chạy test trong `order-service/pom.xml`.

## Logic
1. Quy ước của service: mọi `LocalDateTime` (gồm `LocalDateTime.now()`) là UTC.
   `OrderServiceApplication.main()` đặt `TimeZone.setDefault(UTC)`; `VietnamTime` đổi giờ VN ↔ UTC ở biên API.
2. Test Spring (`@SpringBootTest`, `@DataJpaTest`, …) không chạy `main()`, nên JVM test dùng múi giờ máy.
   Trên máy giờ VN, `PromotionCampaignService.activate` so `endsAt` (UTC) với `LocalDateTime.now()` (giờ VN,
   lớn hơn 7 tiếng) → coi chiến dịch kết thúc sau 15 phút là đã hết hạn.
3. Sửa: cấu hình `maven-surefire-plugin` với `argLine` `-Duser.timezone=UTC` để JVM test cùng múi giờ với
   production. Không đổi code chính (đổi từng `LocalDateTime.now()` sang `now(ZoneOffset.UTC)` là thay đổi
   rộng hơn, không cần khi quy ước JVM = UTC đã có).

## Dependencies
Maven Surefire (phiên bản do spring-boot-starter-parent quản lý).

## Edge cases
- Máy dev/CI đặt UTC: không đổi hành vi.
- Chạy test từ IDE không qua Maven: vẫn dùng giờ máy; ghi chú ở comment trong pom.
- Test cố ý dùng giờ VN (`VietnamTime.ZONE`) vẫn tính đúng vì gọi zone tường minh.

## Tests
1. Máy đặt giờ VN: `./mvnw test -Dtest=PromotionIssuanceIntegrationTest` → 15/15 pass.
2. Cùng lệnh với `TZ=UTC` (giả lập CI) → 15/15 pass.
3. `./mvnw test` toàn bộ order-service → không còn lỗi.

## Notes / Constraints
Phát hiện 25/10/2026 khi kiểm PR #100 (fresh-db-bootstrap).
