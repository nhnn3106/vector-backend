package fit.iuh.se.orderservice.enums;

/**
 * Lý do giao thất bại do tài xế báo. Danh sách phải khớp
 * DELIVERY_FAILURE_REASONS ở dispatcher (dto/stop-status.dto.ts).
 */
public enum DeliveryFailureReason {
    RECIPIENT_UNREACHABLE("không liên lạc được người nhận"),
    RECIPIENT_RESCHEDULED("người nhận hẹn giao lại"),
    WRONG_ADDRESS("sai hoặc không tìm thấy địa chỉ"),
    RECIPIENT_REFUSED("người nhận từ chối nhận hàng"),
    OTHER("lý do khác");

    private final String label;

    DeliveryFailureReason(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }

    /** null -> "không rõ lý do"; mã lạ hoặc OTHER -> "lý do khác". */
    public static String labelOf(String raw) {
        if (raw == null) return "không rõ lý do";
        for (DeliveryFailureReason reason : values()) {
            if (reason.name().equals(raw)) return reason.label;
        }
        return OTHER.label;
    }
}
