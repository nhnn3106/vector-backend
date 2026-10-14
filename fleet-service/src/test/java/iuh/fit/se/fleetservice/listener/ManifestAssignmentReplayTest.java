package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.dto.event.ManifestCreatedEvent;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import jakarta.persistence.Table;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ManifestAssignmentReplayTest {
    @Test void replayAndAddonSnapshotCreateOnlyAbsentParentTasks() {
        var repository = mock(TasksRepository.class);
        var listener = new ManifestEventListener(repository);
        List<Tasks> persisted = new ArrayList<>();
        UUID manifest = UUID.randomUUID(), parent = UUID.randomUUID(), addonParent = UUID.randomUUID();
        when(repository.findByManifestId(manifest)).thenAnswer(call -> List.copyOf(persisted));
        when(repository.saveAllAndFlush(anyList())).thenAnswer(call -> {
            List<Tasks> tasks = call.getArgument(0); persisted.addAll(tasks); return tasks;
        });
        var pickup = stop(parent, "PICKUP"); var delivery = stop(parent, "DELIVERY");
        var event = ManifestCreatedEvent.builder().manifestId(manifest).stops(List.of(pickup, pickup, delivery)).build();
        listener.handleManifestCreated(event); listener.handleManifestCreated(event);
        assertEquals(2, persisted.size());
        event.setStops(List.of(pickup, delivery, stop(addonParent, "PICKUP"), stop(addonParent, "DELIVERY")));
        listener.handleManifestCreated(event); listener.handleManifestCreated(event);
        assertEquals(4, persisted.size()); verify(repository, times(2)).saveAllAndFlush(anyList());
    }
    @Test void competingConstraintViolationPropagatesForRetryRatherThanSuccessfulAcknowledgment() {
        var repository = mock(TasksRepository.class);
        when(repository.findByManifestId(any())).thenReturn(List.of());
        when(repository.saveAllAndFlush(anyList())).thenThrow(new DataIntegrityViolationException("duplicate key"));
        var event = ManifestCreatedEvent.builder().manifestId(UUID.randomUUID())
                .stops(List.of(stop(UUID.randomUUID(), "PICKUP"))).build();
        assertThrows(DataIntegrityViolationException.class, () -> new ManifestEventListener(repository).handleManifestCreated(event));
        var uniqueness = Tasks.class.getAnnotation(Table.class).uniqueConstraints()[0];
        assertArrayEquals(new String[]{"manifest_id", "order_id", "task_type"}, uniqueness.columnNames());
    }
    private ManifestCreatedEvent.ManifestStopEventDto stop(UUID order, String type) {
        return ManifestCreatedEvent.ManifestStopEventDto.builder().orderId(order).stopType(type).build();
    }
}
