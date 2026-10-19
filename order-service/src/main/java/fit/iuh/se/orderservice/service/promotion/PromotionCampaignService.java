package fit.iuh.se.orderservice.service.promotion;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.dto.request.PromotionCampaignRequest;
import fit.iuh.se.orderservice.dto.response.PromotionCampaignResponse;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.service.promotion.PromotionCampaign.CountingWindow;
import fit.iuh.se.orderservice.service.promotion.PromotionCampaign.DiscountType;
import fit.iuh.se.orderservice.service.promotion.PromotionCampaign.Status;
import fit.iuh.se.orderservice.service.promotion.PromotionCampaign.TriggerType;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.stream.Collectors;

/** Admin quản lý chương trình khuyến mãi (PLAN_KhuyenMai_Admin.md §3.4). */
@Service
@RequiredArgsConstructor
public class PromotionCampaignService {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Set<String> TIERS = Arrays.stream(MembershipTier.values()).map(Enum::name)
            .collect(Collectors.toUnmodifiableSet());
    private static final Set<String> SERVICES = Arrays.stream(ServiceType.values()).map(Enum::name)
            .collect(Collectors.toUnmodifiableSet());

    private final PromotionCampaignRepository campaigns;
    private final PromotionIssuer issuer;
    private final JdbcTemplate jdbc;

    @Transactional(readOnly = true)
    public List<PromotionCampaignResponse> list(String status) {
        Status filter = status == null || status.isBlank() || "ALL".equalsIgnoreCase(status) ? null
                : parse(Status.class, status, "Trạng thái");
        return campaigns.list(filter).stream().map(this::toResponse).toList();
    }

    @Transactional(readOnly = true)
    public PromotionCampaignResponse get(UUID id) {
        return toResponse(require(id));
    }

    @Transactional
    public PromotionCampaignResponse create(PromotionCampaignRequest request, UUID adminId) {
        if (request == null) {
            throw new BadRequestException("Thiếu nội dung chương trình.");
        }
        TriggerType trigger = parse(TriggerType.class, request.getTriggerType(), "Kiểu phát");
        if (trigger == TriggerType.MONTHLY_LOYALTY) {
            throw new BadRequestException("Chương trình tri ân hằng tháng đã có sẵn, chỉ sửa được, không tạo thêm.");
        }
        LocalDateTime now = LocalDateTime.now();
        PromotionCampaign campaign = build(request, UUID.randomUUID(), trigger, Status.DRAFT, 0, BigDecimal.ZERO,
                adminId, now, now);
        validate(campaign);
        campaigns.insert(campaign);
        campaigns.replaceTargets(campaign.id(), targetsOf(request));
        return get(campaign.id());
    }

    /**
     * Sửa chương trình. Đã phát voucher thì chỉ đổi được tên, mô tả, tăng quota /
     * ngân sách và lùi ngày kết thúc — các trường khác giữ nguyên (Q8). Chương
     * trình tri ân tháng chỉ sửa mốc, trần, hạn dùng và tỉ lệ cước tối thiểu.
     */
    @Transactional
    public PromotionCampaignResponse update(UUID id, PromotionCampaignRequest request) {
        PromotionCampaign current = campaigns.lock(id)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy chương trình khuyến mãi."));
        if (request == null) {
            throw new BadRequestException("Thiếu nội dung chương trình.");
        }
        if (current.status() == Status.ENDED) {
            throw new ConflictException("PROMOTION_ENDED");
        }
        PromotionCampaign updated;
        if (current.triggerType() == TriggerType.MONTHLY_LOYALTY) {
            updated = updateMonthly(current, request);
        } else if (locked(current)) {
            updated = updateLocked(current, request);
        } else {
            updated = build(request, current.id(), current.triggerType(), current.status(), current.issuedCount(),
                    current.issuedValue(), current.createdBy(), current.createdAt(), LocalDateTime.now());
            validate(updated);
            campaigns.replaceTargets(id, targetsOf(request));
        }
        campaigns.update(updated);
        return get(id);
    }

    @Transactional
    public PromotionCampaignResponse activate(UUID id) {
        PromotionCampaign campaign = campaigns.lock(id)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy chương trình khuyến mãi."));
        if (campaign.status() != Status.DRAFT && campaign.status() != Status.PAUSED) {
            throw new ConflictException("PROMOTION_CANNOT_ACTIVATE");
        }
        LocalDateTime now = LocalDateTime.now();
        if (campaign.endsAt() != null && !campaign.endsAt().isAfter(now)) {
            throw new BadRequestException("Chương trình đã quá ngày kết thúc, hãy lùi ngày kết thúc trước khi kích hoạt.");
        }
        campaigns.setStatus(id, Status.ACTIVE);
        // Doanh nghiệp đã đạt mốc từ trước khi kích hoạt nhận voucher ngay.
        if (campaign.triggerType() == TriggerType.ORDER_MILESTONE && !now.isBefore(campaign.startsAt())) {
            issuer.sweepCampaign(id, now);
        }
        return get(id);
    }

    @Transactional
    public PromotionCampaignResponse pause(UUID id) {
        PromotionCampaign campaign = require(id);
        if (campaign.status() != Status.ACTIVE) {
            throw new ConflictException("PROMOTION_NOT_ACTIVE");
        }
        campaigns.setStatus(id, Status.PAUSED);
        return get(id);
    }

    @Transactional
    public PromotionCampaignResponse end(UUID id) {
        PromotionCampaign campaign = require(id);
        if (campaign.triggerType() == TriggerType.MONTHLY_LOYALTY) {
            throw new ConflictException("PROMOTION_MONTHLY_CANNOT_END");
        }
        if (campaign.status() == Status.ENDED) {
            throw new ConflictException("PROMOTION_ENDED");
        }
        campaigns.setStatus(id, Status.ENDED);
        return get(id);
    }

    /** Xoá bản nháp chưa phát voucher nào. */
    @Transactional
    public void delete(UUID id) {
        PromotionCampaign campaign = require(id);
        if (campaign.status() != Status.DRAFT || campaign.issuedCount() > 0
                || campaign.triggerType() == TriggerType.MONTHLY_LOYALTY) {
            throw new ConflictException("PROMOTION_ONLY_EMPTY_DRAFT_CAN_BE_DELETED");
        }
        campaigns.delete(id);
    }

    @Transactional
    public PromotionIssuer.GrantResult grant(UUID id) {
        return issuer.bulkGrant(id);
    }

    @Transactional(readOnly = true)
    public PromotionIssuer.Preview preview(UUID id) {
        PromotionCampaign campaign = require(id);
        return issuer.preview(campaign, campaigns.targets(id));
    }

    /** Xem trước một chương trình chưa lưu (form tạo mới). */
    @Transactional(readOnly = true)
    public PromotionIssuer.Preview preview(PromotionCampaignRequest request) {
        TriggerType trigger = parse(TriggerType.class, request.getTriggerType(), "Kiểu phát");
        if (trigger == TriggerType.MONTHLY_LOYALTY) {
            throw new BadRequestException("Không xem trước được chương trình tri ân hằng tháng.");
        }
        LocalDateTime now = LocalDateTime.now();
        PromotionCampaign draft = build(request, null, trigger, Status.DRAFT, 0, BigDecimal.ZERO, null, now, now);
        validate(draft);
        return issuer.preview(draft, new LinkedHashSet<>(targetsOf(request)));
    }

    /**
     * Thu hồi một voucher chưa dùng. Trả lại phần ngân sách voucher đó chiếm,
     * nhưng không trả lại quota và không phát lại lượt đó cho doanh nghiệp.
     */
    @Transactional
    public void revokeVoucher(UUID voucherId, UUID adminId) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT campaign_id, voucher_amount, status FROM enterprise_loyalty_vouchers WHERE id = ? FOR UPDATE
                """, voucherId);
        if (rows.isEmpty()) {
            throw new ResourceNotFoundException("Không tìm thấy voucher.");
        }
        if (!"AVAILABLE".equals(rows.getFirst().get("status"))) {
            throw new ConflictException("VOUCHER_NOT_REVOCABLE");
        }
        jdbc.update("""
                UPDATE enterprise_loyalty_vouchers SET status = 'REVOKED', revoked_at = CURRENT_TIMESTAMP,
                    revoked_by = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND status = 'AVAILABLE'
                """, adminId, voucherId);
        Object campaignId = rows.getFirst().get("campaign_id");
        if (campaignId != null) {
            jdbc.update("""
                    UPDATE promotion_campaigns SET issued_value = greatest(issued_value - ?, 0),
                        updated_at = CURRENT_TIMESTAMP WHERE id = ?
                    """, rows.getFirst().get("voucher_amount"), campaignId);
        }
    }

    // ---------------------------------------------------------------- helpers

    private PromotionCampaign require(UUID id) {
        return campaigns.find(id)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy chương trình khuyến mãi."));
    }

    static boolean locked(PromotionCampaign campaign) {
        return campaign.issuedCount() > 0;
    }

    private PromotionCampaign build(PromotionCampaignRequest r, UUID id, TriggerType trigger, Status status,
                                    int issuedCount, BigDecimal issuedValue, UUID createdBy,
                                    LocalDateTime createdAt, LocalDateTime updatedAt) {
        DiscountType discountType = parse(DiscountType.class, r.getDiscountType(), "Kiểu giảm");
        CountingWindow window = r.getCountingWindow() == null || r.getCountingWindow().isBlank() ? null
                : parse(CountingWindow.class, r.getCountingWindow(), "Khoảng đếm đơn");
        if (window == null && r.getRequiredCompletedOrders() != null && trigger == TriggerType.BULK_GRANT) {
            window = CountingWindow.LIFETIME;
        }
        boolean repeatable = Boolean.TRUE.equals(r.getRepeatable()) && trigger == TriggerType.ORDER_MILESTONE;
        int maxPerEnterprise = r.getMaxPerEnterprise() == null ? 1 : r.getMaxPerEnterprise();
        if (trigger == TriggerType.ORDER_MILESTONE && !repeatable) {
            maxPerEnterprise = 1;
        }
        return new PromotionCampaign(id, trim(r.getName()), trim(r.getDescription()), status, trigger,
                r.getRequiredCompletedOrders(), window,
                window == CountingWindow.LAST_N_DAYS ? r.getWindowDays() : null,
                orZero(r.getMinCountedBaseFee()), repeatable, upper(r.getEligibleTiers()),
                Boolean.TRUE.equals(r.getNewEnterpriseOnly()), discountType, r.getDiscountValue(),
                discountType == DiscountType.PERCENT ? r.getMaxDiscountAmount() : null,
                orZero(r.getMinOrderBaseFee()), upper(r.getServiceTypes()), r.getTotalQuota(), maxPerEnterprise,
                r.getBudgetAmount(), issuedCount, issuedValue,
                r.getStartsAt() == null ? LocalDateTime.now() : VietnamTime.toUtc(r.getStartsAt()),
                VietnamTime.toUtc(r.getEndsAt()),
                r.getVoucherValidDays() == null ? 30 : r.getVoucherValidDays(), VietnamTime.toUtc(r.getVoucherExpiresAt()),
                null, null, createdBy, createdAt, updatedAt);
    }

    /** Kiểm tra hợp lệ; ném BadRequestException với thông báo cho đúng trường. */
    static void validate(PromotionCampaign c) {
        if (c.name() == null || c.name().isEmpty()) {
            throw new BadRequestException("Tên chương trình không được để trống.");
        }
        if (c.name().length() > 120) {
            throw new BadRequestException("Tên chương trình tối đa 120 ký tự.");
        }
        if (c.discountValue() == null || c.discountValue().signum() <= 0) {
            throw new BadRequestException("Mức giảm phải lớn hơn 0.");
        }
        if (c.discountType() == DiscountType.PERCENT) {
            if (c.discountValue().compareTo(BigDecimal.ONE) > 0) {
                throw new BadRequestException("Giảm theo % phải nằm trong khoảng 0–100%.");
            }
            if (c.maxDiscountAmount() == null || c.maxDiscountAmount().signum() <= 0) {
                throw new BadRequestException("Giảm theo % bắt buộc có mức giảm tối đa lớn hơn 0.");
            }
        }
        if (c.triggerType() == TriggerType.ORDER_MILESTONE) {
            if (c.requiredCompletedOrders() == null || c.requiredCompletedOrders() < 1) {
                throw new BadRequestException("Số đơn hoàn thành cần đạt phải từ 1 trở lên.");
            }
            if (c.countingWindow() == null) {
                throw new BadRequestException("Hãy chọn khoảng thời gian đếm đơn.");
            }
        }
        if (c.requiredCompletedOrders() != null && c.requiredCompletedOrders() < 1) {
            throw new BadRequestException("Số đơn hoàn thành cần đạt phải từ 1 trở lên.");
        }
        if (c.countingWindow() == CountingWindow.LAST_N_DAYS && (c.windowDays() == null || c.windowDays() < 1)) {
            throw new BadRequestException("Số ngày gần nhất để đếm đơn phải từ 1 trở lên.");
        }
        if (c.maxPerEnterprise() < 1) {
            throw new BadRequestException("Số voucher tối đa mỗi doanh nghiệp phải từ 1 trở lên.");
        }
        if (c.totalQuota() != null && c.totalQuota() < 1) {
            throw new BadRequestException("Tổng số voucher phải từ 1 trở lên (để trống nếu không giới hạn).");
        }
        if (c.budgetAmount() != null && c.budgetAmount().compareTo(c.voucherFaceValue()) < 0) {
            throw new BadRequestException("Ngân sách phải đủ cho ít nhất một voucher.");
        }
        if (c.minCountedBaseFee().signum() < 0 || c.minOrderBaseFee().signum() < 0) {
            throw new BadRequestException("Mức cước tối thiểu không được âm.");
        }
        if (c.endsAt() != null && !c.endsAt().isAfter(c.startsAt())) {
            throw new BadRequestException("Ngày kết thúc phải sau ngày bắt đầu.");
        }
        if (c.voucherValidDays() < 1) {
            throw new BadRequestException("Hạn dùng voucher phải từ 1 ngày trở lên.");
        }
        if (c.voucherExpiresAt() != null && !c.voucherExpiresAt().isAfter(c.startsAt())) {
            throw new BadRequestException("Ngày hết hạn voucher phải sau ngày bắt đầu chương trình.");
        }
        if (c.eligibleTiers() != null && !TIERS.containsAll(c.eligibleTiers())) {
            throw new BadRequestException("Hạng thành viên không hợp lệ.");
        }
        if (c.serviceTypes() != null && !SERVICES.containsAll(c.serviceTypes())) {
            throw new BadRequestException("Loại dịch vụ không hợp lệ.");
        }
    }

    private PromotionCampaign updateLocked(PromotionCampaign c, PromotionCampaignRequest r) {
        Integer quota = r.getTotalQuota();
        if (c.totalQuota() != null && (quota == null ? false : quota < c.totalQuota())) {
            throw new BadRequestException("Chương trình đã phát voucher: chỉ được tăng tổng số voucher.");
        }
        if (c.totalQuota() == null && quota != null) {
            throw new BadRequestException("Chương trình đã phát voucher: không thể đặt giới hạn số voucher mới.");
        }
        BigDecimal budget = r.getBudgetAmount();
        if (c.budgetAmount() != null && budget != null && budget.compareTo(c.budgetAmount()) < 0) {
            throw new BadRequestException("Chương trình đã phát voucher: chỉ được tăng ngân sách.");
        }
        if (c.budgetAmount() == null && budget != null) {
            throw new BadRequestException("Chương trình đã phát voucher: không thể đặt ngân sách mới.");
        }
        LocalDateTime endsAt = VietnamTime.toUtc(r.getEndsAt());
        if (c.endsAt() == null && endsAt != null || c.endsAt() != null && endsAt != null && endsAt.isBefore(c.endsAt())) {
            throw new BadRequestException("Chương trình đã phát voucher: chỉ được lùi ngày kết thúc.");
        }
        String name = trim(r.getName());
        if (name == null || name.isEmpty() || name.length() > 120) {
            throw new BadRequestException("Tên chương trình không hợp lệ.");
        }
        return new PromotionCampaign(c.id(), name, trim(r.getDescription()), c.status(), c.triggerType(),
                c.requiredCompletedOrders(), c.countingWindow(), c.windowDays(), c.minCountedBaseFee(), c.repeatable(),
                c.eligibleTiers(), c.newEnterpriseOnly(), c.discountType(), c.discountValue(), c.maxDiscountAmount(),
                c.minOrderBaseFee(), c.serviceTypes(), quota == null ? c.totalQuota() : quota, c.maxPerEnterprise(),
                budget == null ? c.budgetAmount() : budget, c.issuedCount(), c.issuedValue(), c.startsAt(),
                endsAt == null ? c.endsAt() : endsAt, c.voucherValidDays(), c.voucherExpiresAt(),
                c.loyaltyMilestones(), c.minRedemptionRatio(), c.createdBy(), c.createdAt(), LocalDateTime.now());
    }

    private PromotionCampaign updateMonthly(PromotionCampaign c, PromotionCampaignRequest r) {
        List<PromotionCampaignRequest.Milestone> milestones = r.getLoyaltyMilestones();
        if (milestones == null || milestones.isEmpty()) {
            throw new BadRequestException("Cần ít nhất một mốc số đơn.");
        }
        Map<Integer, BigDecimal> sorted = new TreeMap<>();
        for (PromotionCampaignRequest.Milestone m : milestones) {
            if (m == null || m.getOrders() == null || m.getOrders() < 1 || m.getRate() == null
                    || m.getRate().signum() <= 0 || m.getRate().compareTo(BigDecimal.ONE) > 0) {
                throw new BadRequestException("Mỗi mốc cần số đơn từ 1 trở lên và tỉ lệ trong khoảng 0–100%.");
            }
            if (sorted.put(m.getOrders(), m.getRate()) != null) {
                throw new BadRequestException("Các mốc số đơn không được trùng nhau.");
            }
        }
        BigDecimal max = r.getMaxDiscountAmount();
        if (max == null || max.signum() <= 0) {
            throw new BadRequestException("Mức giảm tối đa phải lớn hơn 0.");
        }
        int validDays = r.getVoucherValidDays() == null ? c.voucherValidDays() : r.getVoucherValidDays();
        if (validDays < 1) {
            throw new BadRequestException("Hạn dùng voucher phải từ 1 ngày trở lên.");
        }
        BigDecimal ratio = r.getMinRedemptionRatio() == null ? c.minRedemptionRatio() : r.getMinRedemptionRatio();
        if (ratio == null || ratio.signum() <= 0 || ratio.compareTo(BigDecimal.ONE) > 0) {
            throw new BadRequestException("Tỉ lệ cước tối thiểu phải trong khoảng 0–100%.");
        }
        String name = trim(r.getName()) == null || trim(r.getName()).isEmpty() ? c.name() : trim(r.getName());
        String json;
        try {
            json = JSON.writeValueAsString(sorted.entrySet().stream()
                    .map(e -> Map.of("orders", e.getKey(), "rate", e.getValue())).toList());
        } catch (Exception e) {
            throw new BadRequestException("Mốc số đơn không hợp lệ.");
        }
        return new PromotionCampaign(c.id(), name, r.getDescription() == null ? c.description() : trim(r.getDescription()),
                c.status(), c.triggerType(), c.requiredCompletedOrders(), c.countingWindow(), c.windowDays(),
                c.minCountedBaseFee(), c.repeatable(), c.eligibleTiers(), c.newEnterpriseOnly(), c.discountType(),
                c.discountValue(), max, c.minOrderBaseFee(), c.serviceTypes(), c.totalQuota(), c.maxPerEnterprise(),
                c.budgetAmount(), c.issuedCount(), c.issuedValue(), c.startsAt(), c.endsAt(), validDays,
                c.voucherExpiresAt(), json, ratio, c.createdBy(), c.createdAt(), LocalDateTime.now());
    }

    private PromotionCampaignResponse toResponse(PromotionCampaign c) {
        PromotionCampaignRepository.Stats stats = campaigns.stats(c.id());
        return new PromotionCampaignResponse(c.id(), c.name(), c.description(), c.status().name(),
                c.triggerType().name(), c.requiredCompletedOrders(),
                c.countingWindow() == null ? null : c.countingWindow().name(), c.windowDays(), c.minCountedBaseFee(),
                c.repeatable(), c.eligibleTiers() == null ? List.of() : List.copyOf(c.eligibleTiers()),
                c.newEnterpriseOnly(), List.copyOf(campaigns.targets(c.id())), c.discountType().name(),
                c.discountValue(), c.maxDiscountAmount(), c.minOrderBaseFee(),
                c.serviceTypes() == null ? List.of() : List.copyOf(c.serviceTypes()), c.totalQuota(),
                c.maxPerEnterprise(), c.budgetAmount(), VietnamTime.toVietnam(c.startsAt()),
                VietnamTime.toVietnam(c.endsAt()), c.voucherValidDays(), VietnamTime.toVietnam(c.voucherExpiresAt()),
                milestones(c.loyaltyMilestones()), c.minRedemptionRatio(), c.issuedCount(),
                c.issuedValue(), stats.usedCount(), stats.usedAmount(), stats.availableCount(), stats.revokedCount(),
                stats.enterpriseCount(), c.triggerType() != TriggerType.MONTHLY_LOYALTY && locked(c),
                c.createdBy(), VietnamTime.toVietnam(c.createdAt()), VietnamTime.toVietnam(c.updatedAt()));
    }

    private static List<PromotionCampaignResponse.Milestone> milestones(String json) {
        if (json == null) {
            return List.of();
        }
        try {
            List<PromotionCampaignResponse.Milestone> result = new ArrayList<>();
            for (JsonNode node : JSON.readTree(json)) {
                result.add(new PromotionCampaignResponse.Milestone(node.get("orders").asInt(),
                        new BigDecimal(node.get("rate").asText())));
            }
            return result;
        } catch (Exception e) {
            return List.of();
        }
    }

    private static List<UUID> targetsOf(PromotionCampaignRequest r) {
        return r.getTargetEnterpriseIds() == null ? List.of()
                : r.getTargetEnterpriseIds().stream().filter(java.util.Objects::nonNull).distinct().toList();
    }

    private static <E extends Enum<E>> E parse(Class<E> type, String value, String label) {
        if (value == null || value.isBlank()) {
            throw new BadRequestException(label + " không được để trống.");
        }
        try {
            return Enum.valueOf(type, value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new BadRequestException(label + " không hợp lệ: " + value);
        }
    }

    private static Set<String> upper(List<String> values) {
        if (values == null) {
            return null;
        }
        Set<String> result = values.stream().filter(v -> v != null && !v.isBlank())
                .map(v -> v.trim().toUpperCase(Locale.ROOT))
                .collect(Collectors.toCollection(LinkedHashSet::new));
        return result.isEmpty() ? null : result;
    }

    private static String trim(String value) {
        return value == null ? null : value.trim();
    }

    private static BigDecimal orZero(BigDecimal value) {
        return value == null ? BigDecimal.ZERO : value;
    }
}
