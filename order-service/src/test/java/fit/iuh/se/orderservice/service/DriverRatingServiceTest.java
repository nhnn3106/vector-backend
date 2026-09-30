package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.dto.request.DriverRatingRequest;
import fit.iuh.se.orderservice.dto.response.DriverRatingResponse;
import fit.iuh.se.orderservice.entities.DriverRating;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.repositories.DriverRatingRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class DriverRatingServiceTest {
    @Mock private DriverRatingRepository ratingRepository;
    @Mock private OrderRepository orderRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;

    private DriverRatingService service;
    private final UUID businessId = UUID.randomUUID();
    private final UUID driverA = UUID.randomUUID();
    private final UUID driverB = UUID.randomUUID();
    private final UUID orderId = UUID.randomUUID();
    private Order order;

    @BeforeEach
    void setUp() {
        service = new DriverRatingService(ratingRepository, orderRepository, shipmentUnitRepository, new TierProperties());
        order = Order.builder()
                .id(orderId)
                .orderCode("ORD-1")
                .customerId(businessId)
                .enterpriseId(UUID.randomUUID())
                .status(OrderStatus.DELIVERED)
                .deliveredAt(LocalDateTime.now().minusDays(1))
                .build();
        // Đơn chia hai xe: kiện của A và B đều đã giao.
        ShipmentUnit unitA = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).driverId(driverA).build();
        ShipmentUnit unitB = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).driverId(driverB).build();
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(unitA, unitB));
        when(ratingRepository.findByOrderIdAndDriverId(any(), any())).thenReturn(Optional.empty());
        when(ratingRepository.save(any(DriverRating.class))).thenAnswer(invocation -> invocation.getArgument(0));
    }

    private DriverRatingRequest request(int stars, String comment) {
        return DriverRatingRequest.builder().stars(stars).comment(comment).build();
    }

    @Test
    void theOwnerRatesEachDriverOfASplitOrder() {
        DriverRatingResponse forA = service.rate(orderId, driverA, businessId, request(5, "  Giao nhanh  "));
        DriverRatingResponse forB = service.rate(orderId, driverB, businessId, request(3, " "));

        assertEquals(5, forA.getStars());
        assertEquals("Giao nhanh", forA.getComment());
        assertNull(forB.getComment());
        assertTrue(forA.isEditable());
        assertEquals(order.getDeliveredAt().plusDays(7), forA.getEditableUntil());
    }

    @Test
    void reRatingUpdatesTheExistingRow() {
        DriverRating existing = DriverRating.builder().orderId(orderId).driverId(driverA).businessUserId(businessId).stars(2).build();
        when(ratingRepository.findByOrderIdAndDriverId(orderId, driverA)).thenReturn(Optional.of(existing));

        service.rate(orderId, driverA, businessId, request(4, null));

        assertEquals(4, existing.getStars());
        verify(ratingRepository).save(existing);
    }

    @Test
    void anotherBusinessCannotRate() {
        assertThrows(ForbiddenException.class,
                () -> service.rate(orderId, driverA, UUID.randomUUID(), request(1, null)));
        verify(ratingRepository, never()).save(any());
    }

    @Test
    void anUndeliveredOrderCannotBeRated() {
        order.setStatus(OrderStatus.IN_TRANSIT);

        assertThrows(BadRequestException.class, () -> service.rate(orderId, driverA, businessId, request(5, null)));
    }

    @Test
    void aSettledPartialDeliveryCanRateOnlyTheDriverWhoDelivered() {
        // Kiện của A giao xong, kiện của B bị hoàn (CANCELED sau RETURN) -> đơn chốt ở PARTIALLY_DELIVERED.
        order.setStatus(OrderStatus.PARTIALLY_DELIVERED);
        ShipmentUnit delivered = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).driverId(driverA).build();
        ShipmentUnit returned = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.CANCELED).driverId(driverB).build();
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(delivered, returned));

        assertEquals(5, service.rate(orderId, driverA, businessId, request(5, null)).getStars());
        assertThrows(BadRequestException.class, () -> service.rate(orderId, driverB, businessId, request(1, null)));
    }

    @Test
    void aDriverWhoFinishedTheirPartCanBeRatedWhileAnotherDriverIsStillOnTheRoad() {
        // Đơn chia 2 xe: A giao xong phần mình, B còn đang chở -> chấm A được
        // ngay, chưa chấm B.
        order.setStatus(OrderStatus.PARTIALLY_DELIVERED);
        order.setDeliveredAt(null);
        ShipmentUnit delivered = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).driverId(driverA).build();
        ShipmentUnit inTransit = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.IN_TRANSIT).driverId(driverB).build();
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(delivered, inTransit));

        assertEquals(5, service.rate(orderId, driverA, businessId, request(5, null)).getStars());
        assertThrows(BadRequestException.class, () -> service.rate(orderId, driverB, businessId, request(5, null)));
    }

    @Test
    void aDriverWithAnotherUnitStillOnTheRoadCannotBeRatedYet() {
        // A đã giao một kiện nhưng còn kiện khác đang chở -> chưa xong phần mình.
        order.setStatus(OrderStatus.PARTIALLY_DELIVERED);
        ShipmentUnit delivered = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).driverId(driverA).build();
        ShipmentUnit inTransit = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.IN_TRANSIT).driverId(driverA).build();
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(delivered, inTransit));

        assertThrows(BadRequestException.class, () -> service.rate(orderId, driverA, businessId, request(5, null)));
    }

    @Test
    void aPartialDeliveryWithAnUnassignedUnitStillLetsTheDeliveringDriverBeRated() {
        // Trường hợp thật 30/09: kiện 1 đã giao, kiện 2 còn CREATED chưa có xe.
        order.setStatus(OrderStatus.PARTIALLY_DELIVERED);
        order.setDriverId(driverA); // đơn giữ tài xế nhận sau cùng
        ShipmentUnit delivered = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.DELIVERED).driverId(driverA).build();
        ShipmentUnit waiting = ShipmentUnit.builder().id(UUID.randomUUID()).status(ShipmentUnitStatus.CREATED).build();
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(List.of(delivered, waiting));

        assertEquals(4, service.rate(orderId, driverA, businessId, request(4, null)).getStars());
    }

    @Test
    void aDriverWhoDeliveredNothingOnTheOrderCannotBeRated() {
        assertThrows(BadRequestException.class,
                () -> service.rate(orderId, UUID.randomUUID(), businessId, request(5, null)));
    }

    @Test
    void ratingsLockAfterTheEditWindow() {
        order.setDeliveredAt(LocalDateTime.now().minusDays(8));

        assertThrows(ConflictException.class, () -> service.rate(orderId, driverA, businessId, request(5, null)));
    }

    @Test
    void aBusinessOnlySeesRatingsOnItsOwnOrders() {
        Order foreign = Order.builder().id(UUID.randomUUID()).customerId(UUID.randomUUID()).build();
        when(orderRepository.findAllById(any())).thenReturn(List.of(order, foreign));
        when(ratingRepository.findByOrderIdIn(any())).thenAnswer(invocation -> {
            java.util.Collection<UUID> ids = invocation.getArgument(0);
            assertEquals(java.util.Set.of(orderId), java.util.Set.copyOf(ids));
            return List.of(DriverRating.builder().orderId(orderId).driverId(driverA).stars(5).build());
        });

        List<DriverRatingResponse> ratings = service.listForBusiness(List.of(orderId, foreign.getId()), businessId);

        assertEquals(1, ratings.size());
        assertEquals("ORD-1", ratings.get(0).getOrderCode());
    }
}
