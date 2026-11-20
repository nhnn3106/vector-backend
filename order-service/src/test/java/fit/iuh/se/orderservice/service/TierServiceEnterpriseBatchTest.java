package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.entities.EnterpriseTier;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.repositories.*;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.math.BigDecimal;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** T8 / MT 8.3: recomputeEnterprises gom saveAll một lần, giữ thứ tự dòng. */
class TierServiceEnterpriseBatchTest {
    @Test
    @SuppressWarnings("unchecked")
    void enterpriseTiersAreSavedInOneBatchInRowOrder() {
        TierProperties properties = new TierProperties();
        OrderRepository orders = mock(OrderRepository.class);
        EnterpriseTierRepository enterpriseTiers = mock(EnterpriseTierRepository.class);
        DriverTierRepository driverTiers = mock(DriverTierRepository.class);
        DriverRatingRepository ratings = mock(DriverRatingRepository.class);
        DriverDeliveryOutcomeRepository outcomes = mock(DriverDeliveryOutcomeRepository.class);
        FeePolicyService feePolicyService = mock(FeePolicyService.class);
        Map<MembershipTier, BigDecimal> rates = new EnumMap<>(MembershipTier.class);
        for (MembershipTier tier : MembershipTier.values()) rates.put(tier, new BigDecimal("0.01"));
        when(feePolicyService.current()).thenReturn(new FeePolicyService.Effective(null,
                new FeePolicy(rates, rates, new BigDecimal("0.5"))));

        UUID e1 = UUID.randomUUID(), e2 = UUID.randomUUID(), e3 = UUID.randomUUID();
        UUID u1 = UUID.randomUUID(), u2 = UUID.randomUUID(), u3 = UUID.randomUUID();
        when(orders.countDeliveredOrdersByEnterpriseSince(any())).thenReturn(List.of(
                new Object[]{e1, u1, 3L}, new Object[]{e2, u2, null}, new Object[]{e3, u3, 500L}));
        when(driverTiers.findAll()).thenReturn(List.of());
        when(ratings.findDistinctDriverIds()).thenReturn(List.of());
        when(outcomes.findDistinctDriverIds()).thenReturn(List.of());

        TierService service = new TierService(properties, new TierPolicy(properties), ratings, outcomes,
                driverTiers, enterpriseTiers, orders, feePolicyService);
        TierService.RecomputeSummary summary = service.recomputeAll();

        assertEquals(3, summary.enterprises());
        ArgumentCaptor<List<EnterpriseTier>> captor = ArgumentCaptor.forClass(List.class);
        verify(enterpriseTiers, times(1)).saveAll(captor.capture());
        verify(enterpriseTiers, never()).save(any());
        assertEquals(List.of(e1, e2, e3), captor.getValue().stream().map(EnterpriseTier::getEnterpriseId).toList());
        assertEquals(List.of(3, 0, 500), captor.getValue().stream().map(EnterpriseTier::getDeliveredOrders).toList());
        // Không có tài xế nào thì không nạp lô nào.
        verify(ratings, never()).findLatestStarsPerDriver(any(), anyInt());
        verify(outcomes, never()).findByDriverIdInAndCompletedAtAfter(any(), any());
    }
}
