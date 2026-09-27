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
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Đơn COD: tài xế đã cầm toàn bộ phí ship bằng tiền mặt, nên ví không được cộng
 * cước nữa mà bị trừ đúng phần của nền tảng.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class CashflowAllocationCodFareTest {
    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private WalletKeyResolver walletKeyResolver;
    @InjectMocks private CashflowAllocationService service;

    private Wallet wallet;

    @BeforeEach
    void setUp() {
        wallet = Wallet.builder().userId("driver-1").balance(new BigDecimal("100000"))
                .marginLoanBalance(new BigDecimal("50000")).build();
        when(walletKeyResolver.canonical(anyString())).thenAnswer(invocation -> invocation.getArgument(0));
        when(walletRepository.findByUserIdWithLock("driver-1")).thenReturn(Optional.of(wallet));
    }

    private PaymentTransaction onlyTransaction() {
        ArgumentCaptor<PaymentTransaction> captor = ArgumentCaptor.forClass(PaymentTransaction.class);
        verify(transactionRepository).save(captor.capture());
        return captor.getValue();
    }

    @Test
    void thePlatformShareOfTheCashIsDeductedFromTheWallet() {
        // Thu 30.000 tiền mặt, phí 10% -> tài xế hưởng 27.000, nợ nền tảng 3.000.
        service.settleCodCashFare("driver-1", "order-1", "ORD-1",
                new BigDecimal("30000"), new BigDecimal("0.10"), new BigDecimal("30000"));

        PaymentTransaction transaction = onlyTransaction();
        assertEquals(TransactionType.PLATFORM_FEE_DEDUCTION, transaction.getTransactionType());
        assertEquals(0, new BigDecimal("3000").compareTo(transaction.getAmount()));
        assertEquals(0, new BigDecimal("97000").compareTo(wallet.getBalance()));
        assertEquals("order-1", transaction.getOrderId());
        // Không cấn nợ vay: đơn COD không cộng đồng nào vào ví.
        assertEquals(0, new BigDecimal("50000").compareTo(wallet.getMarginLoanBalance()));
    }

    @Test
    void theDiscountSubsidyReducesWhatTheDriverOwes() {
        // Cước gốc 14.000, khách trả 13.600, phí 9% -> tài xế hưởng 12.740, nợ 860.
        service.settleCodCashFare("driver-1", "order-1", "ORD-1",
                new BigDecimal("14000"), new BigDecimal("0.09"), new BigDecimal("13600"));

        PaymentTransaction transaction = onlyTransaction();
        assertEquals(0, new BigDecimal("860").compareTo(transaction.getAmount()));
        assertEquals(0, new BigDecimal("99140").compareTo(wallet.getBalance()));
        assertTrue(transaction.getDescription().contains("400 đ nền tảng bù ưu đãi hạng doanh nghiệp"),
                transaction.getDescription());
    }

    @Test
    void nothingIsDeductedWhenTheDriverIsEntitledToAllTheCash() {
        // Cước gốc 20.000, khách trả 18.400, phí 7% -> tài xế hưởng trọn 18.400.
        service.settleCodCashFare("driver-1", "order-1", "ORD-1",
                new BigDecimal("20000"), new BigDecimal("0.07"), new BigDecimal("18400"));

        verify(transactionRepository, never()).save(any());
        assertEquals(0, new BigDecimal("100000").compareTo(wallet.getBalance()));
    }

    @Test
    void theBalanceMayGoNegativeAsADebtToThePlatform() {
        wallet.setBalance(new BigDecimal("1000"));

        service.settleCodCashFare("driver-1", "order-1", "ORD-1",
                new BigDecimal("30000"), new BigDecimal("0.10"), new BigDecimal("30000"));

        assertEquals(0, new BigDecimal("-2000").compareTo(wallet.getBalance()));
        assertEquals(0, new BigDecimal("-2000").compareTo(onlyTransaction().getBalanceAfter()));
    }
}
