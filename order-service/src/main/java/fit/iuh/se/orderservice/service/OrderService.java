package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.enums.OrderStatus;

import java.util.List;
import java.util.UUID;

public interface OrderService {
    PricingQuoteResponse getPricingQuote(PricingQuoteRequest request);

    OrderResponse createOrder(CreateOrderRequest request, String authorizationHeader);

    OrderResponse getOrderById(UUID id);

    OrderResponse getOrderByCode(String orderCode);

    PageResponse<OrderResponse> getAllOrders(int page, int size, String sortBy, String sortDir);

    PageResponse<OrderResponse> getOrdersByCustomerId(UUID customerId, int page, int size);

    PageResponse<OrderResponse> getOrdersByStatus(OrderStatus status, int page, int size);

    List<OrderHistoryResponse> getOrderHistories(UUID orderId);

    OrderResponse updateOrderStatus(UUID id, UpdateOrderStatusRequest request);

    OrderResponse updateOrderDetails(UUID id, UpdateOrderRequest request);

    OrderResponse cancelOrder(UUID id, String reason, UUID cancelledByUserId);
}
