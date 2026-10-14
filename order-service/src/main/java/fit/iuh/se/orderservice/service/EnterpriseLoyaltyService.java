package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties;
import fit.iuh.se.orderservice.dto.response.LoyaltyVoucherResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.service.promotion.PromotionCampaign;
import fit.iuh.se.orderservice.service.promotion.PromotionRules;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.Locale;

@Slf4j
@Service
@RequiredArgsConstructor
public class EnterpriseLoyaltyService {
    private static final ZoneId EVALUATION_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final ObjectMapper JSON = new ObjectMapper();
    private final JdbcTemplate jdbc;
    private final EnterpriseLoyaltyPolicy policy;
    private final EnterpriseLoyaltyProperties properties;

    @Scheduled(cron = "${loyalty.enterprise.issue-cron:0 30 2 1 * *}", zone = "Asia/Ho_Chi_Minh")
    public void issuePreviousMonth() {
        if (!properties.isEnabled()) return;
        issue(YearMonth.now(EVALUATION_ZONE).minusMonths(1));
    }

    @Transactional
    public int issue(YearMonth month) {
        if (!properties.isEnabled()) return 0;
        var campaign = jdbc.queryForList("""
                SELECT status, loyalty_milestones::text AS milestones, max_discount_amount, voucher_valid_days,
                       min_redemption_ratio
                FROM promotion_campaigns WHERE id = ? FOR UPDATE
                """, PromotionCampaign.MONTHLY_LOYALTY_ID);
        // Admin tạm dừng chương trình tri ân tháng thì tháng đó không phát.
        if (!campaign.isEmpty() && !"ACTIVE".equals(campaign.getFirst().get("status"))) return 0;
        EnterpriseLoyaltyPolicy.Settings settings = campaign.isEmpty() ? policy.defaults() : monthlySettings(campaign.getFirst());
        UUID campaignId = campaign.isEmpty() ? null : PromotionCampaign.MONTHLY_LOYALTY_ID;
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
            var award = policy.evaluate(count, (BigDecimal) row.get("average_fee"), settings);
            if (award.isEmpty()) continue;
            var value = award.get();
            UUID id = UUID.randomUUID();
            LocalDateTime now = LocalDateTime.now();
            int inserted = jdbc.update("""
                    INSERT INTO enterprise_loyalty_vouchers
                    (id, code, enterprise_id, owner_user_id, source_period_start, source_period_end,
                     delivered_order_count, historical_average_base_shipping_fee, milestone_order_count, milestone_rate,
                     voucher_amount, minimum_eligible_base_shipping_fee, issued_at, expires_at, campaign_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (enterprise_id, source_period_start, source_period_end) DO NOTHING
                    """, id, "EV-" + month.toString().replace("-", "") + "-" + id.toString().replace("-", "").toUpperCase(),
                    row.get("enterprise_id"), UUID.fromString((String) row.get("owner_id")), start, end, count,
                    value.average(), value.milestone(), value.rate(), value.amount(), value.minimum(), now,
                    now.plusDays(settings.expiryDays()), campaignId);
            issued += inserted;
            if (inserted == 1 && campaignId != null) {
                jdbc.update("""
                        UPDATE promotion_campaigns SET issued_count = issued_count + 1,
                            issued_value = issued_value + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
                        """, value.amount(), campaignId);
            }
            if (inserted == 1) {
                UUID eventId = UUID.randomUUID();
                jdbc.update("""
                        INSERT INTO enterprise_loyalty_notification_outbox
                        (event_id, voucher_id, event_type, payload)
                        VALUES (?, ?, 'enterprise.loyalty.voucher.issued', jsonb_build_object(
                            'eventId', ?::text, 'occurredAt', ?::text,
                            'voucherId', ?::text, 'voucherCode', ?,
                            'enterpriseId', ?::text, 'ownerUserId', ?::text,
                            'voucherAmount', ?, 'minimumEligibleBaseShippingFee', ?, 'expiresAt', ?::text))
                        """, eventId, id, eventId, now, id,
                        "EV-" + month.toString().replace("-", "") + "-" + id.toString().replace("-", "").toUpperCase(),
                        row.get("enterprise_id"), row.get("owner_id"), value.amount(), value.minimum(),
                        now.plusDays(settings.expiryDays()));
            }
        }
        return issued;
    }

    /** Đọc mốc / trần / hạn dùng của chương trình tri ân tháng mà admin đã chỉnh. */
    private EnterpriseLoyaltyPolicy.Settings monthlySettings(Map<String, Object> row) {
        EnterpriseLoyaltyPolicy.Settings defaults = policy.defaults();
        Map<Integer, BigDecimal> milestones = new TreeMap<>();
        try {
            Object raw = row.get("milestones");
            if (raw != null) {
                for (JsonNode node : JSON.readTree(raw.toString())) {
                    milestones.put(node.get("orders").asInt(), new BigDecimal(node.get("rate").asText()));
                }
            }
        } catch (Exception e) {
            log.error("Mốc tri ân tháng trong DB không đọc được, dùng mặc định: {}", e.getMessage());
            milestones.clear();
        }
        return new EnterpriseLoyaltyPolicy.Settings(
                milestones.isEmpty() ? defaults.milestones() : milestones,
                row.get("max_discount_amount") != null ? (BigDecimal) row.get("max_discount_amount") : defaults.maxVoucherAmount(),
                row.get("voucher_valid_days") != null ? ((Number) row.get("voucher_valid_days")).intValue() : defaults.expiryDays(),
                row.get("min_redemption_ratio") != null ? (BigDecimal) row.get("min_redemption_ratio") : defaults.minRedemptionAverageRatio());
    }

    public List<LoyaltyVoucherResponse> list(UUID owner, UUID enterprise, String requestedStatus, int page, int size) {
        String status = requestedStatus == null ? "ALL" : requestedStatus.toUpperCase(Locale.ROOT);
        if (!List.of("ALL", "AVAILABLE", "USED", "EXPIRED", "REVOKED").contains(status)) {
            throw new fit.iuh.se.orderservice.exception.BadRequestException("Invalid voucher status filter");
        }
        StringBuilder sql = new StringBuilder(BASE_SELECT + " WHERE v.owner_user_id = ?");
        List<Object> parameters = new java.util.ArrayList<>();
        parameters.add(owner);
        if (enterprise != null) { sql.append(" AND v.enterprise_id = ?"); parameters.add(enterprise); }
        switch (status) {
            case "AVAILABLE" -> sql.append(" AND v.status = 'AVAILABLE' AND v.expires_at > CURRENT_TIMESTAMP");
            case "USED" -> sql.append(" AND v.status = 'USED'");
            case "REVOKED" -> sql.append(" AND v.status = 'REVOKED'");
            case "EXPIRED" -> sql.append(" AND v.status = 'AVAILABLE' AND v.expires_at <= CURRENT_TIMESTAMP");
            default -> { }
        }
        sql.append(" ORDER BY v.issued_at DESC, v.id LIMIT ? OFFSET ?");
        parameters.add(size); parameters.add((long) page * size);
        return jdbc.query(sql.toString(), MAPPER, parameters.toArray());
    }

    /** Backward-compatible internal contract used by existing integration tests/callers. */
    public List<LoyaltyVoucherResponse> list(UUID owner, UUID enterprise, boolean available, int page, int size) {
        return list(owner, enterprise, available ? "AVAILABLE" : "ALL", page, size);
    }

    public List<LoyaltyVoucherResponse> adminList(int page, int size) {
        return jdbc.query(BASE_SELECT + " ORDER BY v.issued_at DESC, v.id LIMIT ? OFFSET ?",
                MAPPER, size, (long) page * size);
    }

    /** Voucher của một chương trình (trang chi tiết chương trình của admin). */
    public List<LoyaltyVoucherResponse> campaignVouchers(UUID campaignId, int page, int size) {
        return jdbc.query(BASE_SELECT + " WHERE v.campaign_id = ? ORDER BY v.issued_at DESC, v.id LIMIT ? OFFSET ?",
                MAPPER, campaignId, size, (long) page * size);
    }

    public LoyaltyVoucherResponse eligible(UUID id, UUID enterprise, UUID owner, BigDecimal base) {
        return eligible(id, enterprise, owner, base, null);
    }

    /**
     * Voucher còn dùng được cho đơn này không. Voucher của chương trình đã tạm
     * dừng / kết thúc vẫn dùng được tới hạn của nó; voucher bị thu hồi thì không
     * (trạng thái REVOKED). {@code serviceType} null = không kiểm loại dịch vụ.
     */
    public LoyaltyVoucherResponse eligible(UUID id, UUID enterprise, UUID owner, BigDecimal base, String serviceType) {
        if (!properties.isEnabled()) throw unavailable();
        var rows = jdbc.query(BASE_SELECT + " WHERE v.id = ? AND v.owner_user_id = ?", MAPPER, id, owner);
        if (rows.size() != 1) throw unavailable();
        var voucher = rows.getFirst();
        if ((enterprise != null && !enterprise.equals(voucher.enterpriseId())) || !"AVAILABLE".equals(voucher.status())
                || !voucher.expiresAt().isAfter(LocalDateTime.now()) || base == null
                || base.compareTo(voucher.minimumEligibleBaseShippingFee()) < 0) throw unavailable();
        if (!PromotionRules.serviceAllowed(
                voucher.serviceTypes() == null ? null : new HashSet<>(voucher.serviceTypes()), serviceType)) {
            throw new ConflictException("LOYALTY_VOUCHER_SERVICE_TYPE_NOT_ALLOWED");
        }
        return voucher;
    }

    /** Số tiền voucher giảm cho đơn có cước (sau ưu đãi hạng) {@code fee}. */
    public static BigDecimal discountFor(LoyaltyVoucherResponse voucher, BigDecimal fee) {
        return PromotionRules.discountFor(voucher.voucherAmount(), voucher.discountRate(), fee);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void applySnapshot(Order order) {
        if (order.getLoyaltyVoucherId() == null) { order.setLoyaltyVoucherAmount(BigDecimal.ZERO); return; }
        var voucher = eligible(order.getLoyaltyVoucherId(), order.getEnterpriseId(), order.getCustomerId(),
                order.getBaseShippingFee(), order.getServiceType() == null ? null : order.getServiceType().name());
        BigDecimal applied = discountFor(voucher, order.getShippingFee());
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

    private static final String BASE_SELECT = """
            SELECT v.*, o.order_code AS used_order_code,
                   CASE WHEN v.status = 'USED' THEN o.loyalty_voucher_amount END AS applied_amount,
                   c.name AS campaign_name
            FROM enterprise_loyalty_vouchers v
            LEFT JOIN orders o ON o.id = v.used_order_id
            LEFT JOIN promotion_campaigns c ON c.id = v.campaign_id
            """;

    private static final RowMapper<LoyaltyVoucherResponse> MAPPER = (rs, number) -> new LoyaltyVoucherResponse(
            rs.getObject("id", UUID.class), rs.getString("code"), rs.getObject("enterprise_id", UUID.class),
            rs.getObject("owner_user_id", UUID.class), rs.getObject("source_period_start", LocalDateTime.class),
            rs.getObject("source_period_end", LocalDateTime.class), rs.getObject("delivered_order_count", Integer.class),
            rs.getBigDecimal("historical_average_base_shipping_fee"), rs.getObject("milestone_order_count", Integer.class),
            rs.getBigDecimal("milestone_rate"), rs.getBigDecimal("voucher_amount"), rs.getBigDecimal("minimum_eligible_base_shipping_fee"),
            "AVAILABLE".equals(rs.getString("status")) && !rs.getObject("expires_at", LocalDateTime.class).isAfter(LocalDateTime.now())
                    ? "EXPIRED" : rs.getString("status"),
            rs.getObject("issued_at", LocalDateTime.class), rs.getObject("expires_at", LocalDateTime.class),
            rs.getObject("used_at", LocalDateTime.class), rs.getObject("used_order_id", UUID.class),
            rs.getString("used_order_code"), rs.getBigDecimal("applied_amount"),
            rs.getObject("campaign_id", UUID.class), rs.getString("campaign_name"), rs.getString("discount_type"),
            rs.getBigDecimal("discount_rate"),
            rs.getString("service_types") == null ? null : List.of(rs.getString("service_types").split(",")),
            rs.getObject("revoked_at", LocalDateTime.class));
}
