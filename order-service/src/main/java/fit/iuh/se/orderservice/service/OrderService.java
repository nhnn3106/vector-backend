package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.request.CancelOrderRequest;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.dto.response.CancellationResultResponse;
import fit.iuh.se.orderservice.enums.OrderStatus;

import java.util.List;
import java.util.UUID;

public interface OrderService {
    PricingQuoteResponse getPricingQuote(PricingQuoteRequest request);

    /** Báo giá kèm ưu đãi theo hạng doanh nghiệp của người gọi (chủ doanh nghiệp). */
    PricingQuoteResponse getPricingQuote(PricingQuoteRequest request, java.util.UUID callerUserId);

    OrderResponse createOrder(CreateOrderRequest request, String authorizationHeader);

    OrderResponse getOrderById(UUID id);

    OrderResponse getOrderByCode(String orderCode);

    PageResponse<OrderResponse> getAllOrders(int page, int size, String sortBy, String sortDir);

    PageResponse<OrderResponse> getOrdersByCustomerId(UUID customerId, int page, int size);

    PageResponse<OrderResponse> getOrdersByStatus(OrderStatus status, int page, int size);

    List<OrderHistoryResponse> getOrderHistories(UUID orderId);

    OrderResponse updateOrderStatus(UUID id, UpdateOrderStatusRequest request);

    OrderResponse cancelOrder(UUID id, String reason, UUID cancelledByUserId);

    CancellationResultResponse cancelOrder(
            UUID id,
            CancelOrderRequest request,
            UUID operationKey,
            fit.iuh.se.orderservice.service.CancellationPolicyService.ActorContext actor);
}
