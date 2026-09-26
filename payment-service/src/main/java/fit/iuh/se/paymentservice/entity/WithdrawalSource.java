package fit.iuh.se.paymentservice.entity;

/** Lệnh rút lấy tiền từ đâu trong ví. */
public enum WithdrawalSource {
    /** Số dư khả dụng (balance) - rút tiền thường, có phí. */
    BALANCE,
    /** Tiền ký quỹ (depositBalance) - hoàn ký quỹ cho tài xế, không thu phí. */
    COLLATERAL
}
