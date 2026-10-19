package fit.iuh.se.orderservice.service.promotion;

import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

/**
 * Phát voucher của các chương trình khuyến mãi do admin tạo:
 * <ul>
 *   <li>ORDER_MILESTONE — khi một đơn của doanh nghiệp vừa giao xong
 *       ({@link #onOrderDelivered}), cộng job quét lại mỗi giờ phòng sót event;</li>
 *   <li>BULK_GRANT — admin bấm "Phát ngay" ({@link #bulkGrant}).</li>
 * </ul>
 * Mọi lần phát đều khoá dòng chương trình (SELECT … FOR UPDATE) nên các đơn
 * hoàn thành cùng lúc không làm vượt quota/ngân sách, và unique
 * (campaign, enterprise, issue_round) chặn phát trùng một lượt.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class PromotionIssuer {

    private final JdbcTemplate jdbc;
    private final PromotionCampaignRepository campaigns;

    /** Một doanh nghiệp ứng viên và người sở hữu (ví nhận voucher). */
    record Candidate(UUID enterpriseId, UUID ownerUserId) {
    }

    public record GrantResult(int issued, int eligibleEnterprises, boolean stoppedByQuotaOrBudget) {
    }

    public record Preview(int eligibleEnterprises, int vouchersToIssue, BigDecimal estimatedMaxCost,
                          Integer quotaRemaining, BigDecimal budgetRemaining) {
    }

    public record Progress(UUID campaignId, String name, String description, int requiredOrders,
                           String countingWindow, Integer windowDays, int completedOrders, int vouchersReceived,
                           int maxVouchers, Integer ordersToNextVoucher, boolean quotaExhausted,
                           String discountType, BigDecimal discountValue, BigDecimal maxDiscountAmount,
                           BigDecimal minOrderBaseFee, Set<String> serviceTypes, LocalDateTime endsAt) {
    }

    /** Đơn của doanh nghiệp vừa giao xong: xét mọi chương trình theo mốc đang chạy. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public int onOrderDelivered(UUID enterpriseId, UUID ownerUserId) {
        if (enterpriseId == null || ownerUserId == null) {
            return 0;
        }
        LocalDateTime now = LocalDateTime.now();
        int issued = 0;
        for (PromotionCampaign campaign : campaigns.running(PromotionCampaign.TriggerType.ORDER_MILESTONE, now)) {
            issued += issueMilestone(campaign.id(), new Candidate(enterpriseId, ownerUserId), now);
        }
        return issued;
    }

    @Scheduled(cron = "${promotion.sweep-cron:0 5 * * * *}", zone = "Asia/Ho_Chi_Minh")
    public void scheduledSweep() {
        try {
            int issued = sweepAll();
            if (issued > 0) {
                log.info("Promotion sweep issued {} voucher(s).", issued);
            }
        } catch (Exception e) {
            log.error("Promotion sweep failed: {}", e.getMessage(), e);
        }
    }

    /** Tự kết thúc chương trình hết hạn và phát bù voucher theo mốc còn thiếu. */
    @Transactional
    public int sweepAll() {
        LocalDateTime now = LocalDateTime.now();
        campaigns.endExpired(now);
        int issued = 0;
        for (PromotionCampaign campaign : campaigns.running(PromotionCampaign.TriggerType.ORDER_MILESTONE, now)) {
            issued += sweepCampaign(campaign.id(), now);
        }
        return issued;
    }

    /** Phát bù cho mọi doanh nghiệp đã đạt mốc của một chương trình (gọi lúc kích hoạt và mỗi giờ). */
    @Transactional(propagation = Propagation.MANDATORY)
    public int sweepCampaign(UUID campaignId, LocalDateTime now) {
        int issued = 0;
        for (Candidate candidate : candidates(campaigns.targets(campaignId), true)) {
            issued += issueMilestone(campaignId, candidate, now);
        }
        return issued;
    }

    /** "Phát ngay": mỗi doanh nghiệp đủ điều kiện nhận thêm một voucher (tới mức tối đa mỗi doanh nghiệp). */
    @Transactional
    public GrantResult bulkGrant(UUID campaignId) {
        LocalDateTime now = LocalDateTime.now();
        PromotionCampaign campaign = campaigns.lock(campaignId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy chương trình khuyến mãi."));
        if (campaign.triggerType() != PromotionCampaign.TriggerType.BULK_GRANT) {
            throw new ConflictException("PROMOTION_NOT_BULK_GRANT");
        }
        if (!campaign.runningAt(now)) {
            throw new ConflictException("PROMOTION_NOT_RUNNING");
        }
        Set<UUID> targets = campaigns.targets(campaignId);
        int issued = 0;
        int eligible = 0;
        boolean stopped = false;
        for (Candidate candidate : candidates(targets, false)) {
            PromotionCampaign current = campaigns.lock(campaignId).orElseThrow();
            if (!qualifies(current, targets, candidate.enterpriseId(), now) || !meetsRequirement(current, candidate, now)) {
                continue;
            }
            int already = issuedTo(campaignId, candidate.enterpriseId());
            if (already >= current.maxPerEnterprise()) {
                continue;
            }
            eligible++;
            if (!PromotionRules.canIssue(current, current.issuedCount(), current.issuedValue())) {
                stopped = true;
                break;
            }
            issued += insertVoucher(current, candidate, already + 1, now);
        }
        return new GrantResult(issued, eligible, stopped);
    }

    /**
     * Ước tính nếu kích hoạt/phát ngay bây giờ: bao nhiêu doanh nghiệp đủ điều
     * kiện, phát bao nhiêu voucher, tốn tối đa bao nhiêu tiền. Không ghi gì.
     */
    @Transactional(readOnly = true)
    public Preview preview(PromotionCampaign campaign, Set<UUID> targets) {
        LocalDateTime now = LocalDateTime.now();
        boolean milestone = campaign.triggerType() == PromotionCampaign.TriggerType.ORDER_MILESTONE;
        int eligible = 0;
        int vouchers = 0;
        for (Candidate candidate : candidates(targets, milestone)) {
            if (!qualifies(campaign, targets, candidate.enterpriseId(), now)) {
                continue;
            }
            int already = campaign.id() == null ? 0 : issuedTo(campaign.id(), candidate.enterpriseId());
            int extra;
            if (milestone) {
                int completed = completedOrders(campaign, candidate.enterpriseId(), now);
                extra = PromotionRules.entitledVouchers(completed, campaign.requiredCompletedOrders(),
                        campaign.repeatable(), campaign.maxPerEnterprise()) - already;
            } else {
                extra = meetsRequirement(campaign, candidate, now) && already < campaign.maxPerEnterprise() ? 1 : 0;
            }
            if (extra > 0) {
                eligible++;
                vouchers += extra;
            }
        }
        Integer quotaRemaining = campaign.totalQuota() == null ? null
                : Math.max(0, campaign.totalQuota() - campaign.issuedCount());
        BigDecimal budgetRemaining = campaign.budgetAmount() == null ? null
                : campaign.budgetAmount().subtract(campaign.issuedValue()).max(BigDecimal.ZERO);
        BigDecimal face = campaign.voucherFaceValue() == null ? BigDecimal.ZERO : campaign.voucherFaceValue();
        if (quotaRemaining != null) {
            vouchers = Math.min(vouchers, quotaRemaining);
        }
        if (budgetRemaining != null && face.signum() > 0) {
            vouchers = Math.min(vouchers, budgetRemaining.divideToIntegralValue(face).intValue());
        }
        return new Preview(eligible, vouchers, face.multiply(BigDecimal.valueOf(vouchers)), quotaRemaining, budgetRemaining);
    }

    /** Tiến độ của một doanh nghiệp trong các chương trình theo mốc đang chạy mà họ tham gia được. */
    @Transactional(readOnly = true)
    public List<Progress> progress(UUID enterpriseId) {
        LocalDateTime now = LocalDateTime.now();
        List<Progress> result = new ArrayList<>();
        for (PromotionCampaign c : campaigns.running(PromotionCampaign.TriggerType.ORDER_MILESTONE, now)) {
            if (!qualifies(c, campaigns.targets(c.id()), enterpriseId, now)) {
                continue;
            }
            int completed = completedOrders(c, enterpriseId, now);
            int received = issuedTo(c.id(), enterpriseId);
            int max = c.repeatable() ? c.maxPerEnterprise() : 1;
            result.add(new Progress(c.id(), c.name(), c.description(), c.requiredCompletedOrders(),
                    c.countingWindow().name(), c.windowDays(), completed, received, max,
                    PromotionRules.ordersToNextVoucher(completed, c.requiredCompletedOrders(), received,
                            c.repeatable(), c.maxPerEnterprise()),
                    !PromotionRules.canIssue(c, c.issuedCount(), c.issuedValue()),
                    c.discountType().name(), c.discountValue(), c.maxDiscountAmount(), c.minOrderBaseFee(),
                    c.serviceTypes(), VietnamTime.toVietnam(c.endsAt())));
        }
        return result;
    }

    private int issueMilestone(UUID campaignId, Candidate candidate, LocalDateTime now) {
        PromotionCampaign campaign = campaigns.lock(campaignId).orElse(null);
        if (campaign == null || !campaign.runningAt(now)
                || !qualifies(campaign, campaigns.targets(campaignId), candidate.enterpriseId(), now)) {
            return 0;
        }
        int completed = completedOrders(campaign, candidate.enterpriseId(), now);
        int entitled = PromotionRules.entitledVouchers(completed, campaign.requiredCompletedOrders(),
                campaign.repeatable(), campaign.maxPerEnterprise());
        int already = issuedTo(campaignId, candidate.enterpriseId());
        int issued = 0;
        for (int round = already + 1; round <= entitled; round++) {
            PromotionCampaign current = campaigns.lock(campaignId).orElseThrow();
            if (!PromotionRules.canIssue(current, current.issuedCount(), current.issuedValue())) {
                break;
            }
            issued += insertVoucher(current, candidate, round, now);
        }
        return issued;
    }

    /** Điều kiện chung: danh sách doanh nghiệp, hạng thành viên, chỉ doanh nghiệp mới. */
    boolean qualifies(PromotionCampaign campaign, Set<UUID> targets, UUID enterpriseId, LocalDateTime now) {
        if (targets != null && !targets.isEmpty() && !targets.contains(enterpriseId)) {
            return false;
        }
        if (campaign.eligibleTiers() != null && !campaign.eligibleTiers().isEmpty()) {
            List<String> tiers = jdbc.queryForList(
                    "SELECT tier FROM enterprise_tiers WHERE enterprise_id = ?", String.class, enterpriseId);
            if (!PromotionRules.tierAllowed(campaign.eligibleTiers(), tiers.isEmpty() ? null : tiers.getFirst())) {
                return false;
            }
        }
        if (campaign.newEnterpriseOnly()) {
            Integer older = jdbc.queryForObject("""
                    SELECT count(*) FROM orders WHERE enterprise_id = ? AND created_at < ?
                      AND status <> 'PAYMENT_PENDING'
                    """, Integer.class, enterpriseId, campaign.startsAt());
            return older == null || older == 0;
        }
        return true;
    }

    /** Phát hàng loạt có thể kèm điều kiện "đã hoàn thành ít nhất N đơn". */
    private boolean meetsRequirement(PromotionCampaign campaign, Candidate candidate, LocalDateTime now) {
        return campaign.requiredCompletedOrders() == null
                || completedOrders(campaign, candidate.enterpriseId(), now) >= campaign.requiredCompletedOrders();
    }

    /**
     * Số đơn hoàn thành được tính: đơn DELIVERED của doanh nghiệp, giao trong
     * khoảng đếm, cước gốc không dưới mức tối thiểu (chống tạo đơn rác lấy voucher).
     */
    int completedOrders(PromotionCampaign campaign, UUID enterpriseId, LocalDateTime now) {
        PromotionRules.Window window = PromotionRules.countingWindow(campaign, now);
        StringBuilder sql = new StringBuilder("""
                SELECT count(*) FROM orders
                WHERE enterprise_id = ? AND status = 'DELIVERED'
                  AND coalesce(base_shipping_fee, shipping_fee, 0) >= ?
                """);
        List<Object> args = new ArrayList<>(List.of(enterpriseId,
                campaign.minCountedBaseFee() == null ? BigDecimal.ZERO : campaign.minCountedBaseFee()));
        if (window.from() != null) {
            sql.append(" AND delivered_at >= ?");
            args.add(window.from());
        }
        if (window.to() != null) {
            sql.append(" AND delivered_at < ?");
            args.add(window.to());
        }
        Integer count = jdbc.queryForObject(sql.toString(), Integer.class, args.toArray());
        return count == null ? 0 : count;
    }

    private int issuedTo(UUID campaignId, UUID enterpriseId) {
        Integer count = jdbc.queryForObject("""
                SELECT count(*) FROM enterprise_loyalty_vouchers WHERE campaign_id = ? AND enterprise_id = ?
                """, Integer.class, campaignId, enterpriseId);
        return count == null ? 0 : count;
    }

    /**
     * Doanh nghiệp ứng viên lấy từ đơn hàng (chủ sở hữu = customer_id của đơn;
     * bỏ qua doanh nghiệp có nhiều chủ như phát voucher tháng).
     */
    private List<Candidate> candidates(Set<UUID> targets, boolean deliveredOnly) {
        String sql = """
                SELECT enterprise_id, min(customer_id::text) AS owner_id FROM orders
                WHERE enterprise_id IS NOT NULL AND customer_id IS NOT NULL
                """ + (deliveredOnly ? " AND status = 'DELIVERED'" : "") + """
                 GROUP BY enterprise_id HAVING count(DISTINCT customer_id) = 1 ORDER BY enterprise_id
                """;
        return jdbc.query(sql, (rs, n) -> new Candidate(rs.getObject("enterprise_id", UUID.class),
                        UUID.fromString(rs.getString("owner_id"))))
                .stream()
                .filter(c -> targets == null || targets.isEmpty() || targets.contains(c.enterpriseId()))
                .toList();
    }

    private int insertVoucher(PromotionCampaign campaign, Candidate candidate, int round, LocalDateTime now) {
        LocalDateTime expiresAt = PromotionRules.voucherExpiry(campaign, now);
        if (!expiresAt.isAfter(now)) {
            return 0;
        }
        UUID id = UUID.randomUUID();
        String code = "KM-" + campaign.id().toString().substring(0, 8).toUpperCase(Locale.ROOT) + "-"
                + id.toString().replace("-", "").substring(0, 10).toUpperCase(Locale.ROOT);
        boolean percent = campaign.discountType() == PromotionCampaign.DiscountType.PERCENT;
        BigDecimal face = campaign.voucherFaceValue();
        int inserted = jdbc.update("""
                INSERT INTO enterprise_loyalty_vouchers
                (id, code, enterprise_id, owner_user_id, campaign_id, issue_round, discount_type, discount_rate,
                 voucher_amount, minimum_eligible_base_shipping_fee, service_types, issued_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (campaign_id, enterprise_id, issue_round) WHERE issue_round IS NOT NULL DO NOTHING
                """, id, code, candidate.enterpriseId(), candidate.ownerUserId(), campaign.id(), round,
                campaign.discountType().name(), percent ? campaign.discountValue() : null, face,
                campaign.minOrderBaseFee(), PromotionCampaignRepository.join(campaign.serviceTypes()), now, expiresAt);
        if (inserted != 1) {
            return 0;
        }
        campaigns.addIssued(campaign.id(), 1, face);
        UUID eventId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO enterprise_loyalty_notification_outbox (event_id, voucher_id, event_type, payload)
                VALUES (?, ?, 'enterprise.loyalty.voucher.issued', jsonb_build_object(
                    'eventId', ?::text, 'occurredAt', ?::text, 'voucherId', ?::text, 'voucherCode', ?,
                    'enterpriseId', ?::text, 'ownerUserId', ?::text, 'voucherAmount', ?,
                    'minimumEligibleBaseShippingFee', ?, 'expiresAt', ?::text, 'campaignName', ?))
                """, eventId, id, eventId, now, id, code, candidate.enterpriseId(), candidate.ownerUserId(),
                face, campaign.minOrderBaseFee(), expiresAt, campaign.name());
        return 1;
    }
}
