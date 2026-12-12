package fit.iuh.se.orderservice.publisher;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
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

    public void publishOrderGoodsPaidChanged(fit.iuh.se.orderservice.dto.event.OrderGoodsPaidChangedEvent event) {
        log.info("Publishing goods-paid change for orderId: {}", event.getOrderId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_GOODS_PAID_CHANGED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderCancellationRequested(
            fit.iuh.se.orderservice.dto.event.OrderCancellationRequestedEvent event) {
        log.info("Publishing order cancellation request for orderId: {}", event.getOrderId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_CANCELLATION_REQUESTED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderStatusChanged(fit.iuh.se.orderservice.dto.event.OrderStatusChangedEvent event) {
        log.info("Publishing OrderStatusChangedEvent for orderId: {}, status: {}", event.getOrderId(), event.getStatus());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_STATUS_CHANGED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderDelivered(fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent event) {
        log.info("Publishing OrderDeliveredEvent for orderId: {}, orderCode: {}", event.getOrderId(), event.getOrderCode());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_DELIVERED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderReturned(fit.iuh.se.orderservice.dto.event.OrderReturnedEvent event) {
        log.info("Publishing OrderReturnedEvent for orderId: {}, driverId: {}", event.getOrderId(), event.getDriverId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_RETURNED_ROUTING_KEY,
                event
        );
    }
}
