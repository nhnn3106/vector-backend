package fit.iuh.se.iamservice.publisher;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.message.EnterpriseCreatedMessage;
import fit.iuh.se.iamservice.outbox.OutboxWriter;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

@Slf4j
@Service
@RequiredArgsConstructor
public class EnterpriseMessagePublisher {

    private final OutboxWriter outbox;

    public void publishEnterpriseCreatedEvent(EnterpriseCreatedMessage message) {
        log.info("Publishing EnterpriseCreatedMessage for enterpriseId: {}", message.getEnterpriseId());
        // Cùng aggregate "User:<owner>" với business.created để giữ thứ tự gửi.
        outbox.enqueue(
                "User:" + message.getUserId(),
                "EnterpriseCreated",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ENTERPRISE_CREATED_ROUTING_KEY,
                message
        );
        log.info("Enqueued outbox EnterpriseCreatedMessage for enterpriseId: {}", message.getEnterpriseId());
    }
}
