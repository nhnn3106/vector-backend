package fit.iuh.se.paymentservice.listener;

import fit.iuh.se.paymentservice.config.RabbitMQConfig;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor
@Slf4j
public class OrderDeliveredEventListener {

    private final WalletService walletService;

    @RabbitListener(queues = RabbitMQConfig.ORDER_DELIVERED_QUEUE)
    public void handleOrderDelivered(OrderDeliveredEvent event) {
        log.info("Received OrderDeliveredEvent: {}", event);
        if (event == null || event.getDriverId() == null || event.getOrderId() == null) {
            log.warn("Invalid OrderDeliveredEvent payload, skipping");
            return;
        }

        walletService.settleOrderDelivery(event);
    }
}
