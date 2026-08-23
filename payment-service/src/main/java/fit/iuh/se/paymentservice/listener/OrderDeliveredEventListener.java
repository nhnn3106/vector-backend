package fit.iuh.se.paymentservice.listener;

import fit.iuh.se.paymentservice.config.RabbitMQConfig;
import fit.iuh.se.paymentservice.dto.CodCollectionRequestDto;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;

@Component
@RequiredArgsConstructor
@Slf4j
public class OrderDeliveredEventListener {

    private final WalletService walletService;

    @RabbitListener(queues = RabbitMQConfig.ORDER_DELIVERED_QUEUE)
    public void handleOrderDelivered(OrderDeliveredEvent event) {
        log.info("Received OrderDeliveredEvent: {}", event);
        if (event == null || event.getDriverId() == null) {
            log.warn("Invalid OrderDeliveredEvent payload, skipping");
            return;
        }

        BigDecimal codAmount = event.getCodAmount();
        boolean isCod = "COD".equalsIgnoreCase(event.getPaymentMethod())
                || (codAmount != null && codAmount.compareTo(BigDecimal.ZERO) > 0);

        if (isCod && codAmount != null && codAmount.compareTo(BigDecimal.ZERO) > 0) {
            CodCollectionRequestDto requestDto = CodCollectionRequestDto.builder()
                    .driverId(event.getDriverId())
                    .orderId(event.getOrderId())
                    .orderCode(event.getOrderCode())
                    .amount(codAmount)
                    .notes("Event-Driven COD collection from order.delivered event")
                    .build();
            walletService.recordCodCollection(requestDto);
            log.info("Successfully recorded COD collection via RabbitMQ for driver {} amount {} (Order: {})",
                    event.getDriverId(), codAmount, event.getOrderCode() != null ? event.getOrderCode() : event.getOrderId());
        }
    }
}
