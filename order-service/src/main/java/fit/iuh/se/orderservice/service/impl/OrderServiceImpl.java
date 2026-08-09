package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.CreateOrderContactRequest;
import fit.iuh.se.orderservice.dto.request.CreateOrderItemRequest;
import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.dto.response.PageResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.PriorityType;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.OrderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
public class OrderServiceImpl implements OrderService {

    private final OrderRepository orderRepository;
    private final OrderHistoryRepository orderHistoryRepository;

    @Override
    @Transactional
    public OrderResponse createOrder(CreateOrderRequest request) {
        log.info("Creating new order for customer: {}", request.getCustomerId());

        String orderCode = generateOrderCode();
        BigDecimal shippingFee = request.getShippingFee() != null ? request.getShippingFee() : BigDecimal.ZERO;
        
        // Calculate total amount from items declared value
        BigDecimal totalAmount = BigDecimal.ZERO;
        if (request.getItems() != null) {
            for (CreateOrderItemRequest itemReq : request.getItems()) {
                if (itemReq.getDeclaredValue() != null) {
                    BigDecimal itemTotal = itemReq.getDeclaredValue().multiply(BigDecimal.valueOf(itemReq.getQuantity()));
                    totalAmount = totalAmount.add(itemTotal);
                }
            }
        }
        BigDecimal finalAmount = totalAmount.add(shippingFee);

        Order order = Order.builder()
                .orderCode(orderCode)
                .customerId(request.getCustomerId())
                .totalAmount(totalAmount)
                .shippingFee(shippingFee)
                .finalAmount(finalAmount)
                .paymentMethod(request.getPaymentMethod())
                .paymentStatus("UNPAID")
                .status(OrderStatus.CREATED)
                .serviceType(request.getServiceType() != null ? request.getServiceType() : ServiceType.STANDARD)
                .priorityType(request.getPriorityType() != null ? request.getPriorityType() : PriorityType.NORMAL)
                .notes(request.getNotes())
                .build();

        // Create Contact
        if (request.getContact() != null) {
            CreateOrderContactRequest contactReq = request.getContact();
            OrderContact contact = OrderContact.builder()
                    .senderName(contactReq.getSenderName())
                    .senderPhone(contactReq.getSenderPhone())
                    .senderAddress(contactReq.getSenderAddress())
                    .senderProvince(contactReq.getSenderProvince())
                    .senderDistrict(contactReq.getSenderDistrict())
                    .senderWard(contactReq.getSenderWard())
                    .senderLat(contactReq.getSenderLat())
                    .senderLng(contactReq.getSenderLng())
                    .receiverName(contactReq.getReceiverName())
                    .receiverPhone(contactReq.getReceiverPhone())
                    .receiverAddress(contactReq.getReceiverAddress())
                    .receiverProvince(contactReq.getReceiverProvince())
                    .receiverDistrict(contactReq.getReceiverDistrict())
                    .receiverWard(contactReq.getReceiverWard())
                    .receiverLat(contactReq.getReceiverLat())
                    .receiverLng(contactReq.getReceiverLng())
                    .build();
            order.setContact(contact);
        }

        // Create Items
        if (request.getItems() != null) {
            for (CreateOrderItemRequest itemReq : request.getItems()) {
                OrderItem item = OrderItem.builder()
                        .itemName(itemReq.getItemName())
                        .length(itemReq.getLength())
                        .height(itemReq.getHeight())
                        .width(itemReq.getWidth())
                        .weight(itemReq.getWeight())
                        .quantity(itemReq.getQuantity())
                        .isFragile(itemReq.isFragile())
                        .declaredValue(itemReq.getDeclaredValue())
                        .notes(itemReq.getNotes())
                        .build();
                order.addItem(item);
            }
        }

        // Add Initial History
        OrderHistory initialHistory = OrderHistory.builder()
                .status(OrderStatus.CREATED)
                .description("Order created successfully")
                .updatedByUserId(request.getCustomerId())
                .build();
        order.addHistory(initialHistory);

        Order savedOrder = orderRepository.save(order);
        log.info("Order created successfully with ID: {} and code: {}", savedOrder.getId(), savedOrder.getOrderCode());
        return OrderResponse.fromEntity(savedOrder);
    }

    @Override
    @Transactional(readOnly = true)
    public OrderResponse getOrderById(UUID id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));
        return OrderResponse.fromEntity(order);
    }

    @Override
    @Transactional(readOnly = true)
    public OrderResponse getOrderByCode(String orderCode) {
        Order order = orderRepository.findByOrderCode(orderCode)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with code: " + orderCode));
        return OrderResponse.fromEntity(order);
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<OrderResponse> getAllOrders(int page, int size, String sortBy, String sortDir) {
        Sort sort = sortDir.equalsIgnoreCase(Sort.Direction.ASC.name()) ? Sort.by(sortBy).ascending() : Sort.by(sortBy).descending();
        Pageable pageable = PageRequest.of(page, size, sort);
        Page<Order> orderPage = orderRepository.findAll(pageable);
        Page<OrderResponse> responsePage = orderPage.map(OrderResponse::fromEntity);
        return PageResponse.from(responsePage);
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<OrderResponse> getOrdersByCustomerId(UUID customerId, int page, int size) {
        Pageable pageable = PageRequest.of(page, size, Sort.by("createdAt").descending());
        Page<Order> orderPage = orderRepository.findByCustomerId(customerId, pageable);
        Page<OrderResponse> responsePage = orderPage.map(OrderResponse::fromEntity);
        return PageResponse.from(responsePage);
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<OrderResponse> getOrdersByStatus(OrderStatus status, int page, int size) {
        Pageable pageable = PageRequest.of(page, size, Sort.by("createdAt").descending());
        Page<Order> orderPage = orderRepository.findByStatus(status, pageable);
        Page<OrderResponse> responsePage = orderPage.map(OrderResponse::fromEntity);
        return PageResponse.from(responsePage);
    }

    @Override
    @Transactional(readOnly = true)
    public List<OrderHistoryResponse> getOrderHistories(UUID orderId) {
        if (!orderRepository.existsById(orderId)) {
            throw new ResourceNotFoundException("Order not found with ID: " + orderId);
        }
        return orderHistoryRepository.findByOrderIdOrderByCreatedAtDesc(orderId)
                .stream()
                .map(OrderHistoryResponse::fromEntity)
                .collect(Collectors.toList());
    }

    @Override
    @Transactional
    public OrderResponse updateOrderStatus(UUID id, UpdateOrderStatusRequest request) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));

        OrderStatus newStatus = request.getStatus();
        log.info("Updating status for order {} from {} to {}", id, order.getStatus(), newStatus);

        order.setStatus(newStatus);

        OrderHistory history = OrderHistory.builder()
                .status(newStatus)
                .locationHubId(request.getLocationHubId())
                .driverId(request.getDriverId())
                .description(request.getDescription() != null ? request.getDescription() : "Status updated to " + newStatus)
                .updatedByUserId(request.getUpdatedByUserId())
                .build();

        order.addHistory(history);

        Order updatedOrder = orderRepository.save(order);
        return OrderResponse.fromEntity(updatedOrder);
    }

    @Override
    @Transactional
    public OrderResponse updateOrderDetails(UUID id, UpdateOrderRequest request) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + id));

        if (order.getStatus() == OrderStatus.DELIVERED || order.getStatus() == OrderStatus.CANCELED) {
            throw new BadRequestException("Cannot update completed or cancelled order");
        }

        if (request.getShippingFee() != null) {
            order.setShippingFee(request.getShippingFee());
            order.setFinalAmount(order.getTotalAmount().add(request.getShippingFee()));
        }
        if (request.getPaymentMethod() != null) {
            order.setPaymentMethod(request.getPaymentMethod());
        }
        if (request.getPaymentStatus() != null) {
            order.setPaymentStatus(request.getPaymentStatus());
        }
        if (request.getServiceType() != null) {
            order.setServiceType(request.getServiceType());
        }
        if (request.getPriorityType() != null) {
            order.setPriorityType(request.getPriorityType());
        }
        if (request.getNotes() != null) {
            order.setNotes(request.getNotes());
        }

        Order updatedOrder = orderRepository.save(order);
        return OrderResponse.fromEntity(updatedOrder);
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

        OrderHistory history = OrderHistory.builder()
                .status(OrderStatus.CANCELED)
                .description(reason != null ? "Cancelled: " + reason : "Order cancelled")
                .updatedByUserId(cancelledByUserId)
                .build();

        order.addHistory(history);

        Order cancelledOrder = orderRepository.save(order);
        log.info("Order {} cancelled successfully", id);
        return OrderResponse.fromEntity(cancelledOrder);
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
}
