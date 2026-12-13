package fit.iuh.se.orderservice.service.claim;

import fit.iuh.se.orderservice.dto.event.ParcelClaimDecidedEvent;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.claim.ClaimSource;
import fit.iuh.se.orderservice.entities.claim.ClaimStatus;
import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.*;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Hồ sơ thiếu/mất kiện (PLAN_BaoThieuKien.md). */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class ParcelClaimServiceTest {
    @Mock private ParcelClaimRepository claimRepository;
    @Mock private ParcelClaimEventRepository eventRepository;
    @Mock private OrderRepository orderRepository;
    @Mock private OrderTrackingRepository orderTrackingRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private OrderEventPublisher orderEventPublisher;
    @Mock private ClaimNotifier notifier;
    @Mock private ClaimSanctionService sanctionService;
    @InjectMocks private ParcelClaimService service;

    private final UUID business = UUID.randomUUID();
    private final UUID driver = UUID.randomUUID();
    private final UUID admin = UUID.randomUUID();
    private Order order;
    private List<ShipmentUnit> units;
    private final Map<UUID, ParcelClaim> claims = new HashMap<>();

    @BeforeEach
    void setUp() {
        order = Order.builder().id(UUID.randomUUID()).orderCode("ORD-1").customerId(business).driverId(driver)
                .shippingFee(new BigDecimal("60000")).status(OrderStatus.DELIVERED)
                .deliveredAt(LocalDateTime.now().minusHours(2)).build();
        // 3 kiện giá 100k / 200k / 300k (kiện 3 "Đã thanh toán").
        units = new ArrayList<>();
        for (int i = 1; i <= 3; i++) {
            OrderItem item = OrderItem.builder().id(UUID.randomUUID()).itemName("Hàng " + i)
                    .declaredValue(new BigDecimal(i * 100000)).goodsPaid(i == 3).build();
            units.add(ShipmentUnit.builder().id(UUID.randomUUID()).unitCode("ORD-1-P00" + i).orderItem(item)
                    .status(ShipmentUnitStatus.DELIVERED).driverId(driver).build());
        }
        when(orderRepository.findById(order.getId())).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByOrderId(order.getId())).thenAnswer(inv -> units);
        when(claimRepository.findByOrderIdOrderByCreatedAtDesc(order.getId()))
                .thenAnswer(inv -> claims.values().stream().filter(c -> c.getOrderId().equals(order.getId())).toList());
        when(claimRepository.save(any())).thenAnswer(inv -> {
            ParcelClaim claim = inv.getArgument(0);
            claims.put(claim.getId(), claim);
            return claim;
        });
        when(claimRepository.findById(any())).thenAnswer(inv -> Optional.ofNullable(claims.get(inv.getArgument(0))));
    }

    @Test
    void driverDeclaredShortage_opensClaimWithEscrowHeld_andFareShareByDeclaredValue() {
        TaskStatusChangedEvent event = new TaskStatusChangedEvent();
        event.setMissingReason("MISSING_ON_ARRIVAL");
        ParcelClaim claim = service.openDriverDeclared(order, List.of(units.get(1)), event);

        assertThat(claim.getSource()).isEqualTo(ClaimSource.DRIVER_DECLARED);
        assertThat(claim.getStatus()).isEqualTo(ClaimStatus.OPEN);
        assertThat(claim.getRequestedAmount()).isEqualByComparingTo("200000");
        assertThat(claim.getUnits()).singleElement().satisfies(unit -> {
            assertThat(unit.isEscrowStillHeld()).isTrue();
            // 60k cước × 200k / 600k giá khai.
            assertThat(unit.getFareShare()).isEqualByComparingTo("20000");
        });
    }

    @Test
    void businessReport_after24h_isRefused() {
        order.setDeliveredAt(LocalDateTime.now().minusHours(25));
        assertThatThrownBy(() -> service.createByBusiness(order.getId(), business,
                List.of(units.get(0).getId()), "thiếu", List.of()))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void businessReport_onOtherBusinessOrder_looksLikeMissingOrder() {
        assertThatThrownBy(() -> service.createByBusiness(order.getId(), UUID.randomUUID(),
                List.of(units.get(0).getId()), "thiếu", List.of()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void businessReport_onCanceledNotHandedOverUnit_isPickupDispute() {
        units.get(2).setStatus(ShipmentUnitStatus.CANCELED);
        units.get(2).setMissingReason("NOT_HANDED_OVER");
        units.get(2).setUpdatedAt(LocalDateTime.now().minusHours(1));
        ParcelClaim claim = service.createByBusiness(order.getId(), business, List.of(units.get(2).getId()), null, null);
        assertThat(claim.getSource()).isEqualTo(ClaimSource.PICKUP_DISPUTE);
        assertThat(claim.getUnits().get(0).isGoodsPaid()).isTrue();
    }

    @Test
    void decideDriverFault_marksUnitsLost_andPublishesPerDriverWithReducedAmount() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business,
                List.of(units.get(0).getId(), units.get(1).getId()), "thiếu 2 kiện", List.of());
        service.startReview(claim.getId(), admin);

        service.decide(claim.getId(), admin, "DRIVER_FAULT", new BigDecimal("150000"), "SUSPEND_7D", "Ảnh giao chỉ có 1 kiện");

        assertThat(claim.getStatus()).isEqualTo(ClaimStatus.APPROVED);
        assertThat(claim.getDriverSanction()).isEqualTo("SUSPEND_7D");
        assertThat(units.get(0).getStatus()).isEqualTo(ShipmentUnitStatus.LOST);
        assertThat(units.get(1).getStatus()).isEqualTo(ShipmentUnitStatus.LOST);
        assertThat(units.get(2).getStatus()).isEqualTo(ShipmentUnitStatus.DELIVERED);
        assertThat(order.getStatus()).isEqualTo(OrderStatus.DELIVERED);

        ArgumentCaptor<ParcelClaimDecidedEvent> captor = ArgumentCaptor.forClass(ParcelClaimDecidedEvent.class);
        verify(orderEventPublisher).publishParcelClaimDecided(captor.capture());
        ParcelClaimDecidedEvent event = captor.getValue();
        assertThat(event.getLiability()).isEqualTo("DRIVER");
        assertThat(event.getDrivers()).singleElement().satisfies(part -> {
            assertThat(part.getDriverId()).isEqualTo(driver.toString());
            assertThat(part.getDeclaredValue()).isEqualByComparingTo("150000");
            assertThat(part.getFareShare()).isEqualByComparingTo("30000");
            assertThat(part.isEscrowStillHeld()).isFalse();
        });
    }

    @Test
    void decide_cannotRaiseAmountAboveDeclared_andRequiresNote() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business, List.of(units.get(0).getId()), null, null);
        assertThatThrownBy(() -> service.decide(claim.getId(), admin, "PLATFORM", new BigDecimal("100001"), null, "x"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.decide(claim.getId(), admin, "PLATFORM", null, null, " "))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void rejectBusinessClaim_withoutHeldEscrow_publishesNothing_andKeepsUnitsDelivered() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business, List.of(units.get(0).getId()), null, null);
        service.decide(claim.getId(), admin, "REJECTED", null, "BAN", "Ảnh giao đủ 3 kiện");

        assertThat(claim.getStatus()).isEqualTo(ClaimStatus.REJECTED);
        assertThat(claim.getDriverSanction()).isEqualTo("NONE");
        assertThat(units.get(0).getStatus()).isEqualTo(ShipmentUnitStatus.DELIVERED);
        verify(orderEventPublisher, never()).publishParcelClaimDecided(any());
    }

    @Test
    void rejectDriverDeclaredClaim_releasesHeldEscrow() {
        units.get(0).setStatus(ShipmentUnitStatus.LOST);
        ParcelClaim claim = service.openDriverDeclared(order, List.of(units.get(0)), new TaskStatusChangedEvent());
        service.decide(claim.getId(), admin, "REJECTED", null, null, "Người nhận xác nhận đã đủ");

        ArgumentCaptor<ParcelClaimDecidedEvent> captor = ArgumentCaptor.forClass(ParcelClaimDecidedEvent.class);
        verify(orderEventPublisher).publishParcelClaimDecided(captor.capture());
        assertThat(captor.getValue().getLiability()).isEqualTo("NONE");
        assertThat(captor.getValue().getDrivers().get(0).isEscrowStillHeld()).isTrue();
    }

    @Test
    void allUnitsLost_orderBecomesLost() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business,
                units.stream().map(ShipmentUnit::getId).toList(), null, null);
        service.decide(claim.getId(), admin, "PLATFORM", null, null, "Mất cả đơn");
        assertThat(order.getStatus()).isEqualTo(OrderStatus.LOST);
    }

    // ---------------------------------------------------------------- đợt 2: job, thông báo, giải trình, khoá

    @Test
    void decide_handsSanctionToSanctionService_andNotifies() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business, List.of(units.get(0).getId()), "thiếu", List.of());
        service.decide(claim.getId(), admin, "DRIVER_FAULT", null, "SUSPEND_7D", "lỗi tài xế");

        verify(sanctionService).onDecided(claim);
        verify(notifier, org.mockito.Mockito.times(2)).send(any(), any());
    }

    @Test
    void closeExpired_dismissesUnconfirmedRecipientReport_andRejectsStaleNeedInfo() {
        ParcelClaim awaiting = ParcelClaim.builder().id(UUID.randomUUID()).claimCode("KN-1").orderId(order.getId())
                .source(ClaimSource.RECIPIENT).status(ClaimStatus.AWAITING_BUSINESS)
                .dueAt(LocalDateTime.now().minusMinutes(1)).build();
        ParcelClaim needInfo = service.createByBusiness(order.getId(), business, List.of(units.get(0).getId()), "thiếu", List.of());
        service.requestInfo(needInfo.getId(), admin, "gửi thêm ảnh");
        needInfo.setDueAt(LocalDateTime.now().minusMinutes(1));
        when(claimRepository.findByStatusAndDueAtBefore(org.mockito.ArgumentMatchers.eq(ClaimStatus.AWAITING_BUSINESS), any()))
                .thenReturn(List.of(awaiting));
        when(claimRepository.findByStatusAndDueAtBefore(org.mockito.ArgumentMatchers.eq(ClaimStatus.NEED_INFO), any()))
                .thenReturn(List.of(needInfo));

        assertThat(service.closeExpired()).isEqualTo(2);

        assertThat(awaiting.getStatus()).isEqualTo(ClaimStatus.DISMISSED);
        assertThat(needInfo.getStatus()).isEqualTo(ClaimStatus.REJECTED);
        assertThat(needInfo.getLiability()).isEqualTo("NONE");
        assertThat(needInfo.getApprovedAmount()).isEqualByComparingTo("0");
        // Kiện báo sau giao vẫn là đã giao khi hồ sơ bị bác.
        assertThat(units.get(0).getStatus()).isEqualTo(ShipmentUnitStatus.DELIVERED);
    }

    @Test
    void driverExplanation_onNeedInfo_returnsToReview() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business, List.of(units.get(0).getId()), "thiếu", List.of());
        service.requestInfo(claim.getId(), admin, "tài xế giải trình");

        service.explainByDriver(claim.getId(), driver, UUID.randomUUID(), "Tôi giao đủ, có ảnh");

        assertThat(claim.getStatus()).isEqualTo(ClaimStatus.UNDER_REVIEW);
        assertThat(claim.getDriverExplanation()).isEqualTo("Tôi giao đủ, có ảnh");
        assertThat(claim.getDueAt()).isNull();
    }

    @Test
    void driverExplanation_byOtherDriver_looksLikeMissingClaim() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business, List.of(units.get(0).getId()), "thiếu", List.of());
        assertThatThrownBy(() -> service.explainByDriver(claim.getId(), UUID.randomUUID(), UUID.randomUUID(), "x"))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void driverExplanation_afterDecision_isRefused() {
        ParcelClaim claim = service.createByBusiness(order.getId(), business, List.of(units.get(0).getId()), "thiếu", List.of());
        service.decide(claim.getId(), admin, "REJECTED", null, null, "giao đủ");
        assertThatThrownBy(() -> service.explainByDriver(claim.getId(), driver, UUID.randomUUID(), "x"))
                .isInstanceOf(ConflictException.class);
    }
}
