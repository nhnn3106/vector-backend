package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.WithdrawalCreateDto;
import fit.iuh.se.paymentservice.entity.BankAccount;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.entity.WithdrawalRequest;
import fit.iuh.se.paymentservice.entity.WithdrawalSource;
import fit.iuh.se.paymentservice.entity.WithdrawalStatus;
import fit.iuh.se.paymentservice.repository.BankAccountRepository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import fit.iuh.se.paymentservice.repository.WithdrawalRequestRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Đây là mã di chuyển tiền, nên phần đáng kiểm nhất không phải "chạy được"
 * mà là "chặn đúng chỗ": còn nợ COD, thiếu số dư, hoặc đang có lệnh chờ.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class WithdrawalServiceTest {

    private static final String USER_ID = "driver-1";

    @Mock private WalletService walletService;
    @Mock private WalletRepository walletRepository;
    @Mock private BankAccountRepository bankAccountRepository;
    @Mock private WithdrawalRequestRepository withdrawalRequestRepository;
    @Mock private PaymentTransactionRepository transactionRepository;
    @Mock private StringRedisTemplate stringRedisTemplate;
    @Mock private WalletKeyResolver walletKeyResolver;
    @Mock private ValueOperations<String, String> valueOperations;
    @Mock private DriverActivityGuard driverActivityGuard;

    @InjectMocks private WithdrawalService withdrawalService;

    private Wallet wallet;
    private BankAccount bankAccount;

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(withdrawalService, "minAmount", BigDecimal.valueOf(50000));
        ReflectionTestUtils.setField(withdrawalService, "fee", BigDecimal.valueOf(5500));

        // Trong test, id truyền vào đã là khoá chuẩn nên resolver trả nguyên.
        when(walletKeyResolver.canonical(anyString())).thenAnswer(inv -> inv.getArgument(0));

        when(stringRedisTemplate.opsForValue()).thenReturn(valueOperations);
        when(valueOperations.setIfAbsent(anyString(), anyString(), any(Duration.class))).thenReturn(true);

        wallet = Wallet.builder()
                .id(1L)
                .userId(USER_ID)
                .balance(BigDecimal.valueOf(1_000_000))
                .holdBalance(BigDecimal.ZERO)
                .depositBalance(BigDecimal.ZERO)
                .marginLoanBalance(BigDecimal.ZERO)
                .creditLimit(BigDecimal.ZERO)
                .autoDeductRate(0.5)
                .currency("VND")
                .build();

        bankAccount = BankAccount.builder()
                .id(9L)
                .userId(USER_ID)
                .bankCode("MB")
                .bankName("MBBank")
                .accountNumber("0987654321")
                .accountHolder("NGUYEN VAN A")
                .isDefault(true)
                .build();

        when(walletRepository.findByUserIdWithLock(USER_ID)).thenReturn(Optional.of(wallet));
        when(bankAccountRepository.findFirstByUserIdAndIsDefaultTrue(USER_ID)).thenReturn(Optional.of(bankAccount));
        when(withdrawalRequestRepository.existsByUserIdAndStatus(USER_ID, WithdrawalStatus.PENDING)).thenReturn(false);
        when(withdrawalRequestRepository.save(any(WithdrawalRequest.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));
    }

    private WithdrawalCreateDto request(long amount) {
        return WithdrawalCreateDto.builder().amount(BigDecimal.valueOf(amount)).build();
    }

    @Test
    @DisplayName("Tạo lệnh rút thì tiền chuyển từ số dư khả dụng sang tiền giữ, chưa rời ví")
    void requestWithdrawal_movesBalanceToHold() {
        WithdrawalRequest result = withdrawalService.requestWithdrawal(USER_ID, request(200_000));

        assertThat(wallet.getBalance()).isEqualByComparingTo(BigDecimal.valueOf(800_000));
        assertThat(wallet.getHoldBalance()).isEqualByComparingTo(BigDecimal.valueOf(200_000));

        assertThat(result.getStatus()).isEqualTo(WithdrawalStatus.PENDING);
        assertThat(result.getFeeAmount()).isEqualByComparingTo(BigDecimal.valueOf(5500));
        assertThat(result.getNetAmount()).isEqualByComparingTo(BigDecimal.valueOf(194_500));
        // Thông tin ngân hàng phải được chụp lại để chứng từ không đổi về sau.
        assertThat(result.getAccountNumber()).isEqualTo("0987654321");

        ArgumentCaptor<PaymentTransaction> captor = ArgumentCaptor.forClass(PaymentTransaction.class);
        verify(transactionRepository).save(captor.capture());
        assertThat(captor.getValue().getTransactionType()).isEqualTo(TransactionType.WITHDRAWAL);
        assertThat(captor.getValue().getStatus()).isEqualTo(TransactionStatus.PENDING);
    }

    private WithdrawalCreateDto collateralRequest(long amount) {
        return WithdrawalCreateDto.builder().amount(BigDecimal.valueOf(amount)).source(WithdrawalSource.COLLATERAL).build();
    }

    @Test
    @DisplayName("Ký quỹ đang là tiền vay chưa trả thì không rút ra được phần đó")
    void collateralWithdrawal_cannotCashOutTheOutstandingMarginLoan() {
        wallet.setDepositBalance(BigDecimal.valueOf(500_000));
        wallet.setMarginLoanBalance(BigDecimal.valueOf(400_000));

        assertThatThrownBy(() -> withdrawalService.requestWithdrawal(USER_ID, collateralRequest(200_000)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Chỉ rút được 100000 đ ký quỹ");

        assertThat(wallet.getDepositBalance()).isEqualByComparingTo(BigDecimal.valueOf(500_000));
        assertThat(wallet.getHoldBalance()).isEqualByComparingTo(BigDecimal.ZERO);
    }

    @Test
    @DisplayName("Phần ký quỹ vượt quá nợ vay vẫn rút được, không mất phí")
    void collateralWithdrawal_allowsTheFreePart() {
        wallet.setDepositBalance(BigDecimal.valueOf(500_000));
        wallet.setMarginLoanBalance(BigDecimal.valueOf(400_000));

        WithdrawalRequest result = withdrawalService.requestWithdrawal(USER_ID, collateralRequest(100_000));

        assertThat(result.getSource()).isEqualTo(WithdrawalSource.COLLATERAL);
        assertThat(result.getFeeAmount()).isEqualByComparingTo(BigDecimal.ZERO);
        assertThat(wallet.getDepositBalance()).isEqualByComparingTo(BigDecimal.valueOf(400_000));
        verify(driverActivityGuard).assertNoActiveTrip(USER_ID);
    }

    @Test
    @DisplayName("Số dư không đủ thì không cho rút")
    void requestWithdrawal_blockedByInsufficientBalance() {
        assertThatThrownBy(() -> withdrawalService.requestWithdrawal(USER_ID, request(2_000_000)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("không đủ");

        assertThat(wallet.getHoldBalance()).isEqualByComparingTo(BigDecimal.ZERO);
    }

    @Test
    @DisplayName("Dưới hạn mức tối thiểu thì từ chối")
    void requestWithdrawal_blockedBelowMinimum() {
        assertThatThrownBy(() -> withdrawalService.requestWithdrawal(USER_ID, request(10_000)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("tối thiểu");
    }

    @Test
    @DisplayName("Đang có lệnh chờ duyệt thì không cho tạo lệnh thứ hai")
    void requestWithdrawal_blockedByExistingPending() {
        when(withdrawalRequestRepository.existsByUserIdAndStatus(USER_ID, WithdrawalStatus.PENDING)).thenReturn(true);

        assertThatThrownBy(() -> withdrawalService.requestWithdrawal(USER_ID, request(200_000)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("chờ duyệt");
    }

    @Test
    @DisplayName("Chưa có tài khoản ngân hàng thì không cho rút")
    void requestWithdrawal_blockedWithoutBankAccount() {
        when(bankAccountRepository.findFirstByUserIdAndIsDefaultTrue(USER_ID)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> withdrawalService.requestWithdrawal(USER_ID, request(200_000)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("tài khoản ngân hàng");
    }

    @Test
    @DisplayName("Bấm liên tục: lệnh thứ hai bị khoá Redis chặn lại")
    void requestWithdrawal_blockedByConcurrentLock() {
        when(valueOperations.setIfAbsent(anyString(), anyString(), any(Duration.class))).thenReturn(false);

        assertThatThrownBy(() -> withdrawalService.requestWithdrawal(USER_ID, request(200_000)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("không bấm liên tục");

        verify(walletRepository, never()).save(any());
    }

    @Test
    @DisplayName("Duyệt lệnh thì tiền giữ rời ví hẳn và bút toán thành SUCCESS")
    void approveWithdrawal_releasesHeldFunds() {
        wallet.setBalance(BigDecimal.valueOf(800_000));
        wallet.setHoldBalance(BigDecimal.valueOf(200_000));

        WithdrawalRequest pending = pendingRequest();
        PaymentTransaction tx = PaymentTransaction.builder()
                .wallet(wallet)
                .status(TransactionStatus.PENDING)
                .build();
        when(withdrawalRequestRepository.findById(1L)).thenReturn(Optional.of(pending));
        when(transactionRepository.findByReferenceCode("WDR-1")).thenReturn(Optional.of(tx));

        WithdrawalRequest result = withdrawalService.approveWithdrawal(1L, "admin-1");

        assertThat(wallet.getHoldBalance()).isEqualByComparingTo(BigDecimal.ZERO);
        assertThat(wallet.getBalance()).isEqualByComparingTo(BigDecimal.valueOf(800_000));
        assertThat(result.getStatus()).isEqualTo(WithdrawalStatus.APPROVED);
        assertThat(result.getProcessedBy()).isEqualTo("admin-1");
        assertThat(tx.getStatus()).isEqualTo(TransactionStatus.SUCCESS);
    }

    @Test
    @DisplayName("Từ chối lệnh thì tiền giữ quay lại số dư khả dụng")
    void rejectWithdrawal_returnsHeldFunds() {
        wallet.setBalance(BigDecimal.valueOf(800_000));
        wallet.setHoldBalance(BigDecimal.valueOf(200_000));

        WithdrawalRequest pending = pendingRequest();
        PaymentTransaction tx = PaymentTransaction.builder()
                .wallet(wallet)
                .status(TransactionStatus.PENDING)
                .build();
        when(withdrawalRequestRepository.findById(1L)).thenReturn(Optional.of(pending));
        when(transactionRepository.findByReferenceCode("WDR-1")).thenReturn(Optional.of(tx));

        WithdrawalRequest result = withdrawalService.rejectWithdrawal(1L, "admin-1", "Sai tên chủ tài khoản");

        assertThat(wallet.getHoldBalance()).isEqualByComparingTo(BigDecimal.ZERO);
        assertThat(wallet.getBalance()).isEqualByComparingTo(BigDecimal.valueOf(1_000_000));
        assertThat(result.getStatus()).isEqualTo(WithdrawalStatus.REJECTED);
        assertThat(result.getRejectReason()).isEqualTo("Sai tên chủ tài khoản");
        assertThat(tx.getStatus()).isEqualTo(TransactionStatus.CANCELLED);
    }

    @Test
    @DisplayName("Lệnh đã xử lý rồi thì không duyệt lại được")
    void approveWithdrawal_rejectsAlreadyProcessed() {
        WithdrawalRequest approved = pendingRequest();
        approved.setStatus(WithdrawalStatus.APPROVED);
        when(withdrawalRequestRepository.findById(1L)).thenReturn(Optional.of(approved));

        assertThatThrownBy(() -> withdrawalService.approveWithdrawal(1L, "admin-1"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("đã được xử lý");
    }

    @Test
    @DisplayName("Tài khoản đầu tiên tự động thành mặc định")
    void addBankAccount_firstOneBecomesDefault() {
        when(bankAccountRepository.existsByUserId(USER_ID)).thenReturn(false);
        when(bankAccountRepository.findByUserIdOrderByIsDefaultDescIdAsc(USER_ID)).thenReturn(List.of());
        when(bankAccountRepository.save(any(BankAccount.class))).thenAnswer(inv -> inv.getArgument(0));

        BankAccount saved = withdrawalService.addBankAccount(USER_ID,
                fit.iuh.se.paymentservice.dto.BankAccountDto.builder()
                        .bankCode("vcb")
                        .bankName("Vietcombank")
                        .accountNumber("0123 456 789")
                        .accountHolder("nguyen van b")
                        .build());

        assertThat(saved.getIsDefault()).isTrue();
        // Chuẩn hoá đầu vào để so khớp với tên tại ngân hàng.
        assertThat(saved.getBankCode()).isEqualTo("VCB");
        assertThat(saved.getAccountNumber()).isEqualTo("0123456789");
        assertThat(saved.getAccountHolder()).isEqualTo("NGUYEN VAN B");
    }

    private WithdrawalRequest pendingRequest() {
        return WithdrawalRequest.builder()
                .id(1L)
                .requestCode("WDR-1")
                .userId(USER_ID)
                .amount(BigDecimal.valueOf(200_000))
                .feeAmount(BigDecimal.valueOf(5500))
                .netAmount(BigDecimal.valueOf(194_500))
                .status(WithdrawalStatus.PENDING)
                .bankCode("MB")
                .bankName("MBBank")
                .accountNumber("0987654321")
                .accountHolder("NGUYEN VAN A")
                .build();
    }
}
