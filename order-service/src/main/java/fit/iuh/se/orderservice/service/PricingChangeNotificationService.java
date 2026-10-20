package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent;
import fit.iuh.se.orderservice.entities.DriverTier;
import fit.iuh.se.orderservice.entities.EnterpriseTier;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.repositories.DriverTierRepository;
import fit.iuh.se.orderservice.repositories.EnterpriseTierRepository;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Audience;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Content;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyNoticeComposer;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpMethod;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestTemplate;

import java.time.OffsetDateTime;
import java.util.*;
import java.util.function.Function;

/**
 * Gửi thông báo đổi bảng giá cước (ai-routing) và đổi ưu đãi & phí theo hạng
 * (FeePolicyService) cho mọi doanh nghiệp không bị khoá và mọi tài xế đã duyệt
 * hồ sơ, nội dung theo hạng của từng người.
 *
 * Người nhận lấy từ iam (doanh nghiệp) và fleet (tài xế); hạng lấy ở bảng
 * enterprise_tiers / driver_tiers của service này (chưa xét hạng = hạng thấp nhất);
 * mức ưu đãi / phí của hạng lấy từ chính sách phí hiệu lực tại ngày áp dụng.
 * Mỗi nhóm (loại × hạng) một nội dung, chia lô {@value #BATCH_SIZE} người, phát
 * {@code notification.broadcast}: notification-service lo chuông + push (email
 * chưa làm, sẽ bổ sung sau). Mọi lô của một mốc dùng chung broadcastId nên bên nhận chống trùng theo
 * (broadcastId, userId) — event bị giao lại cũng không ai nhận hai lần.
 */
@Slf4j
@Service
public class PricingChangeNotificationService {

    public static final String NOTIFICATION_BROADCAST_ROUTING_KEY = "notification.broadcast";
    static final int BATCH_SIZE = 200;

    private final RestTemplate restTemplate;
    private final RabbitTemplate rabbitTemplate;
    private final EnterpriseTierRepository enterpriseTierRepository;
    private final DriverTierRepository driverTierRepository;
    private final TierPolicy tierPolicy;
    private final FeePolicyService feePolicyService;
    private final String iamServiceUrl;
    private final String fleetServiceUrl;

    public PricingChangeNotificationService(
            RestTemplate restTemplate,
            RabbitTemplate rabbitTemplate,
            EnterpriseTierRepository enterpriseTierRepository,
            DriverTierRepository driverTierRepository,
            TierPolicy tierPolicy,
            FeePolicyService feePolicyService,
            @Value("${iam-service.url:http://localhost:8081}") String iamServiceUrl,
            @Value("${fleet-service.url:http://localhost:8082}") String fleetServiceUrl) {
        this.restTemplate = restTemplate;
        this.rabbitTemplate = rabbitTemplate;
        this.enterpriseTierRepository = enterpriseTierRepository;
        this.driverTierRepository = driverTierRepository;
        this.tierPolicy = tierPolicy;
        this.feePolicyService = feePolicyService;
        this.iamServiceUrl = iamServiceUrl;
        this.fleetServiceUrl = fleetServiceUrl;
    }

    /** Một nhóm người nhận cùng nội dung (loại người dùng × hạng). */
    record Group(Audience audience, MembershipTier tier, List<UUID> userIds) {}

    /** Đổi bảng giá cước: ví dụ giá theo mức ưu đãi / phí của hạng tại ngày áp dụng. */
    public void notify(PricingChangeNoticeEvent event) {
        if (event == null || event.getScheduleId() == null || event.getStage() == null) {
            log.warn("[PRICING] Bỏ qua event đổi giá thiếu scheduleId/stage: {}", event);
            return;
        }
        FeePolicy policy = feePolicyService.policyAt(parseInstant(event.getEffectiveAt()));
        int recipients = broadcast("pricing:" + event.getScheduleId() + ":" + event.getStage(),
                group -> PricingChangeNoticeComposer.compose(event, group.audience(), group.tier().getLabel(),
                        group.audience() == Audience.BUSINESS
                                ? policy.discountRate(group.tier())
                                : policy.platformFeeRate(group.tier())),
                data("PRICING", event.getStage(), event.getScheduleId(), event.getEffectiveAt()));
        log.info("[PRICING] Mốc {} của lịch {}: đã gửi thông báo cho {} người.",
                event.getStage(), event.getScheduleId(), recipients);
    }

    /** Đổi ưu đãi & phí theo hạng (một mốc của một lịch FeePolicyService). */
    public void notifyFeePolicy(FeePolicyService.Schedule schedule, String stage) {
        int recipients = broadcast("fee-policy:" + schedule.id() + ":" + stage,
                group -> FeePolicyNoticeComposer.compose(schedule, stage, group.audience(), group.tier()),
                data("FEE_POLICY", stage, schedule.id().toString(), schedule.effectiveAt().toString()));
        log.info("[FEE-POLICY] Mốc {} của lịch {}: đã gửi thông báo cho {} người.", stage, schedule.id(), recipients);
    }

    /**
     * Lấy người nhận, soạn nội dung cho từng nhóm, phát theo lô. Lấy đủ cả hai danh
     * sách trước khi gửi: lỗi giữa chừng thì không ai nhận nửa vời.
     */
    private int broadcast(String broadcastId, Function<Group, Content> compose, Map<String, Object> data) {
        List<Map<String, Object>> businesses = fetch(iamServiceUrl + "/v1/auth/internal/notification-recipients/businesses");
        List<Map<String, Object>> drivers = fetch(fleetServiceUrl + "/api/v1/drivers/notification-recipients");
        List<Group> groups = new ArrayList<>();
        groups.addAll(businessGroups(businesses));
        groups.addAll(driverGroups(drivers));

        int recipients = 0;
        for (Group group : groups) {
            Content content = compose.apply(group);
            Map<String, Object> groupData = new LinkedHashMap<>(data);
            if (group.audience() == Audience.BUSINESS) {
                groupData.put("href", businessHref(data.get("scope")));
            } else {
                // App tài xế: màn "Bảng giá cước"; mục cần cuộn tới suy từ data.scope.
                groupData.put("screen", "Pricing");
            }
            for (int start = 0; start < group.userIds().size(); start += BATCH_SIZE) {
                List<UUID> batch = group.userIds().subList(start, Math.min(start + BATCH_SIZE, group.userIds().size()));
                rabbitTemplate.convertAndSend(RabbitMQConfig.EXCHANGE_NAME, NOTIFICATION_BROADCAST_ROUTING_KEY,
                        payload(broadcastId, batch, content, groupData));
                recipients += batch.size();
            }
        }
        return recipients;
    }

    List<Group> businessGroups(List<Map<String, Object>> recipients) {
        Map<UUID, UUID> userByEnterprise = new LinkedHashMap<>();
        List<UUID> withoutEnterprise = new ArrayList<>();
        for (Map<String, Object> row : recipients) {
            UUID userId = uuid(row.get("userId"));
            if (userId == null) {
                continue;
            }
            UUID enterpriseId = uuid(row.get("enterpriseId"));
            if (enterpriseId == null) {
                withoutEnterprise.add(userId);
            } else {
                userByEnterprise.put(enterpriseId, userId);
            }
        }
        Map<UUID, EnterpriseTier> tiers = new HashMap<>();
        enterpriseTierRepository.findAllById(userByEnterprise.keySet()).forEach(tier -> tiers.put(tier.getEnterpriseId(), tier));

        MembershipTier lowest = tierPolicy.lowestEnterpriseLevel().getTier();
        Map<MembershipTier, List<UUID>> members = new EnumMap<>(MembershipTier.class);
        userByEnterprise.forEach((enterpriseId, userId) -> {
            EnterpriseTier tier = tiers.get(enterpriseId);
            members.computeIfAbsent(tier == null ? lowest : tier.getTier(), ignored -> new ArrayList<>()).add(userId);
        });
        if (!withoutEnterprise.isEmpty()) {
            members.computeIfAbsent(lowest, ignored -> new ArrayList<>()).addAll(withoutEnterprise);
        }
        List<Group> groups = new ArrayList<>();
        members.forEach((level, users) -> groups.add(new Group(Audience.BUSINESS, level, users)));
        return groups;
    }

    List<Group> driverGroups(List<Map<String, Object>> recipients) {
        Map<UUID, UUID> userByDriver = new LinkedHashMap<>();
        for (Map<String, Object> row : recipients) {
            UUID driverId = uuid(row.get("driverId"));
            UUID userId = uuid(row.get("userId"));
            if (driverId != null && userId != null) {
                userByDriver.put(driverId, userId);
            }
        }
        Map<UUID, DriverTier> tiers = new HashMap<>();
        driverTierRepository.findAllById(userByDriver.keySet()).forEach(tier -> tiers.put(tier.getDriverId(), tier));

        MembershipTier lowest = tierPolicy.lowestDriverLevel().getTier();
        Map<MembershipTier, List<UUID>> members = new EnumMap<>(MembershipTier.class);
        userByDriver.forEach((driverId, userId) -> {
            DriverTier tier = tiers.get(driverId);
            members.computeIfAbsent(tier == null ? lowest : tier.getTier(), ignored -> new ArrayList<>()).add(userId);
        });
        List<Group> groups = new ArrayList<>();
        members.forEach((level, users) -> groups.add(new Group(Audience.DRIVER, level, users)));
        return groups;
    }

    /** Trang bảng giá của doanh nghiệp, cuộn tới đúng mục của thông báo (bảng giá / ưu đãi theo hạng). */
    static String businessHref(Object scope) {
        return "FEE_POLICY".equals(scope) ? "/dashboard/pricing#uu-dai-hang" : "/dashboard/pricing#bang-gia";
    }

    private static Map<String, Object> data(String scope, String stage, String scheduleId, String effectiveAt) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("kind", "PRICING_CHANGE");
        data.put("scope", scope);
        data.put("stage", stage);
        data.put("scheduleId", scheduleId);
        data.put("effectiveAt", effectiveAt);
        return data;
    }

    private static Map<String, Object> payload(String broadcastId, List<UUID> userIds, Content content,
                                               Map<String, Object> data) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("broadcastId", broadcastId);
        payload.put("userIds", userIds.stream().map(UUID::toString).toList());
        payload.put("title", content.title());
        payload.put("body", content.body());
        payload.put("detail", content.detail());
        payload.put("type", "PRICING_CHANGE");
        payload.put("data", data);
        return payload;
    }

    private static OffsetDateTime parseInstant(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return OffsetDateTime.parse(value.replace("Z", "+00:00"));
        } catch (RuntimeException error) {
            return null;
        }
    }

    private List<Map<String, Object>> fetch(String url) {
        List<Map<String, Object>> body = restTemplate.exchange(
                url, HttpMethod.GET, null, new ParameterizedTypeReference<List<Map<String, Object>>>() {}).getBody();
        return body == null ? List.of() : body;
    }

    private static UUID uuid(Object value) {
        if (value == null) {
            return null;
        }
        try {
            return UUID.fromString(String.valueOf(value));
        } catch (IllegalArgumentException error) {
            return null;
        }
    }
}
