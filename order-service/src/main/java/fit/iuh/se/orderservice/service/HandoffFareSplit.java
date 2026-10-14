package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff.Direction;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Chia một khoản tiền của một kiện cho các tài xế đã lần lượt chở nó, theo
 * quãng đường mỗi người chở (xem PLAN_ChiaTienTheoQuangDuong.md).
 *
 * <p>Chiều đi: điểm lấy → các điểm bàn giao OUTBOUND → điểm giao. Chiều hoàn:
 * điểm giao → các điểm bàn giao RETURN → điểm lấy. Đoạn trước một điểm bàn giao
 * thuộc tài xế bàn giao ở đó; đoạn cuối thuộc người chở tiếp tới hết chiều.
 *
 * <p>Quãng đường là khoảng cách đường chim bay giữa các điểm. Chỉ tỉ lệ giữa các
 * đoạn là quan trọng, và hệ số đường đi/chim bay gần như như nhau giữa các đoạn
 * trong cùng thành phố nên không cần gọi OSRM. Thiếu toạ độ ở bất kỳ điểm nào
 * của một chiều (tai nạn không có GPS) thì không chia được chiều đó: cả chiều
 * thuộc người chở tới hết, như trước khi có bảng bàn giao.
 */
public final class HandoffFareSplit {

    private static final double EARTH_RADIUS_M = 6_371_000d;

    private HandoffFareSplit() {
    }

    public record Point(Double lat, Double lng) {
        boolean known() {
            return lat != null && lng != null;
        }
    }

    /**
     * Trọng số (mét) mỗi tài xế trong chiều đi. {@code lastOutboundDriver} là
     * người chở tới điểm giao: người bàn giao đầu tiên ở chiều hoàn nếu có,
     * không thì người đang cầm kiện.
     */
    public static Map<UUID, Double> outboundWeights(List<ShipmentUnitHandoff> unitHandoffs, Point pickup, Point dropoff,
                                                    UUID currentCarrier) {
        List<ShipmentUnitHandoff> returns = inDirection(unitHandoffs, Direction.RETURN);
        UUID lastOutboundDriver = returns.isEmpty() ? currentCarrier : returns.getFirst().getFromDriverId();
        return weights(inDirection(unitHandoffs, Direction.OUTBOUND), pickup, dropoff, lastOutboundDriver);
    }

    /** Trọng số (mét) mỗi tài xế trong chiều hoàn: điểm giao → điểm lấy. */
    public static Map<UUID, Double> returnWeights(List<ShipmentUnitHandoff> unitHandoffs, Point pickup, Point dropoff,
                                                  UUID currentCarrier) {
        return weights(inDirection(unitHandoffs, Direction.RETURN), dropoff, pickup, currentCarrier);
    }

    /**
     * Chia {@code amount} theo trọng số, làm tròn 2 chữ số; phần lẻ dồn cho tài
     * xế cuối (thứ tự chèn của {@code weights}) để tổng luôn đúng bằng amount.
     */
    public static Map<UUID, BigDecimal> allocate(BigDecimal amount, Map<UUID, Double> weights) {
        Map<UUID, BigDecimal> shares = new LinkedHashMap<>();
        if (amount == null || weights.isEmpty()) {
            return shares;
        }
        double total = weights.values().stream().mapToDouble(Double::doubleValue).sum();
        List<UUID> drivers = new ArrayList<>(weights.keySet());
        BigDecimal allocated = BigDecimal.ZERO;
        for (int i = 0; i < drivers.size() - 1; i++) {
            UUID driver = drivers.get(i);
            BigDecimal share = amount.multiply(BigDecimal.valueOf(weights.get(driver) / total))
                    .setScale(2, RoundingMode.HALF_UP);
            shares.put(driver, share);
            allocated = allocated.add(share);
        }
        shares.put(drivers.getLast(), amount.subtract(allocated));
        return shares;
    }

    private static Map<UUID, Double> weights(List<ShipmentUnitHandoff> handoffs, Point start, Point end, UUID lastDriver) {
        Map<UUID, Double> weights = new LinkedHashMap<>();
        if (lastDriver == null) {
            return weights;
        }
        boolean allKnown = start != null && start.known() && end != null && end.known()
                && handoffs.stream().allMatch(handoff -> handoff.getLat() != null && handoff.getLng() != null);
        if (handoffs.isEmpty() || !allKnown) {
            weights.put(lastDriver, 1d);
            return weights;
        }
        List<Double> distances = new ArrayList<>();
        List<UUID> drivers = new ArrayList<>();
        Point from = start;
        for (ShipmentUnitHandoff handoff : handoffs) {
            Point to = new Point(handoff.getLat(), handoff.getLng());
            distances.add(distanceMeters(from, to));
            drivers.add(handoff.getFromDriverId());
            from = to;
        }
        distances.add(distanceMeters(from, end));
        drivers.add(lastDriver);
        // Toạ độ trùng nhau hết (tai nạn ngay tại điểm lấy...): chia đều theo đoạn.
        boolean degenerate = distances.stream().mapToDouble(Double::doubleValue).sum() <= 0d;
        for (int i = 0; i < drivers.size(); i++) {
            weights.merge(drivers.get(i), degenerate ? 1d : distances.get(i), Double::sum);
        }
        // Người chở đoạn cuối luôn đứng cuối để nhận phần lẻ khi làm tròn.
        Double last = weights.remove(lastDriver);
        weights.put(lastDriver, last);
        return weights;
    }

    private static List<ShipmentUnitHandoff> inDirection(List<ShipmentUnitHandoff> handoffs, Direction direction) {
        return handoffs.stream()
                .filter(handoff -> handoff.getDirection() == direction)
                .sorted(Comparator.comparing(ShipmentUnitHandoff::getCreatedAt,
                        Comparator.nullsFirst(Comparator.naturalOrder())))
                .toList();
    }

    static double distanceMeters(Point a, Point b) {
        double lat1 = Math.toRadians(a.lat());
        double lat2 = Math.toRadians(b.lat());
        double dLat = lat2 - lat1;
        double dLng = Math.toRadians(b.lng() - a.lng());
        double h = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1d, Math.sqrt(h)));
    }
}
