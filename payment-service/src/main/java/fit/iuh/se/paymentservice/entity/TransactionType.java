package fit.iuh.se.paymentservice.entity;

public enum TransactionType {
    DEPOSIT,
    COLLATERAL_DEPOSIT,
    WITHDRAWAL,
    PAYMENT,
    REFUND,
    COD_COLLECTED,
    COD_SETTLEMENT,
    ADVANCE_T0_DISBURSEMENT,
    // New types for Ecosystem
    GROSS_EARNING,
    PLATFORM_FEE_DEDUCTION,
    OVERDUE_COD_DEDUCTION,
    MARGIN_LOAN_DISBURSEMENT,
    MARGIN_LOAN_REPAYMENT,
    NET_PAYOUT,
    // Escrow giữ hàng của tài xế (đưa payment vào luồng đặt đơn)
    DRIVER_ESCROW_HOLD,
    DRIVER_ESCROW_REFUND,
    COD_REMITTANCE_TO_BUSINESS,
    SHIPPING_FEE_PAYOUT
}
