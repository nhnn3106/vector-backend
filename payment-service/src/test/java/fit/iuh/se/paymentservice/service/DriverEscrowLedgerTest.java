package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.TransactionStatus;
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
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/** Sổ ký quỹ theo đơn trên Postgres thật: không bao giờ chạm tới tiền của đơn khác / lệnh rút. */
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
class DriverEscrowLedgerTest {
    private static final String DRIVER = "iam-driver";

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired private DriverEscrowLedger ledger;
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
    }

    private static DriverEscrowLedger.HoldRequest hold(String orderId, String amount) {
        return new DriverEscrowLedger.HoldRequest(orderId, orderId.toUpperCase(), new BigDecimal(amount),
                "ESCROW-HOLD:manifest-1:" + orderId);
    }

    private Wallet wallet() {
        return walletRepository.findByUserId(DRIVER).orElseThrow();
    }

    private void fund(String balance, String hold) {
        walletRepository.save(Wallet.builder().userId(DRIVER)
                .balance(new BigDecimal(balance)).holdBalance(new BigDecimal(hold)).build());
    }

    private static void assertMoney(String expected, BigDecimal actual) {
        assertEquals(0, new BigDecimal(expected).compareTo(actual), () -> "Expected " + expected + " but was " + actual);
    }

    @Test
    void holdBatchIsAllOrNothing() {
        fund("500000", "0");

        assertThrows(IllegalStateException.class,
                () -> ledger.holdBatch(DRIVER, List.of(hold("order-a", "300000"), hold("order-b", "300000"))));

        assertMoney("500000", wallet().getBalance());
        assertMoney("0", wallet().getHoldBalance());
        assertTrue(escrowRepository.findAll().stream().allMatch(e -> e.getHeldAmount().signum() == 0));
    }

    @Test
    void holdIsIdempotentPerHoldKey() {
        fund("500000", "0");

        ledger.holdBatch(DRIVER, List.of(hold("order-a", "300000")));
        ledger.holdBatch(DRIVER, List.of(hold("order-a", "300000")));

        assertMoney("200000", wallet().getBalance());
        assertMoney("300000", wallet().getHoldBalance());
        assertMoney("300000", ledger.available(DRIVER, "order-a"));
    }

    @Test
    void releaseNeverTakesAnotherOrdersEscrowOrAPendingWithdrawal() {
        // 300.000 ký quỹ đơn A + 100.000 lệnh rút đang chờ cùng nằm trong hold_balance.
        fund("500000", "100000");
        ledger.holdBatch(DRIVER, List.of(hold("order-a", "300000")));

        BigDecimal released = ledger.release(DRIVER, "order-never-held", "ORD-X", new BigDecimal("300000"));

        assertMoney("0", released);
        assertMoney("400000", wallet().getHoldBalance());
        assertMoney("300000", ledger.available(DRIVER, "order-a"));
        assertTrue(transactionRepository.findByOrderId("order-never-held").stream()
                .anyMatch(tx -> tx.getStatus() == TransactionStatus.NEEDS_REVIEW));
    }

    @Test
    void releaseAndConsumeAreCappedAtTheOrdersOwnEscrow() {
        fund("500000", "0");
        ledger.holdBatch(DRIVER, List.of(hold("order-a", "200000"), hold("order-b", "100000")));

        assertMoney("200000", ledger.release(DRIVER, "order-a", "ORD-A", new BigDecimal("250000")));
        assertMoney("0", ledger.release(DRIVER, "order-a", "ORD-A", new BigDecimal("200000")));
        assertMoney("100000", ledger.consume(DRIVER, "order-b", "ORD-B", new BigDecimal("100000")));

        Wallet after = wallet();
        // 500k − 300k giữ + 200k trả lại đơn A; 100k của đơn B đã chuyển đi.
        assertMoney("400000", after.getBalance());
        assertMoney("0", after.getHoldBalance());
    }

    @Test
    void releaseHoldsUndoesAFailedAcceptanceAndFreesTheKeyForANewOffer() {
        fund("500000", "0");
        DriverEscrowLedger.HoldRequest request = hold("order-a", "300000");
        String operation = java.util.UUID.randomUUID().toString();
        var receipt = ledger.holdBatch(DRIVER, operation, List.of(request));
        var release = new DriverEscrowLedger.ReleaseRequest(request.holdKey(), receipt.reservations().getFirst().reservationId());

        ledger.releaseHolds(DRIVER, operation, List.of(release));
        ledger.releaseHolds(DRIVER, operation, List.of(release));

        assertMoney("500000", wallet().getBalance());
        assertMoney("0", wallet().getHoldBalance());
        assertEquals(1, transactionRepository.findByOrderId("order-a").stream()
                .filter(tx -> tx.getTransactionType() == TransactionType.DRIVER_ESCROW_REFUND).count());

        // Một offer ghép đơn mới cho cùng chuyến + đơn (cùng holdKey) giữ lại được.
        ledger.holdBatch(DRIVER, java.util.UUID.randomUUID().toString(), List.of(request));
        assertMoney("200000", wallet().getBalance());
        assertMoney("300000", ledger.available(DRIVER, "order-a"));
    }
}
