package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.CodOutstandingDto;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.DriverAdvanceT0Repository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.when;

/**
 * Bảng COD chưa nộp: phần dễ sai là cột tuổi nợ.
 *
 * <p>Tiền nộp về được cấn theo FIFO, nên một lần nộp từng phần không được
 * phép làm khoản treo lâu nhất trông như vừa mới phát sinh.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class WalletServiceCodOutstandingTest {

    private static final LocalDateTime DAY_1 = LocalDateTime.of(2026, 8, 1, 9, 0);
    private static final LocalDateTime DAY_5 = LocalDateTime.of(2026, 8, 5, 9, 0);
    private static final LocalDateTime DAY_9 = LocalDateTime.of(2026, 8, 9, 9, 0);

    @Mock private WalletRepository walletRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private DriverAdvanceT0Repository driverAdvanceT0Repository;
    @Mock private RabbitTemplate rabbitTemplate;
    @Mock private StringRedisTemplate stringRedisTemplate;
    @Mock private WalletKeyResolver walletKeyResolver;

    @InjectMocks private WalletService walletService;

    @Test
    @DisplayName("Nộp từng phần chỉ xoá được khoản thu hộ cũ nhất, không làm mới tuổi nợ")
    void partialSettlementOnlyClearsTheOldestCollection() {
        Wallet wallet = wallet(1L, "driver-1", new BigDecimal("300000"));
        when(walletRepository.findCodOutstandingWallets()).thenReturn(List.of(wallet));
        when(transactionRepository.findByWalletIdsAndTypes(anyList(), anyList())).thenReturn(List.of(
                movement(wallet, TransactionType.COD_COLLECTED, new BigDecimal("100000"), DAY_1),
                movement(wallet, TransactionType.COD_COLLECTED, new BigDecimal("200000"), DAY_5),
                movement(wallet, TransactionType.COD_COLLECTED, new BigDecimal("100000"), DAY_9),
                // Nộp 100k: vừa đủ cấn hết khoản ngày 1, khoản ngày 5 còn nguyên.
                movement(wallet, TransactionType.COD_SETTLEMENT, new BigDecimal("100000"), DAY_9)));

        List<CodOutstandingDto> rows = walletService.getCodOutstanding();

        assertThat(rows).hasSize(1);
        assertThat(rows.getFirst().getOldestUnsettledAt()).isEqualTo(DAY_5);
    }

    @Test
    @DisplayName("Nộp vượt tổng đã thu thì không còn khoản nào treo")
    void aFullSettlementLeavesNothingOutstanding() {
        // Ví vẫn lọt vào danh sách vì cờ khoá COD chưa được gỡ — đúng chủ ý:
        // đó là trạng thái bất thường mà kế toán cần thấy.
        Wallet wallet = wallet(2L, "driver-2", BigDecimal.ZERO);
        wallet.setIsCodLocked(true);
        when(walletRepository.findCodOutstandingWallets()).thenReturn(List.of(wallet));
        when(transactionRepository.findByWalletIdsAndTypes(anyList(), anyList())).thenReturn(List.of(
                movement(wallet, TransactionType.COD_COLLECTED, new BigDecimal("150000"), DAY_1),
                movement(wallet, TransactionType.COD_SETTLEMENT, new BigDecimal("150000"), DAY_5)));

        List<CodOutstandingDto> rows = walletService.getCodOutstanding();

        assertThat(rows).hasSize(1);
        assertThat(rows.getFirst().getOldestUnsettledAt()).isNull();
        assertThat(rows.getFirst().getIsCodLocked()).isTrue();
    }

    @Test
    @DisplayName("Không có ví nào treo thì không hỏi tới bảng giao dịch")
    void skipsTheLedgerQueryWhenNothingIsOutstanding() {
        when(walletRepository.findCodOutstandingWallets()).thenReturn(List.of());

        assertThat(walletService.getCodOutstanding()).isEmpty();
        org.mockito.Mockito.verify(transactionRepository, org.mockito.Mockito.never())
                .findByWalletIdsAndTypes(anyList(), anyList());
    }

    private Wallet wallet(Long id, String userId, BigDecimal codHolding) {
        return Wallet.builder()
                .id(id)
                .userId(userId)
                .balance(new BigDecimal("50000"))
                .holdBalance(BigDecimal.ZERO)
                .codHoldingBalance(codHolding)
                .codLimit(new BigDecimal("5000000"))
                .isCodLocked(false)
                .marginLoanBalance(BigDecimal.ZERO)
                .build();
    }

    private PaymentTransaction movement(Wallet wallet, TransactionType type, BigDecimal amount, LocalDateTime at) {
        PaymentTransaction transaction = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .transactionType(type)
                .build();
        transaction.setCreatedAt(at);
        return transaction;
    }
}
