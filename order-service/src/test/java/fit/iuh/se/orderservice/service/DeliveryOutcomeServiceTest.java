package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.DriverDeliveryOutcome;
import fit.iuh.se.orderservice.repositories.DriverDeliveryOutcomeRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDateTime;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DeliveryOutcomeServiceTest {
    @Mock private DriverDeliveryOutcomeRepository repository;

    private DeliveryOutcomeService service() {
        return new DeliveryOutcomeService(repository, new TierProperties());
    }

    private TaskStatusChangedEvent event(String type, String status, LocalDateTime at, LocalDateTime eta) {
        return TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(UUID.randomUUID())
                .driverId(UUID.randomUUID())
                .taskType(type)
                .newStatus(status)
                .timestamp(at)
                .plannedEtaAt(eta)
                .build();
    }

    private DriverDeliveryOutcome saved() {
        ArgumentCaptor<DriverDeliveryOutcome> captor = ArgumentCaptor.forClass(DriverDeliveryOutcome.class);
        verify(repository).save(captor.capture());
        return captor.getValue();
    }

    @Test
    void deliveryWithinTheToleranceCountsAsOnTime() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        service().record(event("DELIVERY", "SUCCESS", eta.plusMinutes(15), eta));

        DriverDeliveryOutcome outcome = saved();
        assertEquals(DriverDeliveryOutcome.SUCCESS, outcome.getOutcome());
        assertEquals(true, outcome.getOnTime());
    }

    @Test
    void deliveryPastTheToleranceIsLate() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        service().record(event("DELIVERY", "COMPLETED", eta.plusMinutes(16), eta));

        assertEquals(false, saved().getOnTime());
    }

    @Test
    void withoutAPromisedEtaPunctualityIsUnknown() {
        service().record(event("DELIVERY", "SUCCESS", LocalDateTime.now(), null));

        assertNull(saved().getOnTime());
    }

    @Test
    void aFailedDeliveryIsRecordedWithoutPunctuality() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        service().record(event("DELIVERY", "FAILED", eta, eta));

        DriverDeliveryOutcome outcome = saved();
        assertEquals(DriverDeliveryOutcome.FAILED, outcome.getOutcome());
        assertNull(outcome.getOnTime());
    }

    @Test
    void ignoresPickupsInFlightStatusesAndReplays() {
        service().record(event("PICKUP", "SUCCESS", LocalDateTime.now(), null));
        service().record(event("DELIVERY", "ARRIVED", LocalDateTime.now(), null));

        TaskStatusChangedEvent replay = event("DELIVERY", "SUCCESS", LocalDateTime.now(), null);
        when(repository.existsByTaskId(replay.getTaskId())).thenReturn(true);
        service().record(replay);

        verify(repository, never()).save(any());
    }
}
