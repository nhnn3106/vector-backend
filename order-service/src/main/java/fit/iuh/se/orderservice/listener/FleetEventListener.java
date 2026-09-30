package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.AccidentConfirmedEvent;
import fit.iuh.se.orderservice.dto.event.IncidentReportedEvent;
import fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.orderservice.dto.event.OrderStatusChangedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import fit.iuh.se.orderservice.service.DeliveryOutcomeService;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.OrderRemainderCancelledEvent;
import fit.iuh.se.orderservice.service.TierService;
import static fit.iuh.se.orderservice.service.impl.OrderServiceImpl.computeTotalDeclaredValue;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Map;
import java.util.Optional;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import java.nio.charset.StandardCharsets;

@Slf4j
@Component
@RequiredArgsConstructor
public class FleetEventListener {

    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final RestTemplate restTemplate;
    private final OrderEventPublisher orderEventPublisher;
    private final DriverEscrowService driverEscrowService;
    private final JdbcTemplate jdbcTemplate;
    private final DeliveryOutcomeService deliveryOutcomeService;
    private final TierService tierService;
    // Chỉ những mốc này mới đáng để báo khách hàng; các trạng thái nội bộ
    // (ASSIGNED, PICKING_UP, PARTIALLY_*...) sẽ làm spam thông báo vô ích.
    private static final java.util.Set<OrderStatus> CUSTOMER_NOTIFIABLE_STATUSES = java.util.Set.of(
            OrderStatus.PICKED_UP, OrderStatus.IN_TRANSIT, OrderStatus.DELIVERED,
            OrderStatus.PARTIALLY_DELIVERED, OrderStatus.DELAYED, OrderStatus.RETURNING,
            OrderStatus.CANCELED);
    // Cứng "localhost" thì trong docker order-service tự gọi chính mình, không tới payment.
    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentServiceBaseUrl;
    private final SimpMessagingTemplate messagingTemplate;

    @RabbitListener(queues = RabbitMQConfig.TASK_STATUS_QUEUE)
    @Transactional
    public void handleTaskStatusChanged(TaskStatusChangedEvent event) {
        log.info("Received TaskStatusChangedEvent for orderId: {}, newStatus: {}", event.getOrderId(), event.getNewStatus());
        if (event.getOrderId() == null) {
            return;
        }

        Optional<Order> orderOpt = orderRepository.findById(event.getOrderId());
        if (orderOpt.isEmpty()) {
            log.warn("Order not found for task status update: {}", event.getOrderId());
            return;
        }

        Order order = orderOpt.get();
        // Kết quả từng điểm giao theo tài xế — nguồn xét hạng. Ghi trước khi
        // xử lý trạng thái vì một stop giao thất bại chỉ còn là DELAYED ở đơn.
        try {
            // Toạ độ điểm giao để tra mưa lúc giao (nới dung sai đúng hạn).
            deliveryOutcomeService.record(event,
                    order.getContact() != null ? order.getContact().getReceiverLat() : null,
                    order.getContact() != null ? order.getContact().getReceiverLng() : null);
        } catch (Exception e) {
            log.error("Could not record delivery outcome for task {}: {}", event.getTaskId(), e.getMessage());
        }
        OrderStatus taskStatus = mapTaskStatusToOrderStatus(event.getTaskType(), event.getNewStatus());
        if (taskStatus == null) {
            return;
        }

        // The marker participates in the same PostgreSQL transaction as the
        // order/unit projection. The unique key serializes concurrent redelivery.
        // Older publishers without eventId retain the lifecycle guard below.
        if (event.getEventId() != null && jdbcTemplate.update(
                "INSERT INTO processed_task_status_events (event_id) VALUES (?) ON CONFLICT DO NOTHING",
                event.getEventId()) == 0) {
            log.info("Ignoring replayed task event {}", event.getEventId());
            return;
        }

        // New manifests identify every physical unit.  Aggregate their states
        // into the parent order, so a unit on another vehicle cannot make the
        // entire order look delivered early.  Empty ids keep old manifests
        // readable during the migration.
        if (event.getShipmentUnitIds() != null && !event.getShipmentUnitIds().isEmpty()) {
            handleShipmentUnitTransition(order, event, taskStatus);
            return;
        }

        handleLegacyOrderTransition(order, event, taskStatus);
    }

    private void handleShipmentUnitTransition(Order order, TaskStatusChangedEvent event, OrderStatus taskStatus) {
        ShipmentUnitStatus targetUnitStatus = ShipmentUnitStatus.valueOf(taskStatus.name());
        List<ShipmentUnit> units = shipmentUnitRepository.findByIdIn(event.getShipmentUnitIds()).stream()
                .filter(unit -> unit.getOrder().getId().equals(order.getId()))
                .toList();
        if (units.isEmpty()) {
            log.warn("No shipment units from task {} belong to order {}", event.getTaskId(), order.getId());
            return;
        }

        boolean changed = false;
        boolean arrivalRecorded = false;
        for (ShipmentUnit unit : units) {
            // A return command has already taken ownership of this physical
            // unit. Delayed pickup/delivery events must not put it back on the
            // normal delivery lifecycle; only completion of RETURN can close
            // it as CANCELED.
            if (unit.getStatus() == ShipmentUnitStatus.RETURNING
                    && targetUnitStatus != ShipmentUnitStatus.RETURNING
                    && targetUnitStatus != ShipmentUnitStatus.CANCELED) {
                continue;
            }

            boolean statusAdvances = unit.getStatus() != targetUnitStatus
                    && !unit.getStatus().isTerminal()
                    && !targetUnitStatus.isLifecycleRegressionFrom(unit.getStatus());
            // Điều phối lại (vd. tài xế cũ gặp tai nạn) giao kiện cho một tài
            // xế khác nhưng thường KHÔNG đổi trạng thái kiện (kiện đã
            // IN_TRANSIT trước tai nạn thì bàn giao xong vẫn cứ là IN_TRANSIT,
            // sự kiện "bắt đầu lấy hàng" mới của tài xế thay thế thậm chí còn
            // bị coi là lùi trạng thái). Trước đây driverId chỉ được cập nhật
            // BÊN TRONG nhánh statusAdvances nên các trường hợp này không bao
            // giờ ghi nhận tài xế mới — kiện mãi mãi đứng tên tài xế đã gặp
            // sự cố dù đã có người khác cầm/giao thật sự.
            boolean driverChanges = event.getDriverId() != null
                    && !event.getDriverId().equals(unit.getDriverId());
            // "Đã đến" không đổi trạng thái kiện khi kiện đã ở đúng chặng (đến điểm
            // giao lúc kiện đã IN_TRANSIT) — trước đây vì thế bị bỏ qua như event
            // trùng và timeline không bao giờ có mốc "tài xế đã đến điểm giao".
            // Vẫn ghi một dòng DRIVER_ARRIVED; id theo eventId nên gửi lại không nhân đôi.
            boolean arrivalOnly = !statusAdvances && !driverChanges && "ARRIVED".equals(event.getNewStatus());
            if (!statusAdvances && !driverChanges && !arrivalOnly) {
                continue;
            }

            if (statusAdvances) {
                unit.setStatus(targetUnitStatus);
            }
            // Đơn có thể bị chia cho nhiều tài xế khác nhau — ghi lại đúng
            // tài xế vừa chạm tới kiện này để tất toán đúng người sau này
            // (xem ShipmentUnit#driverId), thay vì chỉ dựa vào Order#driverId
            // (chỉ còn giữ được tài xế nhận sau cùng khi đơn bị chia).
            if (driverChanges) {
                unit.setDriverId(event.getDriverId());
            }
            if (arrivalOnly) {
                arrivalRecorded = true;
            } else {
                changed = true;
            }
            // Không "advance" thì đừng ghi taskStatus vào history (vd. PICKING_UP
            // của tài xế thay thế trong khi kiện đã IN_TRANSIT) — ghi đúng trạng
            // thái hiện tại của kiện để timeline không hiện một bước lùi giả.
            OrderStatus historyStatus = statusAdvances
                    ? taskStatus
                    : OrderStatus.valueOf(unit.getStatus().name());
            orderHistoryRepository.save(OrderHistory.builder()
                    .id(historyId(event, unit.getId()))
                    .orderId(order.getId())
                    .status(historyStatus)
                    .shipmentUnitId(unit.getId())
                    .driverId(event.getDriverId())
                    .eventType(arrivalEventType(event))
                    .description(event.getNotes() != null && !event.getNotes().isBlank()
                            ? event.getNotes()
                            : statusAdvances
                                    ? "Shipment unit " + unit.getUnitCode() + " status changed to " + event.getNewStatus()
                                    : "Kiện " + unit.getUnitCode() + " được bàn giao cho tài xế khác.")
                    .evidenceImageUrl(event.getEvidenceImageUrl())
                    .updatedByUserId(event.getDriverId())
                    .build());
        }

        if (!changed) {
            if (arrivalRecorded) {
                // Chỉ báo web tải lại timeline: trạng thái đơn không đổi nên không
                // chạy tất toán và không gửi lại thông báo trạng thái cho khách.
                pushTimelineRefresh(order, event.getDriverId());
                return;
            }
            log.info("Ignoring duplicate or stale shipment-unit transition for order {}", order.getId());
            return;
        }

        shipmentUnitRepository.saveAll(units);
        List<ShipmentUnit> allOrderUnits = shipmentUnitRepository.findByOrderId(order.getId());
        OrderStatus derivedStatus = deriveOrderStatus(allOrderUnits);
        if (!order.getStatus().isTerminal()) {
            order.setStatus(derivedStatus);
            markDeliveredAt(order, derivedStatus, allOrderUnits);
        }
        settlePrepaidIfApplicable(order, derivedStatus, allOrderUnits);
        markCodCollectedIfApplicable(order, derivedStatus, allOrderUnits);
        driverEscrowLifecycle(order, derivedStatus, allOrderUnits);
        orderRepository.save(order);
        pushOrderStatus(order, derivedStatus, event.getDriverId());
    }

    private void handleLegacyOrderTransition(Order order, TaskStatusChangedEvent event, OrderStatus targetStatus) {
        if (order.getStatus() == OrderStatus.RETURNING
                && targetStatus != OrderStatus.RETURNING
                && targetStatus != OrderStatus.CANCELED) {
            log.info("Ignoring stale task transition for returning order {}", order.getId());
            return;
        }
        if (order.getStatus() == targetStatus
                || order.getStatus().isTerminal()
                || targetStatus.isLifecycleRegressionFrom(order.getStatus())) {
            log.info("Ignoring duplicate or stale task transition for order {}: {} -> {}",
                    order.getId(), order.getStatus(), targetStatus);
            return;
        }

        order.setStatus(targetStatus);
        markDeliveredAt(order, targetStatus, null);
        settlePrepaidIfApplicable(order, targetStatus, null);
        markCodCollectedIfApplicable(order, targetStatus, null);
        driverEscrowLifecycle(order, targetStatus, null);
        orderHistoryRepository.save(OrderHistory.builder()
                .id(historyId(event, null))
                .orderId(order.getId())
                .status(targetStatus)
                .driverId(event.getDriverId())
                .eventType(arrivalEventType(event))
                .description(event.getNotes() != null && !event.getNotes().isBlank()
                        ? event.getNotes()
                        : "Task " + event.getTaskId() + " status changed to " + event.getNewStatus())
                .evidenceImageUrl(event.getEvidenceImageUrl())
                .updatedByUserId(event.getDriverId())
                .build());
        orderRepository.save(order);
        pushOrderStatus(order, targetStatus, event.getDriverId());
    }

    private UUID historyId(TaskStatusChangedEvent event, UUID unitId) {
        if (event.getEventId() == null) return UUID.randomUUID();
        String identity = event.getEventId() + ":" + (unitId == null ? "order" : unitId);
        return UUID.nameUUIDFromBytes(identity.getBytes(StandardCharsets.UTF_8));
    }

    /**
     * Mốc "đã giao xong" — cả khi đơn chốt ở dạng trộn lẫn (một phần giao, phần
     * còn lại huỷ/hoàn): các tài xế đã giao kiện của mình vẫn được đánh giá, và
     * hạn 7 ngày sửa đánh giá tính từ mốc này.
     */
    /** Tài xế bấm "đã đến": trạng thái đơn không đổi, đánh dấu để web không hiểu nhầm là cảnh báo. */
    private static String arrivalEventType(TaskStatusChangedEvent event) {
        return "ARRIVED".equals(event.getNewStatus()) ? OrderHistory.DRIVER_ARRIVED : null;
    }

    private void markDeliveredAt(Order order, OrderStatus status, List<ShipmentUnit> units) {
        boolean settled = status == OrderStatus.DELIVERED
                || (status == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units));
        if (settled && order.getDeliveredAt() == null) {
            order.setDeliveredAt(java.time.LocalDateTime.now());
        }
    }

    private OrderStatus deriveOrderStatus(List<ShipmentUnit> units) {
        if (units.isEmpty()) return OrderStatus.CREATED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNING)) return OrderStatus.RETURNING;
        if (units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.CANCELED)) return OrderStatus.CANCELED;
        if (units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)) return OrderStatus.DELIVERED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)) return OrderStatus.PARTIALLY_DELIVERED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELAYED)) return OrderStatus.DELAYED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.IN_TRANSIT)) {
            return allAtLeast(units, ShipmentUnitStatus.IN_TRANSIT) ? OrderStatus.IN_TRANSIT : OrderStatus.PARTIALLY_IN_TRANSIT;
        }
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.PICKED_UP)) {
            return allAtLeast(units, ShipmentUnitStatus.PICKED_UP) ? OrderStatus.PICKED_UP : OrderStatus.PARTIALLY_PICKED_UP;
        }
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.PICKING_UP)) return OrderStatus.PICKING_UP;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.ASSIGNED)) {
            return allAtLeast(units, ShipmentUnitStatus.ASSIGNED) ? OrderStatus.ASSIGNED : OrderStatus.PARTIALLY_ASSIGNED;
        }
        return OrderStatus.CREATED;
    }

    private boolean allAtLeast(List<ShipmentUnit> units, ShipmentUnitStatus minimum) {
        return units.stream().allMatch(unit -> unitRank(unit.getStatus()) >= unitRank(minimum));
    }

    private int unitRank(ShipmentUnitStatus status) {
        return switch (status) {
            case CREATED -> 0;
            case ASSIGNED -> 1;
            case PICKING_UP -> 2;
            case PICKED_UP -> 3;
            case IN_TRANSIT -> 4;
            case DELIVERED -> 5;
            default -> -1;
        };
    }

    /**
     * Đơn coi như "xong việc" — không còn kiện nào có thể chuyển trạng thái nữa
     * — khi mọi kiện đã ở trạng thái cuối (DELIVERED/CANCELED/RETURNED), kể cả
     * khi kết quả là trộn lẫn (một phần giao, một phần trả) nên
     * {@code deriveOrderStatus} trả về PARTIALLY_DELIVERED thay vì DELIVERED
     * hay CANCELED. Trước đây chỉ 2 giá trị đó mới kích hoạt tất toán, nên đơn
     * trộn lẫn bị kẹt PARTIALLY_DELIVERED vĩnh viễn — không kiện nào còn đổi
     * được nữa (đã terminal) nhưng cũng không có gì kích hoạt hoàn ký quỹ tài
     * xế / trả phí ship / giải ngân tiền doanh nghiệp giữ. Tham số
     * {@code units} là {@code null} cho đơn legacy (không có shipmentUnits) —
     * loại đơn đó không có khái niệm "trộn lẫn" nên bỏ qua nhánh này.
     */
    private boolean allUnitsSettled(List<ShipmentUnit> units) {
        return units != null && !units.isEmpty() && units.stream().allMatch(unit -> unit.getStatus().isTerminal());
    }

    /**
     * Đơn COD không đi qua ví doanh nghiệp nên trước đây giữ nguyên UNPAID mãi
     * dù đã giao và thu tiền xong. Tài xế chỉ hoàn tất được điểm giao COD khi đã
     * thu (tiền mặt, hoặc chuyển khoản đã được webhook Sepay khớp), nên giao
     * xong = đã thu hộ: COLLECTED.
     */
    private void markCodCollectedIfApplicable(Order order, OrderStatus targetStatus, List<ShipmentUnit> units) {
        if (!"COD".equalsIgnoreCase(order.getPaymentMethod()) || !"UNPAID".equals(order.getPaymentStatus())) {
            return;
        }
        boolean deliveredOrSettled = targetStatus == OrderStatus.DELIVERED
                || (targetStatus == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units));
        if (deliveredOrSettled) {
            order.setPaymentStatus("COLLECTED");
        }
    }

    private void settlePrepaidIfApplicable(Order order, OrderStatus targetStatus, List<ShipmentUnit> units) {
        if (!"PREPAID".equals(order.getPaymentMethod())) {
            return;
        }
        // Trước đây dùng Math.abs(customerId.getMostSignificantBits()) — một hàm băm
        // mất mát, không tra ngược được và có thể đụng độ. Ví phải khoá theo đúng
        // id người dùng IAM thì cổng doanh nghiệp mới tra ra được ví của họ.
        if (order.getCustomerId() == null) {
            log.warn("Đơn {} không có customerId, bỏ qua bước đối soát tiền giữ.", order.getId());
            return;
        }
        // Đơn trộn lẫn (một phần giao, một phần trả) vẫn coi là "đã giao xong"
        // với doanh nghiệp — họ đã trả phí cho cả tuyến đường, tài xế đã chạy
        // đủ tuyến bất kể khách nhận hay từ chối từng kiện.
        boolean deliveredOrSettled = targetStatus == OrderStatus.DELIVERED
                || (targetStatus == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units));
        String walletUserId = order.getCustomerId().toString();
        try {
            String orderRefParams = "&orderId=" + order.getId() + "&orderCode=" + order.getOrderCode();
            if (deliveredOrSettled && "HELD".equals(order.getPaymentStatus())) {
                // Kiện doanh nghiệp huỷ trước khi lên xe thì không tính cước:
                // giải ngân phần còn lại, hoàn phần của các kiện đó.
                BigDecimal refund = cancelledBeforePickupShare(order, units, order.getFinalAmount());
                BigDecimal settle = order.getFinalAmount().subtract(refund);
                if (settle.compareTo(BigDecimal.ZERO) > 0) {
                    String url = paymentServiceBaseUrl + "/api/v1/payments/release?userId=" + walletUserId + "&amount=" + settle + "&action=SETTLE" + orderRefParams;
                    restTemplate.postForEntity(url, null, String.class);
                }
                if (refund.compareTo(BigDecimal.ZERO) > 0) {
                    String url = paymentServiceBaseUrl + "/api/v1/payments/release?userId=" + walletUserId + "&amount=" + refund + "&action=REFUND" + orderRefParams;
                    restTemplate.postForEntity(url, null, String.class);
                }
                order.setPaymentStatus("PAID");
            } else if (targetStatus == OrderStatus.CANCELED && "HELD".equals(order.getPaymentStatus())) {
                String url = paymentServiceBaseUrl + "/api/v1/payments/release?userId=" + walletUserId + "&amount=" + order.getFinalAmount() + "&action=REFUND" + orderRefParams;
                restTemplate.postForEntity(url, null, String.class);
                order.setPaymentStatus("REFUNDED");
            }
        } catch (Exception e) {
            log.error("Failed to process payment release for order {}: {}", order.getId(), e.getMessage());
        }
    }

    /**
     * Escrow tài xế (giữ lúc NHẬN đơn qua {@link DriverEscrowService}, xem
     * {@code OrderServiceImpl#updateOrderStatus}) độc lập với việc giữ tiền
     * PREPAID của doanh nghiệp ({@link #settlePrepaidIfApplicable}). Ở đây xử
     * lý 3 mốc phát sinh từ luồng tài xế: DELIVERED và PARTIALLY_DELIVERED đã
     * hết kiện để xử lý (tất toán theo từng tài xế, xem
     * {@link #settleDeliveryPerDriver}) và CANCELED phát sinh sau khi đã lấy
     * hàng (vd. luồng trả hàng) — huỷ trước khi lấy hàng do doanh nghiệp yêu
     * cầu đã hoàn ở {@code OrderServiceImpl#cancelOrder}, gọi lại đây vẫn an
     * toàn vì {@link DriverEscrowService#refundForCancellation} tự no-op khi
     * không còn escrow để hoàn.
     */
    private void driverEscrowLifecycle(Order order, OrderStatus targetStatus, List<ShipmentUnit> units) {
        boolean fullyDelivered = targetStatus == OrderStatus.DELIVERED;
        boolean mixedButSettled = targetStatus == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units);

        if (fullyDelivered || mixedButSettled) {
            settleDeliveryPerDriver(order, units);
        } else if (targetStatus == OrderStatus.CANCELED && order.getDriverId() != null) {
            driverEscrowService.refundForCancellation(order);
        }
    }

    /**
     * Tất toán cho từng tài xế riêng biệt — một đơn nhiều kiện có thể bị chia
     * cho nhiều tài xế khác nhau (mỗi xe chỉ chở một số kiện, xem
     * {@code splitLargeOrder}/{@code preprocessOrdersForSplitting} bên
     * dispatcher-service), nên không thể gộp chung vào
     * {@code order.getDriverId()} — trường đó chỉ còn giữ được tài xế NHẬN
     * SAU CÙNG, ghi đè tài xế nhận trước. Escrow (= declaredValue = tiền thu
     * hộ, hai khái niệm đã gộp làm một — xem payment-service#settleOrderDelivery)
     * chia 100% đúng phần declaredValue của các kiện mỗi tài xế đang/đã cầm
     * (đối xứng với lúc giữ — xem {@link ShipmentUnit#getDriverId()}), nên
     * COD tự động được chia đúng theo từng tài xế mà không cần công thức
     * riêng. Phí ship: nếu chỉ một tài xế xử lý cả đơn thì trả đủ 100%; nếu
     * nhiều tài xế thì chia theo đúng tỉ lệ declaredValue phần mỗi người đang
     * cầm trên tổng declaredValue cả đơn. Payment-service tự loại trùng lặp
     * theo (orderId, ví tài xế) nên gọi nhiều lần cho các tài xế khác nhau
     * của cùng một đơn là an toàn.
     */
    private void settleDeliveryPerDriver(Order order, List<ShipmentUnit> units) {
        BigDecimal shippingFee = order.getShippingFee() != null ? order.getShippingFee() : BigDecimal.ZERO;
        // Cước gốc trước ưu đãi hạng doanh nghiệp — tài xế được trả trên số này
        // (nền tảng chịu ưu đãi, xem payment-service CashflowAllocationService).
        // Đơn tạo trước khi có hạng không có cước gốc: coi như không có ưu đãi.
        BigDecimal baseShippingFee = order.getBaseShippingFee() != null ? order.getBaseShippingFee() : shippingFee;

        if (units == null || units.isEmpty()) {
            // Đơn legacy (không có shipmentUnits) — không có khái niệm chia
            // nhiều tài xế, giữ nguyên hành vi cũ.
            publishDeliveredEvent(order, order.getDriverId(), computeTotalDeclaredValue(order), shippingFee, baseShippingFee);
            return;
        }

        boolean perUnitDrivers = hasPerUnitDrivers(units);
        Map<UUID, List<ShipmentUnit>> unitsByDriver = units.stream()
                .filter(unit -> carrierOf(order, unit, perUnitDrivers) != null)
                .collect(Collectors.groupingBy(unit -> carrierOf(order, unit, perUnitDrivers)));

        BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);

        for (Map.Entry<UUID, List<ShipmentUnit>> entry : unitsByDriver.entrySet()) {
            UUID driverId = entry.getKey();
            BigDecimal driverDeclaredValue = entry.getValue().stream()
                    .map(this::unitDeclaredValue)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);

            int driverCount = unitsByDriver.size();
            int driverUnitCount = entry.getValue().size();
            BigDecimal driverShippingFee = driverShare(shippingFee, driverDeclaredValue, totalDeclaredValue,
                    driverUnitCount, units.size(), driverCount);
            BigDecimal driverBaseShippingFee = driverShare(baseShippingFee, driverDeclaredValue, totalDeclaredValue,
                    driverUnitCount, units.size(), driverCount);

            publishDeliveredEvent(order, driverId, driverDeclaredValue, driverShippingFee, driverBaseShippingFee);
        }
    }

    /** Đơn ghi tài xế theo từng kiện (mọi đơn hiện nay); đơn cũ thì chỉ có order.driverId. */
    private static boolean hasPerUnitDrivers(List<ShipmentUnit> units) {
        return units.stream().anyMatch(unit -> unit.getDriverId() != null);
    }

    /**
     * Tài xế đã chở kiện. Đơn ghi tài xế theo kiện thì kiện không có tài xế là
     * kiện chưa từng lên xe (huỷ khi chưa có xe, hoặc huỷ trước khi lấy — xem
     * OrderServiceImpl#cancelOrder) và không thuộc ai: không được rơi về
     * order.driverId (tài xế nhận sau cùng), nếu không người đó bị tính cả
     * tiền hàng lẫn phần cước của kiện mình không chở. Đơn cũ thì mọi kiện là
     * của order.driverId.
     */
    private static UUID carrierOf(Order order, ShipmentUnit unit, boolean perUnitDrivers) {
        if (unit.getDriverId() != null) {
            return unit.getDriverId();
        }
        return perUnitDrivers && neverCarried(unit) ? null : order.getDriverId();
    }

    /** Kiện chưa từng lên xe: còn chờ xe, hoặc bị huỷ khi chưa có / đã gỡ tài xế. */
    private static boolean neverCarried(ShipmentUnit unit) {
        return unit.getStatus() == ShipmentUnitStatus.CREATED || unit.getStatus() == ShipmentUnitStatus.CANCELED;
    }

    /**
     * Phần cước của các kiện doanh nghiệp huỷ trước khi lên xe — hoàn lại cho
     * doanh nghiệp vì không ai chở. Chia cùng tỉ lệ với {@link #driverShare}:
     * theo giá trị khai báo, không khai giá trị thì theo số kiện.
     */
    private static BigDecimal cancelledBeforePickupShare(Order order, List<ShipmentUnit> units, BigDecimal amount) {
        if (units == null || units.isEmpty() || amount == null || !hasPerUnitDrivers(units)) {
            return BigDecimal.ZERO;
        }
        List<ShipmentUnit> unowned = units.stream()
                .filter(unit -> unit.getDriverId() == null && unit.getStatus() == ShipmentUnitStatus.CANCELED)
                .toList();
        if (unowned.isEmpty()) {
            return BigDecimal.ZERO;
        }
        BigDecimal totalDeclaredValue = units.stream().map(FleetEventListener::declaredValueOf)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        if (totalDeclaredValue.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal unownedValue = unowned.stream().map(FleetEventListener::declaredValueOf)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
            return amount.multiply(unownedValue).divide(totalDeclaredValue, 2, RoundingMode.HALF_UP);
        }
        return amount.multiply(BigDecimal.valueOf(unowned.size()))
                .divide(BigDecimal.valueOf(units.size()), 2, RoundingMode.HALF_UP);
    }

    private static BigDecimal declaredValueOf(ShipmentUnit unit) {
        return unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                ? unit.getOrderItem().getDeclaredValue()
                : BigDecimal.ZERO;
    }

    /**
     * Doanh nghiệp huỷ phần kiện còn lại của đơn đã giao một phần: không còn sự
     * kiện tài xế nào tới nữa, nên chốt đơn và tất toán phần đã giao ngay (trả
     * tài xế, nộp tiền thu hộ, giải ngân / hoàn tiền giữ PREPAID). Chạy đồng bộ
     * trong transaction huỷ đơn; bên gọi lưu đơn sau đó.
     */
    @EventListener
    public void onRemainderCancelled(OrderRemainderCancelledEvent event) {
        Order order = event.order();
        List<ShipmentUnit> units = event.units();
        if (order.getStatus() != OrderStatus.PARTIALLY_DELIVERED || !allUnitsSettled(units)) {
            return;
        }
        markDeliveredAt(order, OrderStatus.PARTIALLY_DELIVERED, units);
        settlePrepaidIfApplicable(order, OrderStatus.PARTIALLY_DELIVERED, units);
        markCodCollectedIfApplicable(order, OrderStatus.PARTIALLY_DELIVERED, units);
        driverEscrowLifecycle(order, OrderStatus.PARTIALLY_DELIVERED, units);
    }

    /**
     * Phần của một tài xế trong một khoản cước của đơn: cả đơn nếu chỉ một tài
     * xế, theo tỉ lệ declaredValue nếu có, không thì theo số kiện mỗi người
     * chở. Dùng chung cho cước thực trả và cước gốc để hai số luôn chia cùng
     * một tỉ lệ. Phải khớp dispatcher-service `shippingFeeShare` — đó là số
     * phí ship app tài xế bảo thu ở điểm giao COD.
     */
    private BigDecimal driverShare(BigDecimal amount, BigDecimal driverDeclaredValue, BigDecimal totalDeclaredValue,
                                   int driverUnitCount, int totalUnitCount, int driverCount) {
        // Chở mọi kiện của đơn (kể cả kiện sau đó hoàn) thì nhận đủ. Chỉ còn
        // một tài xế nhưng có kiện huỷ trước khi lên xe thì vẫn chia theo tỉ
        // lệ — phần của kiện huỷ đã hoàn cho doanh nghiệp / không ai thu.
        if (driverCount == 1 && driverUnitCount >= totalUnitCount) {
            return amount;
        }
        if (totalDeclaredValue.compareTo(BigDecimal.ZERO) > 0) {
            return amount.multiply(driverDeclaredValue).divide(totalDeclaredValue, 2, RoundingMode.HALF_UP);
        }
        // Không kiện nào khai giá trị nên không có cơ sở chia theo
        // declaredValue — chia theo số kiện mỗi tài xế chở.
        return amount.multiply(BigDecimal.valueOf(driverUnitCount))
                .divide(BigDecimal.valueOf(totalUnitCount), 2, RoundingMode.HALF_UP);
    }

    private BigDecimal unitDeclaredValue(ShipmentUnit unit) {
        return unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                ? unit.getOrderItem().getDeclaredValue()
                : BigDecimal.ZERO;
    }

    private void publishDeliveredEvent(Order order, UUID driverId, BigDecimal declaredValue,
                                       BigDecimal shippingFee, BigDecimal baseShippingFee) {
        if (driverId == null) {
            return;
        }
        if ("COD".equalsIgnoreCase(order.getPaymentMethod()) && order.getCustomerId() == null) {
            // Do not emit a poison settlement event that payment-service would
            // mark as handled while silently skipping the remittance. Historical
            // rows require an audited owner correction before their delivery
            // event can be replayed safely.
            log.error("COD order {} has no business wallet owner; delivery remittance was not published and requires manual reconciliation.",
                    order.getId());
            return;
        }
        try {
            OrderDeliveredEvent event = OrderDeliveredEvent.builder()
                    .orderId(order.getId())
                    .orderCode(order.getOrderCode())
                    .driverId(driverId)
                    .businessUserId(order.getCustomerId())
                    .paymentMethod(order.getPaymentMethod())
                    .declaredValue(declaredValue)
                    .shippingFee(shippingFee)
                    .baseShippingFee(baseShippingFee)
                    // Chốt phí nền tảng theo hạng tài xế ngay lúc giao — hạng
                    // đổi sau đó không làm lệch khoản đã tất toán.
                    .platformFeeRate(tierService.platformFeeRateFor(driverId))
                    .deliveredAt(java.time.LocalDateTime.now())
                    .build();
            orderEventPublisher.publishOrderDelivered(event);
        } catch (Exception e) {
            log.error("Failed to publish OrderDeliveredEvent for order {} driver {}: {}", order.getId(), driverId, e.getMessage());
        }
    }

    private void pushTimelineRefresh(Order order, UUID driverId) {
        try {
            Map<String, String> payload = Map.of(
                    "orderId", order.getId().toString(),
                    "status", order.getStatus().name(),
                    "driverId", driverId != null ? driverId.toString() : "");
            messagingTemplate.convertAndSend("/topic/orders/" + order.getId(), payload);
            if (order.getCustomerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + order.getCustomerId() + "/orders", payload);
            }
        } catch (Exception e) {
            log.error("Failed to push timeline refresh for order {}: {}", order.getId(), e.getMessage());
        }
    }

    private void pushOrderStatus(Order order, OrderStatus status, UUID driverId) {
        try {
            Map<String, String> payload = Map.of(
                    "orderId", order.getId().toString(),
                    "status", status.name(),
                    "driverId", driverId != null ? driverId.toString() : "");
            messagingTemplate.convertAndSend("/topic/orders/" + order.getId(), payload);
            if (order.getCustomerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + order.getCustomerId() + "/orders", payload);
            }
        } catch (Exception e) {
            log.error("Failed to push WebSocket event for order {}: {}", order.getId(), e.getMessage());
        }
        notifyCustomerOfStatus(order, status);
    }

    /**
     * Đẩy notification cho khách hàng qua notification-service, chỉ ở những
     * mốc có ý nghĩa (xem CUSTOMER_NOTIFIABLE_STATUSES) để tránh spam mỗi
     * bước chuyển trạng thái nội bộ.
     */
    private void notifyCustomerOfStatus(Order order, OrderStatus status) {
        notifyCustomerOfStatus(order, status, describeStatusForCustomer(status));
    }

    /** Same push, with an explicit description instead of the generic per-status one — see handleAccidentConfirmed. */
    private void notifyCustomerOfStatus(Order order, OrderStatus status, String description) {
        if (order.getCustomerId() == null || !CUSTOMER_NOTIFIABLE_STATUSES.contains(status)) {
            return;
        }
        try {
            orderEventPublisher.publishOrderStatusChanged(OrderStatusChangedEvent.builder()
                    .orderId(order.getId())
                    .orderCode(order.getOrderCode())
                    .customerId(order.getCustomerId())
                    .status(status)
                    .description(description)
                    .timestamp(java.time.LocalDateTime.now())
                    .build());
        } catch (Exception e) {
            log.error("Failed to publish OrderStatusChangedEvent for order {}: {}", order.getId(), e.getMessage());
        }
    }

    private String describeStatusForCustomer(OrderStatus status) {
        return switch (status) {
            case PICKED_UP -> "Đơn hàng đã được lấy thành công.";
            case IN_TRANSIT -> "Đơn hàng đang trên đường giao.";
            case DELIVERED -> "Đơn hàng đã giao thành công.";
            case PARTIALLY_DELIVERED -> "Một phần đơn hàng đã được giao thành công.";
            case DELAYED -> "Đơn hàng đang bị trễ.";
            case RETURNING -> "Đơn hàng đang được hoàn trả.";
            case CANCELED -> "Đơn hàng đã bị huỷ.";
            default -> "Đơn hàng có cập nhật mới.";
        };
    }

    @RabbitListener(queues = RabbitMQConfig.INCIDENT_QUEUE)
    @Transactional
    public void handleIncidentReported(IncidentReportedEvent event) {
        log.info("Received IncidentReportedEvent for orderId: {}, type: {}, severity: {}",
                event.getOrderId(), event.getIncidentType(), event.getSeverity());
        if (event.getOrderId() == null) {
            return;
        }

        Optional<Order> orderOpt = orderRepository.findById(event.getOrderId());
        if (orderOpt.isEmpty()) {
            log.warn("Order not found for incident report: {}", event.getOrderId());
            return;
        }

        Order order = orderOpt.get();
        order.setStatus(OrderStatus.DELAYED);

        String historyDesc = String.format("[INCIDENT] Severity: %s, Type: %s - %s",
                event.getSeverity(), event.getIncidentType(), event.getDescription());

        OrderHistory history = OrderHistory.builder()
                .orderId(order.getId())
                .status(OrderStatus.DELAYED)
                .driverId(event.getDriverId())
                .description(historyDesc)
                .updatedByUserId(event.getDriverId())
                .build();

        orderHistoryRepository.save(history);
        orderRepository.save(order);

        // Push WS event
        try {
            Map<String, String> payload = Map.of(
                "orderId", order.getId().toString(),
                "status", OrderStatus.DELAYED.name(),
                "driverId", event.getDriverId() != null ? event.getDriverId().toString() : ""
            );
            
            messagingTemplate.convertAndSend("/topic/orders/" + order.getId(), (Object) payload);
            if (order.getCustomerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + order.getCustomerId() + "/orders", (Object) payload);
            }
        } catch (Exception e) {
            log.error("Failed to push WS event for order {}: {}", order.getId(), e.getMessage());
        }
        notifyCustomerOfStatus(order, OrderStatus.DELAYED);
    }

    /**
     * A confirmed accident (self-reported ACCIDENT, or auto-confirmed after
     * the driver app's 30s "are you OK?" window went unanswered) — separate
     * from {@link #handleIncidentReported} because that generic handler is
     * shared with low-severity incident types (BREAKDOWN, WEATHER, ...) that
     * don't need reassignment or an escrow refund, just the plain "delayed"
     * notice. dispatcher-service reassigns the not-yet-picked-up units to a
     * new driver off this same event; this only needs to reflect that on the
     * order and settle the accident driver's escrow for what they won't
     * deliver.
     */
    @RabbitListener(queues = RabbitMQConfig.ACCIDENT_CONFIRMED_QUEUE)
    @Transactional
    public void handleAccidentConfirmed(AccidentConfirmedEvent event) {
        log.warn("Received AccidentConfirmedEvent for driverId: {}, orders: {}", event.getDriverId(), event.getOrderIds());
        if (event.getOrderIds() == null || event.getOrderIds().isEmpty()) {
            return;
        }
        for (UUID orderId : event.getOrderIds()) {
            applyAccidentToOrder(orderId, event);
        }
    }

    private void applyAccidentToOrder(UUID orderId, AccidentConfirmedEvent event) {
        Optional<Order> orderOpt = orderRepository.findById(orderId);
        if (orderOpt.isEmpty()) {
            log.warn("Order not found for accident confirmation: {}", orderId);
            return;
        }

        Order order = orderOpt.get();
        if (order.getStatus().isTerminal()) {
            log.info("Order {} is already terminal ({}); accident has no impact.", order.getId(), order.getStatus());
            return;
        }

        order.setStatus(OrderStatus.DELAYED);
        orderRepository.save(order);

        orderHistoryRepository.save(OrderHistory.builder()
                .orderId(order.getId())
                .status(OrderStatus.DELAYED)
                .driverId(event.getDriverId())
                .description("[TAI NẠN] Tài xế gặp tai nạn, đơn đang được điều phối lại cho tài xế khác.")
                .updatedByUserId(event.getDriverId())
                .build());

        refundEscrowForAccidentDriver(order, event.getDriverId());

        try {
            Map<String, String> payload = Map.of(
                    "orderId", order.getId().toString(),
                    "status", OrderStatus.DELAYED.name(),
                    "driverId", event.getDriverId() != null ? event.getDriverId().toString() : ""
            );
            messagingTemplate.convertAndSend("/topic/orders/" + order.getId(), (Object) payload);
            if (order.getCustomerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + order.getCustomerId() + "/orders", (Object) payload);
            }
        } catch (Exception e) {
            log.error("Failed to push WS event for order {}: {}", order.getId(), e.getMessage());
        }

        notifyCustomerOfStatus(order, OrderStatus.DELAYED,
                "Đơn hàng gặp sự cố ngoài ý muốn với tài xế, đang được điều phối cho tài xế khác để tiếp tục giao.");
    }

    /**
     * Refunds only the accident driver's share of an order that may be split
     * across several drivers (see {@link #settleDeliveryPerDriver}) — and
     * only for units they hadn't delivered yet. {@link DriverEscrowService#refundForCancellation}
     * can't be reused here: it derives the driver from
     * {@code order.getDriverId()}, which only ever holds the last driver to
     * accept a split order.
     */
    private void refundEscrowForAccidentDriver(Order order, UUID driverId) {
        if (driverId == null) {
            return;
        }
        List<ShipmentUnit> units = shipmentUnitRepository.findByOrderId(order.getId());
        BigDecimal amount;
        if (units.isEmpty()) {
            if (!driverId.equals(order.getDriverId())) {
                return;
            }
            amount = computeTotalDeclaredValue(order);
        } else {
            amount = units.stream()
                    .filter(unit -> driverId.equals(unit.getDriverId() != null ? unit.getDriverId() : order.getDriverId()))
                    .filter(unit -> unit.getStatus() != ShipmentUnitStatus.DELIVERED)
                    .map(this::unitDeclaredValue)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
        }
        driverEscrowService.refundForDriver(order, driverId, amount);
    }

    private OrderStatus mapTaskStatusToOrderStatus(String taskType, String taskStatus) {
        if (taskStatus == null) return null;

        if ("RETURN".equalsIgnoreCase(taskType)) {
            return switch (taskStatus.toUpperCase()) {
                case "EN_ROUTE", "IN_PROGRESS", "ARRIVED" -> OrderStatus.RETURNING;
                case "SUCCESS", "COMPLETED", "CANCELLED", "CANCELED" -> OrderStatus.CANCELED;
                case "FAILED" -> OrderStatus.DELAYED;
                default -> null;
            };
        }
        
        return switch (taskStatus.toUpperCase()) {
            case "EN_ROUTE", "IN_PROGRESS" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKING_UP : OrderStatus.IN_TRANSIT;
            case "ARRIVED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKING_UP : OrderStatus.IN_TRANSIT;
            case "SUCCESS", "COMPLETED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKED_UP : OrderStatus.DELIVERED;
            case "FAILED" -> OrderStatus.DELAYED;
            case "CANCELLED", "CANCELED" -> OrderStatus.CANCELED;
            default -> null;
        };
    }
}
