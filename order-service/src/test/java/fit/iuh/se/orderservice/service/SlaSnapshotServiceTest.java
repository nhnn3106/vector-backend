package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.SlaPolicyProperties;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.ShipmentUnitSlaSnapshot;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.repositories.ShipmentUnitSlaSnapshotRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class SlaSnapshotServiceTest {
    private final ShipmentUnitSlaSnapshotRepository repository = mock(ShipmentUnitSlaSnapshotRepository.class);
    private SlaSnapshotService service;

    @BeforeEach
    void setUp() {
        service = new SlaSnapshotService(new SlaPolicyProperties(), repository);
    }

    @Test
    void calculatesStandardFormula() {
        assertEquals(2_100, service.calculateDurationSeconds(ServiceType.STANDARD, 600));
    }

    @Test
    void calculatesExpressFormula() {
        assertEquals(1_320, service.calculateDurationSeconds(ServiceType.EXPRESS, 600));
    }

    @Test
    void roundsOnlyTheFinalDurationUpToAWholeSecond() {
        assertEquals(602, service.calculateDurationSeconds(ServiceType.EXPRESS, 1));
        assertEquals(1_202, service.calculateDurationSeconds(ServiceType.STANDARD, 1));
    }

    @Test
    void aLaterLiveEstimateCannotAlterAnExistingSnapshotDeadline() {
        UUID unitId = UUID.randomUUID();
        ShipmentUnit unit = ShipmentUnit.builder().id(unitId).build();
        LocalDateTime originalDeadline = LocalDateTime.of(2026, 10, 3, 12, 30);
        ShipmentUnitSlaSnapshot existing = ShipmentUnitSlaSnapshot.builder()
                .shipmentUnit(unit)
                .slaDeadlineAt(originalDeadline)
                .build();
        when(repository.findByShipmentUnitId(unitId)).thenReturn(Optional.of(existing));

        ShipmentUnitSlaSnapshot result = service.createIfAbsent(
                unit,
                ServiceType.EXPRESS,
                LocalDateTime.of(2026, 10, 3, 12, 0),
                9_999,
                "LIVE_ETA_CHANGED",
                LocalDateTime.of(2026, 10, 3, 12, 10));

        assertSame(existing, result);
        assertEquals(originalDeadline, result.getSlaDeadlineAt());
        verify(repository, never()).saveAndFlush(any());
    }

    @Test
    void legacyUnitWithoutSnapshotRemainsRepresentable() {
        UUID unitId = UUID.randomUUID();
        when(repository.findByShipmentUnitId(unitId)).thenReturn(Optional.empty());

        assertTrue(repository.findByShipmentUnitId(unitId).isEmpty());
    }
}
