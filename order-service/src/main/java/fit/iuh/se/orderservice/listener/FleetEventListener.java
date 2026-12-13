package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.service.GoodsCollection;
import fit.iuh.se.orderservice.client.PaymentGateway;
import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.AccidentConfirmedEvent;
import fit.iuh.se.orderservice.dto.event.IncidentReportedEvent;
import fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.orderservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.orderservice.dto.event.OrderStatusChangedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.enums.DeliveryFailureReason;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ReturnCause;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.enums.PickupProgress;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import fit.iuh.se.orderservice.realtime.OrderRealtimeEvent;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitHandoffRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import fit.iuh.se.orderservice.service.DeliveryOutcomeService;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.HandoffFareSplit;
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

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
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
    private final PaymentGateway paymentGateway;
    private final OrderEventPublisher orderEventPublisher;
    private final DriverEscrowService driverEscrowService;
    private final JdbcTemplate jdbcTemplate;
    private final DeliveryOutcomeService deliveryOutcomeService;
    private final TierService tierService;
    private final ShipmentUnitHandoffRepository shipmentUnitHandoffRepository;
    // Chỉ những mốc này mới đáng để báo khách hàng; các trạng thái nội bộ
    // (ASSIGNED, PICKING_UP, PARTIALLY_*...) sẽ làm spam thông báo vô ích.
    private static final java.util.Set<OrderStatus> CUSTOMER_NOTIFIABLE_STATUSES = java.util.Set.of(
            OrderStatus.PICKED_UP, OrderStatus.IN_TRANSIT, OrderStatus.DELIVERED,
            OrderStatus.PARTIALLY_DELIVERED, OrderStatus.DELAYED, OrderStatus.RETURNING,
            OrderStatus.RETURNED, OrderStatus.CANCELED);
    /** Phí hoàn = tỉ lệ × cước phần kiện hoàn — thu thêm của doanh nghiệp, trả cho tài xế. */
    @Value("${app.return-fee-rate:0.5}")
    private BigDecimal returnFeeRate;
    private final OrderRealtimeNotifier orderRealtimeNotifier;
    // Không qua constructor: test dựng listener bằng mock/constructor không cần biết tới nó.
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private org.springframework.context.ApplicationEventPublisher applicationEventPublisher;
    /** Phí hoàn theo chính sách phí chốt trên đơn; thiếu (test) thì dùng app.return-fee-rate. */
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private fit.iuh.se.orderservice.service.feepolicy.FeePolicyService feePolicyService;
    /** Hồ sơ thiếu kiện (giao thiếu tự mở hồ sơ); thiếu (test) thì bỏ qua. */
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    @org.springframework.context.annotation.Lazy
    private fit.iuh.se.orderservice.service.claim.ParcelClaimService parcelClaimService;

    @RabbitListener(queues = RabbitMQConfig.TASK_STATUS_QUEUE)
    @Transactional
    public void handleTaskStatusChanged(TaskStatusChangedEvent event) {
        log.info("Received TaskStatusChangedEvent for orderId: {}, newStatus: {}", event.getOrderId(), event.getNewStatus());
        if (event.getOrderId() == null) {
            return;
        }

        // Chờ lệnh huỷ đang chạy của cùng đơn commit rồi mới đọc: trước đây event
        // "tài xế bắt đầu lấy hàng" tới ngay sau lệnh huỷ đọc kiện cũ (chưa huỷ)
        // và ghi đè, đơn CANCELED quay về PICKING_UP.
        orderRepository.lockForStatusChange(event.getOrderId());
        Optional<Order> orderOpt = orderRepository.findById(event.getOrderId());
        if (orderOpt.isEmpty()) {
            log.warn("Order not found for task status update: {}", event.getOrderId());
            return;
        }

        Order order = orderOpt.get();
        if (order.getStatus() == OrderStatus.PAYMENT_PENDING) return;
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
        OrderStatus taskStatus = TaskStatusMapping.toOrderStatus(event.getTaskType(), event.getNewStatus());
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
        ShipmentUnitStatus targetUnitStatus = targetShipmentUnitStatus(event, taskStatus);
        List<ShipmentUnit> units = shipmentUnitRepository.findByIdIn(event.getShipmentUnitIds()).stream()
                .filter(unit -> unit.getOrder().getId().equals(order.getId()))
                .toList();
        if (units.isEmpty()) {
            log.warn("No shipment units from task {} belong to order {}", event.getTaskId(), order.getId());
            return;
        }

        releaseHandoffEscrowsOnPickup(order, event, units);

        boolean changed = false;
        boolean arrivalRecorded = false;
        boolean deliveryFailure = isDeliveryFailure(event);
        java.util.Set<UUID> missing = missingUnitIds(event);
        boolean pickupTask = "PICKUP".equalsIgnoreCase(event.getTaskType());
        List<ShipmentUnit> notHandedOver = new java.util.ArrayList<>();
        List<ShipmentUnit> lostOnDelivery = new java.util.ArrayList<>();
        for (ShipmentUnit unit : units) {
            ShipmentUnitStatus unitTarget = unitTargetFor(unit.getReturnCause(), event, targetUnitStatus);
            if (unitTarget == null) {
                continue;
            }
            boolean unitMissing = missing.contains(unit.getId()) && !unit.getStatus().isTerminal();
            if (unitMissing) {
                // Tài xế không tick kiện này khi hoàn tất điểm dừng: lấy hàng thì
                // shop không giao (huỷ, lỗi DN); giao hàng thì kiện không tới tay
                // người nhận (LOST, tự mở hồ sơ khiếu nại).
                unitTarget = pickupTask ? ShipmentUnitStatus.CANCELED : ShipmentUnitStatus.LOST;
                unit.setMissingReason(pickupTask ? "NOT_HANDED_OVER"
                        : event.getMissingReason() != null ? event.getMissingReason() : "MISSING_ON_ARRIVAL");
                (pickupTask ? notHandedOver : lostOnDelivery).add(unit);
            }
            // A return command has already taken ownership of this physical
            // unit. Delayed pickup/delivery events must not put it back on the
            // normal delivery lifecycle; only completion of RETURN can close
            // it (CANCELED, or RETURNED after a failed delivery).
            if (unit.getStatus() == ShipmentUnitStatus.RETURNING
                    && unitTarget != ShipmentUnitStatus.RETURNING
                    && unitTarget != ShipmentUnitStatus.CANCELED
                    && unitTarget != ShipmentUnitStatus.RETURNED) {
                continue;
            }

            PickupProgress nextPickupProgress = nextPickupProgress(unit.getPickupProgress(), event);
            boolean pickupProgressAdvances = nextPickupProgress != unit.getPickupProgress();
            boolean statusAdvances = unit.getStatus() != unitTarget
                    && !unit.getStatus().isTerminal()
                    && !unitTarget.isLifecycleRegressionFrom(unit.getStatus());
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
            // Bàn giao sau tai nạn: tài xế thay thế lấy kiện đã IN_TRANSIT tại chỗ
            // sự cố. Kiện đã đứng tên họ từ lúc nhận chuyến (giữ ký quỹ) và không
            // đổi trạng thái/tiến trình, nên trước đây mốc này bị bỏ như event trùng:
            // không ai biết hàng đã sang tay tài xế mới (web cần nó để thôi cho
            // liên lạc tài xế cũ). Chỉ ghi timeline, như arrivalOnly.
            boolean handoffPickupOnly = !statusAdvances && !driverChanges && !pickupProgressAdvances
                    && "PICKUP".equalsIgnoreCase(event.getTaskType())
                    && isPickupDone(event.getNewStatus())
                    && (unit.getStatus() == ShipmentUnitStatus.PICKED_UP
                        || unit.getStatus() == ShipmentUnitStatus.IN_TRANSIT);
            if (!statusAdvances && !driverChanges && !arrivalOnly && !handoffPickupOnly && !pickupProgressAdvances) {
                continue;
            }

            if (statusAdvances) {
                unit.setStatus(unitTarget);
                if (deliveryFailure && unitTarget == ShipmentUnitStatus.RETURNING) {
                    unit.setReturnCause(ReturnCause.DELIVERY_FAILED.name());
                }
            }
            // Đơn có thể bị chia cho nhiều tài xế khác nhau — ghi lại đúng
            // tài xế vừa chạm tới kiện này để tất toán đúng người sau này
            // (xem ShipmentUnit#driverId), thay vì chỉ dựa vào Order#driverId
            // (chỉ còn giữ được tài xế nhận sau cùng khi đơn bị chia).
            if (driverChanges) {
                unit.setDriverId(event.getDriverId());
            }
            if (pickupProgressAdvances) {
                unit.setPickupProgress(nextPickupProgress);
            }
            if (arrivalOnly || handoffPickupOnly) {
                arrivalRecorded = true;
            } else {
                changed = true;
            }
            // Không "advance" thì đừng ghi taskStatus vào history (vd. PICKING_UP
            // của tài xế thay thế trong khi kiện đã IN_TRANSIT) — ghi đúng trạng
            // thái hiện tại của kiện để timeline không hiện một bước lùi giả.
            OrderStatus historyStatus = OrderStatus.valueOf(unit.getStatus().name());
            orderHistoryRepository.save(OrderHistory.builder()
                    .id(historyId(event, unit.getId()))
                    .orderId(order.getId())
                    .status(historyStatus)
                    .shipmentUnitId(unit.getId())
                    .driverId(event.getDriverId())
                    .eventType(historyEventType(event))
                    .sourceEventId(event.getEventId())
                    .sourceEventType(event.getEventType())
                    .taskId(event.getTaskId())
                    .taskType(event.getTaskType())
                    .taskStatus(event.getNewStatus())
                    .previousTaskStatus(event.getPreviousStatus())
                    .description(unitMissing
                            ? (pickupTask
                                    ? "Tài xế báo shop không giao kiện " + unit.getUnitCode() + " lúc lấy hàng — kiện đã huỷ."
                                    : "Kiện " + unit.getUnitCode() + " thiếu khi giao — đã mở hồ sơ khiếu nại.")
                            : deliveryFailure
                            ? describeDeliveryFailure(event)
                            : event.getNotes() != null && !event.getNotes().isBlank()
                            ? event.getNotes()
                            : statusAdvances
                                    ? "Shipment unit " + unit.getUnitCode() + " status changed to " + event.getNewStatus()
                                    : arrivalOnly
                                    ? describeArrival(event.getTaskType())
                                    : handoffPickupOnly
                                    ? "Tài xế mới đã nhận bàn giao kiện " + unit.getUnitCode() + "."
                                    : driverChanges
                                    ? "Kiện " + unit.getUnitCode() + " được bàn giao cho tài xế khác."
                                    : "Kiện " + unit.getUnitCode() + " cập nhật tiến trình lấy hàng.")
                    .evidenceImageUrl(event.getEvidenceImageUrl())
                    .plannedEtaAt(event.getPlannedEtaAt())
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
        if (!lostOnDelivery.isEmpty() && parcelClaimService != null) {
            parcelClaimService.openDriverDeclared(order, lostOnDelivery, event);
        }
        String description = !notHandedOver.isEmpty()
                ? "Tài xế báo chỉ nhận " + (units.size() - notHandedOver.size()) + "/" + units.size()
                        + " kiện lúc lấy hàng; kiện thiếu đã huỷ."
                : !lostOnDelivery.isEmpty()
                ? "Giao thiếu " + lostOnDelivery.size() + " kiện; hồ sơ khiếu nại đã được mở."
                : customerDescription(event, derivedStatus);
        pushOrderStatus(order, derivedStatus, event.getDriverId(), description);
    }

    private static java.util.Set<UUID> missingUnitIds(TaskStatusChangedEvent event) {
        if (event.getMissingUnitIds() == null || event.getMissingUnitIds().isEmpty()
                || !isPickupDone(event.getNewStatus())) {
            return java.util.Set.of();
        }
        return new java.util.HashSet<>(event.getMissingUnitIds());
    }

    private void handleLegacyOrderTransition(Order order, TaskStatusChangedEvent event, OrderStatus taskStatus) {
        ShipmentUnitStatus legacyTarget = unitTargetFor(order.getReturnCause(), event,
                ShipmentUnitStatus.valueOf(taskStatus.name()));
        if (legacyTarget == null) {
            log.info("Ignoring cancelled RETURN task for failed-delivery order {}", order.getId());
            return;
        }
        OrderStatus targetStatus = OrderStatus.valueOf(legacyTarget.name());
        if (order.getStatus() == OrderStatus.RETURNING
                && targetStatus != OrderStatus.RETURNING
                && targetStatus != OrderStatus.CANCELED
                && targetStatus != OrderStatus.RETURNED) {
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

        boolean deliveryFailure = isDeliveryFailure(event);
        order.setStatus(targetStatus);
        if (deliveryFailure && targetStatus == OrderStatus.RETURNING) {
            order.setReturnCause(ReturnCause.DELIVERY_FAILED.name());
        }
        markDeliveredAt(order, targetStatus, null);
        settlePrepaidIfApplicable(order, targetStatus, null);
        markCodCollectedIfApplicable(order, targetStatus, null);
        driverEscrowLifecycle(order, targetStatus, null);
        orderHistoryRepository.save(OrderHistory.builder()
                .id(historyId(event, null))
                .orderId(order.getId())
                .status(targetStatus)
                .driverId(event.getDriverId())
                .eventType(historyEventType(event))
                .sourceEventId(event.getEventId())
                .sourceEventType(event.getEventType())
                .taskId(event.getTaskId())
                .taskType(event.getTaskType())
                .taskStatus(event.getNewStatus())
                .previousTaskStatus(event.getPreviousStatus())
                .description(deliveryFailure
                        ? describeDeliveryFailure(event)
                        : event.getNotes() != null && !event.getNotes().isBlank()
                        ? event.getNotes()
                        : "Task " + event.getTaskId() + " status changed to " + event.getNewStatus())
                .evidenceImageUrl(event.getEvidenceImageUrl())
                .plannedEtaAt(event.getPlannedEtaAt())
                .updatedByUserId(event.getDriverId())
                .build());
        orderRepository.save(order);
        pushOrderStatus(order, targetStatus, event.getDriverId(), customerDescription(event, targetStatus));
    }

    /** Điểm GIAO báo thất bại — dispatcher đã tự chèn điểm RETURN về chỗ lấy hàng. */
    private static boolean isDeliveryFailure(TaskStatusChangedEvent event) {
        return "FAILED".equalsIgnoreCase(event.getNewStatus())
                && !"PICKUP".equalsIgnoreCase(event.getTaskType())
                && !"RETURN".equalsIgnoreCase(event.getTaskType());
    }

    /**
     * Trạng thái đích của một kiện (hoặc đơn legacy) theo lý do đang hoàn.
     * Kiện hoàn vì giao không thành công thì RETURN xong là RETURNED (không
     * phải CANCELED — doanh nghiệp vẫn trả đủ cước + phí hoàn), còn RETURN bị
     * huỷ (vd. điều phối lại sau tai nạn) thì kiện vẫn đang hoàn: trả null để
     * bỏ qua. Kiện hoàn vì doanh nghiệp huỷ giữ nguyên hành vi cũ.
     */
    static ShipmentUnitStatus unitTargetFor(String returnCause, TaskStatusChangedEvent event, ShipmentUnitStatus target) {
        boolean failedDeliveryReturn = ReturnCause.DELIVERY_FAILED.name().equals(returnCause);
        if (!failedDeliveryReturn || !"RETURN".equalsIgnoreCase(event.getTaskType())
                || target != ShipmentUnitStatus.CANCELED) {
            return target;
        }
        String status = event.getNewStatus() == null ? "" : event.getNewStatus().toUpperCase();
        return "SUCCESS".equals(status) || "COMPLETED".equals(status) ? ShipmentUnitStatus.RETURNED : null;
    }

    private static String historyEventType(TaskStatusChangedEvent event) {
        return isDeliveryFailure(event) ? OrderHistory.DELIVERY_FAILED : arrivalEventType(event);
    }

    /** Mốc "đã đến" khi sự kiện không kèm ghi chú (app thường gửi kèm, simulator/API thì không). */
    private static String describeArrival(String taskType) {
        if ("PICKUP".equalsIgnoreCase(taskType)) {
            return "Tài xế đã đến điểm lấy hàng.";
        }
        if ("RETURN".equalsIgnoreCase(taskType)) {
            return "Tài xế đã đến điểm trả hàng.";
        }
        return "Tài xế đã đến điểm giao hàng.";
    }

    private static String describeDeliveryFailure(TaskStatusChangedEvent event) {
        StringBuilder text = new StringBuilder("Giao không thành công: ")
                .append(failureReasonLabel(event.getFailureReason()))
                .append(". Hàng đang được hoàn về điểm lấy.");
        if (event.getNotes() != null && !event.getNotes().isBlank()) {
            text.append(" Ghi chú tài xế: ").append(event.getNotes().trim());
        }
        return text.toString();
    }

    static String failureReasonLabel(String reason) {
        return DeliveryFailureReason.labelOf(reason);
    }

    /** Thông báo cho doanh nghiệp: lúc giao thất bại nêu rõ lý do thay cho câu "đang hoàn trả" chung chung. */
    private String customerDescription(TaskStatusChangedEvent event, OrderStatus status) {
        if (isDeliveryFailure(event) && status == OrderStatus.RETURNING) {
            return "Giao không thành công (" + failureReasonLabel(event.getFailureReason())
                    + "). Hàng đang được hoàn về điểm lấy.";
        }
        return status.customerMessage();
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
        boolean settled = status == OrderStatus.DELIVERED || status == OrderStatus.LOST
                || (status == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units));
        if (settled && order.getDeliveredAt() == null) {
            order.setDeliveredAt(java.time.LocalDateTime.now());
            // Chỉ đơn giao đủ (DELIVERED) mới được tính vào mốc khuyến mãi.
            if (status == OrderStatus.DELIVERED && order.getEnterpriseId() != null && applicationEventPublisher != null
                    && units.stream().noneMatch(unit -> unit.getStatus() == ShipmentUnitStatus.LOST)) {
                applicationEventPublisher.publishEvent(new fit.iuh.se.orderservice.service.promotion
                        .EnterpriseOrderDeliveredEvent(order.getId(), order.getEnterpriseId(), order.getCustomerId()));
            }
        }
    }

    private OrderStatus deriveOrderStatus(List<ShipmentUnit> units) {
        if (units.isEmpty()) return OrderStatus.CREATED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNING)) return OrderStatus.RETURNING;
        // Giao không thành công và đã hoàn hết về điểm lấy (kiện còn lại, nếu
        // có, đã huỷ) — RETURNED là trạng thái cuối riêng, khác CANCELED.
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNED)
                && units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNED
                        || unit.getStatus() == ShipmentUnitStatus.CANCELED)) return OrderStatus.RETURNED;
        if (units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.CANCELED)) return OrderStatus.CANCELED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.LOST)
                && units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.LOST
                        || unit.getStatus() == ShipmentUnitStatus.CANCELED)) return OrderStatus.LOST;
        // Kiện mất khi giao không làm đơn "giao dở": đơn vẫn là đã giao, hồ sơ
        // khiếu nại theo dõi riêng (huy hiệu "Thiếu N kiện").
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)
                && units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED
                        || unit.getStatus() == ShipmentUnitStatus.LOST
                        || isNotHandedOver(unit))) return OrderStatus.DELIVERED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)) return OrderStatus.PARTIALLY_DELIVERED;
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNED)
                && units.stream().allMatch(unit -> unit.getStatus().isTerminal())) return OrderStatus.RETURNED;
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

    /** Kiện shop không giao lúc lấy hàng: huỷ khỏi chuyến, không làm đơn thành "giao dở". */
    private boolean isNotHandedOver(ShipmentUnit unit) {
        return unit.getStatus() == ShipmentUnitStatus.CANCELED && "NOT_HANDED_OVER".equals(unit.getMissingReason());
    }

    private boolean allAtLeast(List<ShipmentUnit> units, ShipmentUnitStatus minimum) {
        return units.stream().allMatch(unit -> unit.getStatus().rank() >= minimum.rank());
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
     * xong = đã thu hộ: COLLECTED. Giao không thành công rồi hoàn hết hàng
     * (RETURNED) thì không thu hộ được gì, nhưng doanh nghiệp đã bị trừ ví cước
     * + phí hoàn (payment-service, order.returned): CHARGED thay vì UNPAID mãi.
     */
    private void markCodCollectedIfApplicable(Order order, OrderStatus targetStatus, List<ShipmentUnit> units) {
        if (!"COD".equalsIgnoreCase(order.getPaymentMethod()) || !"UNPAID".equals(order.getPaymentStatus())) {
            return;
        }
        if (targetStatus == OrderStatus.RETURNED) {
            order.setPaymentStatus("CHARGED");
            return;
        }
        boolean deliveredOrSettled = targetStatus == OrderStatus.DELIVERED
                || (targetStatus == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units));
        if (deliveredOrSettled) {
            order.setPaymentStatus("COLLECTED");
        }
    }

    /**
     * Chạy lại bước giải ngân tiền giữ PREPAID cho một đơn đã chốt mà vẫn HELD
     * (lời gọi payment lúc chốt đơn hỏng, vd. circuit breaker {@code payment} đang
     * mở — kiểm thử tải 25/11/2026: tài xế đã được trả nhưng doanh nghiệp chưa bị
     * trừ). payment-service bỏ qua SETTLE/REFUND đã ghi cho đơn, nên gọi lại an toàn.
     *
     * @return true nếu đơn đã chuyển sang PAID
     */
    @Transactional
    public boolean retryPrepaidSettlement(UUID orderId) {
        orderRepository.lockForStatusChange(orderId);
        Order order = orderRepository.findById(orderId).orElse(null);
        if (order == null || !"PREPAID".equals(order.getPaymentMethod())
                || !"HELD".equals(order.getPaymentStatus())) {
            return false;
        }
        OrderStatus status = order.getStatus();
        if (status != OrderStatus.DELIVERED && status != OrderStatus.RETURNED
                && status != OrderStatus.PARTIALLY_DELIVERED) {
            return false;
        }
        List<ShipmentUnit> units = shipmentUnitRepository.findByOrderId(orderId);
        settlePrepaidIfApplicable(order, status, units.isEmpty() ? null : units);
        if (!"PAID".equals(order.getPaymentStatus())) {
            return false;
        }
        orderRepository.save(order);
        log.info("Đã giải ngân lại tiền giữ PREPAID đơn {} ({}).", order.getOrderCode(), status);
        return true;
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
        // đủ tuyến bất kể khách nhận hay từ chối từng kiện. Giao không thành
        // công rồi hoàn (RETURNED) cũng vậy: tài xế đã chạy tới điểm giao, phí
        // hoàn thu riêng qua order.returned.
        // Kiện mất: DN đã trả cước cho cả tuyến; phần cước kiện mất hoàn qua hồ sơ khiếu nại.
        boolean deliveredOrSettled = targetStatus == OrderStatus.DELIVERED
                || targetStatus == OrderStatus.RETURNED || targetStatus == OrderStatus.LOST
                || (targetStatus == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units));
        String walletUserId = order.getCustomerId().toString();
        try {
            if (deliveredOrSettled && "HELD".equals(order.getPaymentStatus())) {
                // Kiện doanh nghiệp huỷ trước khi lên xe thì không tính cước:
                // giải ngân phần còn lại, hoàn phần của các kiện đó.
                BigDecimal refund = cancelledBeforePickupShare(order, units, order.getFinalAmount());
                BigDecimal settle = order.getFinalAmount().subtract(refund);
                if (settle.compareTo(BigDecimal.ZERO) > 0) {
                    paymentGateway.release(walletUserId, settle, "SETTLE", order.getId(), order.getOrderCode());
                }
                if (refund.compareTo(BigDecimal.ZERO) > 0) {
                    paymentGateway.release(walletUserId, refund, "REFUND", order.getId(), order.getOrderCode());
                }
                order.setPaymentStatus("PAID");
            } else if (targetStatus == OrderStatus.CANCELED && "HELD".equals(order.getPaymentStatus())) {
                paymentGateway.release(walletUserId, order.getFinalAmount(), "REFUND", order.getId(), order.getOrderCode());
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
        boolean fullyDelivered = targetStatus == OrderStatus.DELIVERED || targetStatus == OrderStatus.RETURNED
                || targetStatus == OrderStatus.LOST;
        boolean mixedButSettled = targetStatus == OrderStatus.PARTIALLY_DELIVERED && allUnitsSettled(units);

        // Lưới an toàn: đơn đã xong mà ký quỹ của tài xế gặp sự cố vẫn giữ (lỡ sự
        // kiện lấy hàng ở điểm bàn giao) thì nhả nốt — hàng rõ ràng đã tới tay người khác.
        if (fullyDelivered || mixedButSettled || targetStatus == OrderStatus.CANCELED) {
            releaseHandoffEscrows(order,
                    shipmentUnitHandoffRepository.findByOrderIdAndEscrowReleasedAtIsNull(order.getId()),
                    "đơn đã kết thúc");
        }

        if (fullyDelivered || mixedButSettled) {
            settleDeliveryPerDriver(order, units);
        } else if (targetStatus == OrderStatus.CANCELED) {
            // Tài xế lấy từ ShipmentUnit.driverId (order.driverId có thể chưa được ghi).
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
            if (order.getStatus() == OrderStatus.RETURNED) {
                publishReturnedEvent(order, order.getDriverId(), computeTotalDeclaredValue(order),
                        GoodsCollection.computeTotalCodValue(order), shippingFee, baseShippingFee,
                        ReturnCause.DELIVERY_FAILED.name().equals(order.getReturnCause()) ? returnFeeFor(order, shippingFee) : BigDecimal.ZERO);
            } else {
                publishDeliveredEvent(order, order.getDriverId(), computeTotalDeclaredValue(order),
                        GoodsCollection.computeTotalCodValue(order), shippingFee, baseShippingFee, null);
            }
            return;
        }

        boolean perUnitDrivers = hasPerUnitDrivers(units);
        List<ShipmentUnitHandoff> handoffs = shipmentUnitHandoffRepository.findByOrderIdOrderByCreatedAtAsc(order.getId());
        if (handoffs != null && !handoffs.isEmpty()) {
            settleWithHandoffs(order, units, perUnitDrivers, handoffs, shippingFee, baseShippingFee);
            return;
        }
        Map<UUID, List<ShipmentUnit>> unitsByDriver = units.stream()
                .filter(unit -> carrierOf(order, unit, perUnitDrivers) != null)
                .collect(Collectors.groupingBy(unit -> carrierOf(order, unit, perUnitDrivers)));

        BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);

        int driverCount = unitsByDriver.size();
        for (Map.Entry<UUID, List<ShipmentUnit>> entry : unitsByDriver.entrySet()) {
            UUID driverId = entry.getKey();
            // Kiện giao không thành công rồi hoàn (RETURNED) tất toán riêng qua
            // order.returned: tài xế không thu được tiền mặt nào ở điểm giao.
            Map<Boolean, List<ShipmentUnit>> byReturned = entry.getValue().stream()
                    .collect(Collectors.partitioningBy(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNED));
            List<ShipmentUnit> returnedUnits = byReturned.get(true);
            List<ShipmentUnit> otherUnits = byReturned.get(false);

            if (!otherUnits.isEmpty()) {
                // Cước theo mọi kiện tài xế đã nhận (kể cả kiện mất — hoàn/trừ lại
                // qua hồ sơ khiếu nại). Tiền hàng thì khác: kiện mất giữ nguyên ký
                // quỹ chờ admin xét, kiện huỷ không thu đồng nào.
                BigDecimal fareBasis = sumDeclaredValue(otherUnits);
                List<ShipmentUnit> escrowUnits = otherUnits.stream()
                        .filter(unit -> unit.getStatus() != ShipmentUnitStatus.LOST).toList();
                List<ShipmentUnit> collectedUnits = escrowUnits.stream()
                        .filter(unit -> unit.getStatus() != ShipmentUnitStatus.CANCELED).toList();
                publishDeliveredEvent(order, driverId, sumDeclaredValue(escrowUnits), GoodsCollection.sumCodValue(collectedUnits),
                        driverShare(shippingFee, fareBasis, totalDeclaredValue, otherUnits.size(), units.size(), driverCount),
                        driverShare(baseShippingFee, fareBasis, totalDeclaredValue, otherUnits.size(), units.size(), driverCount),
                        null);
            }
            if (!returnedUnits.isEmpty()) {
                BigDecimal declared = sumDeclaredValue(returnedUnits);
                BigDecimal fare = driverShare(shippingFee, declared, totalDeclaredValue, returnedUnits.size(), units.size(), driverCount);
                // Phí hoàn chỉ tính trên kiện giao không thành công (không có người
                // nhận); hoàn vì doanh nghiệp huỷ là dịch vụ hỗ trợ, không thu phí hoàn.
                List<ShipmentUnit> failedUnits = returnedUnits.stream().filter(FleetEventListener::failedDelivery).toList();
                BigDecimal failedFare = failedUnits.size() == returnedUnits.size() ? fare
                        : driverShare(shippingFee, sumDeclaredValue(failedUnits), totalDeclaredValue,
                                failedUnits.size(), units.size(), driverCount);
                publishReturnedEvent(order, driverId, declared, GoodsCollection.sumCodValue(returnedUnits), fare,
                        driverShare(baseShippingFee, declared, totalDeclaredValue, returnedUnits.size(), units.size(), driverCount),
                        failedUnits.isEmpty() ? BigDecimal.ZERO : returnFeeFor(order, failedFare));
            }
        }
    }

    /**
     * Tất toán đơn có kiện đổi tay giữa đường (tai nạn): mỗi kiện chia cước
     * theo quãng đường chiều đi, phí hoàn (nếu giao không thành công) theo
     * quãng đường chiều hoàn — xem {@link HandoffFareSplit}. Tiền hàng (ký quỹ /
     * COD) vẫn chỉ thuộc người đang cầm kiện lúc kết thúc; ký quỹ của tài xế
     * gặp tai nạn đã được hoàn lúc đó (refundEscrowForAccidentDriver), nên event
     * của họ mang declaredValue = 0 và chỉ trả phần cước / phí hoàn.
     */
    private void settleWithHandoffs(Order order, List<ShipmentUnit> units, boolean perUnitDrivers,
                                    List<ShipmentUnitHandoff> handoffs, BigDecimal shippingFee,
                                    BigDecimal baseShippingFee) {
        BigDecimal totalDeclaredValue = computeTotalDeclaredValue(order);
        HandoffFareSplit.Point pickup = order.getContact() == null ? null
                : new HandoffFareSplit.Point(order.getContact().pickupLatForFareSplit(),
                        order.getContact().pickupLngForFareSplit());
        HandoffFareSplit.Point dropoff = order.getContact() == null ? null
                : new HandoffFareSplit.Point(order.getContact().getReceiverLat(), order.getContact().getReceiverLng());
        Map<UUID, List<ShipmentUnitHandoff>> handoffsByUnit = handoffs.stream()
                .collect(Collectors.groupingBy(ShipmentUnitHandoff::getShipmentUnitId));

        Map<UUID, DriverSettlement> delivered = new LinkedHashMap<>();
        Map<UUID, DriverSettlement> returned = new LinkedHashMap<>();
        for (ShipmentUnit unit : units) {
            UUID carrier = carrierOf(order, unit, perUnitDrivers);
            if (carrier == null) {
                continue;
            }
            boolean isReturned = unit.getStatus() == ShipmentUnitStatus.RETURNED;
            Map<UUID, DriverSettlement> bucket = isReturned ? returned : delivered;
            List<ShipmentUnitHandoff> unitHandoffs = handoffsByUnit.getOrDefault(unit.getId(), List.of());
            BigDecimal fare = unitShare(shippingFee, unit, units, totalDeclaredValue);
            BigDecimal baseFare = unitShare(baseShippingFee, unit, units, totalDeclaredValue);

            DriverSettlement carrierSettlement = bucket.computeIfAbsent(carrier, id -> new DriverSettlement());
            carrierSettlement.carriesUnit = true;
            if (unit.getStatus() != ShipmentUnitStatus.LOST) {
                carrierSettlement.declaredValue = carrierSettlement.declaredValue.add(unitDeclaredValue(unit));
                if (unit.getStatus() != ShipmentUnitStatus.CANCELED) {
                    carrierSettlement.codValue = carrierSettlement.codValue.add(GoodsCollection.codValue(unit));
                }
            }

            Map<UUID, Double> outbound = HandoffFareSplit.outboundWeights(unitHandoffs, pickup, dropoff, carrier);
            HandoffFareSplit.allocate(fare, outbound).forEach((driver, amount) -> {
                DriverSettlement settlement = bucket.computeIfAbsent(driver, id -> new DriverSettlement());
                settlement.fare = settlement.fare.add(amount);
                if (!driver.equals(carrier)) {
                    // Cước COD do người cầm kiện tới cuối thu tiền mặt ở điểm giao.
                    settlement.fareCollector = carrier;
                }
            });
            HandoffFareSplit.allocate(baseFare, outbound).forEach((driver, amount) ->
                    bucket.get(driver).baseFare = bucket.get(driver).baseFare.add(amount));
            if (isReturned && failedDelivery(unit)) {
                Map<UUID, Double> back = HandoffFareSplit.returnWeights(unitHandoffs, pickup, dropoff, carrier);
                HandoffFareSplit.allocate(returnFeeFor(order, fare), back).forEach((driver, amount) -> {
                    DriverSettlement settlement = bucket.computeIfAbsent(driver, id -> new DriverSettlement());
                    settlement.returnFee = settlement.returnFee.add(amount);
                });
            }
        }

        delivered.forEach((driver, settlement) -> publishDeliveredEvent(order, driver, settlement.declaredValue, settlement.codValue,
                settlement.fare, settlement.baseFare, settlement.carriesUnit ? null : settlement.fareCollector));
        returned.forEach((driver, settlement) -> publishReturnedEvent(order, driver, settlement.declaredValue, settlement.codValue,
                settlement.fare, settlement.baseFare, settlement.returnFee));
    }

    /** Phần tiền của đơn rơi vào một kiện: theo declaredValue, không khai giá trị thì theo số kiện. */
    private BigDecimal unitShare(BigDecimal amount, ShipmentUnit unit, List<ShipmentUnit> units, BigDecimal totalDeclaredValue) {
        if (units.size() == 1) {
            return amount;
        }
        if (totalDeclaredValue.compareTo(BigDecimal.ZERO) > 0) {
            return amount.multiply(unitDeclaredValue(unit)).divide(totalDeclaredValue, 2, RoundingMode.HALF_UP);
        }
        return amount.divide(BigDecimal.valueOf(units.size()), 2, RoundingMode.HALF_UP);
    }

    private static boolean failedDelivery(ShipmentUnit unit) {
        return ReturnCause.DELIVERY_FAILED.name().equals(unit.getReturnCause());
    }

    /** Cộng dồn những gì một tài xế được tất toán trên một đơn có bàn giao. */
    private static final class DriverSettlement {
        BigDecimal declaredValue = BigDecimal.ZERO;
        /** Tiền hàng phải thu trong các kiện tài xế cầm tới cuối (≤ declaredValue). */
        BigDecimal codValue = BigDecimal.ZERO;
        BigDecimal fare = BigDecimal.ZERO;
        BigDecimal baseFare = BigDecimal.ZERO;
        BigDecimal returnFee = BigDecimal.ZERO;
        boolean carriesUnit;
        UUID fareCollector;
    }

    /**
     * Ghi điểm bàn giao cho các kiện tài xế gặp tai nạn đang chở trên xe. Phải
     * chạy lúc tai nạn được xác nhận: khi tài xế mới nhận chuyến,
     * {@link ShipmentUnit#getDriverId()} bị ghi đè và không còn biết ai đã chở
     * đoạn trước. Kiện chưa lấy thì không có gì để chia — tài xế mới chở từ đầu.
     */
    private void recordHandoffs(Order order, AccidentConfirmedEvent event) {
        UUID driverId = event.getDriverId();
        if (driverId == null) {
            return;
        }
        List<ShipmentUnit> orderUnits = shipmentUnitRepository.findByOrderId(order.getId());
        // Một query lấy các kiện đã có dòng bàn giao của tài xế này (nạp lười: không kiện nào đủ điều kiện thì không query).
        Set<UUID> alreadyHandedOff = null;
        List<ShipmentUnitHandoff> newHandoffs = new ArrayList<>();
        for (ShipmentUnit unit : orderUnits) {
            UUID carrier = unit.getDriverId() != null ? unit.getDriverId() : order.getDriverId();
            if (!driverId.equals(carrier) || unit.getStatus().isTerminal() || !onBoard(unit)) {
                continue;
            }
            if (alreadyHandedOff == null) {
                alreadyHandedOff = new HashSet<>();
                for (ShipmentUnitHandoff existing : shipmentUnitHandoffRepository.findByShipmentUnitIdInAndFromDriverId(
                        orderUnits.stream().map(ShipmentUnit::getId).toList(), driverId)) {
                    alreadyHandedOff.add(existing.getShipmentUnitId());
                }
            }
            if (alreadyHandedOff.contains(unit.getId())) {
                continue;
            }
            boolean returning = unit.getReturnCause() != null || unit.getStatus() == ShipmentUnitStatus.RETURNING;
            newHandoffs.add(ShipmentUnitHandoff.builder()
                    .shipmentUnitId(unit.getId())
                    .orderId(order.getId())
                    .fromDriverId(driverId)
                    .direction(returning ? ShipmentUnitHandoff.Direction.RETURN : ShipmentUnitHandoff.Direction.OUTBOUND)
                    .lat(event.getLat())
                    .lng(event.getLng())
                    .incidentId(event.getIncidentId())
                    .build());
            if (event.getLat() == null || event.getLng() == null) {
                log.warn("Kiện {} đơn {} bàn giao sau tai nạn không có GPS — chiều này sẽ trả hết cho tài xế chở tới cuối.",
                        unit.getUnitCode(), order.getId());
            }
        }
        if (!newHandoffs.isEmpty()) {
            shipmentUnitHandoffRepository.saveAll(newHandoffs);
        }
    }

    private static boolean onBoard(ShipmentUnit unit) {
        return unit.getPickupProgress() == PickupProgress.COMPLETED
                || unit.getStatus() == ShipmentUnitStatus.PICKED_UP
                || unit.getStatus() == ShipmentUnitStatus.IN_TRANSIT
                || unit.getStatus() == ShipmentUnitStatus.RETURNING;
    }


    private BigDecimal sumDeclaredValue(List<ShipmentUnit> units) {
        return units.stream().map(this::unitDeclaredValue).reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    /** Phí hoàn trên phần cước doanh nghiệp thực trả của các kiện hoàn, làm tròn tới đồng. */
    BigDecimal returnFeeFor(BigDecimal shippingFee) {
        return returnFeeFor(null, shippingFee);
    }

    /** Như trên, theo tỉ lệ phí hoàn của chính sách phí chốt lúc tạo đơn. */
    BigDecimal returnFeeFor(Order order, BigDecimal shippingFee) {
        BigDecimal rate = order != null && order.getFeePolicyId() != null && feePolicyService != null
                ? feePolicyService.policyFor(order.getFeePolicyId()).returnFeeRate()
                : returnFeeRate;
        if (shippingFee == null || shippingFee.signum() <= 0 || rate == null || rate.signum() <= 0) {
            return BigDecimal.ZERO;
        }
        return shippingFee.multiply(rate).setScale(0, RoundingMode.HALF_UP);
    }

    /**
     * Phí nền tảng chốt cho một lần tất toán: tỉ lệ theo hạng hiện hành của tài xế,
     * trong chính sách phí của ngày đặt đơn (đơn cũ chưa có thì theo chính sách hiện hành).
     */
    private BigDecimal platformFeeRate(Order order, UUID driverId) {
        return order.getFeePolicyId() == null
                ? tierService.platformFeeRateFor(driverId)
                : tierService.platformFeeRateFor(driverId, order.getFeePolicyId());
    }

    private void publishReturnedEvent(Order order, UUID driverId, BigDecimal declaredValue, BigDecimal codValue,
                                      BigDecimal shippingFee, BigDecimal baseShippingFee, BigDecimal returnFee) {
        if (driverId == null) {
            return;
        }
        if (order.getCustomerId() == null) {
            log.error("Returned order {} has no business wallet owner; return settlement was not published and requires manual reconciliation.",
                    order.getId());
            return;
        }
        try {
            orderEventPublisher.publishOrderReturned(OrderReturnedEvent.builder()
                    .orderId(order.getId())
                    .orderCode(order.getOrderCode())
                    .driverId(driverId)
                    .businessUserId(order.getCustomerId())
                    .paymentMethod(order.getPaymentMethod())
                    .serviceType(order.getServiceType() != null ? order.getServiceType().name() : null)
                    .declaredValue(declaredValue)
                    .codValue(codValue)
                    .shippingFee(shippingFee)
                    .baseShippingFee(baseShippingFee)
                    .returnFee(returnFee)
                    .platformFeeRate(platformFeeRate(order, driverId))
                    .returnedAt(java.time.LocalDateTime.now())
                    .build());
        } catch (Exception e) {
            log.error("Failed to publish OrderReturnedEvent for order {} driver {}: {}", order.getId(), driverId, e.getMessage());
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

    private void publishDeliveredEvent(Order order, UUID driverId, BigDecimal declaredValue, BigDecimal codValue,
                                       BigDecimal shippingFee, BigDecimal baseShippingFee, UUID fareCollectorDriverId) {
        if (driverId == null) {
            return;
        }
        // Có tiền hàng phải chuyển cho doanh nghiệp (đơn COD, hoặc PREPAID có kiện
        // chưa "Đã thanh toán") mà không biết ví doanh nghiệp.
        boolean remitsGoods = "COD".equalsIgnoreCase(order.getPaymentMethod())
                || (codValue != null && codValue.signum() > 0);
        if (remitsGoods && order.getCustomerId() == null) {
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
                    .serviceType(order.getServiceType() != null ? order.getServiceType().name() : null)
                    .declaredValue(declaredValue)
                    .codValue(codValue)
                    .shippingFee(shippingFee)
                    .baseShippingFee(baseShippingFee)
                    // Chốt phí nền tảng theo hạng tài xế ngay lúc giao — hạng
                    // đổi sau đó không làm lệch khoản đã tất toán.
                    .platformFeeRate(platformFeeRate(order, driverId))
                    .fareCollectorDriverId(fareCollectorDriverId)
                    .deliveredAt(java.time.LocalDateTime.now())
                    .build();
            orderEventPublisher.publishOrderDelivered(event);
        } catch (Exception e) {
            log.error("Failed to publish OrderDeliveredEvent for order {} driver {}: {}", order.getId(), driverId, e.getMessage());
        }
    }

    private void pushTimelineRefresh(Order order, UUID driverId) {
        orderRealtimeNotifier.publish(OrderRealtimeEvent.statusChanged(
                order.getId(), order.getCustomerId(), order.getStatus(), driverId));
    }

    private void pushOrderStatus(Order order, OrderStatus status, UUID driverId) {
        pushOrderStatus(order, status, driverId, status.customerMessage());
    }

    private void pushOrderStatus(Order order, OrderStatus status, UUID driverId, String description) {
        orderRealtimeNotifier.publish(OrderRealtimeEvent.statusChanged(
                order.getId(), order.getCustomerId(), status, driverId));
        notifyCustomerOfStatus(order, status, description);
    }

    /**
     * Đẩy notification cho khách hàng qua notification-service, chỉ ở những
     * mốc có ý nghĩa (xem CUSTOMER_NOTIFIABLE_STATUSES) để tránh spam mỗi
     * bước chuyển trạng thái nội bộ.
     */
    private void notifyCustomerOfStatus(Order order, OrderStatus status) {
        notifyCustomerOfStatus(order, status, status.customerMessage());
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

    @RabbitListener(queues = RabbitMQConfig.INCIDENT_QUEUE)
    @Transactional
    public void handleIncidentReported(IncidentReportedEvent event) {
        log.info("Received IncidentReportedEvent for orderId: {}, type: {}",
                event.getOrderId(), event.getIncidentType());
        if (event.getOrderId() == null) {
            return;
        }

        Optional<Order> orderOpt = orderRepository.findById(event.getOrderId());
        if (orderOpt.isEmpty()) {
            log.warn("Order not found for incident report: {}", event.getOrderId());
            return;
        }

        Order order = orderOpt.get();
        if (order.getStatus() == OrderStatus.PAYMENT_PENDING) return;
        order.setStatus(OrderStatus.DELAYED);

        String historyDesc = String.format("[INCIDENT] Type: %s - %s",
                event.getIncidentType(), event.getDescription());

        OrderHistory history = OrderHistory.builder()
                .orderId(order.getId())
                .status(OrderStatus.DELAYED)
                .driverId(event.getDriverId())
                .description(historyDesc)
                .updatedByUserId(event.getDriverId())
                .build();

        orderHistoryRepository.save(history);
        orderRepository.save(order);

        // Push WS event (sau commit)
        orderRealtimeNotifier.publish(OrderRealtimeEvent.statusChanged(
                order.getId(), order.getCustomerId(), OrderStatus.DELAYED, event.getDriverId()));
        notifyCustomerOfStatus(order, OrderStatus.DELAYED);
    }

    /**
     * A confirmed accident (self-reported ACCIDENT, or auto-confirmed after
     * the driver app's 30s "are you OK?" window went unanswered) — separate
     * from {@link #handleIncidentReported}, which only carries system-logged
     * NETWORK_ISSUE incidents (no order attached) and never needs
     * reassignment or an escrow refund. dispatcher-service reassigns the not-yet-picked-up units to a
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
        if (order.getStatus() == OrderStatus.PAYMENT_PENDING) return;
        if (order.getStatus().isTerminal()) {
            log.info("Order {} is already terminal ({}); accident has no impact.", order.getId(), order.getStatus());
            return;
        }

        order.setStatus(OrderStatus.DELAYED);
        orderRepository.save(order);

        boolean breakdown = "BREAKDOWN".equalsIgnoreCase(event.getIncidentType());
        boolean noLocation = event.getLat() == null || event.getLng() == null;
        orderHistoryRepository.save(OrderHistory.builder()
                .orderId(order.getId())
                .status(OrderStatus.DELAYED)
                .driverId(event.getDriverId())
                .description(breakdown
                        ? "[HỎNG XE] Xe của tài xế bị hỏng, đơn đang được điều phối lại cho tài xế khác."
                        : "[TAI NẠN] Tài xế gặp tai nạn, đơn đang được điều phối lại cho tài xế khác.")
                .updatedByUserId(event.getDriverId())
                .build());

        recordHandoffs(order, event);
        refundEscrowForAccidentDriver(order, event.getDriverId());

        orderRealtimeNotifier.publish(OrderRealtimeEvent.statusChanged(
                order.getId(), order.getCustomerId(), OrderStatus.DELAYED, event.getDriverId()));

        notifyCustomerOfStatus(order, OrderStatus.DELAYED,
                (breakdown
                        ? "Xe chở đơn hàng bị hỏng giữa đường, đang được điều phối cho tài xế khác để tiếp tục giao."
                        : "Đơn hàng gặp sự cố ngoài ý muốn với tài xế, đang được điều phối cho tài xế khác để tiếp tục giao.")
                        + (noLocation ? " Đang xác định vị trí hàng để cử tài xế tới lấy." : ""));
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
            List<ShipmentUnit> driverUnits = units.stream()
                    .filter(unit -> driverId.equals(unit.getDriverId() != null ? unit.getDriverId() : order.getDriverId()))
                    .filter(unit -> unit.getStatus() != ShipmentUnitStatus.DELIVERED)
                    .toList();
            // Hàng đã lên xe của tài xế gặp sự cố: vẫn trong tay họ tới khi tài xế
            // thay tới lấy, nên giữ ký quỹ (recordHandoffs đã ghi dòng bàn giao) và
            // chỉ nhả khi tài xế thay lấy được hàng — releaseHandoffEscrowsOnPickup.
            if (driverUnits.stream().anyMatch(unit -> !unit.getStatus().isTerminal() && onBoard(unit))) {
                log.info("Giữ ký quỹ của tài xế {} cho đơn {} tới khi tài xế thay lấy được hàng ở điểm bàn giao.",
                        driverId, order.getId());
                return;
            }
            amount = driverUnits.stream()
                    .map(this::unitDeclaredValue)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
        }
        driverEscrowService.refundForDriver(order, driverId, amount);
    }

    /**
     * Tài xế thay vừa lấy xong kiện ở điểm bàn giao: nhả ký quỹ của tài xế gặp
     * sự cố đã cầm các kiện đó (ký quỹ được giữ từ lúc báo sự cố, xem
     * refundEscrowForAccidentDriver).
     */
    private void releaseHandoffEscrowsOnPickup(Order order, TaskStatusChangedEvent event, List<ShipmentUnit> units) {
        if (event.getDriverId() == null || !"PICKUP".equalsIgnoreCase(event.getTaskType())
                || !isPickupDone(event.getNewStatus())) {
            return;
        }
        Set<UUID> unitIds = units.stream().map(ShipmentUnit::getId).collect(Collectors.toSet());
        List<ShipmentUnitHandoff> collected = shipmentUnitHandoffRepository
                .findByOrderIdAndEscrowReleasedAtIsNull(order.getId()).stream()
                .filter(handoff -> unitIds.contains(handoff.getShipmentUnitId()))
                .filter(handoff -> !event.getDriverId().equals(handoff.getFromDriverId()))
                .toList();
        releaseHandoffEscrows(order, collected, "tài xế thay đã lấy hàng ở điểm bàn giao");
    }

    /**
     * Nhả ký quỹ của từng tài xế đã bàn giao kiện. payment-service tính số hoàn
     * theo hợp đồng của order-service = mọi kiện tài xế đó đã bàn giao mà chưa
     * nhả (CodCollectionContractService), nên đánh dấu đúng tập đó. Gọi
     * payment-service lỗi thì để nguyên, lần sau (hoặc lúc đơn kết thúc) thử lại.
     */
    private void releaseHandoffEscrows(Order order, List<ShipmentUnitHandoff> pending, String reason) {
        if (pending == null || pending.isEmpty()) {
            return;
        }
        Map<UUID, BigDecimal> valueByUnit = shipmentUnitRepository.findByOrderId(order.getId()).stream()
                .collect(Collectors.toMap(ShipmentUnit::getId, this::unitDeclaredValue, (first, second) -> first));
        Set<UUID> fromDrivers = pending.stream().map(ShipmentUnitHandoff::getFromDriverId)
                .collect(Collectors.toCollection(java.util.LinkedHashSet::new));
        for (UUID fromDriver : fromDrivers) {
            List<ShipmentUnitHandoff> held = shipmentUnitHandoffRepository
                    .findByOrderIdAndFromDriverIdAndEscrowReleasedAtIsNull(order.getId(), fromDriver);
            BigDecimal amount = held.stream()
                    .map(handoff -> valueByUnit.getOrDefault(handoff.getShipmentUnitId(), BigDecimal.ZERO))
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
            if (!driverEscrowService.refundForDriver(order, fromDriver, amount)) {
                continue;
            }
            LocalDateTime now = LocalDateTime.now();
            held.forEach(handoff -> handoff.setEscrowReleasedAt(now));
            shipmentUnitHandoffRepository.saveAll(held);
            log.info("Nhả ký quỹ {} của tài xế {} cho đơn {} ({}).", amount, fromDriver, order.getId(), reason);
        }
    }

    private ShipmentUnitStatus targetShipmentUnitStatus(TaskStatusChangedEvent event, OrderStatus taskStatus) {
        return ShipmentUnitStatus.valueOf(taskStatus.name());
    }

    /**
     * Projects only authoritative PICKUP stop events and never moves a known
     * pickup state backwards. UNKNOWN is lower than NOT_STARTED, but no event
     * maps to UNKNOWN, so a late ambiguous signal can never erase known state.
     */
    private static boolean isPickupDone(String taskStatus) {
        return "SUCCESS".equalsIgnoreCase(taskStatus) || "COMPLETED".equalsIgnoreCase(taskStatus);
    }

    static PickupProgress nextPickupProgress(PickupProgress current, TaskStatusChangedEvent event) {
        PickupProgress safeCurrent = current == null ? PickupProgress.UNKNOWN : current;
        if (event == null || !"PICKUP".equalsIgnoreCase(event.getTaskType()) || event.getNewStatus() == null) {
            return safeCurrent;
        }
        PickupProgress candidate = switch (event.getNewStatus().toUpperCase()) {
            case "EN_ROUTE", "IN_PROGRESS" -> PickupProgress.EN_ROUTE;
            case "ARRIVED" -> PickupProgress.ARRIVED;
            case "SUCCESS", "COMPLETED" -> PickupProgress.COMPLETED;
            default -> safeCurrent;
        };
        return candidate.isAfter(safeCurrent) ? candidate : safeCurrent;
    }

}
