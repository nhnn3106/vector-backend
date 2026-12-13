package fit.iuh.se.orderservice.publisher;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.outbox.OutboxWriter;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

@Slf4j
@Component
@RequiredArgsConstructor
/**
 * Event của đơn đi qua transactional outbox: ghi cùng transaction của người gọi,
 * OutboxRelay gửi lên broker sau khi commit. Exchange/routing key/định dạng giữ nguyên.
 */
public class OrderEventPublisher {

    private final OutboxWriter outbox;

    public void publishOrderCreated(fit.iuh.se.orderservice.dto.event.OrderCreatedEvent event) {
        log.info("Enqueue outbox OrderCreatedEvent for orderId: {}, orderCode: {}", event.getOrderId(), event.getOrderCode());
        outbox.enqueue(
                "Order:" + event.getOrderId(),
                "OrderCreated",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_CREATED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderGoodsPaidChanged(fit.iuh.se.orderservice.dto.event.OrderGoodsPaidChangedEvent event) {
        log.info("Enqueue outbox goods-paid change for orderId: {}", event.getOrderId());
        outbox.enqueue(
                "Order:" + event.getOrderId(),
                "OrderGoodsPaidChanged",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_GOODS_PAID_CHANGED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderCancellationRequested(
            fit.iuh.se.orderservice.dto.event.OrderCancellationRequestedEvent event) {
        log.info("Enqueue outbox order cancellation request for orderId: {}", event.getOrderId());
        outbox.enqueue(
                "Order:" + event.getOrderId(),
                "OrderCancellationRequested",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_CANCELLATION_REQUESTED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderStatusChanged(fit.iuh.se.orderservice.dto.event.OrderStatusChangedEvent event) {
        log.info("Enqueue outbox OrderStatusChangedEvent for orderId: {}, status: {}", event.getOrderId(), event.getStatus());
        outbox.enqueue(
                "Order:" + event.getOrderId(),
                "OrderStatusChanged",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_STATUS_CHANGED_ROUTING_KEY,
                event
        );
    }

    public void publishParcelClaimDecided(fit.iuh.se.orderservice.dto.event.ParcelClaimDecidedEvent event) {
        log.info("Enqueue outbox ParcelClaimDecided claim {} order {}", event.getClaimCode(), event.getOrderId());
        outbox.enqueue(
                "ParcelClaim:" + event.getClaimId(),
                "ParcelClaimDecided",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.PARCEL_CLAIM_DECIDED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderDelivered(fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent event) {
        log.info("Enqueue outbox OrderDeliveredEvent for orderId: {}, orderCode: {}", event.getOrderId(), event.getOrderCode());
        outbox.enqueue(
                "Order:" + event.getOrderId(),
                "OrderDelivered",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_DELIVERED_ROUTING_KEY,
                event
        );
    }

    public void publishOrderReturned(fit.iuh.se.orderservice.dto.event.OrderReturnedEvent event) {
        log.info("Enqueue outbox OrderReturnedEvent for orderId: {}, driverId: {}", event.getOrderId(), event.getDriverId());
        outbox.enqueue(
                "Order:" + event.getOrderId(),
                "OrderReturned",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.ORDER_RETURNED_ROUTING_KEY,
                event
        );
    }
}
