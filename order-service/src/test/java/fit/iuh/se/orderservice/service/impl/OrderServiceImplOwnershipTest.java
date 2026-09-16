package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.mapper.OrderHistoryMapper;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.EnterpriseOwnershipResolver;
import fit.iuh.se.orderservice.service.PricingQuoteService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.web.client.RestTemplate;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class OrderServiceImplOwnershipTest {
    @Mock private OrderRepository orderRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private OrderMapper orderMapper;
    @Mock private OrderHistoryMapper orderHistoryMapper;
    @Mock private OrderEventPublisher orderEventPublisher;
    @Mock private PricingQuoteService pricingQuoteService;
    @Mock private SimpMessagingTemplate messagingTemplate;
    @Mock private RestTemplate restTemplate;
    @Mock private DriverEscrowService driverEscrowService;
    @Mock private EnterpriseOwnershipResolver enterpriseOwnershipResolver;
    @InjectMocks private OrderServiceImpl service;

    @Test
    void rejectsClientSuppliedCustomerThatIsNotTheEnterpriseWalletOwner() {
        CreateOrderRequest request = new CreateOrderRequest();
        UUID enterpriseId = UUID.randomUUID();
        request.setEnterpriseId(enterpriseId);
        request.setCustomerId(UUID.randomUUID());
        when(enterpriseOwnershipResolver.resolveOwnerUserId(enterpriseId, "Bearer verified"))
                .thenReturn(UUID.randomUUID());

        assertThrows(ForbiddenException.class, () -> service.createOrder(request, "Bearer verified"));

        verifyNoInteractions(orderMapper, orderRepository, pricingQuoteService, orderEventPublisher);
    }
}
