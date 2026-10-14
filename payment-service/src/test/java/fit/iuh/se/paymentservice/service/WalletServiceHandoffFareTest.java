package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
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
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Đơn COD bàn giao giữa đường: tài xế B (người chở tới cuối) đã thu tiền mặt cả
 * cước, phần cước của tài xế A được chuyển từ ví B rồi trả A như đơn PREPAID.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class WalletServiceHandoffFareTest {
    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private WalletKeyResolver walletKeyResolver;
    @Mock private CashflowAllocationService cashflowAllocationService;
    @Mock private CodSettlementService codSettlementService;
    @Mock private PlatformRevenueLedger platformRevenueLedger;
    @InjectMocks private WalletService walletService;

    private final Wallet walletA = Wallet.builder().userId("driver-a").balance(BigDecimal.ZERO).build();
    private final Wallet walletB = Wallet.builder().userId("driver-b").balance(new BigDecimal("5000")).build();

    @BeforeEach
    void setUp() {
        when(walletKeyResolver.canonical(anyString())).thenAnswer(invocation -> invocation.getArgument(0));
        when(walletRepository.findByUserId("driver-a")).thenReturn(Optional.of(walletA));
        when(walletRepository.findByUserId("driver-b")).thenReturn(Optional.of(walletB));
        when(transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(anyString(), any(), any()))
                .thenReturn(false);
        when(transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(anyString(), anyString(), any()))
                .thenReturn(Optional.empty());
    }

    @Test
    void cashCodShareOfTheHandingOverDriverComesOutOfTheCollectorsWallet() {
        walletService.settleOrderDelivery(handedOffEvent());

        ArgumentCaptor<PaymentTransaction> tx = ArgumentCaptor.forClass(PaymentTransaction.class);
        verify(transactionRepository).save(tx.capture());
        assertEquals(TransactionType.HANDOFF_FARE_TRANSFER, tx.getValue().getTransactionType());
        assertEquals(walletB, tx.getValue().getWallet());
        assertEquals("driver-a", tx.getValue().getReferenceId());
        assertEquals(0, new BigDecimal("28000").compareTo(tx.getValue().getAmount()));
        assertEquals(0, new BigDecimal("-23000").compareTo(walletB.getBalance()));

        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-a"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("28000")), eq(new BigDecimal("0.10")));
        verify(cashflowAllocationService, never()).settleCodCashFare(
                anyString(), anyString(), anyString(), any(), any(), any());
    }

    @Test
    void shippingFeePaidByQrNeedsNoTransferBetweenDrivers() {
        when(codSettlementService.settleShippingFeeOnDelivery("order-1", "driver-b")).thenReturn(true);

        walletService.settleOrderDelivery(handedOffEvent());

        verify(transactionRepository, never()).save(any());
        verify(cashflowAllocationService).processTripGrossEarnings(
                eq("driver-a"), eq("order-1"), eq("ORD-1"), eq(new BigDecimal("28000")), eq(new BigDecimal("0.10")));
    }

    @Test
    void theTransferIsNotRepeatedOnRedelivery() {
        when(transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(
                "order-1", "driver-a", TransactionType.HANDOFF_FARE_TRANSFER))
                .thenReturn(Optional.of(new PaymentTransaction()));

        walletService.settleOrderDelivery(handedOffEvent());

        verify(transactionRepository, never()).save(any());
        assertEquals(0, new BigDecimal("5000").compareTo(walletB.getBalance()));
    }

    private OrderDeliveredEvent handedOffEvent() {
        OrderDeliveredEvent event = new OrderDeliveredEvent();
        event.setOrderId("order-1");
        event.setOrderCode("ORD-1");
        event.setDriverId("driver-a");
        event.setPaymentMethod("COD");
        event.setDeclaredValue(BigDecimal.ZERO);
        event.setShippingFee(new BigDecimal("28000"));
        event.setPlatformFeeRate(new BigDecimal("0.10"));
        event.setFareCollectorDriverId("driver-b");
        return event;
    }
}
