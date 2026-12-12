package fit.iuh.se.paymentservice.listener;

import fit.iuh.se.paymentservice.config.RabbitMQConfig;
import fit.iuh.se.paymentservice.dto.event.ParcelClaimDecidedEvent;
import fit.iuh.se.paymentservice.service.ParcelClaimSettlementService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor
@Slf4j
public class ParcelClaimDecidedListener {

    private final ParcelClaimSettlementService settlementService;

    @RabbitListener(queues = RabbitMQConfig.PARCEL_CLAIM_DECIDED_QUEUE)
    public void handle(ParcelClaimDecidedEvent event) {
        log.info("Received ParcelClaimDecidedEvent: {}", event);
        if (event == null || event.getClaimId() == null || event.getOrderId() == null) {
            log.warn("Invalid ParcelClaimDecidedEvent payload, skipping");
            return;
        }
        settlementService.settle(event);
    }
}
