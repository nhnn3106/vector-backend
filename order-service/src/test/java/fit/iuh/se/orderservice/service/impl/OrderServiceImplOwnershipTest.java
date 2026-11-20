package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.exception.BadRequestException;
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
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.RestTemplate;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class OrderServiceImplOwnershipTest {
    @Mock private OrderRepository orderRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private OrderMapper orderMapper;
    @Mock private OrderHistoryMapper orderHistoryMapper;
    @Mock private OrderEventPublisher orderEventPublisher;
    @Mock private PricingQuoteService pricingQuoteService;
    @Mock private OrderRealtimeNotifier orderRealtimeNotifier;
    @Mock private RestTemplate restTemplate;
    @Mock private DriverEscrowService driverEscrowService;
    @Mock private EnterpriseOwnershipResolver enterpriseOwnershipResolver;
    @InjectMocks private OrderServiceImpl service;

    @org.junit.jupiter.api.BeforeEach
    void wirePaymentGateway() {
        org.springframework.test.util.ReflectionTestUtils.setField(service, "paymentGateway",
                fit.iuh.se.orderservice.client.TestGateways.payment(restTemplate, "http://payment"));
    }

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

    @Test
    void negativeBusinessWalletBlocksNewOrdersWithAReadableAmount() {
        // payment-service trả số qua JSON nên tới đây là double (-15000.0).
        when(restTemplate.getForEntity(anyString(), eq(java.util.Map.class)))
                .thenReturn(org.springframework.http.ResponseEntity.ok(java.util.Map.of("balance", -15000.0)));

        BadRequestException error = assertThrows(BadRequestException.class, () ->
                ReflectionTestUtils.invokeMethod(service, "assertBusinessWalletNotNegative", UUID.randomUUID()));

        assertTrue(error.getMessage().startsWith("Ví doanh nghiệp đang âm 15.000đ "), error.getMessage());
    }

    @Test
    void walletCheckDoesNotBlockWhenPaymentServiceIsUnreachable() {
        when(restTemplate.getForEntity(anyString(), eq(java.util.Map.class)))
                .thenThrow(new org.springframework.web.client.ResourceAccessException("down"));

        assertDoesNotThrow(() ->
                ReflectionTestUtils.invokeMethod(service, "assertBusinessWalletNotNegative", UUID.randomUUID()));
    }
}
