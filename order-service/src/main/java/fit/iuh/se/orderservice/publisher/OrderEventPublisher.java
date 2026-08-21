package fit.iuh.se.orderservice.publisher;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.OrderAssignedEvent;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Component;

@Slf4j
@Component
@RequiredArgsConstructor
public class OrderEventPublisher {

    private final RabbitTemplate rabbitTemplate;

    public void publishOrderCreated(fit.iuh.se.orderservice.dto.event.OrderCreatedEvent event) {
        log.info("Publishing OrderCreatedEvent for orderId: {}, orderCode: {}", event.getOrderId(), event.getOrderCode());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_CREATED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderAssigned(OrderAssignedEvent event) {
        log.info("Publishing OrderAssignedEvent for orderId: {}, orderCode: {}", event.getOrderId(), event.getOrderCode());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_ASSIGNED_ROUTING_KEY,
                event
        );
    }
}
