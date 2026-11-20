package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.config.TierProperties.DriverLevel;
import fit.iuh.se.orderservice.config.TierProperties.EnterpriseLevel;
import fit.iuh.se.orderservice.dto.response.DriverTierResponse;
import fit.iuh.se.orderservice.dto.response.EnterpriseTierResponse;
import fit.iuh.se.orderservice.entities.DriverDeliveryOutcome;
import fit.iuh.se.orderservice.entities.DriverTier;
import fit.iuh.se.orderservice.entities.EnterpriseTier;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.repositories.DriverDeliveryOutcomeRepository;
import fit.iuh.se.orderservice.repositories.DriverRatingRepository;
import fit.iuh.se.orderservice.repositories.DriverTierRepository;
import fit.iuh.se.orderservice.repositories.EnterpriseTierRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Xét hạng thành viên mỗi tuần và tra hạng / quyền lợi hiện hành.
 * Hạng là ảnh chụp: giữa hai lần xét, điểm sao và hạng hiển thị không đổi dù
 * có thêm đánh giá mới.
 *
 * <p>Mức giảm cước / phí nền tảng của từng hạng lấy từ chính sách phí
 * ({@link FeePolicyService}, admin hẹn đổi trên web) chứ không từ cột tỉ lệ chép
 * vào bảng hạng lúc xét — cột đó chỉ còn để tham khảo.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class TierService {
    private final TierProperties properties;
    private final TierPolicy policy;
    private final DriverRatingRepository ratingRepository;
    private final DriverDeliveryOutcomeRepository outcomeRepository;
    private final DriverTierRepository driverTierRepository;
    private final EnterpriseTierRepository enterpriseTierRepository;
    private final OrderRepository orderRepository;
    private final FeePolicyService feePolicyService;

    private static final int LOAD_CHUNK = 1000;

    public record RecomputeSummary(
            int drivers,
            int enterprises,
            // Trả kèm Z như các DTO khác (xem UtcTimestamps) — thiếu thì client hiểu nhầm là giờ địa phương.
            @com.fasterxml.jackson.annotation.JsonFormat(
                    shape = com.fasterxml.jackson.annotation.JsonFormat.Shape.STRING,
                    pattern = fit.iuh.se.orderservice.config.UtcTimestamps.PATTERN)
            LocalDateTime evaluatedAt) {
    }

    /** 02:00 sáng thứ Hai giờ Việt Nam. */
    @Scheduled(cron = "${tier.recompute-cron:0 0 2 * * MON}", zone = "Asia/Ho_Chi_Minh")
    public void scheduledRecompute() {
        try {
            RecomputeSummary summary = recomputeAll();
            log.info("Weekly tier evaluation done: {} driver(s), {} enterprise(s).",
                    summary.drivers(), summary.enterprises());
        } catch (Exception e) {
            log.error("Weekly tier evaluation failed: {}", e.getMessage(), e);
        }
    }

    /**
     * Lần deploy đầu tiên chưa có ảnh chụp nào — chạy luôn thay vì để mọi người
     * đứng hạng mặc định tới tận thứ Hai tuần sau.
     */
    @EventListener(ApplicationReadyEvent.class)
    public void recomputeOnFirstStart() {
        warnIfPlatformCanLoseMoney();
        try {
            if (driverTierRepository.count() == 0 && enterpriseTierRepository.count() == 0) {
                recomputeAll();
            }
        } catch (Exception e) {
            log.warn("Initial tier evaluation skipped: {}", e.getMessage());
        }
    }

    /**
     * Tài xế được trả trên cước gốc (nền tảng chịu ưu đãi doanh nghiệp). Nếu
     * ưu đãi cao nhất vượt phí nền tảng thấp nhất, một đơn giữa hai hạng cao
     * nhất sẽ lỗ — payment-service tự nâng phí để không lỗ, nhưng tài xế sẽ thấy
     * phí khác bảng. Chỉ cảnh báo, không chặn khởi động.
     */
    void warnIfPlatformCanLoseMoney() {
        BigDecimal maxDiscount = properties.getEnterprise().getLevels().stream()
                .map(EnterpriseLevel::getDiscountRate).max(BigDecimal::compareTo).orElse(BigDecimal.ZERO);
        BigDecimal minFee = properties.getDriver().getLevels().stream()
                .map(DriverLevel::getPlatformFeeRate).min(BigDecimal::compareTo).orElse(BigDecimal.ZERO);
        if (maxDiscount.compareTo(minFee) > 0) {
            log.warn("Bảng hạng cho phép ưu đãi doanh nghiệp {} > phí nền tảng thấp nhất {}: đơn giữa hai hạng cao nhất "
                    + "sẽ bị nâng phí để nền tảng không lỗ (xem CashflowAllocationService).", maxDiscount, minFee);
        }
    }

    @Transactional
    public RecomputeSummary recomputeAll() {
        LocalDateTime evaluatedAt = LocalDateTime.now();
        int drivers = recomputeDrivers(evaluatedAt);
        int enterprises = recomputeEnterprises(evaluatedAt);
        return new RecomputeSummary(drivers, enterprises, evaluatedAt);
    }

    private int recomputeDrivers(LocalDateTime evaluatedAt) {
        TierProperties.Driver config = properties.getDriver();
        // Kể cả tài xế đã có hạng nhưng không còn hoạt động — để hạ hạng được.
        Set<UUID> driverIds = new LinkedHashSet<>();
        driverTierRepository.findAll().forEach(tier -> driverIds.add(tier.getDriverId()));
        driverIds.addAll(ratingRepository.findDistinctDriverIds());
        driverIds.addAll(outcomeRepository.findDistinctDriverIds());

        // Bảng kết quả giao lưu giờ UTC (xem DeliveryOutcomeService).
        LocalDateTime outcomeSince = LocalDateTime.now(ZoneOffset.UTC).minusDays(config.getOutcomeWindowDays());
        FeePolicy fees = feePolicyService.current().policy();
        // Nạp theo lô (thay vì 2 query cho mỗi tài xế). Mỗi lô tối đa LOAD_CHUNK id để không vượt giới hạn tham số JDBC.
        Map<UUID, List<Integer>> starsByDriver = new HashMap<>();
        Map<UUID, List<DriverDeliveryOutcome>> outcomesByDriver = new HashMap<>();
        List<UUID> idList = new ArrayList<>(driverIds);
        for (int from = 0; from < idList.size(); from += LOAD_CHUNK) {
            List<UUID> chunk = idList.subList(from, Math.min(from + LOAD_CHUNK, idList.size()));
            for (Object[] row : ratingRepository.findLatestStarsPerDriver(chunk, config.getRatingWindow())) {
                starsByDriver.computeIfAbsent((UUID) row[0], k -> new ArrayList<>()).add(((Number) row[1]).intValue());
            }
            for (DriverDeliveryOutcome outcome : outcomeRepository.findByDriverIdInAndCompletedAtAfter(chunk, outcomeSince)) {
                outcomesByDriver.computeIfAbsent(outcome.getDriverId(), k -> new ArrayList<>()).add(outcome);
            }
        }

        List<DriverTier> tiers = new ArrayList<>(driverIds.size());
        for (UUID driverId : driverIds) {
            List<Integer> ratings = starsByDriver.getOrDefault(driverId, List.of());
            List<DriverDeliveryOutcome> outcomes = outcomesByDriver.getOrDefault(driverId, List.of());

            long sumStars = ratings.stream().mapToLong(Integer::longValue).sum();
            int success = (int) outcomes.stream().filter(o -> DriverDeliveryOutcome.SUCCESS.equals(o.getOutcome())).count();
            int failed = outcomes.size() - success;
            int timed = (int) outcomes.stream().filter(o -> o.getOnTime() != null).count();
            int onTime = (int) outcomes.stream().filter(o -> Boolean.TRUE.equals(o.getOnTime())).count();

            TierPolicy.DriverEvaluation evaluation = policy.evaluateDriver(
                    new TierPolicy.DriverStats(sumStars, ratings.size(), success, failed, onTime, timed));
            tiers.add(DriverTier.builder()
                    .driverId(driverId)
                    .tier(evaluation.tier())
                    .avgRating(evaluation.avgRating())
                    .ratingCount(ratings.size())
                    .successRate(evaluation.successRate())
                    .onTimeRate(evaluation.onTimeRate())
                    .deliveryCount(evaluation.deliveryCount())
                    .platformFeeRate(fees.platformFeeRate(evaluation.tier()))
                    .evaluatedAt(evaluatedAt)
                    .build());
        }
        driverTierRepository.saveAll(tiers);
        return driverIds.size();
    }

    private int recomputeEnterprises(LocalDateTime evaluatedAt) {
        LocalDateTime since = evaluatedAt.minusDays(properties.getEnterprise().getWindowDays());
        List<Object[]> rows = orderRepository.countDeliveredOrdersByEnterpriseSince(since);
        FeePolicy fees = feePolicyService.current().policy();
        List<EnterpriseTier> tiers = new ArrayList<>(rows.size());
        for (Object[] row : rows) {
            UUID enterpriseId = (UUID) row[0];
            UUID ownerUserId = (UUID) row[1];
            int delivered = row[2] == null ? 0 : ((Number) row[2]).intValue();
            EnterpriseLevel level = policy.evaluateEnterprise(delivered);
            tiers.add(EnterpriseTier.builder()
                    .enterpriseId(enterpriseId)
                    .ownerUserId(ownerUserId)
                    .tier(level.getTier())
                    .deliveredOrders(delivered)
                    .discountRate(fees.discountRate(level.getTier()))
                    .evaluatedAt(evaluatedAt)
                    .build());
        }
        enterpriseTierRepository.saveAll(tiers);
        return rows.size();
    }

    // ------------------------------------------------------------------ tra cứu

    /**
     * Phí nền tảng cho một lần tất toán: hạng hiện hành của tài xế (chưa xét =
     * hạng thấp nhất) theo chính sách phí đang áp dụng. Dùng cho đơn tạo trước khi
     * có chính sách phí theo đơn; đơn mới dùng {@link #platformFeeRateFor(UUID, UUID)}.
     */
    public BigDecimal platformFeeRateFor(UUID driverId) {
        return feePolicyService.current().policy().platformFeeRate(driverTierOf(driverId));
    }

    /** Phí nền tảng theo chính sách phí lưu trên đơn lúc tạo (null = mặc định) và hạng hiện hành của tài xế. */
    public BigDecimal platformFeeRateFor(UUID driverId, UUID feePolicyId) {
        return feePolicyService.policyFor(feePolicyId).platformFeeRate(driverTierOf(driverId));
    }

    /** Tỉ lệ giảm cước theo hạng doanh nghiệp, theo chính sách phí đang áp dụng. */
    public BigDecimal discountRateForEnterprise(UUID enterpriseId) {
        return feePolicyService.current().policy().discountRate(enterpriseTierOf(enterpriseId));
    }

    public MembershipTier enterpriseTierOf(UUID enterpriseId) {
        if (enterpriseId == null) {
            return policy.lowestEnterpriseLevel().getTier();
        }
        return enterpriseTierRepository.findById(enterpriseId)
                .map(EnterpriseTier::getTier)
                .orElse(policy.lowestEnterpriseLevel().getTier());
    }

    public MembershipTier driverTierOf(UUID driverId) {
        if (driverId == null) {
            return policy.lowestDriverLevel().getTier();
        }
        return driverTierRepository.findById(driverId)
                .map(DriverTier::getTier)
                .orElse(policy.lowestDriverLevel().getTier());
    }

    public Optional<EnterpriseTier> enterpriseTierForOwner(UUID ownerUserId) {
        return ownerUserId == null ? Optional.empty() : enterpriseTierRepository.findFirstByOwnerUserId(ownerUserId);
    }

    public DriverTierResponse driverTier(UUID driverId) {
        return driverTierRepository.findById(driverId)
                .map(this::toResponse)
                .orElseGet(() -> defaultDriverTier(driverId));
    }

    public List<DriverTierResponse> driverTiers(List<UUID> driverIds) {
        Map<UUID, DriverTier> known = new java.util.HashMap<>();
        driverTierRepository.findAllById(driverIds).forEach(tier -> known.put(tier.getDriverId(), tier));
        return driverIds.stream()
                .distinct()
                .map(id -> known.containsKey(id) ? toResponse(known.get(id)) : defaultDriverTier(id))
                .toList();
    }

    public EnterpriseTierResponse enterpriseTierByOwner(UUID ownerUserId) {
        return enterpriseTierForOwner(ownerUserId)
                .map(this::toResponse)
                .orElseGet(() -> {
                    EnterpriseLevel lowest = policy.lowestEnterpriseLevel();
                    return EnterpriseTierResponse.builder()
                            .tier(lowest.getTier())
                            .tierLabel(lowest.getTier().getLabel())
                            .deliveredOrders(0)
                            .windowDays(properties.getEnterprise().getWindowDays())
                            .discountRate(currentFees().discountRate(lowest.getTier()))
                            .nextTier(nextEnterprise(lowest.getTier()))
                            .build();
                });
    }

    private DriverTierResponse defaultDriverTier(UUID driverId) {
        DriverLevel lowest = policy.lowestDriverLevel();
        return DriverTierResponse.builder()
                .driverId(driverId)
                .tier(lowest.getTier())
                .tierLabel(lowest.getTier().getLabel())
                .avgRating(BigDecimal.valueOf(properties.getDriver().getPriorStars()).setScale(2, RoundingMode.HALF_UP))
                .ratingCount(0)
                .successRate(BigDecimal.ONE.setScale(4))
                .onTimeRate(BigDecimal.ONE.setScale(4))
                .deliveryCount(0)
                .windowDays(properties.getDriver().getOutcomeWindowDays())
                .platformFeeRate(currentFees().platformFeeRate(lowest.getTier()))
                .nextTier(nextDriver(lowest.getTier()))
                .build();
    }

    private DriverTierResponse toResponse(DriverTier tier) {
        return DriverTierResponse.builder()
                .driverId(tier.getDriverId())
                .tier(tier.getTier())
                .tierLabel(tier.getTier().getLabel())
                .avgRating(tier.getAvgRating())
                .ratingCount(tier.getRatingCount())
                .successRate(tier.getSuccessRate())
                .onTimeRate(tier.getOnTimeRate())
                .deliveryCount(tier.getDeliveryCount())
                .windowDays(properties.getDriver().getOutcomeWindowDays())
                .platformFeeRate(currentFees().platformFeeRate(tier.getTier()))
                .evaluatedAt(tier.getEvaluatedAt())
                .nextTier(nextDriver(tier.getTier()))
                .build();
    }

    private EnterpriseTierResponse toResponse(EnterpriseTier tier) {
        return EnterpriseTierResponse.builder()
                .enterpriseId(tier.getEnterpriseId())
                .tier(tier.getTier())
                .tierLabel(tier.getTier().getLabel())
                .deliveredOrders(tier.getDeliveredOrders())
                .windowDays(properties.getEnterprise().getWindowDays())
                .discountRate(currentFees().discountRate(tier.getTier()))
                .evaluatedAt(tier.getEvaluatedAt())
                .nextTier(nextEnterprise(tier.getTier()))
                .build();
    }

    private FeePolicy currentFees() {
        return feePolicyService.current().policy();
    }

    private DriverTierResponse.NextLevel nextDriver(MembershipTier current) {
        return policy.nextDriverLevel(current)
                .map(level -> DriverTierResponse.NextLevel.builder()
                        .tier(level.getTier())
                        .tierLabel(level.getTier().getLabel())
                        .minAvgRating(level.getMinAvgRating())
                        .minSuccessRate(level.getMinSuccessRate())
                        .minOnTimeRate(level.getMinOnTimeRate())
                        .minDeliveries(level.getMinDeliveries())
                        .platformFeeRate(currentFees().platformFeeRate(level.getTier()))
                        .build())
                .orElse(null);
    }

    private EnterpriseTierResponse.NextLevel nextEnterprise(MembershipTier current) {
        return policy.nextEnterpriseLevel(current)
                .map(level -> EnterpriseTierResponse.NextLevel.builder()
                        .tier(level.getTier())
                        .tierLabel(level.getTier().getLabel())
                        .minDeliveredOrders(level.getMinDeliveredOrders())
                        .discountRate(currentFees().discountRate(level.getTier()))
                        .build())
                .orElse(null);
    }
}
