package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent;
import fit.iuh.se.orderservice.service.PricingChangeNotificationService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

/** Mốc của một lịch đổi bảng giá → thông báo cho DN và tài xế theo hạng. */
@Slf4j
@Component
@RequiredArgsConstructor
public class PricingChangeListener {

    private final PricingChangeNotificationService notificationService;

    @RabbitListener(queues = RabbitMQConfig.PRICING_CHANGE_QUEUE, containerFactory = "assignmentListenerFactory")
    public void onPricingChange(PricingChangeNoticeEvent event) {
        log.info("[PRICING] Nhận mốc {} của lịch đổi giá {}.", event.getStage(), event.getScheduleId());
        notificationService.notify(event);
    }
}
