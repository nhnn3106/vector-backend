package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.CustomerOrderStatsResponse;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.impl.OrderServiceImpl;
import jakarta.persistence.criteria.Join;
import jakarta.persistence.criteria.JoinType;
import jakarta.persistence.criteria.Predicate;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Tra cứu và thống kê đơn hàng của MỘT chủ doanh nghiệp. customerId luôn do
 * controller lấy từ JWT (hoặc do vai trò đặc quyền chỉ định) — service này
 * không bao giờ tự mở rộng phạm vi sang đơn của doanh nghiệp khác.
 */
@Service
@RequiredArgsConstructor
public class CustomerOrderService {

    /** Giới hạn khoảng báo cáo để một request không kéo hết lịch sử nhiều năm. */
    static final int MAX_REPORT_DAYS = 366;
    static final int MAX_PAGE_SIZE = 100;
    static final int TOP_DESTINATIONS = 5;

    private static final Set<OrderStatus> RETURN_STATUSES = EnumSet.of(OrderStatus.RETURNING, OrderStatus.RETURNED);

    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final OrderMapper orderMapper;
    private final OrderHistoryMapper orderHistoryMapper;

    @Transactional(readOnly = true)
    public PageResponse<OrderResponse> search(UUID customerId,
                                              Collection<OrderStatus> statuses,
                                              String keyword,
                                              LocalDate fromDate,
                                              LocalDate toDate,
                                              int page,
                                              int size,
                                              boolean includeHistories) {
        if (fromDate != null && toDate != null && fromDate.isAfter(toDate)) {
            throw new BadRequestException("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.");
        }
        int safeSize = Math.min(Math.max(size, 1), MAX_PAGE_SIZE);
        PageRequest pageable = PageRequest.of(Math.max(page, 0), safeSize, Sort.by("createdAt").descending());

        Page<Order> orderPage = orderRepository.findAll(
                buildSpecification(customerId, statuses, keyword, fromDate, toDate), pageable);
        Page<OrderResponse> responsePage = orderPage.map(orderMapper::toResponse);

        if (includeHistories && !responsePage.isEmpty()) {
            attachHistories(responsePage.getContent());
        }
        return PageResponse.from(responsePage);
    }

    @Transactional(readOnly = true)
    public CustomerOrderStatsResponse stats(UUID customerId, LocalDate fromDate, LocalDate toDate) {
        LocalDate to = toDate != null ? toDate : LocalDate.now();
        LocalDate from = fromDate != null ? fromDate : to.minusDays(29);
        if (from.isAfter(to)) {
            throw new BadRequestException("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.");
        }
        if (ChronoUnit.DAYS.between(from, to) + 1 > MAX_REPORT_DAYS) {
            throw new BadRequestException("Khoảng báo cáo tối đa " + MAX_REPORT_DAYS + " ngày.");
        }

        List<Order> orders = orderRepository.findByCustomerIdAndCreatedAtGreaterThanEqualAndCreatedAtLessThan(
                customerId, from.atStartOfDay(), to.plusDays(1).atStartOfDay());
        return aggregate(orders, from, to);
    }

    static CustomerOrderStatsResponse aggregate(List<Order> orders, LocalDate from, LocalDate to) {
        Map<LocalDate, CustomerOrderStatsResponse.DailyPoint> daily = new TreeMap<>();
        for (LocalDate day = from; !day.isAfter(to); day = day.plusDays(1)) {
            daily.put(day, CustomerOrderStatsResponse.DailyPoint.builder()
                    .date(day).shippingFee(BigDecimal.ZERO).build());
        }

        Map<String, Long> statusBreakdown = new LinkedHashMap<>();
        Map<String, CustomerOrderStatsResponse.AreaPoint> areas = new LinkedHashMap<>();
        long delivered = 0;
        long inProgress = 0;
        long canceled = 0;
        long returned = 0;
        long codOrders = 0;
        BigDecimal shippingFee = BigDecimal.ZERO;
        BigDecimal tierDiscount = BigDecimal.ZERO;
        BigDecimal codValue = BigDecimal.ZERO;
        BigDecimal collectedCod = BigDecimal.ZERO;
        long deliveryMinutesSum = 0;
        long deliveryMinutesCount = 0;

        for (Order order : orders) {
            OrderStatus status = order.getStatus();
            if (status != null) {
                statusBreakdown.merge(status.name(), 1L, Long::sum);
            }
            boolean isCanceled = status == OrderStatus.CANCELED;
            boolean isDelivered = status == OrderStatus.DELIVERED;
            if (isDelivered) {
                delivered++;
            } else if (isCanceled) {
                canceled++;
            } else if (status != null && RETURN_STATUSES.contains(status)) {
                returned++;
            } else {
                inProgress++;
            }

            BigDecimal fee = isCanceled ? BigDecimal.ZERO : nullSafe(order.getShippingFee());
            shippingFee = shippingFee.add(fee);
            if (!isCanceled) {
                tierDiscount = tierDiscount.add(nullSafe(order.getTierDiscountAmount()));
            }

            // Tiền thu hộ = tiền hàng các quy cách chưa "Đã thanh toán", ở cả đơn
            // COD lẫn PREPAID (paymentMethod chỉ còn là người trả phí ship).
            BigDecimal collectible = isCanceled ? BigDecimal.ZERO : GoodsCollection.computeTotalCodValue(order);
            if (collectible.signum() > 0) {
                codOrders++;
                codValue = codValue.add(collectible);
                if (isDelivered) {
                    collectedCod = collectedCod.add(collectible);
                }
            }

            if (isDelivered && order.getDeliveredAt() != null && order.getCreatedAt() != null) {
                long minutes = Duration.between(order.getCreatedAt(), order.getDeliveredAt()).toMinutes();
                if (minutes >= 0) {
                    deliveryMinutesSum += minutes;
                    deliveryMinutesCount++;
                }
            }

            if (order.getCreatedAt() != null) {
                CustomerOrderStatsResponse.DailyPoint point = daily.get(order.getCreatedAt().toLocalDate());
                if (point != null) {
                    point.setOrders(point.getOrders() + 1);
                    if (isDelivered) point.setDelivered(point.getDelivered() + 1);
                    if (isCanceled) point.setCanceled(point.getCanceled() + 1);
                    point.setShippingFee(point.getShippingFee().add(fee));
                }
            }

            if (!isCanceled) {
                String area = destinationArea(order.getContact());
                CustomerOrderStatsResponse.AreaPoint point = areas.computeIfAbsent(area,
                        key -> CustomerOrderStatsResponse.AreaPoint.builder()
                                .area(key).shippingFee(BigDecimal.ZERO).build());
                point.setOrders(point.getOrders() + 1);
                point.setShippingFee(point.getShippingFee().add(fee));
            }
        }

        List<CustomerOrderStatsResponse.AreaPoint> topDestinations = areas.values().stream()
                .sorted(Comparator.comparingLong(CustomerOrderStatsResponse.AreaPoint::getOrders).reversed()
                        .thenComparing(CustomerOrderStatsResponse.AreaPoint::getArea))
                .limit(TOP_DESTINATIONS)
                .collect(Collectors.toList());

        return CustomerOrderStatsResponse.builder()
                .fromDate(from)
                .toDate(to)
                .totalOrders(orders.size())
                .deliveredOrders(delivered)
                .inProgressOrders(inProgress)
                .canceledOrders(canceled)
                .returnedOrders(returned)
                .totalShippingFee(shippingFee)
                .totalTierDiscount(tierDiscount)
                .codOrders(codOrders)
                .totalCodValue(codValue)
                .collectedCodValue(collectedCod)
                .averageDeliveryMinutes(deliveryMinutesCount == 0
                        ? null
                        : (double) deliveryMinutesSum / deliveryMinutesCount)
                .statusBreakdown(statusBreakdown)
                .daily(new ArrayList<>(daily.values()))
                .topDestinations(topDestinations)
                .build();
    }

    static final String UNKNOWN_AREA = "Chưa xác định quận";

    /**
     * Quận/huyện của điểm giao, do OrderAreaTagger tra từ toạ độ bằng CHÍNH lớp
     * ranh giới hành chính chuẩn (DistrictLocator). Không đoán từ chuỗi địa chỉ
     * Mapbox — Mapbox chỉ trả tên khu vực kiểu "Sai Gon", không phải quận.
     */
    static String destinationArea(OrderContact contact) {
        if (contact == null) return UNKNOWN_AREA;
        String district = trimToNull(contact.getReceiverDistrict());
        String province = trimToNull(contact.getReceiverProvince());
        if (district == null) return UNKNOWN_AREA;
        return province != null ? district + ", " + province : district;
    }

    private void attachHistories(List<OrderResponse> responses) {
        List<UUID> orderIds = responses.stream().map(OrderResponse::getId).toList();
        Map<UUID, List<OrderHistory>> byOrder = orderHistoryRepository
                .findByOrderIdInOrderByCreatedAtDesc(orderIds).stream()
                .collect(Collectors.groupingBy(OrderHistory::getOrderId, LinkedHashMap::new, Collectors.toList()));
        for (OrderResponse response : responses) {
            List<OrderHistoryResponse> histories = orderHistoryMapper.toResponseList(
                    byOrder.getOrDefault(response.getId(), List.of()));
            response.setHistories(histories);
        }
    }

    static Specification<Order> buildSpecification(UUID customerId,
                                                   Collection<OrderStatus> statuses,
                                                   String keyword,
                                                   LocalDate fromDate,
                                                   LocalDate toDate) {
        String normalizedKeyword = trimToNull(keyword);
        return (root, query, cb) -> {
            List<Predicate> predicates = new ArrayList<>();
            if (customerId != null) {
                predicates.add(cb.equal(root.get("customerId"), customerId));
            }
            if (statuses != null && !statuses.isEmpty()) {
                predicates.add(root.get("status").in(statuses));
            }
            if (fromDate != null) {
                predicates.add(cb.greaterThanOrEqualTo(root.get("createdAt"), fromDate.atStartOfDay()));
            }
            if (toDate != null) {
                predicates.add(cb.lessThan(root.get("createdAt"), toDate.plusDays(1).atStartOfDay()));
            }
            if (normalizedKeyword != null) {
                String pattern = "%" + escapeLike(normalizedKeyword.toLowerCase(Locale.ROOT)) + "%";
                Join<Order, OrderContact> contact = root.join("contact", JoinType.LEFT);
                predicates.add(cb.or(
                        cb.like(cb.lower(root.get("orderCode")), pattern, '\\'),
                        cb.like(cb.lower(contact.get("receiverName")), pattern, '\\'),
                        cb.like(cb.lower(contact.get("receiverPhone")), pattern, '\\'),
                        cb.like(cb.lower(contact.get("receiverLabel")), pattern, '\\'),
                        cb.like(cb.lower(contact.get("receiverAddress")), pattern, '\\'),
                        cb.like(cb.lower(contact.get("senderLabel")), pattern, '\\')));
            }
            return cb.and(predicates.toArray(new Predicate[0]));
        };
    }

    private static String escapeLike(String value) {
        return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }

    private static String trimToNull(String value) {
        if (value == null) return null;
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static BigDecimal nullSafe(BigDecimal value) {
        return value != null ? value : BigDecimal.ZERO;
    }
}
