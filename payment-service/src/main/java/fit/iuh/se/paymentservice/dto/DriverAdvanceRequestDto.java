package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverAdvanceRequestDto {
    private String driverId;
    private String manifestId;
    private String manifestCode;
    private BigDecimal tripEarnings; // Gross trip earnings
}
