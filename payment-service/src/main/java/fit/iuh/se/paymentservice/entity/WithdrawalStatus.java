package fit.iuh.se.paymentservice.entity;

public enum WithdrawalStatus {
    /** Đã trừ khỏi số dư khả dụng và đang giữ, chờ kế toán duyệt. */
    PENDING,
    /** Đã chuyển khoản; tiền rời khỏi ví hẳn. */
    APPROVED,
    /** Bị từ chối; tiền giữ được trả lại số dư khả dụng. */
    REJECTED
}
