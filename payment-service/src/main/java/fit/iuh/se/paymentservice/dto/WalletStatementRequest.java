package fit.iuh.se.paymentservice.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.util.List;

/**
 * order-service hỏi phần "đối soát ví" của bảng kê đối soát doanh nghiệp.
 * Mốc thời gian là ISO-8601 instant (vd. {@code 2026-09-30T17:00:00Z}) để hai
 * service không phải đoán múi giờ của nhau.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WalletStatementRequest {
    /** Id người dùng IAM chủ ví (= customerId của đơn). */
    @NotBlank
    private String userId;

    /** Đầu kỳ, gồm. */
    @NotBlank
    private String from;

    /** Cuối kỳ, không gồm. */
    @NotBlank
    private String to;

    /** Các đơn trong bảng kê cần tổng hợp sổ theo đơn (mọi thời điểm). */
    @Size(max = 20000)
    private List<String> orderIds;
}
