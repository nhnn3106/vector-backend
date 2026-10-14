package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff.Direction;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;

class HandoffFareSplitTest {

    // Cùng kinh độ, chỉ đổi vĩ độ: quãng đường tỉ lệ đúng với độ chênh vĩ độ.
    private static final HandoffFareSplit.Point PICKUP = new HandoffFareSplit.Point(10.0, 106.0);
    private static final HandoffFareSplit.Point DROPOFF = new HandoffFareSplit.Point(10.1, 106.0);

    private final UUID driverA = UUID.randomUUID();
    private final UUID driverB = UUID.randomUUID();
    private final UUID driverC = UUID.randomUUID();

    @Test
    void outboundAccidentSplitsTheFareByDistanceCarried() {
        List<ShipmentUnitHandoff> handoffs = List.of(handoff(driverA, Direction.OUTBOUND, 10.07, 1));

        Map<UUID, BigDecimal> shares = HandoffFareSplit.allocate(BigDecimal.valueOf(40_000),
                HandoffFareSplit.outboundWeights(handoffs, PICKUP, DROPOFF, driverB));

        assertMoney(28_000, shares.get(driverA));
        assertMoney(12_000, shares.get(driverB));
    }

    @Test
    void returnAccidentGivesTheWholeOutboundToTheFirstDriverAndSplitsTheReturn() {
        List<ShipmentUnitHandoff> handoffs = List.of(handoff(driverA, Direction.RETURN, 10.06, 1));

        Map<UUID, Double> outbound = HandoffFareSplit.outboundWeights(handoffs, PICKUP, DROPOFF, driverB);
        Map<UUID, BigDecimal> back = HandoffFareSplit.allocate(BigDecimal.valueOf(20_000),
                HandoffFareSplit.returnWeights(handoffs, PICKUP, DROPOFF, driverB));

        assertEquals(List.of(driverA), List.copyOf(outbound.keySet()));
        assertMoney(8_000, back.get(driverA));
        assertMoney(12_000, back.get(driverB));
    }

    @Test
    void severalHandoffsInOneDirectionEachGetTheirSegment() {
        List<ShipmentUnitHandoff> handoffs = List.of(
                handoff(driverB, Direction.OUTBOUND, 10.05, 2),
                handoff(driverA, Direction.OUTBOUND, 10.02, 1));

        Map<UUID, BigDecimal> shares = HandoffFareSplit.allocate(BigDecimal.valueOf(10_000),
                HandoffFareSplit.outboundWeights(handoffs, PICKUP, DROPOFF, driverC));

        assertMoney(2_000, shares.get(driverA));
        assertMoney(3_000, shares.get(driverB));
        assertMoney(5_000, shares.get(driverC));
    }

    @Test
    void missingAccidentCoordinatesFallBackToTheDriverWhoFinishedTheLeg() {
        List<ShipmentUnitHandoff> handoffs = List.of(handoff(driverA, Direction.OUTBOUND, null, 1));

        Map<UUID, BigDecimal> shares = HandoffFareSplit.allocate(BigDecimal.valueOf(40_000),
                HandoffFareSplit.outboundWeights(handoffs, PICKUP, DROPOFF, driverB));

        assertEquals(1, shares.size());
        assertMoney(40_000, shares.get(driverB));
    }

    @Test
    void roundingRemainderGoesToTheLastDriverSoTheTotalIsExact() {
        List<ShipmentUnitHandoff> handoffs = List.of(handoff(driverA, Direction.OUTBOUND, 10.0333333, 1));

        Map<UUID, BigDecimal> shares = HandoffFareSplit.allocate(BigDecimal.valueOf(10_001),
                HandoffFareSplit.outboundWeights(handoffs, PICKUP, DROPOFF, driverB));

        assertMoney(10_001, shares.get(driverA).add(shares.get(driverB)));
    }

    @Test
    void accidentAtThePickupPointSplitsEquallyWhenEveryDistanceIsZero() {
        HandoffFareSplit.Point samePlace = new HandoffFareSplit.Point(10.0, 106.0);
        List<ShipmentUnitHandoff> handoffs = List.of(handoff(driverA, Direction.OUTBOUND, 10.0, 1));

        Map<UUID, BigDecimal> shares = HandoffFareSplit.allocate(BigDecimal.valueOf(40_000),
                HandoffFareSplit.outboundWeights(handoffs, samePlace, samePlace, driverB));

        assertMoney(20_000, shares.get(driverA));
        assertMoney(20_000, shares.get(driverB));
    }

    private ShipmentUnitHandoff handoff(UUID from, Direction direction, Double lat, int minute) {
        return ShipmentUnitHandoff.builder()
                .shipmentUnitId(UUID.randomUUID())
                .fromDriverId(from)
                .direction(direction)
                .lat(lat)
                .lng(lat == null ? null : 106.0)
                .createdAt(LocalDateTime.of(2026, 10, 14, 9, minute))
                .build();
    }

    private static void assertMoney(long expected, BigDecimal actual) {
        assertEquals(0, BigDecimal.valueOf(expected).compareTo(actual), () -> "expected " + expected + " but was " + actual);
    }
}
