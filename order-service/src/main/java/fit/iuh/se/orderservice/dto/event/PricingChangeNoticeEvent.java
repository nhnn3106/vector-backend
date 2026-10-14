package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;
import java.util.Map;

/**
 * ai-routing-service phát ({@code pricing.change.notice}) ở từng mốc của một lịch
 * đổi bảng giá: vừa hẹn (SCHEDULED), nhắc trước (REMINDER), đã áp dụng (APPLIED),
 * đã huỷ (CANCELED). Xem {@code app/services/pricing_change_notices.py}.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class PricingChangeNoticeEvent {
    /** = scheduleId:stage — bên phát có thể gửi lại cùng một mốc. */
    private String eventId;
    private String stage;
    private String scheduleId;
    /** UPDATE hoặc RESET (về bảng giá mặc định). */
    private String action;
    /** ISO-8601, vd. 2026-11-13T00:00:00+07:00. */
    private String effectiveAt;
    private String createdAt;
    private String reason;
    private String cancelReason;
    private String replacedBy;
    private List<Change> changes;
    private List<Sample> samples;

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class Change {
        private String field;
        private String label;
        /** Số, hoặc danh sách khung giờ / bậc phụ phí (JSON thô). */
        private Object before;
        private Object after;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class Sample {
        private String label;
        private Double distanceKm;
        private String serviceType;
        private Integer hour;
        /** Phí ship gốc (chưa giảm theo hạng) theo bảng giá cũ / mới. */
        private Long before;
        private Long after;
    }

    public static final String STAGE_SCHEDULED = "SCHEDULED";
    public static final String STAGE_REMINDER = "REMINDER";
    public static final String STAGE_APPLIED = "APPLIED";
    public static final String STAGE_CANCELED = "CANCELED";

    /** Dùng khi cần đọc changes dạng Map (giá trị JSON lồng nhau). */
    @SuppressWarnings("unchecked")
    public static List<Map<String, Object>> asList(Object value) {
        return value instanceof List<?> list ? (List<Map<String, Object>>) list : List.of();
    }
}
