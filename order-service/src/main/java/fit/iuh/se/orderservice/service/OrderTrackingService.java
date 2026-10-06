package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse.CashOnDelivery;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse.DeliveryDriver;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse.TimelineEntry;
import fit.iuh.se.orderservice.dto.response.TrackingLinkResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.TrackingTokens;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderTrackingRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Link theo dõi đơn công khai cho người nhận: doanh nghiệp (chủ đơn) lấy link,
 * tự gửi cho người nhận; ai cầm link xem được trạng thái tối thiểu của đơn mà
 * không cần đăng nhập. Xem {@link PublicOrderTrackingResponse} cho danh sách
 * trường được phép lộ ra.
 */
@Service
@RequiredArgsConstructor
public class OrderTrackingService {

    /** Cùng một thông báo cho token sai, không tồn tại và đã hết hạn — không cho dò. */
    public static final String NOT_FOUND_MESSAGE = "Không tìm thấy đơn hàng hoặc liên kết theo dõi đã hết hạn.";

    private static final String PATH_PREFIX = "/track/";

    /** Chặng giao: lúc này mới có ETA điểm giao và tài xế đang mang hàng tới người nhận. */
    private static final Set<OrderStatus> DELIVERY_LEG_STATUSES = Set.of(
            OrderStatus.IN_TRANSIT, OrderStatus.PARTIALLY_IN_TRANSIT, OrderStatus.PARTIALLY_DELIVERED);

    /** Không còn thu tiền người nhận. */
    private static final Set<OrderStatus> NO_COLLECTION_STATUSES = Set.of(
            OrderStatus.CANCELED, OrderStatus.RETURNING, OrderStatus.RETURNED);

    /** Dòng lịch sử chỉ dành cho vận hành, không phải mốc của đơn. */
    private static final Set<String> INTERNAL_EVENT_TYPES = Set.of(
            OrderHistory.DISPATCH_ATTENTION, OrderHistory.PAYMENT_ATTENTION);

    private static final Map<String, String> TASK_TITLES = Map.of(
            "PICKUP:IN_PROGRESS", "Tài xế đang đến lấy hàng",
            "PICKUP:ARRIVED", "Tài xế đã đến điểm lấy hàng",
            "PICKUP:COMPLETED", "Tài xế đã lấy hàng",
            "DELIVERY:IN_PROGRESS", "Đơn hàng đang được giao đến bạn",
            "DELIVERY:ARRIVED", "Tài xế đã đến điểm giao hàng",
            "DELIVERY:COMPLETED", "Giao hàng thành công",
            "RETURN:IN_PROGRESS", "Đơn hàng đang được hoàn về người gửi",
            "RETURN:ARRIVED", "Tài xế đã đến điểm trả hàng",
            "RETURN:COMPLETED", "Đã hoàn hàng về người gửi");

    private final OrderTrackingRepository orderTrackingRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final TrackingDriverDirectory driverDirectory;

    /** Link của đơn đã kết thúc (giao/hoàn/huỷ) chỉ còn xem được trong N ngày. */
    @Value("${tracking.link-ttl-days:30}")
    private long linkTtlDays = 30;

    private Clock clock = Clock.systemUTC();

    void setClock(Clock clock) {
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public PublicOrderTrackingResponse track(String token) {
        if (!TrackingTokens.isWellFormed(token)) {
            throw new ResourceNotFoundException(NOT_FOUND_MESSAGE);
        }
        Order order = orderTrackingRepository.findByTrackingToken(token)
                .orElseThrow(() -> new ResourceNotFoundException(NOT_FOUND_MESSAGE));
        if (isExpired(order)) {
            throw new ResourceNotFoundException(NOT_FOUND_MESSAGE);
        }

        List<OrderHistory> histories = orderHistoryRepository.findByOrderIdOrderByCreatedAtDesc(order.getId());
        List<ShipmentUnit> units = order.getShipmentUnits() != null ? order.getShipmentUnits() : List.of();
        OrderContact contact = order.getContact();
        OrderStatus status = order.getStatus();
        boolean deliveryLeg = status != null && DELIVERY_LEG_STATUSES.contains(status);

        return PublicOrderTrackingResponse.builder()
                .orderCode(order.getOrderCode())
                .status(status)
                .statusLabel(statusLabel(status))
                .serviceLabel(order.getServiceType() == ServiceType.EXPRESS ? "Hoả tốc" : "Tiêu chuẩn")
                .createdAt(order.getCreatedAt())
                .deliveredAt(order.getDeliveredAt())
                .estimatedDeliveryAt(deliveryLeg ? estimatedDeliveryAt(histories, units).orElse(null) : null)
                .pickupArea(contact != null ? area(contact.getSenderDistrict(), contact.getSenderProvince()) : null)
                .deliveryArea(contact != null ? area(contact.getReceiverDistrict(), contact.getReceiverProvince()) : null)
                .senderName(contact != null ? trimToNull(contact.getSenderName()) : null)
                .receiverNameMasked(contact != null ? maskName(contact.getReceiverName()) : null)
                .receiverPhoneMasked(contact != null ? maskPhone(contact.getReceiverPhone()) : null)
                .packageCount(packageCount(order, units))
                .deliveredPackageCount(deliveredPackageCount(order, units))
                .cashOnDelivery(cashOnDelivery(order, units))
                .drivers(deliveryLeg ? deliveryDrivers(order, units) : List.of())
                .timeline(timeline(histories))
                .build();
    }

    /**
     * Link cho doanh nghiệp gửi người nhận. Chỉ chủ đơn (hoặc vận hành) được
     * lấy; tài xế thì không — họ không có lý do gửi link thay doanh nghiệp.
     */
    @Transactional
    public TrackingLinkResponse issueLink(UUID orderId, UUID callerId, boolean privileged) {
        Order order = orderTrackingRepository.findById(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy đơn hàng."));
        if (!privileged && (callerId == null || !callerId.equals(order.getCustomerId()))) {
            throw new ForbiddenException("Bạn chỉ lấy được link theo dõi của đơn hàng của chính mình.");
        }
        String token = order.getTrackingToken();
        if (token == null) {
            // Đơn chèn tay sau V6 (seeder) chưa có token: gán muộn, lần đầu có người lấy link.
            orderTrackingRepository.assignTokenIfMissing(orderId, TrackingTokens.newToken());
            token = orderTrackingRepository.findTrackingTokenById(orderId)
                    .orElseThrow(() -> new IllegalStateException("Không tạo được link theo dõi cho đơn " + orderId));
        }
        return TrackingLinkResponse.builder()
                .orderCode(order.getOrderCode())
                .token(token)
                .path(PATH_PREFIX + token)
                .build();
    }

    private boolean isExpired(Order order) {
        if (order.getStatus() == null || !order.getStatus().isTerminal() || linkTtlDays <= 0) {
            return false;
        }
        LocalDateTime endedAt = order.getDeliveredAt() != null ? order.getDeliveredAt() : order.getUpdatedAt();
        return endedAt != null && endedAt.plusDays(linkTtlDays).isBefore(LocalDateTime.now(clock));
    }

    static String statusLabel(OrderStatus status) {
        if (status == null) return "Đang xử lý";
        return switch (status) {
            case PAYMENT_PENDING -> "Đang chờ xác nhận";
            case CREATED -> "Đang tìm tài xế";
            case PARTIALLY_ASSIGNED, ASSIGNED -> "Đã có tài xế nhận đơn";
            case PICKING_UP -> "Tài xế đang đến lấy hàng";
            case PARTIALLY_PICKED_UP -> "Đã lấy một phần kiện hàng";
            case PICKED_UP -> "Tài xế đã lấy hàng";
            case PARTIALLY_IN_TRANSIT -> "Một phần kiện hàng đang được giao";
            case IN_TRANSIT -> "Đang giao hàng";
            case PARTIALLY_DELIVERED -> "Đã giao một phần kiện hàng";
            case DELIVERED -> "Giao hàng thành công";
            case DELAYED -> "Đơn hàng bị chậm trễ";
            case RETURNING -> "Đang hoàn hàng về người gửi";
            case RETURNED -> "Đã hoàn hàng về người gửi";
            case CANCELED -> "Đơn hàng đã bị huỷ";
        };
    }

    /**
     * Timeline cho người nhận: bỏ dòng nội bộ (cần điều phối, sự cố ký quỹ),
     * gộp các dòng cùng một sự kiện nguồn (một sự kiện chạm nhiều kiện ghi nhiều
     * dòng), bỏ mốc trùng liền nhau. Chỉ trả tiêu đề dựng sẵn + thời điểm —
     * không trả description vì có ghi chú tài xế/vận hành.
     */
    static List<TimelineEntry> timeline(List<OrderHistory> histories) {
        List<OrderHistory> ascending = histories.stream()
                .filter(Objects::nonNull)
                .filter(history -> history.getStatus() != null && history.getStatus() != OrderStatus.PAYMENT_PENDING)
                .filter(history -> history.getEventType() == null || !INTERNAL_EVENT_TYPES.contains(history.getEventType()))
                .sorted(Comparator.comparing(OrderHistory::getCreatedAt, Comparator.nullsFirst(Comparator.naturalOrder())))
                .toList();

        Map<String, OrderHistory> firstOfEvent = new LinkedHashMap<>();
        for (OrderHistory history : ascending) {
            String key = history.getSourceEventId() != null
                    ? "event:" + history.getSourceEventId()
                    : "row:" + history.getId();
            firstOfEvent.putIfAbsent(key, history);
        }

        List<TimelineEntry> entries = new ArrayList<>();
        for (OrderHistory history : firstOfEvent.values()) {
            String title = timelineTitle(history);
            if (!entries.isEmpty() && entries.get(entries.size() - 1).getTitle().equals(title)) {
                continue;
            }
            entries.add(TimelineEntry.builder()
                    .status(history.getStatus())
                    .title(title)
                    .problem(isProblem(history))
                    .at(history.getCreatedAt())
                    .build());
        }
        java.util.Collections.reverse(entries);
        return entries;
    }

    static String timelineTitle(OrderHistory history) {
        if (OrderHistory.DELIVERY_FAILED.equals(history.getEventType())) {
            return "Giao hàng không thành công, đơn đang được hoàn về người gửi";
        }
        if (history.getTaskType() != null && history.getTaskStatus() != null) {
            String title = TASK_TITLES.get(history.getTaskType().toUpperCase() + ":" + history.getTaskStatus().toUpperCase());
            if (title != null) {
                return title;
            }
        }
        return switch (history.getStatus()) {
            case CREATED -> "Đơn hàng đã được tạo";
            case IN_TRANSIT -> "Đơn hàng đang được giao đến bạn";
            default -> statusLabel(history.getStatus());
        };
    }

    private static boolean isProblem(OrderHistory history) {
        return OrderHistory.DELIVERY_FAILED.equals(history.getEventType())
                || history.getStatus() == OrderStatus.DELAYED
                || history.getStatus() == OrderStatus.CANCELED
                || history.getStatus() == OrderStatus.RETURNING
                || history.getStatus() == OrderStatus.RETURNED;
    }

    /**
     * ETA đã hứa của điểm GIAO: dòng lịch sử DELIVERY mới nhất có ETA, của một
     * kiện còn chưa giao xong. Đơn tách nhiều xe thì lấy mốc muộn nhất — người
     * nhận chỉ nhận đủ hàng khi kiện cuối tới.
     */
    static Optional<LocalDateTime> estimatedDeliveryAt(List<OrderHistory> histories, List<ShipmentUnit> units) {
        Set<UUID> openUnitIds = new LinkedHashSet<>();
        for (ShipmentUnit unit : units) {
            if (unit.getId() != null && unit.getStatus() != null && !unit.getStatus().isTerminal()) {
                openUnitIds.add(unit.getId());
            }
        }
        Map<String, LocalDateTime> latestEtaPerUnit = new LinkedHashMap<>();
        histories.stream()
                .filter(history -> "DELIVERY".equalsIgnoreCase(history.getTaskType()))
                .filter(history -> history.getPlannedEtaAt() != null)
                .filter(history -> units.isEmpty() || history.getShipmentUnitId() == null
                        || openUnitIds.contains(history.getShipmentUnitId()))
                .sorted(Comparator.comparing(OrderHistory::getCreatedAt, Comparator.nullsLast(Comparator.reverseOrder())))
                .forEach(history -> latestEtaPerUnit.putIfAbsent(
                        String.valueOf(history.getShipmentUnitId()), history.getPlannedEtaAt()));
        return latestEtaPerUnit.values().stream().max(Comparator.naturalOrder());
    }

    private List<DeliveryDriver> deliveryDrivers(Order order, List<ShipmentUnit> units) {
        Set<UUID> driverIds = new LinkedHashSet<>();
        if (units.isEmpty()) {
            if (order.getDriverId() != null) driverIds.add(order.getDriverId());
        } else {
            for (ShipmentUnit unit : units) {
                if (unit.getStatus() == ShipmentUnitStatus.IN_TRANSIT && unit.getDriverId() != null) {
                    driverIds.add(unit.getDriverId());
                }
            }
        }
        return driverIds.stream()
                .map(driverDirectory::find)
                .flatMap(Optional::stream)
                .toList();
    }

    private static int packageCount(Order order, List<ShipmentUnit> units) {
        if (!units.isEmpty()) {
            return units.size();
        }
        return order.getItems() == null ? 0 : order.getItems().stream()
                .mapToInt(item -> item.getQuantity() != null ? item.getQuantity() : 0)
                .sum();
    }

    private static int deliveredPackageCount(Order order, List<ShipmentUnit> units) {
        if (!units.isEmpty()) {
            return (int) units.stream().filter(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED).count();
        }
        return order.getStatus() == OrderStatus.DELIVERED ? packageCount(order, units) : 0;
    }

    /**
     * Số tiền người nhận trả khi nhận hàng, đúng như app tài xế thu: đơn COD thu
     * tiền hàng (giá trị khai báo của các kiện chưa huỷ) + phí ship; đơn trả
     * trước không thu gì nên không trả block này — giá trị khai báo của đơn trả
     * trước là mức bồi thường nội bộ, không phải giá bán.
     */
    static CashOnDelivery cashOnDelivery(Order order, List<ShipmentUnit> units) {
        if (!"COD".equalsIgnoreCase(order.getPaymentMethod())
                || (order.getStatus() != null && NO_COLLECTION_STATUSES.contains(order.getStatus()))) {
            return null;
        }
        BigDecimal goods;
        if (!units.isEmpty()) {
            goods = units.stream()
                    .filter(unit -> unit.getStatus() != ShipmentUnitStatus.CANCELED)
                    .map(unit -> unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                            ? unit.getOrderItem().getDeclaredValue()
                            : BigDecimal.ZERO)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
        } else {
            goods = order.getItems() == null ? BigDecimal.ZERO : order.getItems().stream()
                    .map(OrderTrackingService::itemValue)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
        }
        BigDecimal shippingFee = order.getShippingFee() != null ? order.getShippingFee() : BigDecimal.ZERO;
        return CashOnDelivery.builder()
                .goodsAmount(goods)
                .shippingFee(shippingFee)
                .totalAmount(goods.add(shippingFee))
                .build();
    }

    private static BigDecimal itemValue(OrderItem item) {
        if (item.getDeclaredValue() == null || item.getQuantity() == null) {
            return BigDecimal.ZERO;
        }
        return item.getDeclaredValue().multiply(BigDecimal.valueOf(item.getQuantity()));
    }

    static String area(String district, String province) {
        String d = trimToNull(district);
        String p = trimToNull(province);
        if (d == null) return p;
        if (p == null) return d;
        return d + ", " + p;
    }

    /** "Nguyễn Văn An" -> "N. V. An"; một từ thì giữ chữ cái đầu. */
    static String maskName(String fullName) {
        String name = trimToNull(fullName);
        if (name == null) return null;
        String[] parts = name.split("\\s+");
        if (parts.length == 1) {
            return parts[0].substring(0, 1) + "***";
        }
        StringBuilder masked = new StringBuilder();
        for (int i = 0; i < parts.length - 1; i++) {
            masked.append(parts[i].substring(0, 1)).append(". ");
        }
        return masked.append(parts[parts.length - 1]).toString();
    }

    /** Chỉ giữ 3 số cuối để người nhận nhận ra số của mình. */
    static String maskPhone(String phone) {
        if (!StringUtils.hasText(phone)) return null;
        String digits = phone.replaceAll("\\D", "");
        if (digits.length() <= 3) return "***";
        return "*".repeat(digits.length() - 3) + digits.substring(digits.length() - 3);
    }

    private static String trimToNull(String value) {
        return StringUtils.hasText(value) ? value.trim() : null;
    }
}
