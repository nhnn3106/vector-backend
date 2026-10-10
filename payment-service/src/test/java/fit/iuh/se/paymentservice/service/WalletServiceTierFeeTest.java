package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.math.BigDecimal;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Phí nền tảng theo hạng tài xế đi kèm event order.delivered. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class WalletServiceTierFeeTest {
    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private WalletKeyResolver walletKeyResolver;
    @Mock private CashflowAllocationService cashflowAllocationService;
    @Mock private CodSettlementService codSettlementService;
    @Mock private PlatformRevenueLedger platformRevenueLedger;
    @InjectMocks private WalletService walletService;

    @Test
    void theTripSplitIsRecordedInThePlatformRevenueLedger() {
        CashflowAllocationService.TripFareSplit split = new CashflowAllocationService.TripFareSplit(
                new BigDecimal("50000"), new BigDecimal("50000"), new BigDecimal("0.10"),
                new BigDecimal("45000"), BigDecimal.ZERO, new BigDecimal("5000"));
        when(cashflowAllocationService.processTripGrossEarnings(anyString(), anyString(), anyString(), any(), any()))
                .thenReturn(split);
        OrderDeliveredEvent delivered = event(new BigDecimal("0.10"));
        delivered.setBusinessUserId("biz-1");
        delivered.setServiceType("EXPRESS");

        walletService.settleOrderDelivery(delivered);

        verify(platformRevenueLedger).recordTrip(eq(fit.iuh.se.paymentservice.entity.PlatformRevenueKind.TRIP_FEE),
                eq(new PlatformRevenueLedger.TripContext("order-1", "ORD-1", "driver-1", "biz-1", "PREPAID", "EXPRESS")),
                eq(split), any());
    }

    @BeforeEach
    void setUp() {
        when(walletKeyResolver.canonical(anyString())).thenAnswer(invocation -> invocation.getArgument(0));
        when(walletRepository.findByUserId(anyString()))
                .thenReturn(Optional.of(Wallet.builder().userId("driver-1").balance(BigDecimal.ZERO).build()));
        when(transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(anyString(), any(), any()))
                .thenReturn(false);
    }

    private OrderDeliveredEvent event(BigDecimal rate) {
        OrderDeliveredEvent event = new OrderDeliveredEvent();
        event.setOrderId("order-1");
        event.setOrderCode("ORD-1");
        event.setDriverId("driver-1");
        event.setPaymentMethod("PREPAID");
        event.setShippingFee(new BigDecimal("50000"));
        event.setPlatformFeeRate(rate);
        return event;
    }

    @Test
    void aTieredDriverIsChargedTheirOwnPlatformFee() {
        walletService.settleOrderDelivery(event(new BigDecimal("0.08")));

        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("50000")), eq(new BigDecimal("0.08")));
    }

    @Test
    void zeroValueCodWhoseShippingFeeWasPaidByQrPaysTheDriverInsteadOfDeductingFee() {
        OrderDeliveredEvent event = event(new BigDecimal("0.10"));
        event.setPaymentMethod("COD");
        event.setDeclaredValue(BigDecimal.ZERO);
        when(codSettlementService.settleShippingFeeOnDelivery("order-1", "driver-1")).thenReturn(true);

        walletService.settleOrderDelivery(event);

        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("50000")), eq(new BigDecimal("0.10")));
        verify(cashflowAllocationService, never()).settleCodCashFare(
                anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void zeroValueCodPaidInCashStillDeductsThePlatformFee() {
        OrderDeliveredEvent event = event(new BigDecimal("0.10"));
        event.setPaymentMethod("COD");
        event.setDeclaredValue(BigDecimal.ZERO);

        walletService.settleOrderDelivery(event);

        verify(cashflowAllocationService).settleCodCashFare(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("50000")),
                eq(new BigDecimal("0.10")), eq(new BigDecimal("50000")));
    }

    @Test
    void anEventWithoutARateFallsBackToTheDefaultFee() {
        walletService.settleOrderDelivery(event(null));

        verify(cashflowAllocationService).processTripGrossEarnings("driver-1", "order-1", "ORD-1", new BigDecimal("50000"));
        verify(cashflowAllocationService, never()).processTripGrossEarnings(
                anyString(), anyString(), anyString(), any(BigDecimal.class), any(BigDecimal.class));
    }

    @Test
    void aDiscountedOrderPaysTheDriverOnTheBaseFare() {
        OrderDeliveredEvent event = event(new BigDecimal("0.09"));
        event.setShippingFee(new BigDecimal("13600"));
        event.setBaseShippingFee(new BigDecimal("14000"));

        walletService.settleOrderDelivery(event);

        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-1"), eq("order-1"), eq("ORD-1"),
                eq(new BigDecimal("14000")), eq(new BigDecimal("0.09")), eq(new BigDecimal("13600")));
    }

    @Test
    void aCodOrderChargesThePlatformFeeInsteadOfPayingTheFareAgain() {
        OrderDeliveredEvent event = event(new BigDecimal("0.08"));
        event.setPaymentMethod("COD");

        walletService.settleOrderDelivery(event);

        verify(cashflowAllocationService).settleCodCashFare(
                "driver-1", "order-1", "ORD-1",
                new BigDecimal("50000"), new BigDecimal("0.08"), new BigDecimal("50000"));
        verify(cashflowAllocationService, never()).processTripGrossEarnings(
                anyString(), anyString(), anyString(), any(BigDecimal.class), any(BigDecimal.class));
        verify(cashflowAllocationService, never()).processTripGrossEarnings(
                anyString(), anyString(), anyString(), any(BigDecimal.class));
    }

    @Test
    void aDiscountedCodOrderSplitsTheCashOnTheBaseFare() {
        OrderDeliveredEvent event = event(null);
        event.setPaymentMethod("COD");
        event.setShippingFee(new BigDecimal("13600"));
        event.setBaseShippingFee(new BigDecimal("14000"));

        walletService.settleOrderDelivery(event);

        verify(cashflowAllocationService).settleCodCashFare(
                "driver-1", "order-1", "ORD-1",
                new BigDecimal("14000"), new BigDecimal("0.10"), new BigDecimal("13600"));
    }

    @Test
    void aRedeliveredCodEventIsNotChargedTwice() {
        when(transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(anyString(), any(), any()))
                .thenReturn(true);
        OrderDeliveredEvent event = event(new BigDecimal("0.08"));
        event.setPaymentMethod("COD");

        walletService.settleOrderDelivery(event);

        verify(cashflowAllocationService, never()).settleCodCashFare(
                anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void anImplausibleRateIsIgnored() {
        assertNull(WalletService.resolvePlatformFeeRate(BigDecimal.ZERO));
        assertNull(WalletService.resolvePlatformFeeRate(new BigDecimal("0.9")));
        assertEquals(new BigDecimal("0.5"), WalletService.resolvePlatformFeeRate(new BigDecimal("0.5")));
    }
}
