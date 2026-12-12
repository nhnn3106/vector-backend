package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.event.OrderGoodsPaidChangedEvent;
import fit.iuh.se.orderservice.dto.request.UpdateGoodsPaidRequest;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.math.BigDecimal;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Sửa cờ "Đã thanh toán" sau khi đã tạo đơn (người nhận trả tiền hàng muộn).
 * Chỉ sửa được khi CHƯA kiện nào được lấy lên xe: sau đó tài xế đã cầm hàng
 * theo số tiền cần thu cũ. Giá khai không đổi nên ký quỹ đang giữ không đổi;
 * tiền thu/hoàn lúc giao tự tính theo cờ mới (CodCollectionContractService,
 * FleetEventListener).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GoodsPaidService {

    /** Trạng thái kiện còn sửa được: chưa lên xe. */
    private static final Set<ShipmentUnitStatus> EDITABLE_UNIT_STATUSES =
            EnumSet.of(ShipmentUnitStatus.CREATED, ShipmentUnitStatus.ASSIGNED, ShipmentUnitStatus.PICKING_UP);

    private final EntityManager entityManager;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final OrderEventPublisher orderEventPublisher;

    /**
     * @param owner người gọi phải là chủ đơn; {@code null} = admin thao tác thay.
     */
    @Transactional
    public Order update(UUID orderId, UUID owner, UpdateGoodsPaidRequest request) {
        // Khoá dòng đơn để không chạy đua với sự kiện lấy hàng.
        Order order = entityManager.find(Order.class, orderId, LockModeType.PESSIMISTIC_WRITE);
        if (order == null) {
            throw new ResourceNotFoundException("Order not found with ID: " + orderId);
        }
        if (owner != null && !owner.equals(order.getCustomerId())) {
            throw new ForbiddenException("You may only edit your own order.");
        }
        if (order.getStatus() != null && order.getStatus().isTerminal()) {
            throw new ConflictException("Đơn đã kết thúc, không sửa được trạng thái thanh toán tiền hàng.");
        }
        List<ShipmentUnit> units = shipmentUnitRepository.findByOrderId(orderId);
        if (units.stream().anyMatch(unit -> !EDITABLE_UNIT_STATUSES.contains(unit.getStatus())
                && unit.getStatus() != ShipmentUnitStatus.CANCELED)) {
            throw new ConflictException("Đơn đã lấy hàng, không sửa được trạng thái thanh toán tiền hàng.");
        }

        Map<UUID, OrderItem> itemsById = order.getItems() == null ? Map.of()
                : order.getItems().stream().collect(Collectors.toMap(OrderItem::getId, Function.identity()));
        int changed = 0;
        for (UpdateGoodsPaidRequest.Item edit : request.getItems()) {
            OrderItem item = itemsById.get(edit.getItemId());
            if (item == null) {
                throw new BadRequestException("Quy cách " + edit.getItemId() + " không thuộc đơn này.");
            }
            boolean paid = Boolean.TRUE.equals(edit.getGoodsPaid());
            if (GoodsCollection.goodsPaid(item) != paid) {
                item.setGoodsPaid(paid);
                changed++;
            }
        }
        if (changed == 0) {
            return order;
        }

        BigDecimal total = GoodsCollection.computeTotalCodValue(order);
        orderHistoryRepository.save(OrderHistory.builder().orderId(orderId).status(order.getStatus())
                .description("Doanh nghiệp cập nhật kiện đã thanh toán tiền hàng — tiền hàng cần thu: "
                        + total.stripTrailingZeros().toPlainString() + "đ")
                .updatedByUserId(owner != null ? owner : order.getCustomerId())
                .build());

        Map<UUID, BigDecimal> unitCodValues = new LinkedHashMap<>();
        units.forEach(unit -> unitCodValues.put(unit.getId(), GoodsCollection.codValue(unit)));
        OrderGoodsPaidChangedEvent event = OrderGoodsPaidChangedEvent.builder()
                .orderId(order.getId())
                .orderCode(order.getOrderCode())
                .unitCodValues(unitCodValues)
                .totalCodValue(total)
                .build();
        Runnable publish = () -> {
            try {
                orderEventPublisher.publishOrderGoodsPaidChanged(event);
            } catch (Exception e) {
                log.error("Không phát được order.goods-paid.changed cho đơn {}: {}", orderId, e.getMessage());
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    publish.run();
                }
            });
        } else {
            publish.run();
        }
        return order;
    }
}
