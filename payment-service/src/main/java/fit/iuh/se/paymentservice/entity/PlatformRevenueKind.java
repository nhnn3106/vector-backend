package fit.iuh.se.paymentservice.entity;

/** Loại khoản doanh thu nền tảng trong {@link PlatformRevenueEntry}. */
public enum PlatformRevenueKind {
    /** Phần cước nền tảng giữ lại của một tài xế trong một đơn giao thành công. */
    TRIP_FEE,
    /** Như TRIP_FEE nhưng đơn giao thất bại và đã hoàn hàng (cước + phí hoàn). */
    RETURN_TRIP_FEE,
    /** Phí cố định của một lệnh rút tiền đã được duyệt. */
    WITHDRAWAL_FEE
    // Không có phí ứng T+0: chức năng đã tắt vì khoản ứng không bao giờ được
    // trừ lại, "phí" đó là nền tảng mất tiền chứ không phải doanh thu.
}
