package fit.iuh.se.orderservice.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse.DeliveryDriver;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse.TimelineEntry;
import fit.iuh.se.orderservice.dto.response.TrackingLinkResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.TrackingTokens;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderTrackingRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class OrderTrackingServiceTest {
    @Mock private OrderTrackingRepository orderTrackingRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private TrackingDriverDirectory driverDirectory;
    @InjectMocks private OrderTrackingService service;

    private static final String TOKEN = TrackingTokens.newToken();
    private static final LocalDateTime T0 = LocalDateTime.of(2026, 10, 5, 2, 0);

    @Test
    void generatedTokensAreUrlSafeAndUnique() {
        String a = TrackingTokens.newToken();
        String b = TrackingTokens.newToken();
        assertEquals(22, a.length());
        assertTrue(TrackingTokens.isWellFormed(a));
        assertNotEquals(a, b);
        // Mã đơn không bao giờ là token hợp lệ (có thể dò) — và chuỗi rác bị chặn trước DB.
        assertFalse(TrackingTokens.isWellFormed("ORD-489736-5CC2"));
        assertFalse(TrackingTokens.isWellFormed("../internal/x"));
        assertFalse(TrackingTokens.isWellFormed(null));
    }

    @Test
    void newOrderGetsATokenOnPersist() {
        Order order = Order.builder().orderCode("ORD-1").build();
        assertNull(order.getTrackingToken());
        // @PrePersist — mọi luồng tạo đơn đều qua persist.
        invokePrePersist(order);
        assertTrue(TrackingTokens.isWellFormed(order.getTrackingToken()));
        String first = order.getTrackingToken();
        invokePrePersist(order);
        assertEquals(first, order.getTrackingToken(), "persist lại không được đổi token đã phát");
    }

    @Test
    void malformedOrUnknownTokenIsNotFoundWithoutLeakingWhichOne() {
        ResourceNotFoundException malformed = assertThrows(ResourceNotFoundException.class,
                () -> service.track("ORD-489736-5CC2"));
        verifyNoInteractions(orderTrackingRepository);

        when(orderTrackingRepository.findByTrackingToken(TOKEN)).thenReturn(Optional.empty());
        ResourceNotFoundException unknown = assertThrows(ResourceNotFoundException.class, () -> service.track(TOKEN));
        assertEquals(malformed.getMessage(), unknown.getMessage());
    }

    @Test
    void finishedOrderLinkExpiresAfterTtl() {
        Order order = codOrder(OrderStatus.DELIVERED);
        order.setDeliveredAt(T0);
        when(orderTrackingRepository.findByTrackingToken(TOKEN)).thenReturn(Optional.of(order));

        service.setClock(Clock.fixed(T0.plusDays(29).toInstant(ZoneOffset.UTC), ZoneOffset.UTC));
        assertEquals(OrderStatus.DELIVERED, service.track(TOKEN).getStatus());

        service.setClock(Clock.fixed(T0.plusDays(31).toInstant(ZoneOffset.UTC), ZoneOffset.UTC));
        assertThrows(ResourceNotFoundException.class, () -> service.track(TOKEN));
    }

    @Test
    void responseExposesOnlyRecipientSafeFields() throws Exception {
        Order order = codOrder(OrderStatus.IN_TRANSIT);
        UUID driverId = UUID.randomUUID();
        order.getShipmentUnits().forEach(unit -> {
            unit.setStatus(ShipmentUnitStatus.IN_TRANSIT);
            unit.setDriverId(driverId);
        });
        when(orderTrackingRepository.findByTrackingToken(TOKEN)).thenReturn(Optional.of(order));
        when(orderHistoryRepository.findByOrderIdOrderByCreatedAtDesc(order.getId())).thenReturn(List.of());
        when(driverDirectory.find(driverId)).thenReturn(Optional.of(
                DeliveryDriver.builder().name("An").plateNumber("51C-123.45").build()));

        PublicOrderTrackingResponse response = service.track(TOKEN);

        assertEquals("ORD-489736-5CC2", response.getOrderCode());
        assertEquals("Đang giao hàng", response.getStatusLabel());
        assertEquals("Quận 7, TP.HCM", response.getDeliveryArea());
        assertEquals("Quận 1, TP.HCM", response.getPickupArea());
        assertEquals("N. V. An", response.getReceiverNameMasked());
        assertEquals("*******567", response.getReceiverPhoneMasked());
        assertEquals(2, response.getPackageCount());
        assertEquals(1, response.getDrivers().size());
        assertEquals("An", response.getDrivers().get(0).getName());

        String json = new ObjectMapper().registerModule(new JavaTimeModule()).writeValueAsString(response);
        assertFalse(json.contains("Kho bí mật"), "tên gợi nhớ sổ địa chỉ là dữ liệu riêng của doanh nghiệp");
        assertFalse(json.contains("Khách VIP"));
        assertFalse(json.contains("0901234567"), "không lộ SĐT đầy đủ");
        assertFalse(json.contains("0987654321"));
        assertFalse(json.contains("12 Nguyễn Huệ"), "không lộ địa chỉ chi tiết");
        assertFalse(json.contains(order.getId().toString()), "không lộ id nội bộ");
        assertFalse(json.contains(order.getCustomerId().toString()));
        assertFalse(json.contains(driverId.toString()));
        assertFalse(json.contains(TOKEN), "token không cần lặp lại trong body");
    }

    @Test
    void codAmountIsGoodsOfLiveUnitsPlusShippingFeeAndHiddenForPrepaid() {
        Order cod = codOrder(OrderStatus.PICKED_UP);
        cod.getShipmentUnits().get(1).setStatus(ShipmentUnitStatus.CANCELED);
        var collection = OrderTrackingService.cashOnDelivery(cod, cod.getShipmentUnits());
        assertNotNull(collection);
        assertEquals(0, BigDecimal.valueOf(150_000).compareTo(collection.getGoodsAmount()));
        assertEquals(0, BigDecimal.valueOf(30_000).compareTo(collection.getShippingFee()));
        assertEquals(0, BigDecimal.valueOf(180_000).compareTo(collection.getTotalAmount()));

        Order prepaid = codOrder(OrderStatus.PICKED_UP);
        prepaid.setPaymentMethod("PREPAID");
        // Đơn trả ship qua ví, mọi kiện "Đã thanh toán": người nhận không trả gì.
        prepaid.getItems().forEach(item -> item.setGoodsPaid(true));
        assertNull(OrderTrackingService.cashOnDelivery(prepaid, prepaid.getShipmentUnits()));

        // Đơn trả ship qua ví còn kiện chưa thanh toán: chỉ thu tiền hàng, không thu phí ship.
        Order prepaidCollect = codOrder(OrderStatus.PICKED_UP);
        prepaidCollect.setPaymentMethod("PREPAID");
        var goodsOnly = OrderTrackingService.cashOnDelivery(prepaidCollect, prepaidCollect.getShipmentUnits());
        assertNotNull(goodsOnly);
        assertEquals(0, BigDecimal.ZERO.compareTo(goodsOnly.getShippingFee()));
        assertEquals(0, goodsOnly.getGoodsAmount().compareTo(goodsOnly.getTotalAmount()));

        // COD mọi kiện đã thanh toán: chỉ thu phí ship.
        Order codAllPaid = codOrder(OrderStatus.PICKED_UP);
        codAllPaid.getItems().forEach(item -> item.setGoodsPaid(true));
        var shipOnly = OrderTrackingService.cashOnDelivery(codAllPaid, codAllPaid.getShipmentUnits());
        assertNotNull(shipOnly);
        assertEquals(0, BigDecimal.ZERO.compareTo(shipOnly.getGoodsAmount()));
        assertEquals(0, BigDecimal.valueOf(30_000).compareTo(shipOnly.getTotalAmount()));

        Order canceled = codOrder(OrderStatus.CANCELED);
        assertNull(OrderTrackingService.cashOnDelivery(canceled, canceled.getShipmentUnits()));
    }

    @Test
    void timelineHidesInternalRowsAndDescriptionsAndMergesFanOut() {
        UUID eventId = UUID.randomUUID();
        List<OrderHistory> histories = List.of(
                history(OrderStatus.CREATED, null, null, null, null, T0, "Order created successfully"),
                history(OrderStatus.CREATED, null, null, OrderHistory.DISPATCH_ATTENTION, null, T0.plusMinutes(1),
                        "Không tìm được xe — cần điều phối thủ công"),
                // Một sự kiện chạm 2 kiện = 2 dòng, cùng sourceEventId.
                history(OrderStatus.IN_TRANSIT, "DELIVERY", "IN_PROGRESS", null, eventId, T0.plusMinutes(30),
                        "Shipment unit X status changed"),
                history(OrderStatus.IN_TRANSIT, "DELIVERY", "IN_PROGRESS", null, eventId, T0.plusMinutes(30),
                        "Shipment unit Y status changed"),
                history(OrderStatus.RETURNING, "DELIVERY", "FAILED", OrderHistory.DELIVERY_FAILED, UUID.randomUUID(),
                        T0.plusMinutes(50), "Giao không thành công. Ghi chú tài xế: khách chửi"),
                history(OrderStatus.PAYMENT_PENDING, null, null, OrderHistory.PAYMENT_ATTENTION, null,
                        T0.plusMinutes(51), "Escrow lỗi"));

        List<TimelineEntry> timeline = OrderTrackingService.timeline(histories);

        assertEquals(List.of(
                "Giao hàng không thành công, đơn đang được hoàn về người gửi",
                "Đơn hàng đang được giao đến bạn",
                "Đơn hàng đã được tạo"),
                timeline.stream().map(TimelineEntry::getTitle).toList());
        assertTrue(timeline.get(0).isProblem());
        assertFalse(timeline.get(1).isProblem());
        assertEquals(T0.plusMinutes(50), timeline.get(0).getAt());
    }

    @Test
    void etaComesFromLatestDeliveryRowOfAnOpenUnit() {
        Order order = codOrder(OrderStatus.PARTIALLY_DELIVERED);
        ShipmentUnit delivered = order.getShipmentUnits().get(0);
        ShipmentUnit open = order.getShipmentUnits().get(1);
        delivered.setStatus(ShipmentUnitStatus.DELIVERED);
        open.setStatus(ShipmentUnitStatus.IN_TRANSIT);

        OrderHistory deliveredRow = history(OrderStatus.IN_TRANSIT, "DELIVERY", "IN_PROGRESS", null, null,
                T0, "x");
        deliveredRow.setShipmentUnitId(delivered.getId());
        deliveredRow.setPlannedEtaAt(T0.plusMinutes(20));
        OrderHistory oldOpen = history(OrderStatus.IN_TRANSIT, "DELIVERY", "IN_PROGRESS", null, null,
                T0.plusMinutes(1), "x");
        oldOpen.setShipmentUnitId(open.getId());
        oldOpen.setPlannedEtaAt(T0.plusMinutes(40));
        OrderHistory newOpen = history(OrderStatus.IN_TRANSIT, "DELIVERY", "ARRIVED", null, null,
                T0.plusMinutes(5), "x");
        newOpen.setShipmentUnitId(open.getId());
        newOpen.setPlannedEtaAt(T0.plusMinutes(45));
        OrderHistory pickup = history(OrderStatus.PICKED_UP, "PICKUP", "COMPLETED", null, null,
                T0.plusMinutes(6), "x");
        pickup.setShipmentUnitId(open.getId());
        pickup.setPlannedEtaAt(T0.plusMinutes(90));

        assertEquals(Optional.of(T0.plusMinutes(45)), OrderTrackingService.estimatedDeliveryAt(
                List.of(pickup, newOpen, oldOpen, deliveredRow), order.getShipmentUnits()));
        assertEquals(Optional.empty(), OrderTrackingService.estimatedDeliveryAt(List.of(pickup), order.getShipmentUnits()));
    }

    @Test
    void ownerGetsLinkOtherBusinessIsRejectedAndMissingTokenIsAssignedLazily() {
        Order order = codOrder(OrderStatus.CREATED);
        order.setTrackingToken(null);
        UUID owner = order.getCustomerId();
        when(orderTrackingRepository.findById(order.getId())).thenReturn(Optional.of(order));

        assertThrows(ForbiddenException.class,
                () -> service.issueLink(order.getId(), UUID.randomUUID(), false));
        verify(orderTrackingRepository, never()).assignTokenIfMissing(any(), anyString());

        when(orderTrackingRepository.findTrackingTokenById(order.getId())).thenReturn(Optional.of(TOKEN));
        TrackingLinkResponse link = service.issueLink(order.getId(), owner, false);

        verify(orderTrackingRepository).assignTokenIfMissing(eq(order.getId()), anyString());
        assertEquals(TOKEN, link.getToken());
        assertEquals("/track/" + TOKEN, link.getPath());
        assertEquals(order.getOrderCode(), link.getOrderCode());
    }

    @Test
    void operatorsMayFetchTheLinkOfAnyOrder() {
        Order order = codOrder(OrderStatus.CREATED);
        when(orderTrackingRepository.findById(order.getId())).thenReturn(Optional.of(order));

        TrackingLinkResponse link = service.issueLink(order.getId(), UUID.randomUUID(), true);

        assertEquals(order.getTrackingToken(), link.getToken());
        verify(orderTrackingRepository, never()).assignTokenIfMissing(any(), anyString());
    }

    @Test
    void maskingHelpers() {
        assertEquals("*******567", OrderTrackingService.maskPhone("090 123 4567"));
        assertEquals("********567", OrderTrackingService.maskPhone("+84 901 234 567"));
        assertEquals("***", OrderTrackingService.maskPhone("12"));
        assertNull(OrderTrackingService.maskPhone(" "));
        assertEquals("T. T. M. Hạnh", OrderTrackingService.maskName("  Trần Thị Mỹ   Hạnh "));
        assertEquals("H***", OrderTrackingService.maskName("Hoa"));
        assertNull(OrderTrackingService.maskName(null));
        assertEquals("TP.HCM", OrderTrackingService.area(null, "TP.HCM"));
        assertNull(OrderTrackingService.area(" ", null));
        assertEquals("An", TrackingDriverDirectory.givenName("Nguyễn Văn An"));
    }

    private static void invokePrePersist(Order order) {
        try {
            var method = Order.class.getDeclaredMethod("assignTrackingToken");
            method.setAccessible(true);
            method.invoke(order);
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
    }

    private static Order codOrder(OrderStatus status) {
        Order order = Order.builder()
                .id(UUID.randomUUID())
                .orderCode("ORD-489736-5CC2")
                .customerId(UUID.randomUUID())
                .trackingToken(TOKEN)
                .status(status)
                .paymentMethod("COD")
                .shippingFee(BigDecimal.valueOf(30_000))
                .createdAt(T0)
                .updatedAt(T0)
                .shipmentUnits(new ArrayList<>())
                .build();
        order.setContact(OrderContact.builder()
                .senderLabel("Kho bí mật")
                .senderName("Shop Hoa Mai")
                .senderPhone("0987654321")
                .senderAddress("12 Nguyễn Huệ, Bến Nghé")
                .senderDistrict("Quận 1")
                .senderProvince("TP.HCM")
                .receiverLabel("Khách VIP")
                .receiverName("Nguyễn Văn An")
                .receiverPhone("0901234567")
                .receiverAddress("12 Nguyễn Huệ, Tân Phong")
                .receiverDistrict("Quận 7")
                .receiverProvince("TP.HCM")
                .build());
        OrderItem item = OrderItem.builder()
                .id(UUID.randomUUID())
                .itemName("Áo")
                .quantity(2)
                .declaredValue(BigDecimal.valueOf(150_000))
                .build();
        order.addItem(item);
        for (int i = 1; i <= 2; i++) {
            order.addShipmentUnit(ShipmentUnit.builder()
                    .id(UUID.randomUUID())
                    .orderItem(item)
                    .unitCode("ORD-489736-5CC2-P00" + i)
                    .unitNumber(i)
                    .status(ShipmentUnitStatus.PICKED_UP)
                    .build());
        }
        return order;
    }

    private static OrderHistory history(OrderStatus status, String taskType, String taskStatus, String eventType,
                                        UUID sourceEventId, LocalDateTime at, String description) {
        return OrderHistory.builder()
                .status(status)
                .taskType(taskType)
                .taskStatus(taskStatus)
                .eventType(eventType)
                .sourceEventId(sourceEventId)
                .description(description)
                .createdAt(at)
                .build();
    }
}
