package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent;
import fit.iuh.se.orderservice.entities.DriverTier;
import fit.iuh.se.orderservice.entities.EnterpriseTier;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.repositories.DriverTierRepository;
import fit.iuh.se.orderservice.repositories.EnterpriseTierRepository;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class PricingChangeNotificationServiceTest {

    private final RestTemplate restTemplate = mock(RestTemplate.class);
    private final fit.iuh.se.orderservice.outbox.OutboxWriter outbox = mock(fit.iuh.se.orderservice.outbox.OutboxWriter.class);
    private final EnterpriseTierRepository enterpriseTiers = mock(EnterpriseTierRepository.class);
    private final DriverTierRepository driverTiers = mock(DriverTierRepository.class);
    private PricingChangeNotificationService service;

    private final UUID goldOwner = UUID.randomUUID();
    private final UUID goldEnterprise = UUID.randomUUID();
    private final UUID newOwner = UUID.randomUUID();
    private final UUID newEnterprise = UUID.randomUUID();
    private final UUID silverDriver = UUID.randomUUID();
    private final UUID silverDriverUser = UUID.randomUUID();
    private final UUID newDriver = UUID.randomUUID();
    private final UUID newDriverUser = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        TierProperties properties = new TierProperties();
        FeePolicyService feePolicy = mock(FeePolicyService.class);
        FeePolicy defaults = new FeePolicyService(null, properties, new BigDecimal("0.5"), 30, 7).defaults();
        when(feePolicy.policyAt(any())).thenReturn(defaults);
        service = new PricingChangeNotificationService(
                fit.iuh.se.orderservice.client.TestGateways.iam(restTemplate, "http://iam"),
                fit.iuh.se.orderservice.client.TestGateways.fleet(restTemplate, "http://fleet", ""),
                outbox, enterpriseTiers, driverTiers, new TierPolicy(properties), feePolicy);
        when(enterpriseTiers.findAllById(any())).thenReturn(List.of(EnterpriseTier.builder()
                .enterpriseId(goldEnterprise).ownerUserId(goldOwner).tier(MembershipTier.VANG)
                .discountRate(new BigDecimal("0.05")).build()));
        when(driverTiers.findAllById(any())).thenReturn(List.of(DriverTier.builder()
                .driverId(silverDriver).tier(MembershipTier.BAC).platformFeeRate(new BigDecimal("0.09")).build()));
    }

    @SuppressWarnings("unchecked")
    private void recipients(List<Map<String, Object>> businesses, List<Map<String, Object>> drivers) {
        when(restTemplate.exchange(eq("http://iam/v1/auth/internal/notification-recipients/businesses"),
                eq(HttpMethod.GET), isNull(), any(ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(businesses));
        when(restTemplate.exchange(eq("http://fleet/api/v1/drivers/notification-recipients"),
                eq(HttpMethod.GET), isNull(), any(ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(drivers));
    }

    private static PricingChangeNoticeEvent event() {
        return PricingChangeNoticeEvent.builder()
                .eventId("s1:SCHEDULED").stage("SCHEDULED").scheduleId("s1").action("UPDATE")
                .effectiveAt("2026-11-12T17:00:00Z").reason("Giá nhiên liệu tăng")
                .changes(List.of(new PricingChangeNoticeEvent.Change("ratePerKm", "Đơn giá mỗi km", 2000, 3000)))
                .samples(List.of(new PricingChangeNoticeEvent.Sample("Tuyến 8 km", 8.0, "STANDARD", 11, 26000L, 34000L)))
                .build();
    }

    @Test
    @SuppressWarnings("unchecked")
    void everyRecipientGetsTheContentOfTheirOwnTier() {
        recipients(
                List.of(Map.of("userId", goldOwner.toString(), "enterpriseId", goldEnterprise.toString()),
                        Map.of("userId", newOwner.toString(), "enterpriseId", newEnterprise.toString())),
                List.of(Map.of("driverId", silverDriver.toString(), "userId", silverDriverUser.toString()),
                        Map.of("driverId", newDriver.toString(), "userId", newDriverUser.toString())));

        service.notify(event());

        ArgumentCaptor<Object> payloads = ArgumentCaptor.forClass(Object.class);
        verify(outbox, times(4)).enqueue(isNull(), eq("NotificationBroadcast"), eq(RabbitMQConfig.EXCHANGE_NAME),
                eq("notification.broadcast"), payloads.capture());
        Map<String, Map<String, Object>> byUser = new HashMap<>();
        for (Object raw : payloads.getAllValues()) {
            Map<String, Object> payload = (Map<String, Object>) raw;
            assertThat(payload.get("broadcastId")).isEqualTo("pricing:s1:SCHEDULED");
            for (String userId : (List<String>) payload.get("userIds")) {
                byUser.put(userId, payload);
            }
        }
        assertThat(byUser).hasSize(4);
        assertThat((String) byUser.get(goldOwner.toString()).get("detail")).contains("hạng Vàng, giảm 5% cước");
        assertThat((String) byUser.get(newOwner.toString()).get("detail")).contains("hạng Đồng)");
        assertThat((String) byUser.get(silverDriverUser.toString()).get("detail")).contains("hạng Bạc, phí nền tảng 9%");
        assertThat((String) byUser.get(newDriverUser.toString()).get("detail")).contains("hạng Đồng, phí nền tảng 10%");
        assertThat(((Map<String, Object>) byUser.get(goldOwner.toString()).get("data")).get("href"))
                .isEqualTo("/dashboard/pricing#bang-gia");
        Map<String, Object> driverData = (Map<String, Object>) byUser.get(silverDriverUser.toString()).get("data");
        assertThat(driverData).containsEntry("screen", "Pricing").containsEntry("scope", "PRICING")
                .doesNotContainKey("href");
    }

    @Test
    void feePolicyNoticesOpenTheTierSectionOfTheBusinessPricingPage() {
        assertThat(PricingChangeNotificationService.businessHref("FEE_POLICY")).isEqualTo("/dashboard/pricing#uu-dai-hang");
        assertThat(PricingChangeNotificationService.businessHref("PRICING")).isEqualTo("/dashboard/pricing#bang-gia");
    }

    @Test
    @SuppressWarnings("unchecked")
    void nothingIsSentWhenARecipientSourceIsDown() {
        when(restTemplate.exchange(eq("http://iam/v1/auth/internal/notification-recipients/businesses"),
                eq(HttpMethod.GET), isNull(), any(ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(List.of(Map.of("userId", goldOwner.toString()))));
        when(restTemplate.exchange(eq("http://fleet/api/v1/drivers/notification-recipients"),
                eq(HttpMethod.GET), isNull(), any(ParameterizedTypeReference.class)))
                .thenThrow(new ResourceAccessException("fleet down"));

        assertThatThrownBy(() -> service.notify(event())).isInstanceOf(ResourceAccessException.class);
        verifyNoInteractions(outbox);
    }

    @Test
    void largeGroupsAreSplitIntoBatches() {
        List<Map<String, Object>> many = new ArrayList<>();
        for (int i = 0; i < PricingChangeNotificationService.BATCH_SIZE + 5; i++) {
            many.add(Map.of("userId", UUID.randomUUID().toString(), "enterpriseId", UUID.randomUUID().toString()));
        }
        recipients(many, List.of());

        service.notify(event());

        verify(outbox, times(2)).enqueue(isNull(), anyString(), anyString(), anyString(), any(Object.class));
    }
}
