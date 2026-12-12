package fit.iuh.se.paymentservice.outbox;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** payment-service chưa bật @Scheduled ở đâu khác; OutboxRelay cần nó để quét định kỳ. */
@Configuration
@EnableScheduling
public class OutboxSchedulingConfig {
}
