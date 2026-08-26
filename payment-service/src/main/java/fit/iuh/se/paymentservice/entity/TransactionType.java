package fit.iuh.se.paymentservice.entity;

public enum TransactionType {
    DEPOSIT,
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
    NET_PAYOUT
}
