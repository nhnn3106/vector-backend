package fit.iuh.se.orderservice.service;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import fit.iuh.se.orderservice.client.DispatcherGateway;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Hỏi dispatcher-service kiện nào của đơn đã thật sự được lấy (điểm PICKUP
 * COMPLETED). Trạng thái kiện trong order-service chỉ là bản sao cập nhật qua
 * RabbitMQ, nên ngay sau khi tài xế bấm "đã lấy hàng" nó có thể còn
 * PICKING_UP — huỷ đơn đúng lúc đó từng bị xử lý như huỷ trước khi lấy và mất
 * điểm hoàn (BUG-01). Lỗi gọi trả về rỗng để người gọi tự quyết.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DispatcherPickupStatusClient {

    private final DispatcherGateway dispatcher;

    public Optional<CompletedPickups> completedPickups(UUID orderId) {
        if (!dispatcher.configured()) {
            return Optional.empty();
        }
        try {
            return Optional.ofNullable(dispatcher.completedPickups(orderId, CompletedPickups.class));
        } catch (Exception e) {
            log.warn("Không hỏi được dispatcher-service trạng thái lấy hàng của đơn {}: {}", orderId, e.getMessage());
            return Optional.empty();
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record CompletedPickups(boolean wholeOrder, List<UUID> unitIds) {
        public boolean covers(UUID unitId) {
            return wholeOrder || (unitIds != null && unitIds.contains(unitId));
        }
    }
}
