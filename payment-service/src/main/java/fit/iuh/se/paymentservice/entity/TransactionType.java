package fit.iuh.se.paymentservice.entity;

public enum TransactionType {
    DEPOSIT,
    COLLATERAL_DEPOSIT,
    /** Hoàn tiền ký quỹ về tài khoản ngân hàng của tài xế (lệnh rút nguồn COLLATERAL). */
    COLLATERAL_REFUND,
    WITHDRAWAL,
    PAYMENT,
    REFUND,
    ADVANCE_T0_DISBURSEMENT,
    // New types for Ecosystem
    GROSS_EARNING,
    PLATFORM_FEE_DEDUCTION,
    MARGIN_LOAN_DISBURSEMENT,
    MARGIN_LOAN_REPAYMENT,
    NET_PAYOUT,
    // Escrow giữ hàng của tài xế (đưa payment vào luồng đặt đơn)
    DRIVER_ESCROW_HOLD,
    DRIVER_ESCROW_REFUND,
    // Đơn COD: ký quỹ không hoàn về tài xế mà chuyển sang ví doanh nghiệp,
    // vì tài xế đã cầm tiền mặt tương đương từ khách (xem WalletService#settleOrderDelivery).
    DRIVER_ESCROW_REMITTED,
    COD_REMITTANCE_TO_BUSINESS,
    SHIPPING_FEE_PAYOUT,
    // Lịch sử: cơ chế nợ COD theo hạn mức (codHoldingBalance/codLimit/isCodLocked)
    // đã bị xoá 2026-09-03 (gộp codAmount vào declaredValue), không code nào còn
    // TẠO 3 giá trị này nữa. Vẫn phải giữ trong enum vì payment_transactions đã
    // có sẵn các dòng lịch sử mang đúng giá trị này — xoá khỏi enum làm Hibernate
    // không map được, sập cả câu truy vấn (500) mỗi khi đọc sổ giao dịch của một
    // ví từng có bút toán COD kiểu cũ, không chỉ riêng dòng đó.
    COD_COLLECTED,
    COD_SETTLEMENT,
    OVERDUE_COD_DEDUCTION,
    /**
     * Tiền Sepay báo đã về tài khoản ngân hàng thật nhưng không khớp được
     * vào ví nào — xem WalletService#recordUnmatchedTransfer (CT-15). Gắn
     * vào một ví hệ thống dùng chung, không phải ví của người chuyển tiền.
     */
    UNMATCHED_SEPAY_TRANSFER,
    /**
     * Giao thất bại do không có người nhận: thu của doanh nghiệp phí hoàn hàng,
     * và với đơn COD thu thêm cước (người nhận chưa trả) — xem
     * WalletService#settleOrderReturn. Được phép làm ví doanh nghiệp xuống âm.
     */
    RETURN_FEE_CHARGE,
    SHIPPING_FEE_CHARGE,
    /**
     * Đơn COD bàn giao giữa đường (tai nạn): trừ ví tài xế đã thu tiền mặt cước
     * ở điểm giao phần cước của tài xế chở đoạn trước — xem
     * WalletService#transferHandoffFare. Được phép làm ví xuống âm.
     */
    HANDOFF_FARE_TRANSFER,
    /** Hồ sơ thiếu/mất kiện được duyệt — xem ParcelClaimSettlementService. */
    PARCEL_CLAIM_COMPENSATION,
    PARCEL_CLAIM_FARE_REFUND,
    /** Lỗi tài xế: phần đền vượt ký quỹ còn giữ, trừ ví tài xế (được âm). */
    PARCEL_CLAIM_DEDUCTION,
    PARCEL_CLAIM_FARE_CLAWBACK,
    /** Ký quỹ của kiện thiếu lúc giao bị dùng để đền doanh nghiệp. */
    DRIVER_ESCROW_CLAIM_CONSUMED
}
