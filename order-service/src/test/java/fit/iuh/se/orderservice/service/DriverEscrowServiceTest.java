package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DriverEscrowServiceTest {

    @Mock private RestTemplate restTemplate;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;

    @InjectMocks private DriverEscrowService driverEscrowService;

    private final UUID driverA = UUID.randomUUID();
    private final UUID driverB = UUID.randomUUID();
    private final UUID manifestA = UUID.randomUUID();
    private final UUID manifestB = UUID.randomUUID();

    private Order order;
    private ShipmentUnit unit1;
    private ShipmentUnit unit2;

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(driverEscrowService, "paymentServiceBaseUrl", "http://payment");

        OrderItem cheap = OrderItem.builder().id(UUID.randomUUID()).declaredValue(new BigDecimal("300000")).quantity(1).build();
        OrderItem pricey = OrderItem.builder().id(UUID.randomUUID()).declaredValue(new BigDecimal("700000")).quantity(1).build();
        order = Order.builder()
                .id(UUID.randomUUID())
                .orderCode("ORD-1")
                .paymentMethod("PREPAID")
                .status(OrderStatus.ASSIGNED)
                .items(List.of(cheap, pricey))
                .build();
        unit1 = ShipmentUnit.builder().id(UUID.randomUUID()).order(order).orderItem(cheap).build();
        unit2 = ShipmentUnit.builder().id(UUID.randomUUID()).order(order).orderItem(pricey).build();
        when(shipmentUnitRepository.findByOrderId(order.getId())).thenReturn(List.of(unit1, unit2));
    }

    @Test
    @DisplayName("Đơn chia 2 tài xế: mỗi người chỉ bị giữ tiền hàng các kiện trên chuyến của mình")
    void splitOrder_holdsEachDriverForTheirOwnUnits() {
        driverEscrowService.holdForAssignment(order, driverA, manifestA, List.of(unit1.getId()));
        driverEscrowService.holdForAssignment(order, driverB, manifestB, List.of(unit2.getId()));

        ArgumentCaptor<String> urls = ArgumentCaptor.forClass(String.class);
        verify(restTemplate, times(2)).postForEntity(urls.capture(), any(), eq(String.class));
        assertThat(urls.getAllValues().get(0))
                .contains("driverId=" + driverA)
                .contains("amount=300000")
                .contains("holdKey=ESCROW-HOLD:" + manifestA + ":" + order.getId());
        assertThat(urls.getAllValues().get(1))
                .contains("driverId=" + driverB)
                .contains("amount=700000")
                .contains("holdKey=ESCROW-HOLD:" + manifestB + ":" + order.getId());
        assertThat(unit1.getDriverId()).isEqualTo(driverA);
        assertThat(unit2.getDriverId()).isEqualTo(driverB);
    }

    @Test
    @DisplayName("Kiện đã giao xong không bị giữ lại tiền")
    void terminalUnitsAreNotHeld() {
        unit1.setStatus(ShipmentUnitStatus.DELIVERED);

        driverEscrowService.holdForAssignment(order, driverA, manifestA, List.of(unit1.getId()));

        verify(restTemplate, never()).postForEntity(anyString(), any(), eq(String.class));
    }

    @Test
    @DisplayName("Huỷ đơn chia 2 tài xế: hoàn cho từng tài xế đứng tên kiện")
    void cancellation_refundsEveryDriverOnTheOrder() {
        unit1.setDriverId(driverA);
        unit2.setDriverId(driverB);

        driverEscrowService.refundForCancellation(order);

        ArgumentCaptor<String> urls = ArgumentCaptor.forClass(String.class);
        verify(restTemplate, times(2)).postForEntity(urls.capture(), any(), eq(String.class));
        assertThat(urls.getAllValues()).anyMatch(url -> url.contains("driverId=" + driverA));
        assertThat(urls.getAllValues()).anyMatch(url -> url.contains("driverId=" + driverB));
    }
}
