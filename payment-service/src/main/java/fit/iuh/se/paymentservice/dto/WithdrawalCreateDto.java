package fit.iuh.se.paymentservice.dto;

import jakarta.validation.constraints.NotNull;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WithdrawalCreateDto {
    @NotNull(message = "Thiếu số tiền cần rút")
    private BigDecimal amount;

    /** Bỏ trống thì dùng tài khoản ngân hàng mặc định. */
    private Long bankAccountId;

    /** BALANCE (mặc định) = rút tiền thường; COLLATERAL = hoàn ký quỹ. */
    private fit.iuh.se.paymentservice.entity.WithdrawalSource source;
}
