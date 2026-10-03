package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.enums.PickupProgress;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class FleetEventListenerPickupProgressTest {

    @Test
    void pickupProgressAdvancesMonotonically() {
        PickupProgress progress = PickupProgress.NOT_STARTED;
        progress = advance(progress, "PICKUP", "EN_ROUTE");
        assertEquals(PickupProgress.EN_ROUTE, progress);
        progress = advance(progress, "PICKUP", "ARRIVED");
        assertEquals(PickupProgress.ARRIVED, progress);
        progress = advance(progress, "PICKUP", "COMPLETED");
        assertEquals(PickupProgress.COMPLETED, progress);
    }

    @Test
    void latePickupEventsNeverRegressKnownProgress() {
        assertEquals(PickupProgress.ARRIVED, advance(PickupProgress.ARRIVED, "PICKUP", "EN_ROUTE"));
        assertEquals(PickupProgress.COMPLETED, advance(PickupProgress.COMPLETED, "PICKUP", "ARRIVED"));
    }

    @Test
    void nonPickupEventsCannotChangePickupProgress() {
        assertEquals(PickupProgress.NOT_STARTED,
                advance(PickupProgress.NOT_STARTED, "DELIVERY", "COMPLETED"));
        assertEquals(PickupProgress.ARRIVED,
                advance(PickupProgress.ARRIVED, "RETURN", "COMPLETED"));
    }

    @Test
    void unknownIsOnlyReplacedByAuthoritativePickupProgress() {
        assertEquals(PickupProgress.UNKNOWN, advance(PickupProgress.UNKNOWN, "PICKUP", "OFFERED"));
        assertEquals(PickupProgress.EN_ROUTE, advance(PickupProgress.UNKNOWN, "PICKUP", "IN_PROGRESS"));
    }

    private PickupProgress advance(PickupProgress current, String taskType, String status) {
        return FleetEventListener.nextPickupProgress(current, TaskStatusChangedEvent.builder()
                .taskType(taskType)
                .newStatus(status)
                .build());
    }
}
