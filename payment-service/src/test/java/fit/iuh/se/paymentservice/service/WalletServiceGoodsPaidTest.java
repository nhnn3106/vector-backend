package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.dto.event.OrderReturnedEvent;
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
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Kiện "Đã thanh toán": tiền hàng tài xế thu (codValue) tách khỏi giá khai, áp
 * cho cả COD lẫn PREPAID. Chú trọng giá trị biên để PREPAID cũ không đổi hành vi.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class WalletServiceGoodsPaidTest {
    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private WalletKeyResolver walletKeyResolver;
    @Mock private CashflowAllocationService cashflowAllocationService;
    @Mock private CodSettlementService codSettlementService;
    @Mock private PlatformRevenueLedger platformRevenueLedger;
    @Mock private DriverEscrowLedger driverEscrowLedger;
    @InjectMocks private WalletService walletService;

    private final Wallet driverWallet = Wallet.builder().userId("driver-1").balance(BigDecimal.ZERO).build();

    @BeforeEach
    void setUp() {
        when(walletKeyResolver.canonical(anyString())).thenAnswer(invocation -> invocation.getArgument(0));
        when(walletRepository.findByUserId("driver-1")).thenReturn(Optional.of(driverWallet));
        when(transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(anyString(), any(), any()))
                .thenReturn(false);
        when(driverEscrowLedger.release(anyString(), anyString(), any(), any()))
                .thenAnswer(invocation -> invocation.getArgument(3));
    }

    // ---- PREPAID ----

    @Test
    void prepaidEventFromOldOrderServiceRefundsAllEscrowAndCollectsNothing() {
        walletService.settleOrderDelivery(delivered("PREPAID", "700000", null));

        verify(codSettlementService, never()).settleCash(any());
        verify(driverEscrowLedger).release("driver-1", "order-1", "ORD-1", new BigDecimal("700000"));
        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("30000")), eq(new BigDecimal("0.10")));
    }

    @Test
    void prepaidAllPaidBehavesLikePrepaidBefore() {
        walletService.settleOrderDelivery(delivered("PREPAID", "700000", "0"));

        verify(codSettlementService, never()).settleCash(any());
        verify(driverEscrowLedger).release("driver-1", "order-1", "ORD-1", new BigDecimal("700000"));
        verify(cashflowAllocationService, never()).settleCodCashFare(anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void prepaidUnpaidGoodsAreRemittedButShippingFeeStaysPrepaid() {
        walletService.settleOrderDelivery(delivered("PREPAID", "700000", "700000"));

        verify(codSettlementService).settleCash(any());
        verify(driverEscrowLedger, never()).release(anyString(), anyString(), any(), any());
        // Phí ship do ví doanh nghiệp trả: trả tài xế qua waterfall, không trừ phí như COD tiền mặt.
        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("30000")), eq(new BigDecimal("0.10")));
        verify(cashflowAllocationService, never()).settleCodCashFare(anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void prepaidMixedRemitsUnpaidPartAndRefundsPaidPart() {
        walletService.settleOrderDelivery(delivered("PREPAID", "700000", "400000"));

        verify(codSettlementService).settleCash(any());
        verify(driverEscrowLedger).release("driver-1", "order-1", "ORD-1", new BigDecimal("300000"));
    }

    @Test
    void oneDongDeclaredValueIsCollected() {
        walletService.settleOrderDelivery(delivered("PREPAID", "1", "1"));

        verify(codSettlementService).settleCash(any());
        verify(driverEscrowLedger, never()).release(anyString(), anyString(), any(), any());
    }

    @Test
    void codValueAboveDeclaredValueIsCappedSoNoNegativeRefund() {
        OrderDeliveredEvent event = delivered("PREPAID", "500000", "900000");
        assertEquals(0, new BigDecimal("500000").compareTo(event.effectiveCodValue()));

        walletService.settleOrderDelivery(event);

        verify(codSettlementService).settleCash(any());
        verify(driverEscrowLedger, never()).release(anyString(), anyString(), any(), any());
    }

    @Test
    void negativeCodValueCountsAsNothingToCollect() {
        assertEquals(0, BigDecimal.ZERO.compareTo(delivered("PREPAID", "500000", "-1").effectiveCodValue()));
    }

    // ---- COD ----

    @Test
    void codEventFromOldOrderServiceCollectsFullDeclaredValue() {
        walletService.settleOrderDelivery(delivered("COD", "700000", null));

        verify(codSettlementService).settleCash(any());
        verify(driverEscrowLedger, never()).release(anyString(), anyString(), any(), any());
        verify(cashflowAllocationService).settleCodCashFare(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("30000")), eq(new BigDecimal("0.10")),
                eq(new BigDecimal("30000")));
    }

    @Test
    void codAllPaidRefundsEscrowAndShippingFeeByQrIsPaidOutLikePrepaid() {
        when(codSettlementService.settleShippingFeeOnDelivery("order-1", "driver-1")).thenReturn(true);

        walletService.settleOrderDelivery(delivered("COD", "700000", "0"));

        verify(codSettlementService, never()).settleCash(any());
        verify(driverEscrowLedger).release("driver-1", "order-1", "ORD-1", new BigDecimal("700000"));
        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("30000")), eq(new BigDecimal("0.10")));
    }

    @Test
    void codAllPaidShippingFeeInCashDeductsPlatformFee() {
        walletService.settleOrderDelivery(delivered("COD", "700000", "0"));

        verify(cashflowAllocationService).settleCodCashFare(
                eq("driver-1"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("30000")), eq(new BigDecimal("0.10")),
                eq(new BigDecimal("30000")));
    }

    // ---- Giao thất bại / hoàn hàng ----

    @Test
    void prepaidReturnWithUnpaidGoodsClosesTheOpenCollection() {
        walletService.settleOrderReturn(returned("PREPAID", "700000", "400000"));

        verify(codSettlementService).cancelForReturn(any());
        verify(driverEscrowLedger, never()).release(anyString(), anyString(), any(), any());
    }

    @Test
    void prepaidReturnAllPaidRefundsAllEscrow() {
        walletService.settleOrderReturn(returned("PREPAID", "700000", "0"));

        verify(codSettlementService, never()).cancelForReturn(any());
        verify(driverEscrowLedger).release("driver-1", "order-1", "ORD-1", new BigDecimal("700000"));
    }

    @Test
    void oldPrepaidReturnEventRefundsAllEscrow() {
        walletService.settleOrderReturn(returned("PREPAID", "700000", null));

        verify(codSettlementService, never()).cancelForReturn(any());
        verify(driverEscrowLedger).release("driver-1", "order-1", "ORD-1", new BigDecimal("700000"));
    }

    private OrderDeliveredEvent delivered(String paymentMethod, String declared, String codValue) {
        OrderDeliveredEvent event = new OrderDeliveredEvent();
        event.setOrderId("order-1");
        event.setOrderCode("ORD-1");
        event.setDriverId("driver-1");
        event.setBusinessUserId("biz-1");
        event.setPaymentMethod(paymentMethod);
        event.setDeclaredValue(new BigDecimal(declared));
        event.setCodValue(codValue == null ? null : new BigDecimal(codValue));
        event.setShippingFee(new BigDecimal("30000"));
        event.setPlatformFeeRate(new BigDecimal("0.10"));
        return event;
    }

    private OrderReturnedEvent returned(String paymentMethod, String declared, String codValue) {
        OrderReturnedEvent event = new OrderReturnedEvent();
        event.setOrderId("order-1");
        event.setOrderCode("ORD-1");
        event.setDriverId("driver-1");
        // Không có ví doanh nghiệp: bỏ qua bước thu cước/phí hoàn, chỉ kiểm phần ký quỹ.
        event.setBusinessUserId(null);
        event.setPaymentMethod(paymentMethod);
        event.setDeclaredValue(new BigDecimal(declared));
        event.setCodValue(codValue == null ? null : new BigDecimal(codValue));
        event.setShippingFee(new BigDecimal("30000"));
        event.setReturnFee(new BigDecimal("15000"));
        return event;
    }
}
