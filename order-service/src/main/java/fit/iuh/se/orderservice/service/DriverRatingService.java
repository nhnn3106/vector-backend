package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.dto.request.DriverRatingRequest;
import fit.iuh.se.orderservice.dto.response.DriverRatingResponse;
import fit.iuh.se.orderservice.entities.DriverRating;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.repositories.DriverRatingRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Doanh nghiệp chấm sao tài xế: mỗi (đơn, tài xế) một đánh giá, chỉ khi đơn đã
 * giao xong, chỉ chủ đơn, và sửa được trong một số ngày sau khi giao.
 */
@Service
@RequiredArgsConstructor
public class DriverRatingService {
    public static final int MAX_BATCH = 200;

    private final DriverRatingRepository ratingRepository;
    private final OrderRepository orderRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final TierProperties tierProperties;

    @Transactional
    public DriverRatingResponse rate(UUID orderId, UUID driverId, UUID callerUserId, DriverRatingRequest request) {
        Order order = orderRepository.findById(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy đơn " + orderId));
        if (callerUserId == null || !callerUserId.equals(order.getCustomerId())) {
            throw new ForbiddenException("Chỉ doanh nghiệp đặt đơn mới được đánh giá tài xế của đơn này.");
        }
        List<ShipmentUnit> units = shipmentUnitRepository.findByOrderId(order.getId());
        if (!isRatable(order, units)) {
            throw new BadRequestException("Chỉ đánh giá được khi đơn đã giao xong ít nhất một kiện.");
        }
        if (!ratableDriverIds(order, units).contains(driverId)) {
            throw new BadRequestException("Tài xế này chưa giao xong phần kiện của mình trong đơn "
                    + order.getOrderCode() + ".");
        }
        LocalDateTime editableUntil = editableUntil(order);
        if (LocalDateTime.now().isAfter(editableUntil)) {
            throw new ConflictException("Đã quá " + tierProperties.getRatingEditWindowDays()
                    + " ngày kể từ lúc giao, không thể đánh giá hoặc sửa đánh giá nữa.");
        }

        DriverRating rating = ratingRepository.findByOrderIdAndDriverId(orderId, driverId)
                .orElseGet(() -> DriverRating.builder()
                        .orderId(orderId)
                        .driverId(driverId)
                        .businessUserId(order.getCustomerId())
                        .enterpriseId(order.getEnterpriseId())
                        .build());
        rating.setStars(request.getStars());
        rating.setComment(StringUtils.hasText(request.getComment()) ? request.getComment().trim() : null);
        DriverRating saved = ratingRepository.save(rating);
        return toResponse(saved, order);
    }

    /** Đánh giá trên các đơn của chính doanh nghiệp đang gọi; đơn của người khác bị bỏ qua lặng lẽ. */
    @Transactional(readOnly = true)
    public List<DriverRatingResponse> listForBusiness(Collection<UUID> orderIds, UUID callerUserId) {
        Map<UUID, Order> ownedOrders = orderRepository.findAllById(limit(orderIds)).stream()
                .filter(order -> callerUserId != null && callerUserId.equals(order.getCustomerId()))
                .collect(Collectors.toMap(Order::getId, Function.identity()));
        if (ownedOrders.isEmpty()) {
            return List.of();
        }
        return ratingRepository.findByOrderIdIn(ownedOrders.keySet()).stream()
                .map(rating -> toResponse(rating, ownedOrders.get(rating.getOrderId())))
                .toList();
    }

    /**
     * Đánh giá tài xế nhận được — theo danh sách đơn nếu có, không thì các
     * đánh giá gần nhất.
     */
    @Transactional(readOnly = true)
    public List<DriverRatingResponse> listForDriver(UUID fleetDriverId, Collection<UUID> orderIds) {
        List<DriverRating> ratings = orderIds == null || orderIds.isEmpty()
                ? ratingRepository.findByDriverIdOrderByCreatedAtDesc(fleetDriverId, PageRequest.of(0, 50))
                : ratingRepository.findByDriverIdAndOrderIdIn(fleetDriverId, limit(orderIds));
        Map<UUID, Order> orders = orderRepository.findAllById(
                        ratings.stream().map(DriverRating::getOrderId).collect(Collectors.toSet())).stream()
                .collect(Collectors.toMap(Order::getId, Function.identity()));
        return ratings.stream()
                .map(rating -> toResponse(rating, orders.get(rating.getOrderId())))
                .toList();
    }

    /**
     * Đơn đã có ít nhất một kiện giao thành công: giao hết (DELIVERED) hoặc giao
     * một phần (PARTIALLY_DELIVERED) — kể cả khi kiện khác vẫn đang chạy hoặc
     * chưa có xe. Đơn nhiều kiện chia nhiều xe: tài xế giao xong phần mình thì
     * doanh nghiệp chấm được ngay, không phải chờ các xe khác (xem
     * {@link #ratableDriverIds}).
     */
    static boolean isRatable(Order order, List<ShipmentUnit> units) {
        return order.getStatus() == OrderStatus.DELIVERED
                || order.getStatus() == OrderStatus.PARTIALLY_DELIVERED;
    }

    /**
     * Tài xế đã giao xong phần của mình: có ít nhất một kiện DELIVERED và mọi
     * kiện tài xế đó nhận đều đã chốt (giao / huỷ / hoàn). Tài xế chỉ có kiện
     * huỷ/hoàn thì không được chấm. Giống cách tất toán chia tiền theo từng tài
     * xế (FleetEventListener#settleDeliveryPerDriver). Đơn legacy không có kiện
     * thì là tài xế của đơn.
     */
    Set<UUID> ratableDriverIds(Order order, List<ShipmentUnit> units) {
        Set<UUID> driverIds = new LinkedHashSet<>();
        if (units.isEmpty()) {
            if (order.getDriverId() != null) {
                driverIds.add(order.getDriverId());
            }
            return driverIds;
        }
        boolean perUnitDrivers = units.stream().anyMatch(unit -> unit.getDriverId() != null);
        Map<UUID, List<ShipmentUnit>> unitsByDriver = units.stream()
                .filter(unit -> driverOf(order, unit, perUnitDrivers) != null)
                .collect(Collectors.groupingBy(unit -> driverOf(order, unit, perUnitDrivers),
                        LinkedHashMap::new, Collectors.toList()));
        unitsByDriver.forEach((driverId, driverUnits) -> {
            boolean deliveredSome = driverUnits.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED);
            boolean finished = driverUnits.stream().allMatch(unit -> unit.getStatus().isTerminal());
            if (deliveredSome && finished) {
                driverIds.add(driverId);
            }
        });
        return driverIds;
    }

    /**
     * Tài xế chở kiện — cùng luật với tất toán (FleetEventListener#carrierOf).
     * Đơn ghi tài xế theo kiện thì kiện không có tài xế (đang chờ xe, hoặc huỷ
     * trước khi lên xe) không thuộc ai; nếu rơi về order.driverId (tài xế nhận
     * sau cùng) thì một kiện đang chờ xe sẽ chặn việc chấm tài xế đã giao xong
     * phần mình. Đơn cũ thì mọi kiện là của order.driverId.
     */
    private static UUID driverOf(Order order, ShipmentUnit unit, boolean perUnitDrivers) {
        if (unit.getDriverId() != null) {
            return unit.getDriverId();
        }
        boolean neverCarried = unit.getStatus() == ShipmentUnitStatus.CREATED
                || unit.getStatus() == ShipmentUnitStatus.CANCELED;
        return perUnitDrivers && neverCarried ? null : order.getDriverId();
    }

    private LocalDateTime editableUntil(Order order) {
        LocalDateTime deliveredAt = order.getDeliveredAt() != null ? order.getDeliveredAt() : order.getUpdatedAt();
        if (deliveredAt == null) {
            deliveredAt = LocalDateTime.now();
        }
        return deliveredAt.plusDays(tierProperties.getRatingEditWindowDays());
    }

    private DriverRatingResponse toResponse(DriverRating rating, Order order) {
        LocalDateTime editableUntil = order != null ? editableUntil(order) : null;
        return DriverRatingResponse.builder()
                .orderId(rating.getOrderId())
                .orderCode(order != null ? order.getOrderCode() : null)
                .driverId(rating.getDriverId())
                .stars(rating.getStars())
                .comment(rating.getComment())
                .createdAt(rating.getCreatedAt())
                .updatedAt(rating.getUpdatedAt())
                .editableUntil(editableUntil)
                .editable(editableUntil != null && !LocalDateTime.now().isAfter(editableUntil))
                .build();
    }

    private List<UUID> limit(Collection<UUID> orderIds) {
        if (orderIds == null) {
            return List.of();
        }
        if (orderIds.size() > MAX_BATCH) {
            throw new BadRequestException("Tối đa " + MAX_BATCH + " đơn mỗi lần tra đánh giá.");
        }
        return List.copyOf(new LinkedHashSet<>(orderIds));
    }
}
