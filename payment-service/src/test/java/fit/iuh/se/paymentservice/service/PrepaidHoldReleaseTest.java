package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.CodSettlementRepository;
import fit.iuh.se.paymentservice.repository.DriverEscrowRepository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.math.BigDecimal;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

/** Tiền giữ phí ship đơn trả trước: hoàn/tất toán theo đúng đơn, sổ ví và đối soát đọc đúng trạng thái. */
@SpringBootTest(properties = {
        "spring.jpa.hibernate.ddl-auto=update",
        "spring.rabbitmq.listener.simple.auto-startup=false",
        "spring.rabbitmq.listener.direct.auto-startup=false",
        "sepay.webhook.api-key=test-key",
        "app.jwt.secret=01234567890123456789012345678901",
        "app.internal-api-key=internal-test-key",
        "app.company-account.bank-id=TEST",
        "app.company-account.bank-name=Test Bank",
        "app.company-account.number=000000",
        "app.company-account.holder=Vector Test"
})
@Testcontainers(disabledWithoutDocker = true)
class PrepaidHoldReleaseTest {
    private static final String BUSINESS = "iam-business";

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired private WalletService walletService;
    @Autowired private DriverEscrowLedger driverEscrowLedger;
    @Autowired private DriverEscrowRepository escrowRepository;
    @Autowired private CodSettlementRepository settlementRepository;
    @Autowired private PaymentTransactionRepository transactionRepository;
    @Autowired private WalletRepository walletRepository;

    @MockitoBean private StringRedisTemplate redisTemplate;
    @MockitoBean private WalletKeyResolver walletKeyResolver;
    @MockitoBean private RabbitTemplate rabbitTemplate;

    @BeforeEach
    void reset() {
        transactionRepository.deleteAll();
        settlementRepository.deleteAll();
        escrowRepository.deleteAll();
        walletRepository.deleteAll();
        when(walletKeyResolver.canonical(anyString())).thenAnswer(call -> call.getArgument(0));
        walletRepository.save(Wallet.builder().userId(BUSINESS)
                .balance(new BigDecimal("100000")).holdBalance(BigDecimal.ZERO).build());
    }

    private Wallet wallet() {
        return walletRepository.findByUserId(BUSINESS).orElseThrow();
    }

    private static void assertMoney(String expected, BigDecimal actual) {
        assertEquals(0, new BigDecimal(expected).compareTo(actual), () -> "Expected " + expected + " but was " + actual);
    }

    private static BigDecimal vnd(String amount) {
        return new BigDecimal(amount);
    }

    @Test
    void aSecondRefundOfTheSameOrderIsANoOpAndKeepsOtherOrdersHold() {
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-a", "ORD-A");
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-b", "ORD-B");

        assertTrue(walletService.releaseFunds(BUSINESS, vnd("21000"), "REFUND", "order-a", "ORD-A"));
        // Lời hoàn trùng (huỷ đơn + event huỷ) trước đây lấy mất tiền giữ của đơn B.
        assertFalse(walletService.releaseFunds(BUSINESS, vnd("21000"), "REFUND", "order-a", "ORD-A"));
        assertMoney("79000", wallet().getBalance());
        assertMoney("21000", wallet().getHoldBalance());

        assertTrue(walletService.releaseFunds(BUSINESS, vnd("21000"), "REFUND", "order-b", "ORD-B"));
        assertMoney("100000", wallet().getBalance());
        assertMoney("0", wallet().getHoldBalance());
        assertEquals(2, transactionRepository.findAll().stream()
                .filter(tx -> tx.getTransactionType() == TransactionType.REFUND).count());
    }

    @Test
    void releasingMoreThanTheOrdersRemainingHoldIsRejected() {
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-a", "ORD-A");
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-b", "ORD-B");

        assertThrows(IllegalStateException.class,
                () -> walletService.releaseFunds(BUSINESS, vnd("30000"), "SETTLE", "order-a", "ORD-A"));
        assertMoney("42000", wallet().getHoldBalance());

        // Tất toán một phần + hoàn phần còn lại (kiện huỷ trước khi lấy) vẫn chạy như cũ.
        assertTrue(walletService.releaseFunds(BUSINESS, vnd("15000"), "SETTLE", "order-a", "ORD-A"));
        assertTrue(walletService.releaseFunds(BUSINESS, vnd("6000"), "REFUND", "order-a", "ORD-A"));
        assertMoney("21000", wallet().getHoldBalance());
    }

    @Test
    void retryingSettleAndRefundAfterAPartialFailureWritesEachOnlyOnce() {
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-a", "ORD-A");
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-b", "ORD-B");

        // Lần đầu: tất toán xong nhưng hoàn hỏng (order-service vẫn để HELD).
        assertTrue(walletService.releaseFunds(BUSINESS, vnd("15000"), "SETTLE", "order-a", "ORD-A"));

        // Job đối soát của order-service gọi lại cả hai: SETTLE bỏ qua, REFUND chạy.
        assertFalse(walletService.releaseFunds(BUSINESS, vnd("15000"), "SETTLE", "order-a", "ORD-A"));
        assertTrue(walletService.releaseFunds(BUSINESS, vnd("6000"), "REFUND", "order-a", "ORD-A"));
        // Lần gọi lại thứ hai (phản hồi lần trước bị mất): không ghi gì thêm.
        assertFalse(walletService.releaseFunds(BUSINESS, vnd("15000"), "SETTLE", "order-a", "ORD-A"));
        assertFalse(walletService.releaseFunds(BUSINESS, vnd("6000"), "REFUND", "order-a", "ORD-A"));

        assertMoney("64000", wallet().getBalance());
        assertMoney("21000", wallet().getHoldBalance());
        assertEquals(2, transactionRepository.findAll().stream()
                .filter(tx -> "order-a".equals(tx.getOrderId()) && !PrepaidHoldStates.isHold(tx)).count());
    }

    @Test
    void walletHistoryMarksEachHoldWithItsOutcome() {
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-settled", "ORD-S");
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-refunded", "ORD-R");
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-open", "ORD-O");
        walletService.releaseFunds(BUSINESS, vnd("21000"), "SETTLE", "order-settled", "ORD-S");
        walletService.releaseFunds(BUSINESS, vnd("21000"), "REFUND", "order-refunded", "ORD-R");

        Map<String, String> states = new HashMap<>();
        for (PaymentTransaction tx : walletService.getTransactionsByUserId(BUSINESS)) {
            if (PrepaidHoldStates.isHold(tx)) {
                states.put(tx.getOrderId(), tx.getHoldState());
            }
        }
        assertEquals(Map.of(
                "order-settled", PrepaidHoldStates.SETTLED,
                "order-refunded", PrepaidHoldStates.REFUNDED,
                "order-open", PrepaidHoldStates.HELD), states);
    }

    @Test
    void reconciliationCountsOpenPrepaidHoldsAsExpected() {
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-open", "ORD-O");
        walletService.holdFunds(BUSINESS, vnd("21000"), "order-done", "ORD-D");
        walletService.releaseFunds(BUSINESS, vnd("21000"), "SETTLE", "order-done", "ORD-D");

        assertEquals(List.of(), driverEscrowLedger.reconciliation(7).get("holdBalanceMismatches"));

        // hold_balance trôi khỏi sổ (vd. bị lấy nhầm) thì vẫn bị báo.
        Wallet drifted = wallet();
        drifted.setHoldBalance(BigDecimal.ZERO);
        walletRepository.save(drifted);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> mismatches =
                (List<Map<String, Object>>) driverEscrowLedger.reconciliation(7).get("holdBalanceMismatches");
        assertEquals(1, mismatches.size());
        assertMoney("21000", (BigDecimal) mismatches.getFirst().get("prepaidHolds"));
        assertMoney("-21000", (BigDecimal) mismatches.getFirst().get("difference"));
    }
}
