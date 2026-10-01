package fit.iuh.se.orderservice.enums;

/** Lý do kiện quay về điểm lấy — quyết định trạng thái cuối và cách tất toán. */
public enum ReturnCause {
    /** Doanh nghiệp huỷ sau khi đã lấy hàng: hoàn xong → CANCELED, hoàn tiền giữ. */
    CANCELLATION,
    /** Tài xế giao không thành công (không có người nhận...): hoàn xong → RETURNED, thu đủ cước + phí hoàn. */
    DELIVERY_FAILED
}
