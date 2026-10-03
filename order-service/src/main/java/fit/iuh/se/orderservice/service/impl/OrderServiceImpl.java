package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.CreateOrderItemRequest;
import fit.iuh.se.orderservice.dto.request.PricingLocationRequest;
import fit.iuh.se.orderservice.dto.request.PricingPackageRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.event.ShipmentUnitDispatchDto;
import fit.iuh.se.orderservice.dto.event.OrderCancellationRequestedEvent;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.OrderService;
import fit.iuh.se.orderservice.service.PricingQuoteService;
import fit.iuh.se.orderservice.service.TierPolicy;
import fit.iuh.se.orderservice.service.TierService;
import fit.iuh.se.orderservice.service.EnterpriseOwnershipResolver;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.client.RestTemplate;
import org.springframework.http.ResponseEntity;
import java.time.LocalDateTime;
import java.util.ArrayList;

@Slf4j
@Service
@RequiredArgsConstructor
public class OrderServiceImpl implements OrderService {

    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final OrderMapper orderMapper;
    private final OrderHistoryMapper orderHistoryMapper;
    private final fit.iuh.se.orderservice.publisher.OrderEventPublisher orderEventPublisher;
    private final PricingQuoteService pricingQuoteService;
    private final SimpMessagingTemplate messagingTemplate;
    private final RestTemplate restTemplate;
    private final DriverEscrowService driverEscrowService;
    private final EnterpriseOwnershipResolver enterpriseOwnershipResolver;
    private final TierService tierService;
    private final fit.iuh.se.orderservice.geo.OrderAreaTagger orderAreaTagger;
    private final fit.iuh.se.orderservice.service.QuotedPriceService quotedPriceService;
    private final org.springframework.context.ApplicationEventPublisher applicationEventPublisher;
    private final fit.iuh.se.orderservice.service.ColdChainAvailability coldChainAvailability;
    // Cứng "localhost" thì trong docker order-service tự gọi chính mình, không tới payment.
    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentServiceBaseUrl;

    @Override
    public PricingQuoteResponse getPricingQuote(PricingQuoteRequest request) {
        return pricingQuoteService.getQuote(request);
    }

    @Override
    public PricingQuoteResponse getPricingQuote(PricingQuoteRequest request, UUID callerUserId) {
        // Lưu lại để tạo đơn trong vài phút tới giữ đúng giá này (xem QuotedPriceService).
        PricingQuoteResponse quote = quotedPriceService.quote(request, callerUserId);
        tierService.enterpriseTierForOwner(callerUserId).ifPresentOrElse(
                tier -> applyTierDiscount(quote, tier.getDiscountRate(), tier.getTier()),
                () -> applyTierDiscount(quote, BigDecimal.ZERO, null));
        coldChainAvailability.warningFor(quote.getTemperatureRequirement()).ifPresent(quote::setColdChainWarning);
        return quote;
    }

    /**
     * Trừ ưu đãi hạng doanh nghiệp vào báo giá. shippingFee sau đó là cước thực
     * thu; baseShippingFee giữ cước gốc để hiển thị dòng "ưu đãi hạng".
     */
    static void applyTierDiscount(PricingQuoteResponse quote, BigDecimal rate, MembershipTier tier) {
        BigDecimal base = quote.getShippingFee() != null ? quote.getShippingFee() : BigDecimal.ZERO;
        BigDecimal discount = TierPolicy.discountAmount(base, rate);
        quote.setBaseShippingFee(base);
        quote.setTier(tier);
        quote.setTierLabel(tier != null ? tier.getLabel() : null);
        quote.setTierDiscountRate(rate != null ? rate : BigDecimal.ZERO);
        quote.setTierDiscountAmount(discount);
        quote.setShippingFee(base.subtract(discount));
    }

    @Override
    @Transactional
    public OrderResponse createOrder(CreateOrderRequest request, String authorizationHeader) {
        log.info("Creating new order for customer: {}", request.getCustomerId());

        UUID ownerUserId = enterpriseOwnershipResolver.resolveOwnerUserId(
                request.getEnterpriseId(), authorizationHeader);
        if (!ownerUserId.equals(request.getCustomerId())) {
            throw new ForbiddenException("customerId must be the IAM owner of the selected enterprise.");
        }

        assertSingleTemperature(request);
        assertFragileItemsDeclareValue(request);

        Order order = orderMapper.toEntity(request);
        orderMapper.linkRelationships(order); // Explicitly link relationships because MapStruct builder bypasses @AfterMapping

        // Set generated & calculated fields
        order.setOrderCode(generateOrderCode());
        order.setPaymentStatus("UNPAID");
        order.setStatus(OrderStatus.CREATED);
        
        if (order.getServiceType() == null) {
            order.setServiceType(ServiceType.STANDARD);
        }
        if (order.getPriorityType() == null) {
            order.setPriorityType(PriorityType.NORMAL);
        }
        // Có quoteId còn hạn thì giữ đúng giá doanh nghiệp đã thấy; không thì tính mới.
        PricingQuoteResponse quote = quotedPriceService.forOrder(
                request.getQuoteId(), request.getCustomerId(),
                buildPricingQuoteRequest(request, order.getServiceType()));
        order.setPricingQuoteId(quote.getQuoteId());
        // Ưu đãi hạng tính theo đúng doanh nghiệp của đơn (đã xác minh chủ ở trên).
        BigDecimal discountRate = tierService.discountRateForEnterprise(request.getEnterpriseId());
        applyTierDiscount(quote, discountRate, null);
        order.setBaseShippingFee(quote.getBaseShippingFee());
        order.setTierDiscountRate(quote.getTierDiscountRate());
        order.setTierDiscountAmount(quote.getTierDiscountAmount());
        order.setCargoFee(quote.getCargoFee());
        order.setFragileFee(quote.getFragileFee());
        order.setShippingFee(quote.getShippingFee());
        log.info(
                "Calculated shipping fee: {} VND for {} km (surge multiplier: {})",
                quote.getShippingFee(), quote.getDistanceKm(), quote.getSurgeMultiplier());

        // Declared value is an insurance/claim cap, not the goods price and
        // must never be silently added to the delivery charge.
        order.setTotalAmount(order.getShippingFee());
        order.setFinalAmount(order.getShippingFee());

        createShipmentUnits(order);
        // Quận/tỉnh tra từ toạ độ (xem DistrictLocator) — web không gửi trường quận.
        orderAreaTagger.tag(order.getContact());

        if (request.getPaymentMethod() != null) {
            order.setPaymentMethod(request.getPaymentMethod().toUpperCase());
        }

        assertBusinessWalletNotNegative(order.getCustomerId());

        if ("PREPAID".equals(order.getPaymentMethod())) {
            try {
                // Trước đây dùng Math.abs(customerId.getMostSignificantBits()) — một hàm
                // băm mất mát, không tra ngược được và có thể đụng độ. Ví phải khoá theo
                // đúng id người dùng IAM thì cổng doanh nghiệp mới tra ra được ví của họ.
                String walletUserId = order.getCustomerId() != null ? order.getCustomerId().toString() : null;
                if (walletUserId == null) {
                    throw new BadRequestException("Đơn thiếu customerId nên không xác định được ví để trừ tiền.");
                }
                // order.getId() chưa có ở bước này (chưa lưu DB) — chỉ có orderCode để
                // đối chiếu, đủ để bút toán ghi rõ đơn nào thay vì chung chung.
                String holdUrl = paymentServiceBaseUrl + "/api/v1/payments/hold?userId=" + walletUserId
                        + "&amount=" + order.getFinalAmount() + "&orderCode=" + order.getOrderCode();
                ResponseEntity<String> response = restTemplate.postForEntity(holdUrl, null, String.class);
                
                if (response.getStatusCode().is2xxSuccessful()) {
                    order.setPaymentStatus("HELD");
                } else {
                    throw new BadRequestException("Insufficient wallet balance for PREPAID order.");
                }
            } catch (Exception e) {
                throw new BadRequestException("Payment hold failed: " + e.getMessage());
            }
        }

        Order savedOrder = orderRepository.save(order);

        // Add Initial History
        OrderHistory initialHistory = OrderHistory.builder()
                .orderId(savedOrder.getId())
                .status(OrderStatus.CREATED)
                .description("Order created successfully")
                .updatedByUserId(request.getCustomerId())
                .build();
        orderHistoryRepository.save(initialHistory);
        
        publishOrderCreatedEvent(savedOrder);
        
        log.info("Order created successfully with ID: {} and code: {}", savedOrder.getId(), savedOrder.getOrderCode());
        OrderResponse response = orderMapper.toResponse(savedOrder);
        response.setHistories(List.of(orderHistoryMapper.toResponse(initialHistory)));
        return response;
    }

    @Override
    @Transactional(readOnly = true)
    public OrderResponse getOrderById(UUID id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));
        OrderResponse response = orderMapper.toResponse(order);
        response.setHistories(getOrderHistories(id));
        return response;
    }

    @Override
    @Transactional(readOnly = true)
    public OrderResponse getOrderByCode(String orderCode) {
        Order order = orderRepository.findByOrderCode(orderCode)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with code: " + orderCode));
        OrderResponse response = orderMapper.toResponse(order);
        response.setHistories(getOrderHistories(order.getId()));
        return response;
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<OrderResponse> getAllOrders(int page, int size, String sortBy, String sortDir) {
        Sort sort = sortDir.equalsIgnoreCase(Sort.Direction.ASC.name()) ? Sort.by(sortBy).ascending() : Sort.by(sortBy).descending();
        Pageable pageable = PageRequest.of(page, size, sort);
        Page<Order> orderPage = orderRepository.findAll(pageable);
        Page<OrderResponse> responsePage = orderPage.map(orderMapper::toResponse);
        return PageResponse.from(responsePage);
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<OrderResponse> getOrdersByCustomerId(UUID customerId, int page, int size) {
        Pageable pageable = PageRequest.of(page, size, Sort.by("createdAt").descending());
        Page<Order> orderPage = orderRepository.findByCustomerId(customerId, pageable);
        Page<OrderResponse> responsePage = orderPage.map(orderMapper::toResponse);
        return PageResponse.from(responsePage);
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<OrderResponse> getOrdersByStatus(OrderStatus status, int page, int size) {
        Pageable pageable = PageRequest.of(page, size, Sort.by("createdAt").descending());
        Page<Order> orderPage = orderRepository.findByStatus(status, pageable);
        Page<OrderResponse> responsePage = orderPage.map(orderMapper::toResponse);
        return PageResponse.from(responsePage);
    }

    @Override
    @Transactional(readOnly = true)
    public List<OrderHistoryResponse> getOrderHistories(UUID orderId) {
        if (!orderRepository.existsById(orderId)) {
            throw new ResourceNotFoundException("Order not found with ID: " + orderId);
        }
        List<OrderHistory> histories = orderHistoryRepository.findByOrderIdOrderByCreatedAtDesc(orderId);
        return orderHistoryMapper.toResponseList(histories);
    }

    @Override
    @Transactional
    public OrderResponse updateOrderStatus(UUID id, UpdateOrderStatusRequest request) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));

        OrderStatus newStatus = request.getStatus();
        log.info("Updating status for order {} from {} to {}", id, order.getStatus(), newStatus);

        if (newStatus == null) {
            throw new BadRequestException("Order status is required");
        }
        if (newStatus == order.getStatus()) {
            return orderMapper.toResponse(order);
        }
        if (order.getStatus().isTerminal() || newStatus.isLifecycleRegressionFrom(order.getStatus())) {
            log.warn("Ignoring stale status update for order {}: {} -> {}", id, order.getStatus(), newStatus);
            return orderMapper.toResponse(order);
        }

        order.setStatus(newStatus);
        if (request.getDriverId() != null) {
            order.setDriverId(request.getDriverId());
        }

        Order updatedOrder = orderRepository.save(order);

        // Ký quỹ tài xế KHÔNG giữ ở đây nữa: giữ theo từng lần tài xế nhận chuyến
        // (DispatcherEventListener#handleDriverAssigned), vì đơn chia nhiều tài xế
        // chỉ chuyển sang ASSIGNED một lần — xem DriverEscrowService#holdForAssignment.

        OrderHistory history = OrderHistory.builder()
                .orderId(id)
                .status(newStatus)
                .locationHubId(request.getLocationHubId())
                .driverId(request.getDriverId())
                .description(request.getDescription() != null ? request.getDescription() : "Status updated to " + newStatus)
                .evidenceImageUrl(request.getEvidenceImageUrl())
                .updatedByUserId(request.getUpdatedByUserId())
                .build();

        orderHistoryRepository.save(history);

        try {
            Map<String, String> payload = Map.of(
                "orderId", id.toString(),
                "status", newStatus.name(),
                "driverId", request.getDriverId() != null ? request.getDriverId().toString() : ""
            );
            
            messagingTemplate.convertAndSend("/topic/orders/" + id, (Object) payload);
            
            if (updatedOrder.getCustomerId() != null) {
                messagingTemplate.convertAndSend("/topic/customers/" + updatedOrder.getCustomerId() + "/orders", (Object) payload);
            }
        } catch (Exception e) {
            log.error("Failed to push WebSocket event for order {}: {}", id, e.getMessage(), e);
        }

        return orderMapper.toResponse(updatedOrder);
    }

    @Override
    @Transactional
    public OrderResponse cancelOrder(UUID id, String reason, UUID cancelledByUserId) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));

        if (order.getStatus() == OrderStatus.DELIVERED || order.getStatus() == OrderStatus.CANCELED) {
            throw new BadRequestException("Order cannot be cancelled in status: " + order.getStatus());
        }

        List<ShipmentUnit> units = order.getShipmentUnits() == null
                ? List.of()
                : new ArrayList<>(order.getShipmentUnits());
        boolean cancelWholeOrder = false;
        boolean returnWholeOrder = false;
        List<UUID> cancelUnitIds = new ArrayList<>();
        List<UUID> returnUnitIds = new ArrayList<>();
        List<ShipmentUnit> cancelledUnits = new ArrayList<>();

        if (units.isEmpty()) {
            cancelLegacyOrder(order, cancelUnitIds, returnUnitIds);
            cancelWholeOrder = order.getStatus() == OrderStatus.CANCELED;
            returnWholeOrder = order.getStatus() == OrderStatus.RETURNING;
        } else {
            for (ShipmentUnit unit : units) {
                switch (unit.getStatus()) {
                    case CREATED, ASSIGNED, PICKING_UP -> {
                        unit.setStatus(ShipmentUnitStatus.CANCELED);
                        cancelUnitIds.add(unit.getId());
                        cancelledUnits.add(unit);
                        saveCancellationHistory(order, unit, OrderStatus.CANCELED, reason, cancelledByUserId);
                    }
                    case PICKED_UP, IN_TRANSIT, RETURNING -> {
                        if (unit.getStatus() != ShipmentUnitStatus.RETURNING) {
                            unit.setStatus(ShipmentUnitStatus.RETURNING);
                            saveCancellationHistory(order, unit, OrderStatus.RETURNING, reason, cancelledByUserId);
                        }
                        returnUnitIds.add(unit.getId());
                    }
                    case DELIVERED, CANCELED, RETURNED -> {
                        // A delivered or already-final unit remains immutable.
                    }
                    case DELAYED -> throw new BadRequestException(
                            "Order contains a delayed shipment unit and requires manual review before cancellation");
                }
            }
            order.setStatus(deriveCancellationStatus(units));
            // Dispatcher matches a whole-order cancellation by the parent order id.
            // Without this flag, an order whose every physical unit was cancelled
            // still left its OFFERED manifest alive because Dispatcher only tried
            // to match selected shipment-unit ids.
            cancelWholeOrder = units.stream()
                    .allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.CANCELED);
            refundPrepaidHoldIfApplicable(order);
            if (!cancelWholeOrder) {
                releaseUnitsCancelledBeforePickup(order, cancelledUnits);
            }
            if (order.getStatus() == OrderStatus.PARTIALLY_DELIVERED
                    && units.stream().allMatch(unit -> unit.getStatus().isTerminal())) {
                // Huỷ phần còn lại của đơn đã giao một phần: không còn sự kiện
                // tài xế nào tới để chốt đơn, nên tất toán phần đã giao ngay.
                applicationEventPublisher.publishEvent(
                        new fit.iuh.se.orderservice.service.OrderRemainderCancelledEvent(order, units));
            }
        }

        OrderHistory orderHistory = OrderHistory.builder()
                .orderId(id)
                .status(order.getStatus())
                .description(order.getStatus() == OrderStatus.RETURNING
                        ? "Cancellation accepted; returning collected shipment units"
                        : "Order cancelled before pickup")
                .updatedByUserId(cancelledByUserId)
                .build();
        orderHistoryRepository.save(orderHistory);

        Order cancelledOrder = orderRepository.save(order);

        // Doanh nghiệp huỷ đơn đã có tài xế nhận (ký quỹ đã giữ từ lúc ASSIGNED) —
        // hoàn lại ngay, bất kể huỷ trước hay sau khi lấy hàng. An toàn khi gọi
        // trùng với nhánh huỷ/trả hàng của FleetEventListener vì payment-service
        // tự no-op nếu không còn escrow để hoàn.
        if (cancelledOrder.getDriverId() != null && cancelledOrder.getStatus() == OrderStatus.CANCELED) {
            driverEscrowService.refundForCancellation(cancelledOrder);
        }

        publishOrderCancellationRequested(
                cancelledOrder,
                cancelUnitIds,
                returnUnitIds,
                cancelWholeOrder,
                returnWholeOrder,
                reason,
                cancelledByUserId);

        log.info("Cancellation requested for order {}: {} unit(s) cancelled, {} unit(s) returning", id,
                cancelUnitIds.size(), returnUnitIds.size());
        OrderResponse response = orderMapper.toResponse(cancelledOrder);
        // getOrderById/getOrderByCode đều trả kèm histories — thiếu ở đây khiến
        // client nào merge thẳng response này đè lên bản ghi cũ sẽ mất trắng
        // histories (vd. cột "Tài xế nhận đơn" trên dashboard rơi về rỗng).
        response.setHistories(getOrderHistories(id));
        return response;
    }

/**
 * Hoàn phí ship đã giữ khi đặt đơn PREPAID (giữ lúc tạo đơn, xem
 * {@link #createOrder}). Dùng chung cho mọi nhánh huỷ đơn — trước đây chỉ
 * {@link #cancelLegacyOrder} gọi, nên đơn tạo theo đường đi hiện tại (luôn
 * có shipmentUnits, không rơi vào nhánh legacy) huỷ xong tiền vẫn bị giữ mãi
 * bên ví doanh nghiệp, không có gì hoàn lại.
 */
private void refundPrepaidHoldIfApplicable(Order order) {
    // Once any goods are already on the vehicle, cancellation becomes a return
    // flow and the held amount must remain available for manual reconciliation.
    // Only a fully pre-pickup cancellation is safe to refund automatically.
    if (order.getStatus() != OrderStatus.CANCELED
            || !"PREPAID".equals(order.getPaymentMethod())
            || !"HELD".equals(order.getPaymentStatus())) {
        return;
    }
    // Dùng đúng IAM customerId để payment service xác định wallet.
    String walletUserId = order.getCustomerId() != null ? order.getCustomerId().toString() : null;
    if (walletUserId == null) {
        log.error("Đơn {} thiếu customerId nên không xác định được ví để hoàn tiền.", order.getId());
        return;
    }
    try {
        String refundUrl = paymentServiceBaseUrl
                + "/api/v1/payments/release"
                + "?userId=" + walletUserId
                + "&amount=" + order.getFinalAmount()
                + "&action=REFUND"
                + "&orderId=" + order.getId()
                + "&orderCode=" + order.getOrderCode();
        restTemplate.postForEntity(refundUrl, null, String.class);
        order.setPaymentStatus("REFUNDED");
    } catch (Exception e) {
        log.error("Failed to refund funds for cancellation of order {}: {}", order.getId(), e.getMessage(), e);
    }
}

private void cancelLegacyOrder(
        Order order,
        List<UUID> cancelUnitIds,
        List<UUID> returnUnitIds
) {
    refundPrepaidHoldIfApplicable(order);

    // Xử lý trạng thái order legacy
    switch (order.getStatus()) {
        case CREATED,
             PARTIALLY_ASSIGNED,
             ASSIGNED,
             PICKING_UP ->
                order.setStatus(OrderStatus.CANCELED);

        case PICKED_UP,
             PARTIALLY_PICKED_UP,
             PARTIALLY_IN_TRANSIT,
             IN_TRANSIT,
             RETURNING ->
                order.setStatus(OrderStatus.RETURNING);

        default ->
                throw new BadRequestException(
                        "Order cannot be cancelled in status: " + order.getStatus()
                );
    }
}

    /**
     * Huỷ một phần kiện (các kiện khác đã giao / đang chở): kiện chưa lên xe mà
     * đã có tài xế nhận thì hoàn ngay ký quỹ của đúng các kiện đó cho tài xế,
     * rồi gỡ tài xế khỏi kiện — tài xế chưa từng chở kiện này, nên tất toán sau
     * đó không được tính tiền hàng hay phần cước của kiện cho họ (xem
     * FleetEventListener#carrierOf). Huỷ cả đơn vẫn đi đường cũ
     * ({@link DriverEscrowService#refundForCancellation}).
     */
    private void releaseUnitsCancelledBeforePickup(Order order, List<ShipmentUnit> cancelledUnits) {
        Map<UUID, BigDecimal> escrowByDriver = new java.util.LinkedHashMap<>();
        for (ShipmentUnit unit : cancelledUnits) {
            if (unit.getDriverId() == null) {
                continue;
            }
            BigDecimal value = unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                    ? unit.getOrderItem().getDeclaredValue()
                    : BigDecimal.ZERO;
            escrowByDriver.merge(unit.getDriverId(), value, BigDecimal::add);
            unit.setDriverId(null);
        }
        escrowByDriver.forEach((driverId, amount) -> {
            if (amount.compareTo(BigDecimal.ZERO) > 0) {
                driverEscrowService.refundForDriver(order, driverId, amount);
            }
        });
    }

    /**
     * Ví doanh nghiệp âm nghĩa là còn nợ cước/phí hoàn của đơn giao không
     * thành công (payment-service cho phép thu xuống âm để trả tài xế ngay) —
     * chặn tạo đơn mới tới khi nạp đủ. Không hỏi được payment-service thì cho
     * qua: đơn PREPAID vẫn bị chặn ở bước giữ tiền, chặn cả đơn COD chỉ vì
     * payment-service tạm lỗi là quá tay.
     */
    private void assertBusinessWalletNotNegative(UUID customerId) {
        if (customerId == null) {
            return;
        }
        BigDecimal balance;
        try {
            ResponseEntity<Map> response = restTemplate.getForEntity(
                    paymentServiceBaseUrl + "/api/v1/payments/business-balance?userId=" + customerId, Map.class);
            Object raw = response.getBody() != null ? response.getBody().get("balance") : null;
            if (raw == null) {
                return;
            }
            balance = new BigDecimal(raw.toString());
        } catch (Exception e) {
            log.warn("Không kiểm tra được số dư ví doanh nghiệp {} trước khi tạo đơn: {}", customerId, e.getMessage());
            return;
        }
        if (balance.signum() < 0) {
            // JSON trả số dạng double (15000.0) — làm tròn tới đồng và nhóm hàng nghìn kiểu Việt Nam: 15.000đ.
            String owed = java.text.NumberFormat.getIntegerInstance(java.util.Locale.forLanguageTag("vi-VN"))
                    .format(balance.negate().setScale(0, java.math.RoundingMode.HALF_UP));
            throw new BadRequestException("Ví doanh nghiệp đang âm " + owed
                    + "đ (cước/phí hoàn của đơn giao không thành công). Vui lòng nạp tiền trước khi tạo đơn mới.");
        }
    }

    private OrderStatus deriveCancellationStatus(List<ShipmentUnit> units) {
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNING)) {
            return OrderStatus.RETURNING;
        }
        if (units.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.CANCELED)) {
            return OrderStatus.CANCELED;
        }
        if (units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)) {
            return OrderStatus.PARTIALLY_DELIVERED;
        }
        return OrderStatus.CANCELED;
    }

    private void saveCancellationHistory(
            Order order,
            ShipmentUnit unit,
            OrderStatus status,
            String reason,
            UUID cancelledByUserId) {
        orderHistoryRepository.save(OrderHistory.builder()
                .orderId(order.getId())
                .shipmentUnitId(unit.getId())
                .status(status)
                .description(reason != null && !reason.isBlank()
                        ? "Cancellation requested: " + reason
                        : "Cancellation requested")
                .updatedByUserId(cancelledByUserId)
                .build());
    }

    private void publishOrderCancellationRequested(
            Order order,
            List<UUID> cancelUnitIds,
            List<UUID> returnUnitIds,
            boolean cancelWholeOrder,
            boolean returnWholeOrder,
            String reason,
            UUID cancelledByUserId) {
        try {
            orderEventPublisher.publishOrderCancellationRequested(OrderCancellationRequestedEvent.builder()
                    .orderId(order.getId())
                    .cancelShipmentUnitIds(cancelUnitIds)
                    .returnShipmentUnitIds(returnUnitIds)
                    .cancelWholeOrder(cancelWholeOrder)
                    .returnWholeOrder(returnWholeOrder)
                    .reason(reason)
                    .requestedByUserId(cancelledByUserId)
                    .timestamp(LocalDateTime.now())
                    .build());
        } catch (Exception exception) {
            log.error("Failed to publish cancellation request for order {}", order.getId(), exception);
        }
    }

    public static BigDecimal computeTotalDeclaredValue(Order order) {
        if (order.getItems() == null) {
            return BigDecimal.ZERO;
        }
        return order.getItems().stream()
                .filter(item -> item.getDeclaredValue() != null)
                .map(item -> item.getDeclaredValue().multiply(BigDecimal.valueOf(
                        item.getQuantity() != null ? item.getQuantity() : 0)))
                .reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    private String generateOrderCode() {
        String code;
        do {
            long timestamp = System.currentTimeMillis() % 1000000;
            String randomPart = UUID.randomUUID().toString().substring(0, 4).toUpperCase();
            code = "ORD-" + timestamp + "-" + randomPart;
        } while (orderRepository.existsByOrderCode(code));
        return code;
    }

    private void publishOrderCreatedEvent(Order order) {
        try {
            fit.iuh.se.orderservice.entities.OrderContact contact = order.getContact();
            Double totalWeight = 0.0;
            if (order.getItems() != null) {
                totalWeight = order.getItems().stream()
                        .mapToDouble(item -> item.getWeight() != null ? item.getWeight() * item.getQuantity() : 0.0)
                        .sum();
            }

            fit.iuh.se.orderservice.dto.event.OrderCreatedEvent event = fit.iuh.se.orderservice.dto.event.OrderCreatedEvent.builder()
                    .orderId(order.getId())
                    .orderCode(order.getOrderCode())
                    .customerId(order.getCustomerId())
                    .enterpriseId(order.getEnterpriseId())
                    .senderName(contact != null ? contact.getSenderName() : null)
                    .senderPhone(contact != null ? contact.getSenderPhone() : null)
                    .senderAddress(contact != null ? contact.getSenderAddress() : null)
                    .senderLat(contact != null ? contact.getSenderLat() : null)
                    .senderLng(contact != null ? contact.getSenderLng() : null)
                    .receiverName(contact != null ? contact.getReceiverName() : null)
                    .receiverPhone(contact != null ? contact.getReceiverPhone() : null)
                    .receiverAddress(contact != null ? contact.getReceiverAddress() : null)
                    .receiverLat(contact != null ? contact.getReceiverLat() : null)
                    .receiverLng(contact != null ? contact.getReceiverLng() : null)
                    .serviceType(order.getServiceType())
                    .priorityType(order.getPriorityType())
                    .totalWeight(totalWeight)
                    .paymentMethod(order.getPaymentMethod())
                    .shippingFee(order.getShippingFee())
                    .baseShippingFee(order.getBaseShippingFee())
                    .fragileFee(order.getFragileFee())
                    .totalDeclaredValue(computeTotalDeclaredValue(order))
                    .shipmentUnits(toShipmentUnitDispatchDtos(order))
                    .timestamp(java.time.LocalDateTime.now())
                    .build();
            orderEventPublisher.publishOrderCreated(event);
        } catch (Exception e) {
            log.error("Failed to publish OrderCreatedEvent for order {}: {}", order.getId(), e.getMessage(), e);
        }
    }

    private void createShipmentUnits(Order order) {
        if (order.getItems() == null) {
            return;
        }

        int globalSequence = 1;
        for (OrderItem item : order.getItems()) {
            int quantity = item.getQuantity() != null ? item.getQuantity() : 0;
            for (int itemUnitNumber = 1; itemUnitNumber <= quantity; itemUnitNumber++) {
                String unitCode = String.format("%s-P%03d", order.getOrderCode(), globalSequence++);
                order.addShipmentUnit(ShipmentUnit.builder()
                        .orderItem(item)
                        .unitCode(unitCode)
                        .unitNumber(itemUnitNumber)
                        .status(ShipmentUnitStatus.CREATED)
                        .build());
            }
        }
    }

    /**
     * Một đơn chỉ có một mức nhiệt: xe lạnh một vùng nhiệt không chở chung hàng
     * đông với hàng mát/thường, và phụ phí lạnh tính cho cả đơn. Muốn gửi cả hai
     * thì tạo hai đơn.
     */
    private void assertSingleTemperature(CreateOrderRequest request) {
        if (request.getItems() == null) {
            return;
        }
        long distinct = request.getItems().stream()
                .map(item -> item.getTemperatureRequirement() != null
                        ? item.getTemperatureRequirement() : TemperatureRequirement.AMBIENT)
                .distinct()
                .count();
        if (distinct > 1) {
            throw new BadRequestException(
                    "Một đơn chỉ được có một mức nhiệt độ (thường / mát / đông). Hãy tách hàng khác nhiệt độ thành đơn riêng.");
        }
    }

    /** Kiện dễ vỡ phải có giá trị khai báo — làm cơ sở bồi thường khi vỡ. */
    private void assertFragileItemsDeclareValue(CreateOrderRequest request) {
        if (request.getItems() == null) {
            return;
        }
        boolean missing = request.getItems().stream()
                .anyMatch(item -> Boolean.TRUE.equals(item.getIsFragile())
                        && (item.getDeclaredValue() == null || item.getDeclaredValue().signum() <= 0));
        if (missing) {
            throw new BadRequestException("Kiện hàng dễ vỡ phải khai giá trị hàng hoá (lớn hơn 0) để làm cơ sở bồi thường.");
        }
    }

    private List<ShipmentUnitDispatchDto> toShipmentUnitDispatchDtos(Order order) {
        if (order.getShipmentUnits() == null) {
            return List.of();
        }

        return order.getShipmentUnits().stream().map(unit -> {
            OrderItem item = unit.getOrderItem();
            double lengthCm = item.getLength() != null ? item.getLength() : 0D;
            double widthCm = item.getWidth() != null ? item.getWidth() : 0D;
            double heightCm = item.getHeight() != null ? item.getHeight() : 0D;
            return ShipmentUnitDispatchDto.builder()
                    .shipmentUnitId(unit.getId())
                    .orderItemId(item.getId())
                    .unitCode(unit.getUnitCode())
                    .itemName(item.getItemName())
                    .weightKg(item.getWeight() != null ? item.getWeight() : 0D)
                    .lengthCm(lengthCm)
                    .widthCm(widthCm)
                    .heightCm(heightCm)
                    .volumeCbm((lengthCm * widthCm * heightCm) / 1_000_000D)
                    .fragile(Boolean.TRUE.equals(item.getIsFragile()))
                    .keepUpright(Boolean.TRUE.equals(item.getKeepUpright()))
                    .temperatureRequirement(item.getTemperatureRequirement() != null
                            ? item.getTemperatureRequirement() : TemperatureRequirement.AMBIENT)
                    .declaredValue(item.getDeclaredValue() != null ? item.getDeclaredValue() : BigDecimal.ZERO)
                    .build();
        }).toList();
    }
    private PricingQuoteRequest buildPricingQuoteRequest(CreateOrderRequest request, ServiceType serviceType) {
        if (request.getContact() == null
                || request.getContact().getSenderLat() == null
                || request.getContact().getSenderLng() == null
                || request.getContact().getReceiverLat() == null
                || request.getContact().getReceiverLng() == null) {
            throw new BadRequestException("Pickup and drop-off coordinates are required to calculate shipping fee");
        }

        return PricingQuoteRequest.builder()
                .pickup(PricingLocationRequest.builder()
                        .latitude(request.getContact().getSenderLat())
                        .longitude(request.getContact().getSenderLng())
                        .build())
                .dropoff(PricingLocationRequest.builder()
                        .latitude(request.getContact().getReceiverLat())
                        .longitude(request.getContact().getReceiverLng())
                        .build())
                .serviceType(serviceType)
                .packages(request.getItems().stream().map(item -> PricingPackageRequest.builder()
                        .weight(item.getWeight())
                        .length(item.getLength())
                        .width(item.getWidth())
                        .height(item.getHeight())
                        .quantity(item.getQuantity())
                        .isFragile(item.getIsFragile())
                        .temperatureRequirement(item.getTemperatureRequirement())
                        .build()).toList())
                .build();
    }
}
