package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WithdrawalDecisionDto {
    /** Bắt buộc khi từ chối, để người rút biết vì sao. */
    private String rejectReason;
}
