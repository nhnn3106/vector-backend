package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.CreateOrderItemRequest;
import fit.iuh.se.orderservice.dto.request.PricingLocationRequest;
import fit.iuh.se.orderservice.dto.request.PricingPackageRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.request.CancelOrderRequest;
import fit.iuh.se.orderservice.dto.event.ShipmentUnitDispatchDto;
import fit.iuh.se.orderservice.dto.event.OrderCancellationRequestedEvent;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.dto.response.CancellationDecisionResponse;
import fit.iuh.se.orderservice.dto.response.CancellationResultResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.CancellationDecision;
import fit.iuh.se.orderservice.entities.CancellationRequest;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.*;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.CancellationDecisionRepository;
import fit.iuh.se.orderservice.repositories.CancellationRequestRepository;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.OrderService;
import fit.iuh.se.orderservice.service.PricingQuoteService;
import fit.iuh.se.orderservice.service.TierPolicy;
import fit.iuh.se.orderservice.service.TierService;
import fit.iuh.se.orderservice.service.EnterpriseOwnershipResolver;
import fit.iuh.se.orderservice.service.CancellationPolicyService;
import fit.iuh.se.orderservice.service.CancellationRequestClaimService;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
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
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.Set;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

@Slf4j
@Service
@RequiredArgsConstructor
public class OrderServiceImpl implements OrderService {

    private final org.springframework.beans.factory.ObjectProvider<fit.iuh.se.orderservice.service.OrderCreationService> creationService;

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
    private final FeePolicyService feePolicyService;
    private final fit.iuh.se.orderservice.geo.OrderAreaTagger orderAreaTagger;
    private final fit.iuh.se.orderservice.service.QuotedPriceService quotedPriceService;
    private final org.springframework.context.ApplicationEventPublisher applicationEventPublisher;
    private final CancellationRequestRepository cancellationRequestRepository;
    private final CancellationDecisionRepository cancellationDecisionRepository;
    private final CancellationPolicyService cancellationPolicyService;
    private final CancellationRequestClaimService cancellationRequestClaimService;
    private final fit.iuh.se.orderservice.service.EnterpriseLoyaltyService loyalty;
    private final fit.iuh.se.orderservice.service.DispatcherPickupStatusClient pickupStatusClient;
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
        // Mức giảm theo chính sách phí đang áp dụng (admin hẹn đổi trước 30 ngày).
        tierService.enterpriseTierForOwner(callerUserId).ifPresentOrElse(
                tier -> applyTierDiscount(quote, tierService.discountRateForEnterprise(tier.getEnterpriseId()), tier.getTier()),
                () -> applyTierDiscount(quote, BigDecimal.ZERO, null));
        quote.setLoyaltyVoucherAmount(BigDecimal.ZERO);
        if (request.getLoyaltyVoucherId() != null) {
            var voucher = loyalty.eligible(request.getLoyaltyVoucherId(), request.getEnterpriseId(),
                    callerUserId, quote.getBaseShippingFee(),
                    request.getServiceType() == null ? null : request.getServiceType().name());
            // Selected enterprise, not an arbitrary owner's first tier, controls
            // the authoritative tier discount for this voucher quote.
            quote.setShippingFee(quote.getBaseShippingFee());
            applyTierDiscount(quote, tierService.discountRateForEnterprise(voucher.enterpriseId()), null);
            BigDecimal applied = fit.iuh.se.orderservice.service.EnterpriseLoyaltyService.discountFor(
                    voucher, quote.getShippingFee());
            quote.setLoyaltyVoucherId(voucher.id());
            quote.setLoyaltyVoucherCode(voucher.code());
            quote.setLoyaltyVoucherAmount(applied);
            quote.setShippingFee(quote.getShippingFee().subtract(applied));
        }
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
    public OrderResponse createOrder(CreateOrderRequest request, String authorizationHeader) {
        UUID owner = enterpriseOwnershipResolver.resolveOwnerUserId(request.getEnterpriseId(), authorizationHeader);
        if (!owner.equals(request.getCustomerId())) {
            throw new ForbiddenException("customerId must be the IAM owner of the selected enterprise.");
        }
        return creationService.getObject().createLegacy(request, authorizationHeader, owner);
    }

    public Order prepareOrder(CreateOrderRequest request, String authorizationHeader) {
        log.info("Creating new order for customer: {}", request.getCustomerId());

        UUID ownerUserId = enterpriseOwnershipResolver.resolveOwnerUserId(
                request.getEnterpriseId(), authorizationHeader);
        if (!ownerUserId.equals(request.getCustomerId())) {
            throw new ForbiddenException("customerId must be the IAM owner of the selected enterprise.");
        }

        Order order = orderMapper.toEntity(request);
        orderMapper.linkRelationships(order); // Explicitly link relationships because MapStruct builder bypasses @AfterMapping

        // Set generated & calculated fields
        order.setOrderCode(generateOrderCode());
        order.setPaymentStatus(fit.iuh.se.orderservice.enums.OrderPaymentStatuses.UNPAID);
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
        // Ưu đãi hạng tính theo đúng doanh nghiệp của đơn (đã xác minh chủ ở trên),
        // theo chính sách phí đang áp dụng — chính sách đó được chốt vào đơn để phí
        // nền tảng / phí hoàn lúc giao, hoàn vẫn theo mức của ngày đặt.
        FeePolicyService.Effective fees = feePolicyService.current();
        BigDecimal discountRate = fees.policy().discountRate(tierService.enterpriseTierOf(request.getEnterpriseId()));
        applyTierDiscount(quote, discountRate, null);
        order.setFeePolicyId(fees.scheduleId());
        order.setBaseShippingFee(quote.getBaseShippingFee());
        order.setTierDiscountRate(quote.getTierDiscountRate());
        order.setTierDiscountAmount(quote.getTierDiscountAmount());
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
        return order;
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
        orderRepository.lockForStatusChange(id);
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));

        OrderStatus newStatus = request.getStatus();
        if (order.getStatus() == OrderStatus.PAYMENT_PENDING || newStatus == OrderStatus.PAYMENT_PENDING) {
            throw new fit.iuh.se.orderservice.exception.ConflictException("ORDER_PAYMENT_PENDING");
        }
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

        Runnable notifyCommittedStatus = () -> {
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

        };
        if (org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()) {
            org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(
                    new org.springframework.transaction.support.TransactionSynchronization() {
                        @Override public void afterCommit() { notifyCommittedStatus.run(); }
                    });
        } else {
            notifyCommittedStatus.run();
        }

        return orderMapper.toResponse(updatedOrder);
    }

    @Override
    @Transactional
    public OrderResponse cancelOrder(UUID id, String reason, UUID cancelledByUserId) {
        return cancelOrderInternal(id, reason, cancelledByUserId, null, List.of());
    }

    @Override
    @Transactional
    public CancellationResultResponse cancelOrder(
            UUID id,
            CancelOrderRequest request,
            UUID operationKey,
            CancellationPolicyService.ActorContext actor) {
        // Nối tiếp với các event trạng thái của cùng đơn (xem lockForStatusChange).
        orderRepository.lockForStatusChange(id);
        orderRepository.findById(id).filter(order -> order.getStatus() == OrderStatus.PAYMENT_PENDING)
                .ifPresent(order -> { throw new fit.iuh.se.orderservice.exception.ConflictException("ORDER_PAYMENT_PENDING"); });
        String normalizedNote = normalizeReasonNote(request.getReasonNote());
        String fingerprint = cancellationFingerprint(
                id, actor.userId(), request.getReasonCode(), normalizedNote);

        cancellationRequestClaimService.claim(
                UUID.randomUUID(), operationKey, fingerprint, id,
                request.getReasonCode(), normalizedNote, actor);

        CancellationRequest cancellationRequest = cancellationRequestRepository
                .findLockedByOperationKey(operationKey)
                .orElseThrow(() -> new IllegalStateException("Cancellation request claim was not persisted."));
        if (!cancellationRequest.getOrderId().equals(id)
                || !cancellationRequest.getRequestFingerprint().equals(fingerprint)) {
            throw new fit.iuh.se.orderservice.exception.ConflictException(
                    "Idempotency-Key was used for a different cancellation operation.");
        }
        if (cancellationRequest.getStatus() != CancellationDecisionStatus.PENDING) {
            return cancellationResult(cancellationRequest, true);
        }

        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));
        reconcilePickedUpUnits(order);
        List<ShipmentUnit> units = order.getShipmentUnits() == null
                ? List.of() : new ArrayList<>(order.getShipmentUnits());
        if (order.getStatus() == OrderStatus.PAYMENT_PENDING) {
            throw new fit.iuh.se.orderservice.exception.ConflictException("ORDER_PAYMENT_PENDING");
        }
        FaultParty faultParty = cancellationPolicyService.deriveFaultParty(request.getReasonCode(), actor);
        List<CancellationDecision> decisions = new ArrayList<>();
        int unchangedScopes = 0;

        if (units.isEmpty()) {
            if (order.getStatus() == OrderStatus.DELIVERED
                    || order.getStatus() == OrderStatus.CANCELED
                    || order.getStatus() == OrderStatus.RETURNING
                    || order.getStatus() == OrderStatus.RETURNED) {
                unchangedScopes++;
            } else {
                decisions.add(newDecision(cancellationRequest, order, null,
                        cancellationPolicyService.deriveLegacyOrderStage(order), faultParty, actor));
            }
        } else {
            for (ShipmentUnit unit : units) {
                if (unit.getStatus() == ShipmentUnitStatus.DELIVERED
                        || unit.getStatus() == ShipmentUnitStatus.CANCELED
                        || unit.getStatus() == ShipmentUnitStatus.RETURNED
                        || unit.getStatus() == ShipmentUnitStatus.RETURNING) {
                    unchangedScopes++;
                    continue;
                }
                decisions.add(newDecision(cancellationRequest, order, unit,
                        cancellationPolicyService.deriveCancellationStage(unit), faultParty, actor));
            }
        }
        if (!decisions.isEmpty()) {
            cancellationDecisionRepository.saveAll(decisions);
        }

        OrderResponse orderResponse;
        if (decisions.isEmpty()) {
            orderResponse = orderMapper.toResponse(order);
            orderResponse.setHistories(getOrderHistories(id));
        } else {
            orderResponse = cancelOrderInternal(
                    id, normalizedNote, actor.userId(), cancellationRequest, decisions);
            decisions.forEach(decision -> {
                decision.setStatus(CancellationDecisionStatus.APPLIED);
                decision.setResolvedAt(LocalDateTime.now());
            });
            cancellationDecisionRepository.saveAll(decisions);
            writeTypedCancellationHistory(cancellationRequest, decisions, orderResponse.getStatus());
        }

        cancellationRequest.setFinalAction(finalAction(decisions, unchangedScopes));
        cancellationRequest.setStatus(CancellationDecisionStatus.APPLIED);
        cancellationRequest.setResolvedAt(LocalDateTime.now());
        cancellationRequestRepository.save(cancellationRequest);
        return cancellationResult(cancellationRequest, false, orderResponse);
    }

    private OrderResponse cancelOrderInternal(
            UUID id,
            String reason,
            UUID cancelledByUserId,
            CancellationRequest policyRequest,
            List<CancellationDecision> policyDecisions) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));

        if (order.getStatus() == OrderStatus.PAYMENT_PENDING) {
            throw new fit.iuh.se.orderservice.exception.ConflictException("ORDER_PAYMENT_PENDING");
        }
        if (order.getStatus() == OrderStatus.DELIVERED || order.getStatus() == OrderStatus.CANCELED) {
            throw new BadRequestException("Order cannot be cancelled in status: " + order.getStatus());
        }
        reconcilePickedUpUnits(order);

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
                            "Order contains a delivery-exception shipment unit and requires manual review before cancellation");
                }
            }
            order.setStatus(deriveCancellationStatus(units));
            // Dispatcher matches a whole-order cancellation by the parent order id.
            // Without this flag, an order whose every physical unit was cancelled
            // still left its OFFERED manifest alive because Dispatcher only tried
            // to match selected shipment-unit ids.
            cancelWholeOrder = units.stream()
                    .allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.CANCELED);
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
        // Eligibility depends on the authoritative final state. This must run
        // after both legacy and shipment-unit branches establish CANCELED, and
        // intentionally remains a no-op for RETURNING.
        refundPrepaidHoldIfApplicable(order);
        // Huỷ cả đơn trước khi lấy hàng: trả voucher đã dùng lại cho doanh nghiệp
        // (còn hạn thì dùng tiếp được). Đơn đã lên xe rồi hoàn về thì không trả.
        if (order.getStatus() == OrderStatus.CANCELED) {
            loyalty.releaseReservation(order);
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
        // Không dựa vào order.driverId: với ký quỹ theo kiện, tài xế được ghi lên
        // ShipmentUnit ngay lúc nhận chuyến còn order.driverId có thể vẫn null
        // (BUG-02) — refundForCancellation tự tìm tài xế từ các kiện và no-op nếu không có ai.
        if (cancelledOrder.getStatus() == OrderStatus.CANCELED) {
            driverEscrowService.refundForCancellation(cancelledOrder);
        }

        publishOrderCancellationRequested(
                cancelledOrder,
                cancelUnitIds,
                returnUnitIds,
                cancelWholeOrder,
                returnWholeOrder,
                reason,
                cancelledByUserId,
                policyRequest,
                policyDecisions);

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
     * Trước khi phân loại kiện "huỷ trước / sau khi lấy hàng": kiện đã có tài xế
     * mà bản sao trạng thái ở đây chưa ghi nhận lấy hàng thì hỏi dispatcher (nơi
     * tài xế cập nhật điểm dừng). Kiện mà điểm PICKUP đã COMPLETED được coi là đã
     * lấy, để huỷ đi nhánh hoàn hàng thay vì huỷ hẳn khi hàng đang trên xe (BUG-01).
     * Không hỏi được dispatcher mà có kiện tài xế đang đi lấy thì từ chối huỷ để
     * doanh nghiệp thử lại, tránh huỷ nhầm hàng đã lên xe.
     */
    private void reconcilePickedUpUnits(Order order) {
        List<ShipmentUnit> candidates = order.getShipmentUnits() == null ? List.of()
                : order.getShipmentUnits().stream()
                        .filter(unit -> unit.getStatus() == ShipmentUnitStatus.ASSIGNED
                                || unit.getStatus() == ShipmentUnitStatus.PICKING_UP
                                || (unit.getStatus() == ShipmentUnitStatus.CREATED && unit.getDriverId() != null))
                        .toList();
        if (candidates.isEmpty()) {
            return;
        }
        java.util.Optional<fit.iuh.se.orderservice.service.DispatcherPickupStatusClient.CompletedPickups> pickups =
                pickupStatusClient.completedPickups(order.getId());
        if (pickups.isEmpty()) {
            if (candidates.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.PICKING_UP)) {
                throw new fit.iuh.se.orderservice.exception.ConflictException(
                        "Không xác minh được tài xế đã lấy hàng hay chưa. Vui lòng thử huỷ lại sau ít phút.");
            }
            return;
        }
        for (ShipmentUnit unit : candidates) {
            if (pickups.get().covers(unit.getId())) {
                log.info("Order {} unit {}: dispatcher reports pickup completed while local status is {} — treating as picked up for cancellation",
                        order.getOrderCode(), unit.getId(), unit.getStatus());
                unit.setStatus(ShipmentUnitStatus.PICKED_UP);
                unit.setPickupProgress(fit.iuh.se.orderservice.enums.PickupProgress.COMPLETED);
            }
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
        Map<UUID, List<UUID>> unitsByDriver = new java.util.LinkedHashMap<>();
        for (ShipmentUnit unit : cancelledUnits) {
            if (unit.getDriverId() == null) {
                continue;
            }
            BigDecimal value = unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                    ? unit.getOrderItem().getDeclaredValue()
                    : BigDecimal.ZERO;
            escrowByDriver.merge(unit.getDriverId(), value, BigDecimal::add);
            unitsByDriver.computeIfAbsent(unit.getDriverId(), id -> new ArrayList<>()).add(unit.getId());
            unit.setDriverId(null);
        }
        // Gửi kèm đúng các kiện bị huỷ: cùng tài xế có thể đã giao kiện khác của
        // đơn này ở chuyến trước (đơn quá tải chia nhiều chuyến), ký quỹ / tiền
        // thu hộ của kiện đó phải giữ nguyên để tất toán cho doanh nghiệp (F-01).
        escrowByDriver.forEach((driverId, amount) -> {
            if (amount.compareTo(BigDecimal.ZERO) > 0) {
                driverEscrowService.refundForDriver(order, driverId, amount, unitsByDriver.get(driverId));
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
            UUID cancelledByUserId,
            CancellationRequest policyRequest,
            List<CancellationDecision> policyDecisions) {
        try {
            CancellationDecision representative = policyDecisions.stream()
                    .max(Comparator.comparing(decision -> decision.getStage().ordinal()))
                    .orElse(null);
            orderEventPublisher.publishOrderCancellationRequested(OrderCancellationRequestedEvent.builder()
                    .requestId(policyRequest == null ? null : policyRequest.getId())
                    .operationKey(policyRequest == null ? null : policyRequest.getOperationKey())
                    .stage(representative == null ? null : representative.getStage())
                    .stageSource(representative == null ? null : representative.getStageSource())
                    .reasonCode(policyRequest == null ? null : policyRequest.getReasonCode())
                    .faultParty(representative == null ? null : representative.getFaultParty())
                    .policyVersion(policyRequest == null ? null : policyRequest.getPolicyVersion())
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

    private CancellationDecision newDecision(
            CancellationRequest request,
            Order order,
            ShipmentUnit unit,
            CancellationPolicyService.StageDecision stage,
            FaultParty faultParty,
            CancellationPolicyService.ActorContext actor) {
        return CancellationDecision.builder()
                .request(request)
                .orderId(order.getId())
                .shipmentUnitId(unit == null ? null : unit.getId())
                .stage(stage.stage())
                .stageSource(stage.source())
                .reasonCode(request.getReasonCode())
                .reasonNote(request.getReasonNote())
                .initiatorType(actor.initiatorType())
                .initiatorUserId(actor.userId())
                .faultParty(faultParty)
                .feeAmount(cancellationPolicyService.feeAmount())
                .driverCompensationAmount(cancellationPolicyService.driverCompensationAmount())
                .currency(CancellationPolicyService.CURRENCY)
                .policyVersion(CancellationPolicyService.POLICY_VERSION)
                .status(CancellationDecisionStatus.PENDING)
                .build();
    }

    private CancellationFinalAction finalAction(List<CancellationDecision> decisions, int unchangedScopes) {
        if (decisions.isEmpty()) return CancellationFinalAction.NO_CHANGE;
        boolean hasCanceled = decisions.stream()
                .anyMatch(decision -> decision.getStage() != CancellationStage.AFTER_PICKUP);
        boolean hasReturning = decisions.stream()
                .anyMatch(decision -> decision.getStage() == CancellationStage.AFTER_PICKUP);
        if (unchangedScopes > 0 || (hasCanceled && hasReturning)) return CancellationFinalAction.MIXED;
        return hasReturning ? CancellationFinalAction.RETURNING : CancellationFinalAction.CANCELED;
    }

    private void writeTypedCancellationHistory(
            CancellationRequest request,
            List<CancellationDecision> decisions,
            OrderStatus status) {
        CancellationDecision representative = decisions.stream()
                .max(Comparator.comparing(decision -> decision.getStage().ordinal()))
                .orElseThrow();
        orderHistoryRepository.save(OrderHistory.builder()
                .orderId(request.getOrderId())
                .status(status)
                .updatedByUserId(request.getInitiatorUserId())
                .description("Cancellation policy: requestId=" + request.getId()
                        + ", stage=" + representative.getStage()
                        + ", stageSource=" + representative.getStageSource()
                        + ", reasonCode=" + request.getReasonCode()
                        + ", faultParty=" + representative.getFaultParty()
                        + ", policyVersion=" + request.getPolicyVersion())
                .build());
    }

    private CancellationResultResponse cancellationResult(CancellationRequest request, boolean replayed) {
        return cancellationResult(request, replayed, getOrderById(request.getOrderId()));
    }

    private CancellationResultResponse cancellationResult(
            CancellationRequest request,
            boolean replayed,
            OrderResponse order) {
        List<CancellationDecision> decisions = cancellationDecisionRepository
                .findByRequestIdOrderByCreatedAtAsc(request.getId());
        CancellationDecision representative = decisions.stream()
                .max(Comparator.comparing(decision -> decision.getStage().ordinal()))
                .orElse(null);
        BigDecimal totalFee = decisions.stream()
                .map(CancellationDecision::getFeeAmount).reduce(BigDecimal.ZERO, BigDecimal::add);
        BigDecimal totalCompensation = decisions.stream()
                .map(CancellationDecision::getDriverCompensationAmount).reduce(BigDecimal.ZERO, BigDecimal::add);
        return CancellationResultResponse.builder()
                .requestId(request.getId())
                .operationKey(request.getOperationKey())
                .orderId(request.getOrderId())
                .stage(representative == null ? null : representative.getStage())
                .reasonCode(request.getReasonCode())
                .reasonNote(request.getReasonNote())
                .faultParty(representative == null ? FaultParty.UNDETERMINED : representative.getFaultParty())
                .feeAmount(totalFee)
                .driverCompensationAmount(totalCompensation)
                .currency(CancellationPolicyService.CURRENCY)
                .policyVersion(request.getPolicyVersion())
                .finalAction(request.getFinalAction())
                .replayed(replayed)
                .createdAt(request.getCreatedAt())
                .decisions(decisions.stream().map(this::toDecisionResponse).toList())
                .order(order)
                .build();
    }

    private CancellationDecisionResponse toDecisionResponse(CancellationDecision decision) {
        return CancellationDecisionResponse.builder()
                .decisionId(decision.getId())
                .shipmentUnitId(decision.getShipmentUnitId())
                .stage(decision.getStage())
                .stageSource(decision.getStageSource())
                .reasonCode(decision.getReasonCode())
                .reasonNote(decision.getReasonNote())
                .faultParty(decision.getFaultParty())
                .feeAmount(decision.getFeeAmount())
                .driverCompensationAmount(decision.getDriverCompensationAmount())
                .currency(decision.getCurrency())
                .policyVersion(decision.getPolicyVersion())
                .status(decision.getStatus())
                .paymentOperationId(decision.getPaymentOperationId())
                .createdAt(decision.getCreatedAt())
                .resolvedAt(decision.getResolvedAt())
                .build();
    }

    private String normalizeReasonNote(String reasonNote) {
        if (reasonNote == null || reasonNote.isBlank()) return null;
        return reasonNote.trim().replaceAll("\\s+", " ");
    }

    private String cancellationFingerprint(
            UUID orderId,
            UUID actorId,
            CancellationReason reasonCode,
            String normalizedNote) {
        String canonical = String.join("\n", "CANCEL_ORDER", orderId.toString(), actorId.toString(),
                reasonCode.name(), normalizedNote == null ? "" : normalizedNote);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(canonical.getBytes(StandardCharsets.UTF_8));
            return java.util.HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is unavailable", impossible);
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

    public void publishOrderCreatedEvent(Order order) {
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
                        .build()).toList())
                .build();
    }
}
