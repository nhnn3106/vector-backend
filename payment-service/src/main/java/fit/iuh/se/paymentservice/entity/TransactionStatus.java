package fit.iuh.se.paymentservice.entity;

public enum TransactionStatus {
    PENDING,
    SUCCESS,
    FAILED,
    CANCELLED,
    /**
     * Tiền đã thật sự về tài khoản ngân hàng nhưng hệ thống không tự khớp
     * được vào ví nào (mã hết hạn, nội dung sai định dạng, thiếu phiên...).
     * Không cộng vào ví ai cả — chỉ để lại dấu vết cho ops tra soát thủ công.
     */
    NEEDS_REVIEW
}
