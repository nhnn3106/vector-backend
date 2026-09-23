package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.service.OrderService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Set;
import java.util.UUID;

@Tag(name = "Orders", description = "Order management and tracking APIs")
@RestController
@RequestMapping("/api/v1/orders")
@RequiredArgsConstructor
public class OrderController {

    private final OrderService orderService;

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
    public ResponseEntity<ApiResponse<OrderResponse>> createOrder(
            @Valid @RequestBody CreateOrderRequest request,
            @RequestHeader(HttpHeaders.AUTHORIZATION) String authorizationHeader) {
        OrderResponse response = orderService.createOrder(request, authorizationHeader);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success("Order created successfully", response));
    }

    @Operation(summary = "Get order by ID", description = "Retrieves an order details by its UUID")
    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<OrderResponse>> getOrderById(@PathVariable UUID id) {
        OrderResponse response = orderService.getOrderById(id);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    @Operation(summary = "Get order by order code", description = "Retrieves order details by unique order code (e.g. ORD-123456-ABCD)")
    @GetMapping("/code/{orderCode}")
    public ResponseEntity<ApiResponse<OrderResponse>> getOrderByCode(@PathVariable String orderCode) {
        OrderResponse response = orderService.getOrderByCode(orderCode);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    /** Roles allowed to list any customer's orders. Everyone else (BUSINESS, DRIVER) may only query their own. */
    private static final Set<String> CROSS_CUSTOMER_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_DISPATCHER", "ROLE_INTERNAL");

    @Operation(summary = "Get paginated orders", description = "Retrieves paginated list of orders with optional filters by customer ID or status")
    @GetMapping
    public ResponseEntity<ApiResponse<PageResponse<OrderResponse>>> getAllOrders(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size,
            @RequestParam(defaultValue = "createdAt") String sortBy,
            @RequestParam(defaultValue = "desc") String sortDir,
            @RequestParam(required = false) UUID customerId,
            @RequestParam(required = false) OrderStatus status,
            Authentication authentication) {

        if (customerId != null) {
            assertCanViewCustomerOrders(authentication, customerId);
        }

        PageResponse<OrderResponse> response;
        if (customerId != null) {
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

    @Operation(summary = "Get order history timeline", description = "Retrieves the status transition history for a given order")
    @GetMapping("/{id}/histories")
    public ResponseEntity<ApiResponse<List<OrderHistoryResponse>>> getOrderHistories(@PathVariable UUID id) {
        List<OrderHistoryResponse> response = orderService.getOrderHistories(id);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    @Operation(summary = "Update order status", description = "Updates order status and appends a log to history")
    @PatchMapping("/{id}/status")
    public ResponseEntity<ApiResponse<OrderResponse>> updateOrderStatus(
            @PathVariable UUID id,
            @Valid @RequestBody UpdateOrderStatusRequest request) {
        OrderResponse response = orderService.updateOrderStatus(id, request);
        return ResponseEntity.ok(ApiResponse.success("Order status updated successfully", response));
    }

    @Operation(summary = "Cancel order", description = "Cancels an active order with an optional reason")
    @PostMapping("/{id}/cancel")
    public ResponseEntity<ApiResponse<OrderResponse>> cancelOrder(
            @PathVariable UUID id,
            @RequestParam(required = false) String reason,
            @RequestParam(required = false) UUID cancelledByUserId) {
        OrderResponse response = orderService.cancelOrder(id, reason, cancelledByUserId);
        return ResponseEntity.ok(ApiResponse.success("Order cancelled successfully", response));
    }
}
