package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.SlaPolicyProperties;
import fit.iuh.se.orderservice.entities.FailedDeliveryAttempt;
import fit.iuh.se.orderservice.enums.*;
import fit.iuh.se.orderservice.repositories.FailedDeliveryAttemptRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class FailedDeliveryAttemptServiceTest {
    private final FailedDeliveryAttemptRepository repository = mock(FailedDeliveryAttemptRepository.class);
    private FailedDeliveryAttemptService service;

    @BeforeEach
    void setUp() {
        reset(repository);
        service = new FailedDeliveryAttemptService(repository, new SlaPolicyProperties());
    }

    @Test
    void duplicateIdempotencyKeyReturnsTheStableAttemptIdentity() {
        AtomicReference<FailedDeliveryAttempt> stored = new AtomicReference<>();
        when(repository.findByIdempotencyKey("key-1"))
                .thenAnswer(invocation -> Optional.ofNullable(stored.get()));
        when(repository.findFirstByShipmentUnitIdAndDeliveryCycleIdAndCountsTowardAttemptLimitTrueOrderByAttemptNumberDesc(any(), any()))
                .thenReturn(Optional.empty());
        when(repository.saveAndFlush(any())).thenAnswer(invocation -> {
            FailedDeliveryAttempt value = invocation.getArgument(0);
            stored.set(value);
            return value;
        });

        FailedDeliveryAttempt first = service.record(command("key-1", FailedDeliveryReason.RECIPIENT_UNAVAILABLE));
        FailedDeliveryAttempt replay = service.record(command("key-1", FailedDeliveryReason.RECIPIENT_UNAVAILABLE));

        assertEquals(first.getAttemptId(), replay.getAttemptId());
        assertEquals(1, first.getAttemptNumber());
        verify(repository, times(1)).saveAndFlush(any());
    }

    @Test
    void technicalRetryDoesNotIncrementTheBusinessAttemptNumber() {
        FailedDeliveryAttempt firstBusinessAttempt = FailedDeliveryAttempt.builder()
                .attemptNumber(1)
                .countsTowardAttemptLimit(true)
                .build();
        when(repository.findByIdempotencyKey("technical-1")).thenReturn(Optional.empty());
        when(repository.findFirstByShipmentUnitIdAndDeliveryCycleIdAndCountsTowardAttemptLimitTrueOrderByAttemptNumberDesc(any(), any()))
                .thenReturn(Optional.of(firstBusinessAttempt));
        when(repository.saveAndFlush(any())).thenAnswer(invocation -> invocation.getArgument(0));

        FailedDeliveryAttempt technical = service.record(command("technical-1", FailedDeliveryReason.SYSTEM_FAILURE));

        assertEquals(1, technical.getAttemptNumber());
        assertFalse(technical.getCountsTowardAttemptLimit());
    }

    @Test
    void delayFaultPartyRemainsSeparateFromCancellationFaultParty() {
        assertNotEquals(
                fit.iuh.se.orderservice.enums.FaultParty.class,
                DelayFaultParty.class);
        assertEquals(DelayFaultParty.EXTERNAL, DelayFaultParty.valueOf("EXTERNAL"));
    }

    private FailedDeliveryAttemptService.RecordAttemptCommand command(String key, FailedDeliveryReason reason) {
        UUID orderId = UUID.fromString("10000000-0000-0000-0000-000000000001");
        UUID unitId = UUID.fromString("20000000-0000-0000-0000-000000000001");
        UUID cycleId = UUID.fromString("30000000-0000-0000-0000-000000000001");
        return new FailedDeliveryAttemptService.RecordAttemptCommand(
                orderId,
                unitId,
                cycleId,
                UUID.fromString("40000000-0000-0000-0000-000000000001"),
                UUID.fromString("50000000-0000-0000-0000-000000000001"),
                UUID.fromString("60000000-0000-0000-0000-000000000001"),
                reason,
                LocalDateTime.of(2026, 10, 3, 12, 0),
                LocalDateTime.of(2026, 10, 3, 12, 0),
                "DRIVER",
                UUID.fromString("60000000-0000-0000-0000-000000000001"),
                Map.of(),
                Map.of(),
                List.of(),
                DelayFaultParty.UNDETERMINED,
                DelayAttributionStatus.PENDING_REVIEW,
                key,
                "a".repeat(64));
    }
}
