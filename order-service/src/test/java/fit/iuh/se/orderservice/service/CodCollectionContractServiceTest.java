package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.CodCollectionContractResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitHandoffRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class CodCollectionContractServiceTest {
    @Mock private OrderRepository orderRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;
    @Mock private ShipmentUnitHandoffRepository shipmentUnitHandoffRepository;
    @Mock private RestTemplate restTemplate;

    private CodCollectionContractService service;

    @BeforeEach
    void setUp() {
        service = new CodCollectionContractService(orderRepository, shipmentUnitRepository,
                shipmentUnitHandoffRepository, restTemplate);
        ReflectionTestUtils.setField(service, "fleetServiceUrl", "http://fleet");
        ReflectionTestUtils.setField(service, "internalApiKey", "internal-secret");
    }

    @Test
    void createsIndependentContractsForTwoDriversOnTheSameOrder() {
        UUID orderId = UUID.randomUUID();
        UUID businessUserId = UUID.randomUUID();
        UUID firstFleetDriverId = UUID.randomUUID();
        UUID secondFleetDriverId = UUID.randomUUID();
        UUID firstDriverUserId = UUID.randomUUID();
        UUID secondDriverUserId = UUID.randomUUID();
        Order order = order(orderId, businessUserId);
        ShipmentUnit first = unit(order, firstFleetDriverId, "150000");
        ShipmentUnit second = unit(order, secondFleetDriverId, "250000");
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(first, second));
        when(restTemplate.exchange(contains(firstFleetDriverId.toString()), eq(HttpMethod.GET),
                any(HttpEntity.class), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("userId", firstDriverUserId.toString())));
        when(restTemplate.exchange(contains(secondFleetDriverId.toString()), eq(HttpMethod.GET),
                any(HttpEntity.class), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("userId", secondDriverUserId.toString())));

        CodCollectionContractResponse firstContract = service.resolve(orderId, firstFleetDriverId);
        CodCollectionContractResponse secondContract = service.resolve(orderId, secondFleetDriverId);

        assertAll(
                () -> assertEquals(firstFleetDriverId, firstContract.getFleetDriverId()),
                () -> assertEquals(firstDriverUserId, firstContract.getDriverUserId()),
                () -> assertEquals(new BigDecimal("150000"), firstContract.getDeclaredValue()),
                () -> assertTrue(firstContract.isCollectionEligible()),
                () -> assertEquals(secondFleetDriverId, secondContract.getFleetDriverId()),
                () -> assertEquals(secondDriverUserId, secondContract.getDriverUserId()),
                () -> assertEquals(new BigDecimal("250000"), secondContract.getDeclaredValue()),
                () -> assertTrue(secondContract.isCollectionEligible()));
    }

    @Test
    void rejectsDriverWithoutShipmentUnitsBeforeCallingFleet() {
        UUID orderId = UUID.randomUUID();
        UUID assignedFleetDriverId = UUID.randomUUID();
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order(orderId, UUID.randomUUID())));
        when(shipmentUnitRepository.findByOrderId(orderId))
                .thenReturn(List.of(unit(order(orderId, UUID.randomUUID()), assignedFleetDriverId, "100000")));

        assertThrows(ResourceNotFoundException.class, () -> service.resolve(orderId, UUID.randomUUID()));
        verify(restTemplate, org.mockito.Mockito.never()).exchange(anyString(), any(), any(), eq(Map.class));
    }

    @Test
    void returningShipmentIsNotEligibleForCollection() {
        UUID orderId = UUID.randomUUID();
        UUID fleetDriverId = UUID.randomUUID();
        UUID driverUserId = UUID.randomUUID();
        Order order = order(orderId, UUID.randomUUID());
        ShipmentUnit unit = unit(order, fleetDriverId, "100000");
        unit.setStatus(ShipmentUnitStatus.RETURNING);
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(unit));
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(HttpEntity.class), eq(Map.class)))
                .thenAnswer(invocation -> {
                    HttpEntity<?> entity = invocation.getArgument(2);
                    assertEquals("internal-secret", entity.getHeaders().getFirst("X-Internal-Api-Key"));
                    return ResponseEntity.ok(Map.of("userId", driverUserId.toString()));
                });

        assertFalse(service.resolve(orderId, fleetDriverId).isCollectionEligible());
    }

    @Test
    void zeroDeclaredValueCodOrderCollectsDriverShareOfShippingFee() {
        UUID orderId = UUID.randomUUID();
        UUID fleetDriverId = UUID.randomUUID();
        Order order = order(orderId, UUID.randomUUID());
        order.setShippingFee(new BigDecimal("25000.00"));
        ShipmentUnit mine = unit(order, fleetDriverId, "0");
        ShipmentUnit other = unit(order, UUID.randomUUID(), "0");
        ShipmentUnit third = unit(order, UUID.randomUUID(), "0");
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(mine, other, third));
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(HttpEntity.class), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("userId", UUID.randomUUID().toString())));

        CodCollectionContractResponse contract = service.resolve(orderId, fleetDriverId);

        assertAll(
                () -> assertEquals("SHIPPING_FEE", contract.getCollectionKind()),
                () -> assertEquals(0, new BigDecimal("8333").compareTo(contract.getShippingFee())),
                () -> assertTrue(contract.isCollectionEligible()));
    }

    @Test
    void zeroDeclaredValueCodOrderWithoutShippingFeeIsNotEligible() {
        UUID orderId = UUID.randomUUID();
        UUID fleetDriverId = UUID.randomUUID();
        Order order = order(orderId, UUID.randomUUID());
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(unit(order, fleetDriverId, "0")));
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(HttpEntity.class), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("userId", UUID.randomUUID().toString())));

        assertFalse(service.resolve(orderId, fleetDriverId).isCollectionEligible());
    }

    @Test
    void aDriverWhoHandedOverUnitsAfterAnIncidentGetsAReleaseOnlyContract() {
        UUID orderId = UUID.randomUUID();
        UUID crashedDriver = UUID.randomUUID();
        UUID replacement = UUID.randomUUID();
        Order order = order(orderId, UUID.randomUUID());
        ShipmentUnit unit = unit(order, replacement, "300000");
        unit.setId(UUID.randomUUID());
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(unit));
        when(shipmentUnitHandoffRepository.findByOrderIdAndFromDriverIdAndEscrowReleasedAtIsNull(orderId, crashedDriver))
                .thenReturn(List.of(ShipmentUnitHandoff.builder().shipmentUnitId(unit.getId())
                        .orderId(orderId).fromDriverId(crashedDriver).build()));
        when(restTemplate.exchange(contains(crashedDriver.toString()), eq(HttpMethod.GET),
                any(HttpEntity.class), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("userId", UUID.randomUUID().toString())));

        CodCollectionContractResponse contract = service.resolve(orderId, crashedDriver);

        assertAll(
                () -> assertEquals(new BigDecimal("300000"), contract.getDeclaredValue()),
                () -> assertTrue(contract.isHandoffRelease()),
                () -> assertFalse(contract.isCollectionEligible()));
    }

    @Test
    void aPartialReleaseCountsOnlyTheNamedUnitsNotTheOnesTheDriverAlreadyDelivered() {
        // F-01: cùng tài xế giao kiện 1 ở chuyến trước, nhận kiện 2 ở chuyến sau.
        UUID orderId = UUID.randomUUID();
        UUID driver = UUID.randomUUID();
        Order order = order(orderId, UUID.randomUUID());
        ShipmentUnit delivered = unit(order, driver, "200000");
        delivered.setId(UUID.randomUUID());
        delivered.setStatus(ShipmentUnitStatus.DELIVERED);
        ShipmentUnit cancelled = unit(order, driver, "200000");
        cancelled.setId(UUID.randomUUID());
        cancelled.setStatus(ShipmentUnitStatus.PICKING_UP);
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(delivered, cancelled));
        when(restTemplate.exchange(contains(driver.toString()), eq(HttpMethod.GET),
                any(HttpEntity.class), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("userId", UUID.randomUUID().toString())));

        CodCollectionContractResponse contract = service.resolve(orderId, driver, List.of(cancelled.getId()));

        assertAll(
                () -> assertEquals(new BigDecimal("200000"), contract.getDeclaredValue()),
                () -> assertTrue(contract.isPartialRelease()),
                () -> assertFalse(contract.isCollectionEligible()));
    }

    private Order order(UUID orderId, UUID businessUserId) {
        return Order.builder().id(orderId).orderCode("ORD-001").customerId(businessUserId)
                .paymentMethod("COD").status(OrderStatus.IN_TRANSIT).build();
    }

    private ShipmentUnit unit(Order order, UUID fleetDriverId, String amount) {
        OrderItem item = OrderItem.builder().order(order).itemName("Parcel")
                .declaredValue(new BigDecimal(amount)).build();
        return ShipmentUnit.builder().order(order).orderItem(item).unitCode(UUID.randomUUID().toString())
                .unitNumber(1).driverId(fleetDriverId).status(ShipmentUnitStatus.IN_TRANSIT).build();
    }
}
