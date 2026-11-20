package fit.iuh.se.orderservice.listener;

import static fit.iuh.se.orderservice.enums.OrderStatus.*;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import fit.iuh.se.orderservice.enums.OrderStatus;
import org.junit.jupiter.api.Test;

class TaskStatusMappingTest {

    private static final String[] STATUSES = {"EN_ROUTE", "IN_PROGRESS", "ARRIVED", "SUCCESS", "COMPLETED",
            "FAILED", "CANCELED", "CANCELLED", "xyz"};

    // Kỳ vọng sao từ logic cũ của FleetEventListener.mapTaskStatusToOrderStatus.
    private static final OrderStatus[] PICKUP = {PICKING_UP, PICKING_UP, PICKING_UP, PICKED_UP, PICKED_UP,
            DELAYED, CANCELED, CANCELED, null};
    private static final OrderStatus[] DELIVERY = {IN_TRANSIT, IN_TRANSIT, IN_TRANSIT, DELIVERED, DELIVERED,
            RETURNING, CANCELED, CANCELED, null};
    private static final OrderStatus[] RETURN = {RETURNING, RETURNING, RETURNING, RETURNED, RETURNED,
            DELAYED, CANCELED, CANCELED, null};

    private static void check(String type, OrderStatus[] expected) {
        for (int i = 0; i < STATUSES.length; i++) {
            assertEquals(expected[i], TaskStatusMapping.toOrderStatus(type, STATUSES[i]), type + "/" + STATUSES[i]);
            assertEquals(expected[i], TaskStatusMapping.toOrderStatus(type, STATUSES[i].toLowerCase()),
                    type + "/" + STATUSES[i].toLowerCase());
        }
        assertNull(TaskStatusMapping.toOrderStatus(type, null));
    }

    @Test
    void pickup() {
        check("PICKUP", PICKUP);
        check("pickup", PICKUP);
    }

    @Test
    void delivery() {
        check("DELIVERY", DELIVERY);
    }

    @Test
    void returnTask() {
        check("RETURN", RETURN);
        check("return", RETURN);
    }

    @Test
    void nullOrUnknownTaskTypeBehavesLikeDelivery() {
        check(null, DELIVERY);
        check("OTHER", DELIVERY);
    }
}
