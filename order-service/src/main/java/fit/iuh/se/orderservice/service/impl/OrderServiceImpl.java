package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.CreateOrderItemRequest;
import fit.iuh.se.orderservice.dto.request.PricingLocationRequest;
import fit.iuh.se.orderservice.dto.request.PricingPackageRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.event.ShipmentUnitDispatchDto;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.OrderService;
import fit.iuh.se.orderservice.service.PricingQuoteService;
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
    // Cứng "localhost" thì trong docker order-service tự gọi chính mình, không tới payment.
    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentServiceBaseUrl;

    @Override
    public PricingQuoteResponse getPricingQuote(PricingQuoteRequest request) {
        return pricingQuoteService.getQuote(request);
    }

    @Override
    @Transactional
    public OrderResponse createOrder(CreateOrderRequest request) {
        log.info("Creating new order for customer: {}", request.getCustomerId());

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
        PricingQuoteResponse quote = getPricingQuote(buildPricingQuoteRequest(request, order.getServiceType()));
        order.setShippingFee(quote.getShippingFee());
        log.info(
                "Calculated shipping fee: {} VND for {} km (surge multiplier: {})",
                quote.getShippingFee(), quote.getDistanceKm(), quote.getSurgeMultiplier());

        // Declared value is an insurance/claim cap, not the goods price and
        // must never be silently added to the delivery charge.
        order.setTotalAmount(order.getShippingFee());
        order.setFinalAmount(order.getShippingFee());

        createShipmentUnits(order);

        if (request.getPaymentMethod() != null) {
            order.setPaymentMethod(request.getPaymentMethod().toUpperCase());
        }

        if ("PREPAID".equals(order.getPaymentMethod())) {
            try {
                // Trước đây dùng Math.abs(customerId.getMostSignificantBits()) — một hàm
                // băm mất mát, không tra ngược được và có thể đụng độ. Ví phải khoá theo
                // đúng id người dùng IAM thì cổng doanh nghiệp mới tra ra được ví của họ.
                String walletUserId = order.getCustomerId() != null ? order.getCustomerId().toString() : null;
                if (walletUserId == null) {
                    throw new BadRequestException("Đơn thiếu customerId nên không xác định được ví để trừ tiền.");
                }
                String holdUrl = paymentServiceBaseUrl + "/api/v1/payments/hold?userId=" + walletUserId + "&amount=" + order.getFinalAmount();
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

        Order updatedOrder = orderRepository.save(order);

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
    public OrderResponse updateOrderDetails(UUID id, UpdateOrderRequest request) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));

        if (order.getStatus() == OrderStatus.DELIVERED || order.getStatus() == OrderStatus.CANCELED) {
            throw new BadRequestException("Cannot update completed or cancelled order");
        }

        orderMapper.updateEntityFromRequest(request, order);

        if (request.getShippingFee() != null && order.getTotalAmount() != null) {
            order.setFinalAmount(order.getTotalAmount().add(request.getShippingFee()));
        }

        Order updatedOrder = orderRepository.save(order);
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

        order.setStatus(OrderStatus.CANCELED);

        Order cancelledOrder = orderRepository.save(order);
        
        OrderHistory history = OrderHistory.builder()
                .orderId(id)
                .status(OrderStatus.CANCELED)
                .description(reason != null ? "Cancelled: " + reason : "Order cancelled")
                .updatedByUserId(cancelledByUserId)
                .build();

        orderHistoryRepository.save(history);

        if ("PREPAID".equals(order.getPaymentMethod()) && "HELD".equals(order.getPaymentStatus())) {
            try {
                // Trước đây dùng Math.abs(customerId.getMostSignificantBits()) — một hàm
                // băm mất mát, không tra ngược được và có thể đụng độ. Ví phải khoá theo
                // đúng id người dùng IAM thì cổng doanh nghiệp mới tra ra được ví của họ.
                String walletUserId = order.getCustomerId() != null ? order.getCustomerId().toString() : null;
                if (walletUserId == null) {
                    throw new BadRequestException("Đơn thiếu customerId nên không xác định được ví để trừ tiền.");
                }
                String refundUrl = paymentServiceBaseUrl + "/api/v1/payments/release?userId=" + walletUserId + "&amount=" + order.getFinalAmount() + "&action=REFUND";
                restTemplate.postForEntity(refundUrl, null, String.class);
                order.setPaymentStatus("REFUNDED");
                cancelledOrder = orderRepository.save(order);
            } catch (Exception e) {
                log.error("Failed to refund funds for manual cancellation of order {}: {}", id, e.getMessage());
            }
        }

        log.info("Order {} cancelled successfully", id);
        return orderMapper.toResponse(cancelledOrder);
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
                    .senderAddress(contact != null ? contact.getSenderAddress() : null)
                    .senderLat(contact != null ? contact.getSenderLat() : null)
                    .senderLng(contact != null ? contact.getSenderLng() : null)
                    .receiverAddress(contact != null ? contact.getReceiverAddress() : null)
                    .receiverLat(contact != null ? contact.getReceiverLat() : null)
                    .receiverLng(contact != null ? contact.getReceiverLng() : null)
                    .serviceType(order.getServiceType())
                    .priorityType(order.getPriorityType())
                    .totalWeight(totalWeight)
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
                    .weightKg(item.getWeight() != null ? item.getWeight() : 0D)
                    .lengthCm(lengthCm)
                    .widthCm(widthCm)
                    .heightCm(heightCm)
                    .volumeCbm((lengthCm * widthCm * heightCm) / 1_000_000D)
                    .fragile(Boolean.TRUE.equals(item.getIsFragile()))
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
