package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.event.ParcelClaimDecidedEvent;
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
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Tất toán hồ sơ thiếu/mất kiện (PLAN_BaoThieuKien.md mục 6). */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class ParcelClaimSettlementServiceTest {
    @Mock private WalletService walletService;
    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private DriverEscrowLedger driverEscrowLedger;
    @Mock private WalletKeyResolver walletKeyResolver;
    @InjectMocks private ParcelClaimSettlementService service;

    private final Map<String, Wallet> wallets = new HashMap<>();

    @BeforeEach
    void setUp() {
        when(walletKeyResolver.canonical(anyString())).thenAnswer(inv -> inv.getArgument(0));
        when(walletService.getOrCreateWallet(anyString())).thenAnswer(inv -> wallets.computeIfAbsent(inv.getArgument(0),
                id -> Wallet.builder().userId(id).balance(new BigDecimal("100000")).build()));
        when(transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(anyString(), anyString(), any()))
                .thenReturn(Optional.empty());
        when(transactionRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));
    }

    private ParcelClaimDecidedEvent event(String liability, String declared, String fare, boolean held) {
        return ParcelClaimDecidedEvent.builder()
                .claimId("c1").claimCode("KN-000001").orderId("o1").orderCode("ORD-1")
                .businessUserId("biz").liability(liability)
                .drivers(List.of(ParcelClaimDecidedEvent.DriverPart.builder()
                        .driverId("drv").declaredValue(new BigDecimal(declared)).fareShare(new BigDecimal(fare))
                        .escrowStillHeld(held).build()))
                .build();
    }

    private List<PaymentTransaction> saved() {
        ArgumentCaptor<PaymentTransaction> captor = ArgumentCaptor.forClass(PaymentTransaction.class);
        verify(transactionRepository, org.mockito.Mockito.atLeast(0)).save(captor.capture());
        return captor.getAllValues();
    }

    @Test
    void driverFault_consumesHeldEscrowFirst_thenDebitsRemainder_andCompensatesBusiness() {
        when(driverEscrowLedger.available("drv", "o1")).thenReturn(new BigDecimal("300000"));
        when(driverEscrowLedger.consume("drv", "o1", "ORD-1", new BigDecimal("300000"))).thenReturn(new BigDecimal("300000"));

        service.settle(event("DRIVER", "500000", "20000", true));

        // 500k giá khai: 300k lấy từ ký quỹ còn giữ, 200k trừ ví; trừ thêm 20k cước.
        assertThat(wallets.get("drv").getBalance()).isEqualByComparingTo("-120000");
        assertThat(wallets.get("biz").getBalance()).isEqualByComparingTo("620000");
        assertThat(saved()).extracting(PaymentTransaction::getTransactionType).containsExactlyInAnyOrder(
                TransactionType.DRIVER_ESCROW_CLAIM_CONSUMED,
                TransactionType.PARCEL_CLAIM_DEDUCTION,
                TransactionType.PARCEL_CLAIM_FARE_CLAWBACK,
                TransactionType.PARCEL_CLAIM_COMPENSATION,
                TransactionType.PARCEL_CLAIM_FARE_REFUND);
    }

    @Test
    void platformLiability_refundsHeldEscrow_andCompensatesBusinessWithoutChargingDriver() {
        when(driverEscrowLedger.available("drv", "o1")).thenReturn(new BigDecimal("500000"));

        service.settle(event("PLATFORM", "500000", "20000", true));

        verify(walletService).refundDriverEscrow("drv", "o1", "ORD-1", new BigDecimal("500000"));
        verify(driverEscrowLedger, never()).consume(anyString(), anyString(), anyString(), any());
        assertThat(wallets.get("biz").getBalance()).isEqualByComparingTo("620000");
        assertThat(wallets).doesNotContainKey("drv");
    }

    @Test
    void rejected_onlyReleasesHeldEscrow() {
        when(driverEscrowLedger.available("drv", "o1")).thenReturn(new BigDecimal("500000"));

        service.settle(event("NONE", "500000", "0", true));

        verify(walletService).refundDriverEscrow("drv", "o1", "ORD-1", new BigDecimal("500000"));
        assertThat(wallets).isEmpty();
        assertThat(saved()).isEmpty();
    }

    @Test
    void redelivery_doesNotPayTwice() {
        when(transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(anyString(), anyString(), any()))
                .thenReturn(Optional.of(new PaymentTransaction()));

        service.settle(event("DRIVER", "500000", "20000", false));

        assertThat(wallets).isEmpty();
        verify(transactionRepository, never()).save(any());
        verify(walletService, never()).refundDriverEscrow(anyString(), anyString(), anyString(), eq(BigDecimal.ZERO));
    }

    @Test
    void businessReported_afterEscrowReleased_debitsDriverWallet() {
        // Hồ sơ DN báo sau khi giao: ký quỹ đã hoàn lúc order.delivered, trừ thẳng ví.
        service.settle(event("DRIVER", "400000", "0", false));

        verify(driverEscrowLedger, never()).available(anyString(), anyString());
        assertThat(wallets.get("drv").getBalance()).isEqualByComparingTo("-300000");
        assertThat(wallets.get("biz").getBalance()).isEqualByComparingTo("500000");
    }
}
