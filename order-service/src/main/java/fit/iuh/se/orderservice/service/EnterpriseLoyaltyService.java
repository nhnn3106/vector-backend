package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties;
import fit.iuh.se.orderservice.dto.response.LoyaltyVoucherResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.exception.ConflictException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.*;
import java.util.List;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class EnterpriseLoyaltyService {
    private static final ZoneId EVALUATION_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");
    private final JdbcTemplate jdbc;
    private final EnterpriseLoyaltyPolicy policy;
    private final EnterpriseLoyaltyProperties properties;

    @Scheduled(cron = "${loyalty.enterprise.issue-cron:0 30 2 1 * *}", zone = "Asia/Ho_Chi_Minh")
    public void issuePreviousMonth() {
        if (!properties.isEnabled()) return;
        issue(YearMonth.now(EVALUATION_ZONE).minusMonths(1));
    }

    public int issue(YearMonth month) {
        if (!properties.isEnabled()) return 0;
        LocalDateTime start = month.atDay(1).atStartOfDay();
        LocalDateTime end = month.plusMonths(1).atDay(1).atStartOfDay();
        // Existing delivered_at is written with LocalDateTime.now(), so use the
        // service's storage zone while the evaluation calendar is explicitly VN.
        LocalDateTime storedStart = start.atZone(EVALUATION_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
        LocalDateTime storedEnd = end.atZone(EVALUATION_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
        var rows = jdbc.queryForList("""
                SELECT enterprise_id, min(customer_id::text) AS owner_id,
                       count(DISTINCT customer_id) AS owner_count, count(*) AS delivered_count,
                       count(base_shipping_fee) AS priced_count, avg(base_shipping_fee) AS average_fee
                FROM orders WHERE enterprise_id IS NOT NULL AND status = 'DELIVERED'
                  AND delivered_at >= ? AND delivered_at < ? GROUP BY enterprise_id
                """, storedStart, storedEnd);
        int issued = 0;
        for (var row : rows) {
            int count = ((Number) row.get("delivered_count")).intValue();
            if (((Number) row.get("priced_count")).intValue() != count
                    || ((Number) row.get("owner_count")).intValue() != 1 || row.get("owner_id") == null) {
                log.warn("Loyalty issuance requires historical pricing/owner review: enterprise={} month={}", row.get("enterprise_id"), month);
                continue;
            }
            var award = policy.evaluate(count, (BigDecimal) row.get("average_fee"));
            if (award.isEmpty()) continue;
            var value = award.get();
            UUID id = UUID.randomUUID();
            LocalDateTime now = LocalDateTime.now();
            issued += jdbc.update("""
                    INSERT INTO enterprise_loyalty_vouchers
                    (id, code, enterprise_id, owner_user_id, source_period_start, source_period_end,
                     delivered_order_count, historical_average_base_shipping_fee, milestone_order_count, milestone_rate,
                     voucher_amount, minimum_eligible_base_shipping_fee, issued_at, expires_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (enterprise_id, source_period_start, source_period_end) DO NOTHING
                    """, id, "EV-" + month.toString().replace("-", "") + "-" + id.toString().replace("-", "").toUpperCase(),
                    row.get("enterprise_id"), UUID.fromString((String) row.get("owner_id")), start, end, count,
                    value.average(), value.milestone(), value.rate(), value.amount(), value.minimum(), now, now.plusDays(properties.getExpiryDays()));
        }
        return issued;
    }

    public List<LoyaltyVoucherResponse> list(UUID owner, UUID enterprise, boolean available, int page, int size) {
        return jdbc.query("SELECT * FROM enterprise_loyalty_vouchers WHERE owner_user_id = ?"
                        + (enterprise == null ? "" : " AND enterprise_id = '" + enterprise + "'")
                        + (available ? " AND status = 'AVAILABLE' AND expires_at > CURRENT_TIMESTAMP" : "")
                        + " ORDER BY issued_at DESC, id LIMIT ? OFFSET ?", MAPPER, owner, size, (long) page * size);
    }

    public List<LoyaltyVoucherResponse> adminList(int page, int size) {
        return jdbc.query("SELECT * FROM enterprise_loyalty_vouchers ORDER BY issued_at DESC, id LIMIT ? OFFSET ?",
                MAPPER, size, (long) page * size);
    }

    public LoyaltyVoucherResponse eligible(UUID id, UUID enterprise, UUID owner, BigDecimal base) {
        if (!properties.isEnabled()) throw unavailable();
        var rows = jdbc.query("SELECT * FROM enterprise_loyalty_vouchers WHERE id = ? AND owner_user_id = ?", MAPPER, id, owner);
        if (rows.size() != 1) throw unavailable();
        var voucher = rows.getFirst();
        if ((enterprise != null && !enterprise.equals(voucher.enterpriseId())) || !"AVAILABLE".equals(voucher.status())
                || !voucher.expiresAt().isAfter(LocalDateTime.now()) || base == null
                || base.compareTo(voucher.minimumEligibleBaseShippingFee()) < 0) throw unavailable();
        return voucher;
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void applySnapshot(Order order) {
        if (order.getLoyaltyVoucherId() == null) { order.setLoyaltyVoucherAmount(BigDecimal.ZERO); return; }
        var voucher = eligible(order.getLoyaltyVoucherId(), order.getEnterpriseId(), order.getCustomerId(), order.getBaseShippingFee());
        BigDecimal applied = voucher.voucherAmount().min(order.getShippingFee().max(BigDecimal.ZERO));
        order.setLoyaltyVoucherCode(voucher.code());
        order.setLoyaltyVoucherAmount(applied);
        order.setShippingFee(order.getShippingFee().subtract(applied));
        order.setFinalAmount(order.getShippingFee());
        order.setTotalAmount(order.getShippingFee());
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void consume(Order order) {
        if (order.getLoyaltyVoucherId() == null) return;
        int updated = jdbc.update("""
                UPDATE enterprise_loyalty_vouchers SET status = 'USED', used_at = CURRENT_TIMESTAMP,
                    used_order_id = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND enterprise_id = ? AND owner_user_id = ?
                  AND status = 'AVAILABLE' AND expires_at > CURRENT_TIMESTAMP
                  AND minimum_eligible_base_shipping_fee <= ?
                """, order.getId(), order.getLoyaltyVoucherId(), order.getEnterpriseId(), order.getCustomerId(), order.getBaseShippingFee());
        if (updated != 1) throw unavailable();
    }

    /**
     * Releases a voucher reserved by an order whose prepaid hold was
     * definitively rejected. The order identity guard makes retries safe and
     * prevents one failed order from releasing another order's voucher.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void releaseReservation(Order order) {
        if (order.getLoyaltyVoucherId() == null) return;
        jdbc.update("""
                UPDATE enterprise_loyalty_vouchers
                SET status = 'AVAILABLE', used_at = NULL, used_order_id = NULL,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND status = 'USED' AND used_order_id = ?
                """, order.getLoyaltyVoucherId(), order.getId());
    }

    private ConflictException unavailable() { return new ConflictException("LOYALTY_VOUCHER_NOT_AVAILABLE"); }

    private static final RowMapper<LoyaltyVoucherResponse> MAPPER = (rs, number) -> new LoyaltyVoucherResponse(
            rs.getObject("id", UUID.class), rs.getString("code"), rs.getObject("enterprise_id", UUID.class),
            rs.getObject("owner_user_id", UUID.class), rs.getObject("source_period_start", LocalDateTime.class),
            rs.getObject("source_period_end", LocalDateTime.class), rs.getInt("delivered_order_count"),
            rs.getBigDecimal("historical_average_base_shipping_fee"), rs.getInt("milestone_order_count"),
            rs.getBigDecimal("milestone_rate"), rs.getBigDecimal("voucher_amount"), rs.getBigDecimal("minimum_eligible_base_shipping_fee"),
            "AVAILABLE".equals(rs.getString("status")) && !rs.getObject("expires_at", LocalDateTime.class).isAfter(LocalDateTime.now())
                    ? "EXPIRED" : rs.getString("status"),
            rs.getObject("issued_at", LocalDateTime.class), rs.getObject("expires_at", LocalDateTime.class),
            rs.getObject("used_at", LocalDateTime.class), rs.getObject("used_order_id", UUID.class));
}
