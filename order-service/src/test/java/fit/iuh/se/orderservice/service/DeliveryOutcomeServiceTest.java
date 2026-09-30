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
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DeliveryOutcomeServiceTest {
    private static final double LAT = 10.65;
    private static final double LNG = 106.73;

    @Mock private DriverDeliveryOutcomeRepository repository;
    @Mock private RainHistoryClient rainHistoryClient;

    private DeliveryOutcomeService service() {
        return new DeliveryOutcomeService(repository, new TierProperties(), rainHistoryClient);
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
        service().record(event("DELIVERY", "SUCCESS", eta.plusMinutes(15), eta), LAT, LNG);

        DriverDeliveryOutcome outcome = saved();
        assertEquals(DriverDeliveryOutcome.SUCCESS, outcome.getOutcome());
        assertEquals(true, outcome.getOnTime());
    }

    @Test
    void deliveryPastTheToleranceIsLate() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        service().record(event("DELIVERY", "COMPLETED", eta.plusMinutes(16), eta), LAT, LNG);

        assertEquals(false, saved().getOnTime());
    }

    @Test
    void withoutAPromisedEtaPunctualityIsUnknown() {
        service().record(event("DELIVERY", "SUCCESS", LocalDateTime.now(), null), LAT, LNG);

        assertNull(saved().getOnTime());
    }

    @Test
    void aFailedDeliveryIsRecordedWithoutPunctuality() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        service().record(event("DELIVERY", "FAILED", eta, eta), LAT, LNG);

        DriverDeliveryOutcome outcome = saved();
        assertEquals(DriverDeliveryOutcome.FAILED, outcome.getOutcome());
        assertNull(outcome.getOnTime());
    }

    @Test
    void ignoresPickupsInFlightStatusesAndReplays() {
        service().record(event("PICKUP", "SUCCESS", LocalDateTime.now(), null), LAT, LNG);
        service().record(event("DELIVERY", "ARRIVED", LocalDateTime.now(), null), LAT, LNG);

        TaskStatusChangedEvent replay = event("DELIVERY", "SUCCESS", LocalDateTime.now(), null);
        when(repository.existsByTaskId(replay.getTaskId())).thenReturn(true);
        service().record(replay, LAT, LNG);

        verify(repository, never()).save(any());
    }

    @Test
    void onTimeDeliveriesNeverLookUpTheWeather() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        service().record(event("DELIVERY", "SUCCESS", eta.plusMinutes(10), eta), LAT, LNG);

        DriverDeliveryOutcome outcome = saved();
        assertEquals(true, outcome.getOnTime());
        assertEquals(15, outcome.getToleranceMinutes());
        verifyNoInteractions(rainHistoryClient);
    }

    @Test
    void moderateRainExtendsTheToleranceTo30Minutes() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        LocalDateTime delivered = eta.plusMinutes(25);
        when(rainHistoryClient.maxRainMmPerHour(LAT, LNG, delivered.minusMinutes(60), delivered))
                .thenReturn(Optional.of(4.4));

        service().record(event("DELIVERY", "SUCCESS", delivered, eta), LAT, LNG);

        DriverDeliveryOutcome outcome = saved();
        assertEquals(true, outcome.getOnTime());       // 25 phút ≤ 15 + 15 (mưa vừa)
        assertEquals(30, outcome.getToleranceMinutes());
        assertEquals(4.4, outcome.getRainMmPerHour());
    }

    @Test
    void heavyRainStillHasALimit() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        when(rainHistoryClient.maxRainMmPerHour(eq(LAT), eq(LNG), any(), any())).thenReturn(Optional.of(12.0));

        service().record(event("DELIVERY", "SUCCESS", eta.plusMinutes(50), eta), LAT, LNG);

        DriverDeliveryOutcome outcome = saved();
        assertEquals(false, outcome.getOnTime());      // 50 phút > 15 + 30 (mưa to)
        assertEquals(45, outcome.getToleranceMinutes());
    }

    @Test
    void noWeatherDataKeepsTheNormalTolerance() {
        LocalDateTime eta = LocalDateTime.of(2026, 9, 23, 10, 0);
        when(rainHistoryClient.maxRainMmPerHour(eq(LAT), eq(LNG), any(), any())).thenReturn(Optional.empty());

        service().record(event("DELIVERY", "SUCCESS", eta.plusMinutes(20), eta), LAT, LNG);

        DriverDeliveryOutcome outcome = saved();
        assertEquals(false, outcome.getOnTime());
        assertEquals(15, outcome.getToleranceMinutes());
        assertNull(outcome.getRainMmPerHour());
    }

    @Test
    void drizzleBelowTheFirstLevelAddsNothing() {
        TierProperties.Driver config = new TierProperties().getDriver();

        assertEquals(0, config.extraMinutesForRain(null));
        assertEquals(0, config.extraMinutesForRain(0.3));
        assertEquals(5, config.extraMinutesForRain(1.0));
        assertEquals(15, config.extraMinutesForRain(2.5));
        assertEquals(30, config.extraMinutesForRain(20.0));
    }
}
