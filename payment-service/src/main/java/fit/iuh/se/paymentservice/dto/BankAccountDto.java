package fit.iuh.se.paymentservice.dto;

import jakarta.validation.constraints.NotBlank;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class BankAccountDto {
    @NotBlank(message = "Thiếu mã ngân hàng")
    private String bankCode;

    @NotBlank(message = "Thiếu tên ngân hàng")
    private String bankName;

    @NotBlank(message = "Thiếu số tài khoản")
    private String accountNumber;

    @NotBlank(message = "Thiếu tên chủ tài khoản")
    private String accountHolder;

    private Boolean isDefault;
}
