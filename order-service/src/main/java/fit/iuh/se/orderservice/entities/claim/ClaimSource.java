package fit.iuh.se.orderservice.entities.claim;

public enum ClaimSource {
    /** Tài xế bấm "Giao thiếu" — tự mở. */
    DRIVER_DECLARED,
    /** Doanh nghiệp báo sau khi giao (≤ 24 giờ). */
    BUSINESS,
    /** Người nhận báo qua trang tra cứu; chỉ là tín hiệu tới khi DN xác nhận. */
    RECIPIENT,
    /** DN phản đối việc tài xế khai "shop giao thiếu" lúc lấy hàng (≤ 24 giờ). */
    PICKUP_DISPUTE
}
