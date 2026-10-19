package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.HandoffLocatedEvent;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.repositories.ShipmentUnitHandoffRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

/**
 * Điền toạ độ bàn giao do điều phối viên nhập (sự cố báo không có GPS) vào các
 * dòng {@link ShipmentUnitHandoff} còn trống, để lúc tất toán cước chia theo
 * quãng đường thay vì trả hết cho người chở cuối. Dòng đã có toạ độ giữ nguyên.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class HandoffLocatedListener {

    private final ShipmentUnitHandoffRepository shipmentUnitHandoffRepository;

    @RabbitListener(queues = RabbitMQConfig.HANDOFF_LOCATED_QUEUE)
    @Transactional
    public void handleHandoffLocated(HandoffLocatedEvent event) {
        if (event == null || event.getOrderId() == null || event.getFromDriverId() == null
                || event.getLat() == null || event.getLng() == null) {
            log.warn("Bỏ qua dispatch.handoff.located thiếu dữ liệu: {}", event);
            return;
        }
        List<ShipmentUnitHandoff> missing = shipmentUnitHandoffRepository
                .findByOrderIdAndFromDriverIdAndLatIsNull(event.getOrderId(), event.getFromDriverId());
        for (ShipmentUnitHandoff handoff : missing) {
            handoff.setLat(event.getLat());
            handoff.setLng(event.getLng());
        }
        shipmentUnitHandoffRepository.saveAll(missing);
        log.info("Đã điền điểm bàn giao ({}, {}) cho {} kiện của đơn {}.",
                event.getLat(), event.getLng(), missing.size(), event.getOrderId());
    }
}
