package fit.iuh.se.orderservice.config;

import jakarta.validation.constraints.*;
import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;
import org.springframework.validation.annotation.Validated;
import java.math.BigDecimal;
import java.util.Map;
import java.util.TreeMap;

@Getter
@Setter
@Component
@Validated
@ConfigurationProperties(prefix = "loyalty.enterprise")
public class EnterpriseLoyaltyProperties {
    private boolean enabled = true;
    @NotEmpty private Map<@Min(1) Integer, @DecimalMin(value = "0", inclusive = false) @DecimalMax("1") BigDecimal> milestones =
            new TreeMap<>(Map.of(20, new BigDecimal("0.20"), 50, new BigDecimal("0.30"), 100, new BigDecimal("0.50")));
    @NotNull @DecimalMin("0") private BigDecimal maxVoucherAmount = new BigDecimal("50000");
    @Min(1) private int expiryDays = 30;
    @NotNull @DecimalMin(value = "0", inclusive = false) @DecimalMax("1")
    private BigDecimal minRedemptionAverageRatio = new BigDecimal("0.80");
}
