package fit.iuh.se.paymentservice.service;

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
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Tài xế được trả trên cước gốc khi doanh nghiệp được giảm cước theo hạng; nền tảng không bao giờ lỗ. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class CashflowAllocationTierDiscountTest {
    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private WalletKeyResolver walletKeyResolver;
    @InjectMocks private CashflowAllocationService service;

    private Wallet wallet;

    @BeforeEach
    void setUp() {
        wallet = Wallet.builder().userId("driver-1").balance(BigDecimal.ZERO).build();
        when(walletKeyResolver.canonical(anyString())).thenAnswer(invocation -> invocation.getArgument(0));
        when(walletRepository.findByUserIdWithLock("driver-1")).thenReturn(Optional.of(wallet));
    }

    private PaymentTransaction payout() {
        ArgumentCaptor<PaymentTransaction> captor = ArgumentCaptor.forClass(PaymentTransaction.class);
        verify(transactionRepository).save(captor.capture());
        PaymentTransaction transaction = captor.getValue();
        assertEquals(TransactionType.NET_PAYOUT, transaction.getTransactionType());
        return transaction;
    }

    @Test
    void theDriverIsPaidOnTheBaseFareAndThePlatformAbsorbsTheBusinessDiscount() {
        // Cước gốc 14.000, doanh nghiệp Bạc trả 13.600, tài xế Bạc phí 9%.
        service.processTripGrossEarnings("driver-1", "order-1", "ORD-1",
                new BigDecimal("14000"), new BigDecimal("0.09"), new BigDecimal("13600"));

        PaymentTransaction transaction = payout();
        assertEquals(0, new BigDecimal("12740").compareTo(transaction.getAmount()));
        assertEquals(0, new BigDecimal("12740").compareTo(wallet.getBalance()));
        assertTrue(transaction.getDescription().contains("400 đ nền tảng bù ưu đãi hạng doanh nghiệp"),
                transaction.getDescription());
        assertFalse(transaction.getDescription().contains("nâng phí"), transaction.getDescription());
    }

    @Test
    void theDriverNeverReceivesMoreThanTheBusinessPaid() {
        // Kim cương gặp Kim cương: cước gốc 20.000, trả 18.400 (giảm 8%), phí 7% -> 18.600 > 18.400.
        service.processTripGrossEarnings("driver-1", "order-1", "ORD-1",
                new BigDecimal("20000"), new BigDecimal("0.07"), new BigDecimal("18400"));

        PaymentTransaction transaction = payout();
        assertEquals(0, new BigDecimal("18400").compareTo(transaction.getAmount()));
        assertTrue(transaction.getDescription().contains("nâng phí để không vượt số doanh nghiệp trả"),
                transaction.getDescription());
    }

    @Test
    void withoutADiscountNothingChanges() {
        service.processTripGrossEarnings("driver-1", "order-1", "ORD-1",
                new BigDecimal("14000"), new BigDecimal("0.10"));

        PaymentTransaction transaction = payout();
        assertEquals(0, new BigDecimal("12600").compareTo(transaction.getAmount()));
        assertFalse(transaction.getDescription().contains("bù ưu đãi"), transaction.getDescription());
    }
}
