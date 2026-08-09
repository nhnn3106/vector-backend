package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.service.OrderService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/orders")
@RequiredArgsConstructor
public class OrderController {

    private final OrderService orderService;

    @PostMapping
    public ResponseEntity<ApiResponse<OrderResponse>> createOrder(@Valid @RequestBody CreateOrderRequest request) {
        OrderResponse response = orderService.createOrder(request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success("Order created successfully", response));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<OrderResponse>> getOrderById(@PathVariable UUID id) {
        OrderResponse response = orderService.getOrderById(id);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    @GetMapping("/code/{orderCode}")
    public ResponseEntity<ApiResponse<OrderResponse>> getOrderByCode(@PathVariable String orderCode) {
        OrderResponse response = orderService.getOrderByCode(orderCode);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    @GetMapping
    public ResponseEntity<ApiResponse<PageResponse<OrderResponse>>> getAllOrders(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size,
            @RequestParam(defaultValue = "createdAt") String sortBy,
            @RequestParam(defaultValue = "desc") String sortDir,
            @RequestParam(required = false) UUID customerId,
            @RequestParam(required = false) OrderStatus status) {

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

    @GetMapping("/{id}/histories")
    public ResponseEntity<ApiResponse<List<OrderHistoryResponse>>> getOrderHistories(@PathVariable UUID id) {
        List<OrderHistoryResponse> response = orderService.getOrderHistories(id);
        return ResponseEntity.ok(ApiResponse.success(response));
    }

    @PatchMapping("/{id}/status")
    public ResponseEntity<ApiResponse<OrderResponse>> updateOrderStatus(
            @PathVariable UUID id,
            @Valid @RequestBody UpdateOrderStatusRequest request) {
        OrderResponse response = orderService.updateOrderStatus(id, request);
        return ResponseEntity.ok(ApiResponse.success("Order status updated successfully", response));
    }

    @PutMapping("/{id}")
    public ResponseEntity<ApiResponse<OrderResponse>> updateOrderDetails(
            @PathVariable UUID id,
            @RequestBody UpdateOrderRequest request) {
        OrderResponse response = orderService.updateOrderDetails(id, request);
        return ResponseEntity.ok(ApiResponse.success("Order details updated successfully", response));
    }

    @PostMapping("/{id}/cancel")
    public ResponseEntity<ApiResponse<OrderResponse>> cancelOrder(
            @PathVariable UUID id,
            @RequestParam(required = false) String reason,
            @RequestParam(required = false) UUID cancelledByUserId) {
        OrderResponse response = orderService.cancelOrder(id, reason, cancelledByUserId);
        return ResponseEntity.ok(ApiResponse.success("Order cancelled successfully", response));
    }
}
