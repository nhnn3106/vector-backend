package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.PlatformRevenueKind;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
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
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Doanh thu nền tảng của một chuyến = cước thực thu - phần trả tài xế. Mỗi ca
 * còn kiểm lại rằng ghi bù đọc đúng chính bút toán vừa sinh ra — đổi mẫu mô tả
 * trong CashflowAllocationService mà quên parser thì test này hỏng.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class PlatformRevenueSplitTest {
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

    private PlatformRevenueBackfillService.Parsed parseWrittenTransaction() {
        ArgumentCaptor<PaymentTransaction> captor = ArgumentCaptor.forClass(PaymentTransaction.class);
        verify(transactionRepository, atLeastOnce()).save(captor.capture());
        PaymentTransaction written = captor.getValue();
        written.setStatus(TransactionStatus.SUCCESS);
        return PlatformRevenueBackfillService.parse(List.of(written));
    }

    private static void assertMoney(BigDecimal actual, String expected) {
        assertThat(actual).isEqualByComparingTo(expected);
    }

    @Test
    void withoutDiscountThePlatformKeepsItsFee() {
        CashflowAllocationService.TripFareSplit split = service.processTripGrossEarnings(
                "driver-1", "order-1", "ORD-1", new BigDecimal("14000"), new BigDecimal("0.10"));

        assertMoney(split.paidFare(), "14000");
        assertMoney(split.driverShare(), "12600");
        assertMoney(split.platformAmount(), "1400");
        assertMoney(split.promotionSubsidy(), "0");

        PlatformRevenueBackfillService.Parsed parsed = parseWrittenTransaction();
        assertThat(parsed.estimated()).isFalse();
        assertThat(parsed.kind()).isEqualTo(PlatformRevenueKind.TRIP_FEE);
        assertMoney(parsed.paid(), "14000");
        assertMoney(parsed.driver(), "12600");
        assertMoney(parsed.rate(), "0.10");
    }

    @Test
    void theBusinessDiscountComesOutOfThePlatformShare() {
        // Cước gốc 14.000, doanh nghiệp trả 13.600, phí tài xế 9%: tài xế 12.740, nền tảng 860.
        CashflowAllocationService.TripFareSplit split = service.processTripGrossEarnings("driver-1", "order-1", "ORD-1",
                new BigDecimal("14000"), new BigDecimal("0.09"), new BigDecimal("13600"));

        assertMoney(split.grossFare(), "14000");
        assertMoney(split.promotionSubsidy(), "400");
        assertMoney(split.driverShare(), "12740");
        assertMoney(split.platformAmount(), "860");

        PlatformRevenueBackfillService.Parsed parsed = parseWrittenTransaction();
        assertMoney(parsed.gross(), "14000");
        assertMoney(parsed.paid(), "13600");
        assertMoney(parsed.driver(), "12740");
    }

    @Test
    void whenTheDriverShareIsCappedThePlatformEarnsNothingButNeverLoses() {
        CashflowAllocationService.TripFareSplit split = service.processTripGrossEarnings("driver-1", "order-1", "ORD-1",
                new BigDecimal("20000"), new BigDecimal("0.07"), new BigDecimal("18400"));

        assertMoney(split.driverShare(), "18400");
        assertMoney(split.platformAmount(), "0");

        PlatformRevenueBackfillService.Parsed parsed = parseWrittenTransaction();
        assertMoney(parsed.paid(), "18400");
        assertMoney(parsed.driver(), "18400");
    }

    @Test
    void codCashFareRevenueIsWhatIsDeductedFromTheDriver() {
        // Cước gốc 18.000, khách trả tiền mặt 17.500 (giảm hạng 500), phí 10%: tài xế 16.200, nền tảng 1.300.
        CashflowAllocationService.TripFareSplit split = service.settleCodCashFare("driver-1", "order-1", "ORD-1",
                new BigDecimal("18000"), new BigDecimal("0.10"), new BigDecimal("17500"));

        assertMoney(split.paidFare(), "17500");
        assertMoney(split.driverShare(), "16200");
        assertMoney(split.platformAmount(), "1300");
        assertMoney(wallet.getBalance(), "-1300");

        PlatformRevenueBackfillService.Parsed parsed = parseWrittenTransaction();
        assertThat(parsed.cod()).isTrue();
        assertMoney(parsed.gross(), "18000");
        assertMoney(parsed.paid(), "17500");
        assertMoney(parsed.driver(), "16200");
    }

    @Test
    void returnTripsAreRecognisedFromTheOrderReference() {
        service.processTripGrossEarnings("driver-1", "order-1", "ORD-1 (hoàn hàng)",
                new BigDecimal("40000"), new BigDecimal("0.075"), new BigDecimal("40000"));

        PlatformRevenueBackfillService.Parsed parsed = parseWrittenTransaction();
        assertThat(parsed.kind()).isEqualTo(PlatformRevenueKind.RETURN_TRIP_FEE);
        assertThat(parsed.orderCode()).isEqualTo("ORD-1");
        assertMoney(parsed.rate(), "0.075");
        assertMoney(parsed.driver(), "37000");
    }

    @Test
    void anUnrecognisedPayoutIsEstimatedWithTheDefaultFee() {
        PaymentTransaction legacy = PaymentTransaction.builder()
                .transactionType(fit.iuh.se.paymentservice.entity.TransactionType.NET_PAYOUT)
                .status(TransactionStatus.SUCCESS)
                .amount(new BigDecimal("18000"))
                .description("Thanh toán chuyến kiểu cũ")
                .build();

        PlatformRevenueBackfillService.Parsed parsed = PlatformRevenueBackfillService.parse(List.of(legacy));
        assertThat(parsed.estimated()).isTrue();
        assertMoney(parsed.paid(), "20000");
        assertMoney(parsed.driver(), "18000");
    }
}
