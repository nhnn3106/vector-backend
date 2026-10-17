package fit.iuh.se.orderservice.service.promotion;

import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/** Đọc/ghi {@code promotion_campaigns} và {@code promotion_campaign_targets}. */
@Repository
@RequiredArgsConstructor
public class PromotionCampaignRepository {

    private final JdbcTemplate jdbc;

    /** Số liệu một chương trình: đã dùng bao nhiêu voucher, giảm thực tế bao nhiêu tiền... */
    public record Stats(int usedCount, BigDecimal usedAmount, int availableCount, int revokedCount, int enterpriseCount) {
    }

    public Optional<PromotionCampaign> find(UUID id) {
        return jdbc.query("SELECT * FROM promotion_campaigns WHERE id = ?", MAPPER, id).stream().findFirst();
    }

    /** Khoá dòng chương trình tới hết transaction: các lần phát song song xếp hàng, không vượt quota/ngân sách. */
    public Optional<PromotionCampaign> lock(UUID id) {
        return jdbc.query("SELECT * FROM promotion_campaigns WHERE id = ? FOR UPDATE", MAPPER, id).stream().findFirst();
    }

    public List<PromotionCampaign> list(PromotionCampaign.Status status) {
        return status == null
                ? jdbc.query("SELECT * FROM promotion_campaigns ORDER BY created_at DESC, id", MAPPER)
                : jdbc.query("SELECT * FROM promotion_campaigns WHERE status = ? ORDER BY created_at DESC, id",
                        MAPPER, status.name());
    }

    public List<PromotionCampaign> running(PromotionCampaign.TriggerType trigger, LocalDateTime now) {
        return jdbc.query("""
                SELECT * FROM promotion_campaigns
                WHERE status = 'ACTIVE' AND trigger_type = ? AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)
                ORDER BY starts_at, id
                """, MAPPER, trigger.name(), now, now);
    }

    /** Chương trình hết hạn mà vẫn ACTIVE/PAUSED thì tự chuyển ENDED. */
    public int endExpired(LocalDateTime now) {
        return jdbc.update("""
                UPDATE promotion_campaigns SET status = 'ENDED', updated_at = CURRENT_TIMESTAMP
                WHERE status IN ('ACTIVE', 'PAUSED') AND ends_at IS NOT NULL AND ends_at <= ?
                """, now);
    }

    public void insert(PromotionCampaign c) {
        jdbc.update("""
                INSERT INTO promotion_campaigns (id, name, description, status, trigger_type, required_completed_orders,
                    counting_window, window_days, min_counted_base_fee, repeatable, eligible_tiers, new_enterprise_only,
                    discount_type, discount_value, max_discount_amount, min_order_base_fee, service_types, total_quota,
                    max_per_enterprise, budget_amount, starts_at, ends_at, voucher_valid_days, voucher_expires_at,
                    created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, c.id(), c.name(), c.description(), c.status().name(), c.triggerType().name(),
                c.requiredCompletedOrders(), name(c.countingWindow()), c.windowDays(), c.minCountedBaseFee(),
                c.repeatable(), join(c.eligibleTiers()), c.newEnterpriseOnly(), c.discountType().name(),
                c.discountValue(), c.maxDiscountAmount(), c.minOrderBaseFee(), join(c.serviceTypes()), c.totalQuota(),
                c.maxPerEnterprise(), c.budgetAmount(), c.startsAt(), c.endsAt(), c.voucherValidDays(),
                c.voucherExpiresAt(), c.createdBy());
    }

    public void update(PromotionCampaign c) {
        jdbc.update("""
                UPDATE promotion_campaigns SET name = ?, description = ?, required_completed_orders = ?,
                    counting_window = ?, window_days = ?, min_counted_base_fee = ?, repeatable = ?, eligible_tiers = ?,
                    new_enterprise_only = ?, discount_type = ?, discount_value = ?, max_discount_amount = ?,
                    min_order_base_fee = ?, service_types = ?, total_quota = ?, max_per_enterprise = ?,
                    budget_amount = ?, starts_at = ?, ends_at = ?, voucher_valid_days = ?, voucher_expires_at = ?,
                    loyalty_milestones = CAST(? AS jsonb), min_redemption_ratio = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """, c.name(), c.description(), c.requiredCompletedOrders(), name(c.countingWindow()), c.windowDays(),
                c.minCountedBaseFee(), c.repeatable(), join(c.eligibleTiers()), c.newEnterpriseOnly(),
                c.discountType().name(), c.discountValue(), c.maxDiscountAmount(), c.minOrderBaseFee(),
                join(c.serviceTypes()), c.totalQuota(), c.maxPerEnterprise(), c.budgetAmount(), c.startsAt(),
                c.endsAt(), c.voucherValidDays(), c.voucherExpiresAt(), c.loyaltyMilestones(),
                c.minRedemptionRatio(), c.id());
    }

    public void setStatus(UUID id, PromotionCampaign.Status status) {
        jdbc.update("UPDATE promotion_campaigns SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                status.name(), id);
    }

    public void delete(UUID id) {
        jdbc.update("DELETE FROM promotion_campaigns WHERE id = ?", id);
    }

    public void addIssued(UUID id, int count, BigDecimal value) {
        jdbc.update("""
                UPDATE promotion_campaigns SET issued_count = issued_count + ?, issued_value = issued_value + ?,
                    updated_at = CURRENT_TIMESTAMP WHERE id = ?
                """, count, value, id);
    }

    public Set<UUID> targets(UUID campaignId) {
        return new LinkedHashSet<>(jdbc.queryForList(
                "SELECT enterprise_id FROM promotion_campaign_targets WHERE campaign_id = ? ORDER BY enterprise_id",
                UUID.class, campaignId));
    }

    public void replaceTargets(UUID campaignId, Collection<UUID> enterpriseIds) {
        jdbc.update("DELETE FROM promotion_campaign_targets WHERE campaign_id = ?", campaignId);
        for (UUID enterpriseId : new LinkedHashSet<>(enterpriseIds)) {
            jdbc.update("INSERT INTO promotion_campaign_targets (campaign_id, enterprise_id) VALUES (?, ?)",
                    campaignId, enterpriseId);
        }
    }

    public Stats stats(UUID campaignId) {
        return jdbc.queryForObject("""
                SELECT count(*) FILTER (WHERE v.status = 'USED') AS used_count,
                       coalesce(sum(o.loyalty_voucher_amount) FILTER (WHERE v.status = 'USED'), 0) AS used_amount,
                       count(*) FILTER (WHERE v.status = 'AVAILABLE' AND v.expires_at > CURRENT_TIMESTAMP) AS available_count,
                       count(*) FILTER (WHERE v.status = 'REVOKED') AS revoked_count,
                       count(DISTINCT v.enterprise_id) AS enterprise_count
                FROM enterprise_loyalty_vouchers v
                LEFT JOIN orders o ON o.id = v.used_order_id
                WHERE v.campaign_id = ?
                """, (rs, n) -> new Stats(rs.getInt("used_count"), rs.getBigDecimal("used_amount"),
                rs.getInt("available_count"), rs.getInt("revoked_count"), rs.getInt("enterprise_count")), campaignId);
    }

    static String join(Set<String> values) {
        return values == null || values.isEmpty() ? null : String.join(",", values);
    }

    static Set<String> split(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return Arrays.stream(value.split(",")).map(String::trim).filter(s -> !s.isEmpty())
                .collect(Collectors.toCollection(LinkedHashSet::new));
    }

    private static String name(Enum<?> value) {
        return value == null ? null : value.name();
    }

    private static <E extends Enum<E>> E enumOf(Class<E> type, String value) {
        return value == null ? null : Enum.valueOf(type, value);
    }

    private static Integer intOrNull(java.sql.ResultSet rs, String column) throws java.sql.SQLException {
        int value = rs.getInt(column);
        return rs.wasNull() ? null : value;
    }

    static final RowMapper<PromotionCampaign> MAPPER = (rs, n) -> new PromotionCampaign(
            rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("description"),
            enumOf(PromotionCampaign.Status.class, rs.getString("status")),
            enumOf(PromotionCampaign.TriggerType.class, rs.getString("trigger_type")),
            intOrNull(rs, "required_completed_orders"),
            enumOf(PromotionCampaign.CountingWindow.class, rs.getString("counting_window")),
            intOrNull(rs, "window_days"), rs.getBigDecimal("min_counted_base_fee"), rs.getBoolean("repeatable"),
            split(rs.getString("eligible_tiers")), rs.getBoolean("new_enterprise_only"),
            enumOf(PromotionCampaign.DiscountType.class, rs.getString("discount_type")),
            rs.getBigDecimal("discount_value"), rs.getBigDecimal("max_discount_amount"),
            rs.getBigDecimal("min_order_base_fee"), split(rs.getString("service_types")),
            intOrNull(rs, "total_quota"), rs.getInt("max_per_enterprise"), rs.getBigDecimal("budget_amount"),
            rs.getInt("issued_count"), rs.getBigDecimal("issued_value"),
            rs.getObject("starts_at", LocalDateTime.class), rs.getObject("ends_at", LocalDateTime.class),
            rs.getInt("voucher_valid_days"), rs.getObject("voucher_expires_at", LocalDateTime.class),
            rs.getString("loyalty_milestones"), rs.getBigDecimal("min_redemption_ratio"),
            rs.getObject("created_by", UUID.class), rs.getObject("created_at", LocalDateTime.class),
            rs.getObject("updated_at", LocalDateTime.class));

}
