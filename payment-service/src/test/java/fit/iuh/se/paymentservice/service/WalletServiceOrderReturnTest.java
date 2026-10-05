package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.math.BigDecimal;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Giao không thành công → hoàn hàng: doanh nghiệp trả cước + phí hoàn, tài xế được trả, ký quỹ được nhả. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class WalletServiceOrderReturnTest {
    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private WalletKeyResolver walletKeyResolver;
    @Mock private CashflowAllocationService cashflowAllocationService;
    @Mock private CodSettlementService codSettlementService;
    @Mock private DriverEscrowLedger driverEscrowLedger;
    @InjectMocks private WalletService walletService;

    private Wallet business;
    private Wallet driver;

    @BeforeEach
    void setUp() {
        business = Wallet.builder().userId("business-1").balance(new BigDecimal("30000")).holdBalance(BigDecimal.ZERO).build();
        driver = Wallet.builder().userId("driver-1").balance(BigDecimal.ZERO).holdBalance(new BigDecimal("300000")).build();
        when(walletKeyResolver.canonical(anyString())).thenAnswer(invocation -> invocation.getArgument(0));
        when(walletRepository.findByUserId("business-1")).thenReturn(Optional.of(business));
        when(walletRepository.findByUserId("driver-1")).thenReturn(Optional.of(driver));
        when(transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(anyString(), anyString(), any()))
                .thenReturn(Optional.empty());
        when(transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(anyString(), any(), any()))
                .thenReturn(false);
        when(driverEscrowLedger.release(anyString(), anyString(), anyString(), any()))
                .thenAnswer(invocation -> invocation.getArgument(3));
    }

    private OrderReturnedEvent event(String paymentMethod) {
        return OrderReturnedEvent.builder()
                .orderId("order-1").orderCode("ORD-1").driverId("driver-1").businessUserId("business-1")
                .paymentMethod(paymentMethod)
                .declaredValue(new BigDecimal("300000"))
                .shippingFee(new BigDecimal("40000"))
                .returnFee(new BigDecimal("20000"))
                .platformFeeRate(new BigDecimal("0.10"))
                .build();
    }

    private Map<TransactionType, BigDecimal> businessCharges() {
        ArgumentCaptor<PaymentTransaction> saved = ArgumentCaptor.forClass(PaymentTransaction.class);
        verify(transactionRepository, org.mockito.Mockito.atLeastOnce()).save(saved.capture());
        return saved.getAllValues().stream()
                .filter(tx -> tx.getWallet() == business)
                .collect(Collectors.toMap(PaymentTransaction::getTransactionType, PaymentTransaction::getAmount));
    }

    @Test
    void codReturnChargesFarePlusReturnFeeEvenIntoANegativeBalanceAndPaysTheDriverBoth() {
        walletService.settleOrderReturn(event("COD"));

        // 30.000 − 40.000 cước − 20.000 phí hoàn = −30.000: cho phép âm.
        assertEquals(0, new BigDecimal("-30000").compareTo(business.getBalance()));
        Map<TransactionType, BigDecimal> charges = businessCharges();
        assertEquals(0, new BigDecimal("40000").compareTo(charges.get(TransactionType.SHIPPING_FEE_CHARGE)));
        assertEquals(0, new BigDecimal("20000").compareTo(charges.get(TransactionType.RETURN_FEE_CHARGE)));

        verify(codSettlementService).cancelForReturn(any());
        verify(cashflowAllocationService).processTripGrossEarnings(eq("driver-1"), eq("order-1"), eq("ORD-1 (hoàn hàng)"),
                eq(new BigDecimal("60000")), eq(new BigDecimal("0.10")), eq(new BigDecimal("60000")));
        verify(cashflowAllocationService, never()).settleCodCashFare(anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void prepaidReturnOnlyChargesTheReturnFeeAndRefundsTheDriverEscrow() {
        walletService.settleOrderReturn(event("PREPAID"));

        assertEquals(0, new BigDecimal("10000").compareTo(business.getBalance()));
        Map<TransactionType, BigDecimal> charges = businessCharges();
        assertTrue(!charges.containsKey(TransactionType.SHIPPING_FEE_CHARGE));
        assertEquals(0, new BigDecimal("20000").compareTo(charges.get(TransactionType.RETURN_FEE_CHARGE)));
        // Ký quỹ tiền hàng 300.000 của đúng đơn này trả lại ví tài xế.
        verify(driverEscrowLedger).release("driver-1", "order-1", "ORD-1", new BigDecimal("300000"));
        verify(codSettlementService, never()).cancelForReturn(any());
        verify(cashflowAllocationService).processTripGrossEarnings(eq("driver-1"), eq("order-1"), eq("ORD-1 (hoàn hàng)"),
                eq(new BigDecimal("60000")), eq(new BigDecimal("0.10")), eq(new BigDecimal("60000")));
    }

    @Test
    void driverIsPaidOnTheBaseFareWhenTheBusinessHadATierDiscount() {
        OrderReturnedEvent event = event("PREPAID");
        event.setBaseShippingFee(new BigDecimal("42000"));

        walletService.settleOrderReturn(event);

        verify(cashflowAllocationService).processTripGrossEarnings(eq("driver-1"), eq("order-1"), eq("ORD-1 (hoàn hàng)"),
                eq(new BigDecimal("62000")), eq(new BigDecimal("0.10")), eq(new BigDecimal("60000")));
    }

    @Test
    void aRedeliveredEventDoesNotChargeOrPayTwice() {
        when(transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(anyString(), anyString(), any()))
                .thenReturn(Optional.of(new PaymentTransaction()));
        when(transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(anyString(), any(), any()))
                .thenReturn(true);

        walletService.settleOrderReturn(event("COD"));

        assertEquals(0, new BigDecimal("30000").compareTo(business.getBalance()));
        verify(cashflowAllocationService, never()).processTripGrossEarnings(
                anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void businessBalanceReportsTheNegativeStanding() {
        business.setBalance(new BigDecimal("-15000"));
        assertEquals(0, new BigDecimal("-15000").compareTo(walletService.getBusinessBalance("business-1")));
    }
}
