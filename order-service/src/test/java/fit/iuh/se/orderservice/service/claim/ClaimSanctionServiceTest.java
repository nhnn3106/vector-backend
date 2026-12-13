package fit.iuh.se.orderservice.service.claim;

import fit.iuh.se.orderservice.entities.claim.ClaimStatus;
import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import fit.iuh.se.orderservice.entities.claim.ParcelClaimUnit;
import fit.iuh.se.orderservice.outbox.OutboxWriter;
import fit.iuh.se.orderservice.repositories.ParcelClaimRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Khoá tài xế sau khi xong chuyến (PLAN_BaoThieuKien.md Q10). */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class ClaimSanctionServiceTest {
    @Mock private ParcelClaimRepository claimRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;
    @Mock private OutboxWriter outbox;
    @Mock private ClaimNotifier notifier;
    @InjectMocks private ClaimSanctionService service;

    private final UUID driver = UUID.randomUUID();
    private final UUID driverUser = UUID.randomUUID();

    private ParcelClaim claim(String sanction) {
        ParcelClaim claim = ParcelClaim.builder().id(UUID.randomUUID()).claimCode("KN-1").orderCode("ORD-1")
                .status(ClaimStatus.APPROVED).driverSanction(sanction).decidedBy(UUID.randomUUID())
                .decisionNote("lỗi tài xế").build();
        claim.getUnits().add(ParcelClaimUnit.builder().id(UUID.randomUUID()).claim(claim).driverId(driver).build());
        when(notifier.iamUserIdOf(driver)).thenReturn(driverUser);
        return claim;
    }

    private void activeUnits(long count) {
        when(shipmentUnitRepository.countByDriverIdAndStatusIn(eq(driver), anyCollection())).thenReturn(count);
    }

    @Test
    void suspendWhileDriving_isHeldUntilTripEnds() {
        ParcelClaim claim = claim("SUSPEND_7D");
        activeUnits(2);

        service.onDecided(claim);

        assertThat(claim.getSanctionStatus()).isEqualTo("PENDING");
        verify(outbox).enqueue(anyString(), eq("DriverDispatchHold"), anyString(),
                eq(ClaimSanctionService.DISPATCH_HOLD_ROUTING_KEY), any());
        verify(outbox, never()).enqueue(anyString(), eq("DriverSanctionApply"), anyString(), anyString(), any());
    }

    @Test
    void suspendWhenIdle_locksNowForSevenDays() {
        ParcelClaim claim = claim("SUSPEND_7D");
        activeUnits(0);

        service.onDecided(claim);

        assertThat(claim.getSanctionStatus()).isEqualTo("APPLIED");
        ArgumentCaptor<Object> event = ArgumentCaptor.forClass(Object.class);
        verify(outbox).enqueue(anyString(), eq("DriverSanctionApply"), anyString(),
                eq(ClaimSanctionService.SANCTION_APPLY_ROUTING_KEY), event.capture());
        Map<?, ?> payload = (Map<?, ?>) event.getValue();
        assertThat(payload.get("userId")).isEqualTo(driverUser.toString());
        assertThat(payload.get("durationDays")).isEqualTo(7);
    }

    @Test
    void ban_alsoWaitsUntilTheTripIsDone() {
        ParcelClaim claim = claim("BAN");
        activeUnits(3);

        service.onDecided(claim);

        assertThat(claim.getSanctionStatus()).isEqualTo("PENDING");
        verify(outbox).enqueue(anyString(), eq("DriverDispatchHold"), anyString(),
                eq(ClaimSanctionService.DISPATCH_HOLD_ROUTING_KEY), any());
        verify(outbox, never()).enqueue(anyString(), eq("DriverSanctionApply"), anyString(), anyString(), any());
    }

    @Test
    void warning_neverLocks() {
        ParcelClaim claim = claim("WARNING");
        service.onDecided(claim);
        assertThat(claim.getSanctionStatus()).isEqualTo("NONE");
        verifyNoInteractions(outbox);
    }

    @Test
    void sweep_appliesHeldLockOnceTripIsDone() {
        ParcelClaim claim = claim("SUSPEND_30D");
        claim.setSanctionStatus("PENDING");
        when(claimRepository.findBySanctionStatus("PENDING")).thenReturn(List.of(claim));

        activeUnits(1);
        assertThat(service.applyDue()).isZero();
        assertThat(claim.getSanctionStatus()).isEqualTo("PENDING");

        activeUnits(0);
        assertThat(service.applyDue()).isEqualTo(1);
        assertThat(claim.getSanctionStatus()).isEqualTo("APPLIED");
        verify(claimRepository).save(claim);
    }

    @Test
    void sweep_keepsPendingWhenFleetLookupFails() {
        ParcelClaim claim = claim("SUSPEND_7D");
        claim.setSanctionStatus("PENDING");
        when(notifier.iamUserIdOf(driver)).thenReturn(null);
        when(claimRepository.findBySanctionStatus("PENDING")).thenReturn(List.of(claim));
        activeUnits(0);

        assertThat(service.applyDue()).isZero();
        assertThat(claim.getSanctionStatus()).isEqualTo("PENDING");
        verifyNoInteractions(outbox);
    }
}
