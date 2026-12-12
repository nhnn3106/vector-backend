package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.request.CancelOrderRequest;
import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.CustomerOrderStatsResponse;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.dto.response.CancellationResultResponse;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.CancellationInitiatorType;
import fit.iuh.se.orderservice.enums.CancellationReason;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.service.CustomerOrderService;
import fit.iuh.se.orderservice.service.OrderService;
import fit.iuh.se.orderservice.service.CancellationPolicyService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

@Tag(name = "Orders", description = "Order management and tracking APIs")
@RestController
@RequestMapping("/api/v1/orders")
@RequiredArgsConstructor
public class OrderController {

    private final OrderService orderService;
    private final CustomerOrderService customerOrderService;
    private final fit.iuh.se.orderservice.service.OrderCreationService orderCreationService;
    private final fit.iuh.se.orderservice.service.PendingPaymentService pendingPaymentService;
    private final fit.iuh.se.orderservice.service.GoodsPaidService goodsPaidService;

    @Operation(summary = "Get a delivery quote", description = "Calculates the route-based shipping fee, including any active surge pricing")
    @PostMapping("/quote")
    public ResponseEntity<ApiResponse<PricingQuoteResponse>> getPricingQuote(
            @Valid @RequestBody PricingQuoteRequest request,
            Authentication authentication) {
        UUID callerUserId = null;
        if (authentication != null) {
            try {
                callerUserId = UUID.fromString(authentication.getName());
            } catch (IllegalArgumentException ignored) {
                // Lời gọi nội bộ không mang user id — báo giá không kèm ưu đãi hạng.
            }
        }
        return ResponseEntity.ok(ApiResponse.success(orderService.getPricingQuote(request, callerUserId)));
    }

    @Operation(summary = "Create a new order", description = "Creates a new shipping order along with items and contact info")
    @PostMapping
    public ResponseEntity<String> createOrder(
            @Valid @RequestBody CreateOrderRequest request,
            @RequestHeader(HttpHeaders.AUTHORIZATION) String authorizationHeader,
            @RequestHeader(value = "Idempotency-Key", required = false) String suppliedKey,
            Authentication authentication) {
        UUID key = suppliedKey == null ? UUID.randomUUID() : parseCreateKey(suppliedKey);
        var result = orderCreationService.create(key, CallerIdentity.userId(authentication), request, authorizationHeader);
        return ResponseEntity.status(result.httpStatus()).contentType(MediaType.APPLICATION_JSON)
                .header("Idempotency-Key", key.toString()).body(result.body());
    }

    private UUID parseCreateKey(String value) {
        try {
            UUID key = UUID.fromString(value);
            if (!key.toString().equalsIgnoreCase(value)) throw new IllegalArgumentException();
            return key;
        } catch (IllegalArgumentException invalid) {
            throw new fit.iuh.se.orderservice.exception.BadRequestException("INVALID_IDEMPOTENCY_KEY");
        }
    }

    @Operation(summary = "Get order by ID", description = "Retrieves an order details by its UUID")
    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<OrderResponse>> getOrderById(@PathVariable UUID id, Authentication authentication) {
        OrderResponse response = orderService.getOrderById(id);
        assertCanAccessOrder(authentication, response);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    @Operation(summary = "Get order by order code", description = "Retrieves order details by unique order code (e.g. ORD-123456-ABCD)")
    @GetMapping("/code/{orderCode}")
    public ResponseEntity<ApiResponse<OrderResponse>> getOrderByCode(@PathVariable String orderCode, Authentication authentication) {
        OrderResponse response = orderService.getOrderByCode(orderCode);
        assertCanAccessOrder(authentication, response);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    @Operation(summary = "Business order report", description = "Aggregated order, spending and COD figures of the calling business owner for a date range (default: last 30 days)")
    @GetMapping("/stats/me")
    public ResponseEntity<ApiResponse<CustomerOrderStatsResponse>> getMyOrderStats(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate toDate,
            Authentication authentication) {
        UUID callerId = CallerIdentity.userId(authentication);
        return ResponseEntity.ok(ApiResponse.success(customerOrderService.stats(callerId, fromDate, toDate)));
    }

    /** Roles allowed to list any customer's orders. Everyone else (BUSINESS, DRIVER) may only query their own. */
    private static final Set<String> CROSS_CUSTOMER_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_INTERNAL");

    @Operation(summary = "Get paginated orders", description = "Retrieves paginated list of orders. Non-privileged callers only ever see their own orders; "
            + "statuses/keyword/fromDate/toDate filter the list, includeHistories attaches each order's timeline in one batch")
    @GetMapping
    public ResponseEntity<ApiResponse<PageResponse<OrderResponse>>> getAllOrders(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size,
            @RequestParam(defaultValue = "createdAt") String sortBy,
            @RequestParam(defaultValue = "desc") String sortDir,
            @RequestParam(required = false) UUID customerId,
            @RequestParam(required = false) OrderStatus status,
            @RequestParam(required = false) List<OrderStatus> statuses,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate toDate,
            @RequestParam(defaultValue = "false") boolean includeHistories,
            Authentication authentication) {

        if (customerId != null) {
            assertCanViewCustomerOrders(authentication, customerId);
        }
        boolean privileged = CallerIdentity.hasAnyRole(authentication, CROSS_CUSTOMER_ROLES);
        // Trước đây BUSINESS bỏ customerId đi là nhận về đơn của MỌI doanh nghiệp:
        // người gọi không đặc quyền luôn bị khoá vào đơn của chính mình.
        UUID scopedCustomerId = privileged ? customerId : CallerIdentity.userId(authentication);

        List<OrderStatus> statusFilter = new ArrayList<>();
        if (statuses != null) statusFilter.addAll(statuses);
        if (status != null) statusFilter.add(status);
        boolean hasSearchFilters = statuses != null
                || (keyword != null && !keyword.isBlank())
                || fromDate != null || toDate != null || includeHistories
                || (customerId != null && status != null);

        PageResponse<OrderResponse> response;
        if (!privileged || hasSearchFilters) {
            response = customerOrderService.search(scopedCustomerId, statusFilter, keyword,
                    fromDate, toDate, page, size, includeHistories);
        } else if (customerId != null) {
            response = orderService.getOrdersByCustomerId(customerId, page, size);
        } else if (status != null) {
            response = orderService.getOrdersByStatus(status, page, size);
        } else {
            response = orderService.getAllOrders(page, size, sortBy, sortDir);
        }

        return ResponseEntity.ok(ApiResponse.success(response));
    }

    /**
     * A BUSINESS/DRIVER caller must only ever see their own orders — the JWT
     * subject (set by JwtAuthenticationFilter from the verified token, never
     * client-supplied) is the only trustworthy source of "who is asking".
     * Without this, any authenticated account could read another business's
     * full order list (customer names, phone numbers, addresses, declared
     * values) just by passing a different customerId — this was a confirmed
     * live IDOR, not a hypothetical.
     */
    private void assertCanViewCustomerOrders(Authentication authentication, UUID customerId) {
        if (authentication == null) {
            throw new ForbiddenException("Authentication is required to filter orders by customer.");
        }
        boolean privileged = authentication.getAuthorities().stream()
                .map(GrantedAuthority::getAuthority)
                .anyMatch(CROSS_CUSTOMER_ROLES::contains);
        if (privileged) {
            return;
        }
        UUID callerId;
        try {
            callerId = UUID.fromString(authentication.getName());
        } catch (IllegalArgumentException ex) {
            throw new ForbiddenException("Cannot verify caller identity for this request.");
        }
        if (!callerId.equals(customerId)) {
            throw new ForbiddenException("You may only view your own orders.");
        }
    }

    /**
     * Cùng lỗ hổng như danh sách nhưng theo từng đơn: xem theo id/mã đơn trước
     * đây không kiểm tra chủ sở hữu. Ngoài vai trò đặc quyền, chỉ chủ doanh
     * nghiệp đặt đơn và tài xế từng phụ trách một kiện của đơn mới được xem.
     */
    static void assertCanAccessOrder(Authentication authentication, OrderResponse order) {
        if (CallerIdentity.hasAnyRole(authentication, CROSS_CUSTOMER_ROLES)) {
            return;
        }
        UUID callerId = CallerIdentity.userId(authentication);
        if (callerId.equals(order.getCustomerId()) || callerId.equals(order.getDriverId())) {
            return;
        }
        boolean handledUnit = order.getShipmentUnits() != null && order.getShipmentUnits().stream()
                .anyMatch(unit -> callerId.equals(unit.getDriverId()));
        boolean inHistory = order.getHistories() != null && order.getHistories().stream()
                .anyMatch(history -> callerId.equals(history.getDriverId()));
        if (!handledUnit && !inHistory) {
            throw new ForbiddenException("Bạn không có quyền xem đơn hàng này.");
        }
    }

    @Operation(summary = "Get order history timeline", description = "Retrieves the status transition history for a given order")
    @GetMapping("/{id}/histories")
    public ResponseEntity<ApiResponse<List<OrderHistoryResponse>>> getOrderHistories(@PathVariable UUID id, Authentication authentication) {
        OrderResponse order = orderService.getOrderById(id);
        assertCanAccessOrder(authentication, order);
        return ResponseEntity.ok(ApiResponse.success(order.getHistories()));
    }

    @Operation(summary = "Update order status", description = "Updates order status and appends a log to history (operators and internal services only)")
    @PatchMapping("/{id}/status")
    public ResponseEntity<ApiResponse<OrderResponse>> updateOrderStatus(
            @PathVariable UUID id,
            @Valid @RequestBody UpdateOrderStatusRequest request,
            Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, CROSS_CUSTOMER_ROLES);
        OrderResponse response = orderService.updateOrderStatus(id, request);
        return ResponseEntity.ok(ApiResponse.success("Order status updated successfully", response));
    }

    @Operation(summary = "Cancel order", description = "Cancels an active order with an optional reason. A business may only cancel its own orders")
    @PostMapping(value = "/{id}/cancel", params = "reason")
    public ResponseEntity<ApiResponse<OrderResponse>> cancelOrder(
            @PathVariable UUID id,
            @RequestParam(required = false) String reason,
            @RequestParam(required = false) UUID cancelledByUserId,
            Authentication authentication) {
        CancellationPolicyService.ActorContext policyActor = authorizeCancellation(id, authentication);
        UUID actorId = policyActor.userId();
        if (!CallerIdentity.hasAnyRole(authentication, CROSS_CUSTOMER_ROLES)) {
            UUID callerId = CallerIdentity.userId(authentication);
            OrderResponse order = orderService.getOrderById(id);
            if (!callerId.equals(order.getCustomerId())) {
                throw new ForbiddenException("Bạn chỉ có thể huỷ đơn hàng của chính mình.");
            }
            // Người huỷ lấy từ JWT, không tin tham số client gửi lên.
            actorId = callerId;
        }
        CancelOrderRequest request = new CancelOrderRequest(CancellationReason.OTHER, reason);
        CancellationResultResponse result = orderService.cancelOrder(
                id,
                request,
                UUID.randomUUID(),
                policyActor);
        return ResponseEntity.ok(ApiResponse.success("Order cancelled successfully", result.getOrder()));
    }

    @Operation(summary = "Cancel order with a structured policy decision")
    @PostMapping(value = "/{id}/cancel", params = "!reason", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<ApiResponse<CancellationResultResponse>> cancelOrderStructured(
            @PathVariable UUID id,
            @Valid @RequestBody CancelOrderRequest request,
            @RequestHeader("Idempotency-Key") UUID operationKey,
            Authentication authentication) {
        CancellationPolicyService.ActorContext actor = authorizeCancellation(id, authentication);
        CancellationResultResponse result = orderService.cancelOrder(id, request, operationKey, actor);
        return ResponseEntity.ok(ApiResponse.success("Order cancellation processed successfully", result));
    }

    @Operation(summary = "Sửa cờ \"Đã thanh toán\" tiền hàng của các quy cách khi chưa lấy hàng")
    @PatchMapping("/{id}/items/goods-paid")
    public ResponseEntity<ApiResponse<OrderResponse>> updateGoodsPaid(
            @PathVariable UUID id,
            @jakarta.validation.Valid @RequestBody fit.iuh.se.orderservice.dto.request.UpdateGoodsPaidRequest request,
            Authentication authentication) {
        goodsPaidService.update(id, pendingPaymentOwner(authentication), request);
        return ResponseEntity.ok(ApiResponse.success(orderService.getOrderById(id)));
    }

    @Operation(summary = "Thanh toán lại cước bằng ví cho đơn PREPAID chưa giữ được cước (ví không đủ)")
    @PostMapping("/{id}/payment/retry")
    public ResponseEntity<ApiResponse<OrderResponse>> retryPendingPayment(@PathVariable UUID id, Authentication authentication) {
        return pendingPaymentResponse(pendingPaymentService.retry(id, pendingPaymentOwner(authentication)));
    }

    @Operation(summary = "Đổi đơn PREPAID chưa giữ được cước sang COD")
    @PostMapping("/{id}/payment/switch-to-cod")
    public ResponseEntity<ApiResponse<OrderResponse>> switchPendingPaymentToCod(@PathVariable UUID id, Authentication authentication) {
        return pendingPaymentResponse(pendingPaymentService.switchToCod(id, pendingPaymentOwner(authentication)));
    }

    @Operation(summary = "Huỷ đơn PREPAID chưa giữ được cước")
    @PostMapping("/{id}/payment/cancel")
    public ResponseEntity<ApiResponse<OrderResponse>> cancelPendingPayment(@PathVariable UUID id, Authentication authentication) {
        return pendingPaymentResponse(pendingPaymentService.cancel(id, pendingPaymentOwner(authentication)));
    }

    /** Admin được thao tác thay mọi doanh nghiệp; còn lại chỉ trên đơn của chính mình. */
    private UUID pendingPaymentOwner(Authentication authentication) {
        return CallerIdentity.hasAnyRole(authentication, CROSS_CUSTOMER_ROLES) ? null : CallerIdentity.userId(authentication);
    }

    private ResponseEntity<ApiResponse<OrderResponse>> pendingPaymentResponse(
            fit.iuh.se.orderservice.service.PendingPaymentService.Outcome outcome) {
        return ResponseEntity.status(outcome.httpStatus()).body(ApiResponse.success(outcome.message(), outcome.order()));
    }

    private CancellationPolicyService.ActorContext authorizeCancellation(
            UUID orderId,
            Authentication authentication) {
        UUID callerId = CallerIdentity.userId(authentication);
        OrderResponse order = orderService.getOrderById(orderId);
        if (!CallerIdentity.hasAnyRole(authentication, CROSS_CUSTOMER_ROLES)
                && !callerId.equals(order.getCustomerId())) {
            throw new ForbiddenException("You may only cancel your own order.");
        }

        CancellationInitiatorType initiatorType;
        if (CallerIdentity.hasAnyRole(authentication, Set.of("ROLE_INTERNAL"))) {
            initiatorType = CancellationInitiatorType.SYSTEM;
        } else if (CallerIdentity.hasAnyRole(authentication, Set.of("ROLE_SUPER_ADMIN"))) {
            initiatorType = CancellationInitiatorType.SUPER_ADMIN;
        } else {
            initiatorType = CancellationInitiatorType.MERCHANT;
        }
        return new CancellationPolicyService.ActorContext(
                callerId,
                initiatorType,
                initiatorType == CancellationInitiatorType.SYSTEM,
                false);
    }
}
