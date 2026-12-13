package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.CALLS_REAL_METHODS;
import static org.mockito.Mockito.mock;

class FleetEventListenerMissingUnitStatusTest {

    private final FleetEventListener listener = mock(FleetEventListener.class, CALLS_REAL_METHODS);

    private static ShipmentUnit unit(ShipmentUnitStatus status, String missingReason) {
        ShipmentUnit unit = new ShipmentUnit();
        unit.setStatus(status);
        unit.setMissingReason(missingReason);
        return unit;
    }

    private OrderStatus derive(ShipmentUnit... units) {
        return ReflectionTestUtils.invokeMethod(listener, "deriveOrderStatus", List.of(units));
    }

    @Test
    void notHandedOverAndLostUnitsStillCountAsDelivered() {
        assertThat(derive(
                unit(ShipmentUnitStatus.DELIVERED, null),
                unit(ShipmentUnitStatus.LOST, "MISSING_ON_ARRIVAL"),
                unit(ShipmentUnitStatus.CANCELED, "NOT_HANDED_OVER")))
                .isEqualTo(OrderStatus.DELIVERED);
    }

    @Test
    void remainingUnitsAllDeliveredAfterPickupShortageIsDelivered() {
        assertThat(derive(
                unit(ShipmentUnitStatus.DELIVERED, null),
                unit(ShipmentUnitStatus.DELIVERED, null),
                unit(ShipmentUnitStatus.CANCELED, "NOT_HANDED_OVER")))
                .isEqualTo(OrderStatus.DELIVERED);
    }

    @Test
    void otherCanceledUnitsKeepPartialDelivery() {
        assertThat(derive(
                unit(ShipmentUnitStatus.DELIVERED, null),
                unit(ShipmentUnitStatus.CANCELED, null)))
                .isEqualTo(OrderStatus.PARTIALLY_DELIVERED);
    }
}
