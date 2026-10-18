package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.HandoffLocatedEvent;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.repositories.ShipmentUnitHandoffRepository;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Toạ độ bàn giao điều phối viên nhập được điền vào dòng bàn giao còn trống, để chia cước theo km. */
class HandoffLocatedListenerTest {
    private final ShipmentUnitHandoffRepository repository = mock(ShipmentUnitHandoffRepository.class);
    private final HandoffLocatedListener listener = new HandoffLocatedListener(repository);

    @Test
    void fillsTheMissingCoordinatesOfTheCrashedDriversHandoffs() {
        UUID orderId = UUID.randomUUID();
        UUID driverA = UUID.randomUUID();
        ShipmentUnitHandoff handoff = ShipmentUnitHandoff.builder().orderId(orderId).fromDriverId(driverA).build();
        when(repository.findByOrderIdAndFromDriverIdAndLatIsNull(orderId, driverA)).thenReturn(List.of(handoff));

        listener.handleHandoffLocated(HandoffLocatedEvent.builder()
                .orderId(orderId).fromDriverId(driverA).lat(10.78).lng(106.705).source("MANUAL").build());

        assertEquals(10.78, handoff.getLat());
        assertEquals(106.705, handoff.getLng());
        verify(repository).saveAll(List.of(handoff));
    }

    @Test
    void ignoresAnEventWithoutTheCrashedDriver() {
        listener.handleHandoffLocated(HandoffLocatedEvent.builder()
                .orderId(UUID.randomUUID()).lat(10.78).lng(106.705).build());

        verify(repository, never()).saveAll(any());
    }
}
