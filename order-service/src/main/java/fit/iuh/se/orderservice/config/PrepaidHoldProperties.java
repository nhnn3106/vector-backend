package fit.iuh.se.orderservice.config;

import jakarta.validation.constraints.Min;
import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;
import org.springframework.validation.annotation.Validated;

@Getter
@Setter
@Component
@Validated
@ConfigurationProperties(prefix = "order.prepaid-hold")
public class PrepaidHoldProperties {
    private boolean enabled = true;
    @Min(1) private int maxAttempts = 10;
    @Min(1) private int batchSize = 50;
    @Min(1000) private long retryIntervalMs = 30000;
    @Min(1000) private int requestTimeoutMs = 5000;
}
