package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.enums.MembershipTier;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.assertEquals;

class OrderServiceImplTierDiscountTest {

    @Test
    void theQuoteKeepsTheBaseFeeAndChargesTheDiscountedFee() {
        PricingQuoteResponse quote = PricingQuoteResponse.builder().shippingFee(new BigDecimal("51000")).build();

        OrderServiceImpl.applyTierDiscount(quote, new BigDecimal("0.05"), MembershipTier.VANG);

        assertEquals(0, new BigDecimal("51000").compareTo(quote.getBaseShippingFee()));
        assertEquals(0, new BigDecimal("2600").compareTo(quote.getTierDiscountAmount()));
        assertEquals(0, new BigDecimal("48400").compareTo(quote.getShippingFee()));
        assertEquals("Vàng", quote.getTierLabel());
    }

    @Test
    void noTierMeansNoDiscount() {
        PricingQuoteResponse quote = PricingQuoteResponse.builder().shippingFee(new BigDecimal("34000")).build();

        OrderServiceImpl.applyTierDiscount(quote, BigDecimal.ZERO, null);

        assertEquals(0, new BigDecimal("34000").compareTo(quote.getShippingFee()));
        assertEquals(0, BigDecimal.ZERO.compareTo(quote.getTierDiscountAmount()));
    }
}
