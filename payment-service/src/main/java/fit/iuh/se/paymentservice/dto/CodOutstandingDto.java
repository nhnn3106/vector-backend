package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * Một dòng trong bảng "COD chưa nộp" của kế toán.
 *
 * <p>Chỉ chứa số liệu tài chính. Tên và số điện thoại tài xế không nằm ở
 * payment-service; admin-web tự ghép từ danh sách tài xế của fleet-service để
 * payment-service không phải gọi chéo cho mỗi dòng.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CodOutstandingDto {

    /** Khoá ví đã chuẩn hoá — id người dùng IAM. */
    private String userId;

    /** Tiền mặt đã thu hộ nhưng chưa nộp lại. */
    private BigDecimal codHoldingBalance;

    /** Trần thu hộ; vượt là khoá. */
    private BigDecimal codLimit;

    private Boolean isCodLocked;

    /** Số dư khả dụng — cho biết tài xế có đủ tiền cấn trừ ngay hay không. */
    private BigDecimal balance;

    /** Dư nợ vay ký quỹ, để nhìn tổng nghĩa vụ của tài xế trong một dòng. */
    private BigDecimal marginLoanBalance;

    /**
     * Thời điểm của khoản thu hộ cũ nhất chưa được quyết toán.
     *
     * <p>{@code null} khi ví không có bút toán {@code COD_COLLECTED} nào sau
     * lần quyết toán gần nhất — số dư treo lại đến từ nguồn khác (điều chỉnh
     * tay, dữ liệu seed) và cần xem sổ chi tiết.
     */
    private LocalDateTime oldestUnsettledAt;
}
