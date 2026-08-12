package fit.iuh.se.iamservice.publisher;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.message.EnterpriseCreatedMessage;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Service;

@Slf4j
@Service
@RequiredArgsConstructor
public class EnterpriseMessagePublisher {

    private final RabbitTemplate rabbitTemplate;

    public void publishEnterpriseCreatedEvent(EnterpriseCreatedMessage message) {
        log.info("Publishing EnterpriseCreatedMessage for enterpriseId: {}", message.getEnterpriseId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ENTERPRISE_CREATED_ROUTING_KEY,
                message
        );
        log.info("Successfully published EnterpriseCreatedMessage for enterpriseId: {}", message.getEnterpriseId());
    }
}
