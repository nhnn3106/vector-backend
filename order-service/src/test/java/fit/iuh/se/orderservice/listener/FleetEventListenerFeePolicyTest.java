package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.service.TierService;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Phí hoàn của đơn theo chính sách phí chốt lúc tạo đơn (fee_policy_id), không theo mức hiện hành. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class FleetEventListenerFeePolicyTest {

    @Mock private TierService tierService;
    @InjectMocks private FleetEventListener listener;

    @Test
    void returnFeeFollowsThePolicyPinnedOnTheOrder() {
        FeePolicyService feePolicyService = mock(FeePolicyService.class);
        FeePolicy defaults = new FeePolicyService(null, new TierProperties(), new BigDecimal("0.5"), 30, 7).defaults();
        Map<String, Object> json = new LinkedHashMap<>(defaults.toJson());
        json.put("returnFeeRate", "0.4");
        UUID policyId = UUID.randomUUID();
        when(feePolicyService.policyFor(policyId)).thenReturn(FeePolicy.fromJson(json));
        ReflectionTestUtils.setField(listener, "returnFeeRate", new BigDecimal("0.5"));
        ReflectionTestUtils.setField(listener, "feePolicyService", feePolicyService);

        Order pinned = new Order();
        pinned.setFeePolicyId(policyId);
        Order legacy = new Order();

        assertThat(listener.returnFeeFor(pinned, new BigDecimal("30000"))).isEqualByComparingTo("12000");
        assertThat(listener.returnFeeFor(legacy, new BigDecimal("30000"))).isEqualByComparingTo("15000");
        assertThat(listener.returnFeeFor(new BigDecimal("30000"))).isEqualByComparingTo("15000");
    }
}
