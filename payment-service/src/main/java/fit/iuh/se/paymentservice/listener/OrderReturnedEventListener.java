package fit.iuh.se.paymentservice.listener;

import fit.iuh.se.paymentservice.config.RabbitMQConfig;
import fit.iuh.se.paymentservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor
@Slf4j
public class OrderReturnedEventListener {

    private final WalletService walletService;

    @RabbitListener(queues = RabbitMQConfig.ORDER_RETURNED_QUEUE)
    public void handleOrderReturned(OrderReturnedEvent event) {
        log.info("Received OrderReturnedEvent: {}", event);
        if (event == null || event.getDriverId() == null || event.getOrderId() == null) {
            log.warn("Invalid OrderReturnedEvent payload, skipping");
            return;
        }

        walletService.settleOrderReturn(event);
    }
}
