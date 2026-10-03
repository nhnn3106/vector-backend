package fit.iuh.se.orderservice.config;

import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.SlaStartRule;
import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;

/** Single versioned source for owner-approved SLA constants. */
@Getter
@Setter
@Component
@ConfigurationProperties(prefix = "sla-policy")
public class SlaPolicyProperties {
    private String policyVersion = "SLA_POLICY_V1";
    private SlaStartRule startRule = SlaStartRule.PICKUP_COMPLETED_AT;
    private int maxBusinessDeliveryAttempts = 2;
    private Tier standard = new Tier(new BigDecimal("1.5"), 20 * 60L, 10 * 60L);
    private Tier express = new Tier(new BigDecimal("1.2"), 10 * 60L, 5 * 60L);

    public Tier tier(ServiceType serviceType) {
        return serviceType == ServiceType.EXPRESS ? express : standard;
    }

    @Getter
    @Setter
    public static class Tier {
        private BigDecimal routeMultiplier;
        private long fixedBufferSeconds;
        private long gracePeriodSeconds;

        public Tier() {
        }

        public Tier(BigDecimal routeMultiplier, long fixedBufferSeconds, long gracePeriodSeconds) {
            this.routeMultiplier = routeMultiplier;
            this.fixedBufferSeconds = fixedBufferSeconds;
            this.gracePeriodSeconds = gracePeriodSeconds;
        }
    }
}
