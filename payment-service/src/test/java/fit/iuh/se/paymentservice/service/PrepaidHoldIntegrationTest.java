package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.*;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import java.math.BigDecimal;
import java.util.UUID;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(properties = {
        "spring.rabbitmq.listener.simple.auto-startup=false", "spring.rabbitmq.listener.direct.auto-startup=false",
        "sepay.webhook.api-key=test", "app.jwt.secret=01234567890123456789012345678901",
        "app.internal-api-key=test", "app.company-account.bank-id=TEST", "app.company-account.bank-name=TEST",
        "app.company-account.number=0", "app.company-account.holder=Test"})
@Testcontainers
class PrepaidHoldIntegrationTest {
    @Container static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");
    @DynamicPropertySource static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }
    @Autowired PrepaidHoldService service;
    @Autowired WalletRepository wallets;
    @Autowired PaymentTransactionRepository transactions;
    @Autowired JdbcTemplate jdbc;

    @Test void successfulReplayAfterLostResponseDoesNotDebitTwice() {
        var request = request("100");
        fund(request.ownerUserId(), "200");
        var first = service.hold(request);
        var replay = service.hold(request);
        assertEquals(first, replay);
        assertEquals("SUCCEEDED", replay.status());
        assertMoney(request.ownerUserId(), "100", "100");
        assertEquals(1, transactions.findByOrderId(request.orderId().toString()).size());
    }

    @Test void concurrentDuplicateHasOneLedgerEntry() throws Exception {
        var request = request("100");
        fund(request.ownerUserId(), "200");
        try (var executor = Executors.newFixedThreadPool(2)) {
            var start = new CountDownLatch(1);
            Callable<PrepaidHoldResponse> call = () -> { start.await(); return service.hold(request); };
            var a = executor.submit(call); var b = executor.submit(call); start.countDown();
            assertEquals(a.get(30, TimeUnit.SECONDS), b.get(30, TimeUnit.SECONDS));
        }
        assertMoney(request.ownerUserId(), "100", "100");
        assertEquals(1, transactions.findByOrderId(request.orderId().toString()).size());
    }

    @Test void terminalInsufficientFundsSurvivesTopUpAndNewAttemptCanSucceed() {
        var request = request("100");
        var failure = service.hold(request);
        assertEquals("FAILED_TERMINAL", failure.status());
        fund(request.ownerUserId(), "200");
        assertEquals(failure, service.hold(request));
        assertMoney(request.ownerUserId(), "200", "0");
        assertTrue(transactions.findByOrderId(request.orderId().toString()).isEmpty());
        var fresh = new PrepaidHoldRequest(UUID.randomUUID(), UUID.randomUUID(), "ORD-NEW", request.ownerUserId(), request.amount());
        assertEquals("SUCCEEDED", service.hold(fresh).status());
    }

    @Test void conflictingPayloadOrDifferentOperationForSameOrderCannotMutateWallet() {
        var request = request("100"); fund(request.ownerUserId(), "300"); service.hold(request);
        assertThrows(org.springframework.web.server.ResponseStatusException.class, () -> service.hold(
                new PrepaidHoldRequest(request.operationId(), request.orderId(), request.orderCode(), request.ownerUserId(), new BigDecimal("101"))));
        assertThrows(org.springframework.web.server.ResponseStatusException.class, () -> service.hold(
                new PrepaidHoldRequest(UUID.randomUUID(), request.orderId(), request.orderCode(), request.ownerUserId(), request.amount())));
        assertMoney(request.ownerUserId(), "200", "100");
    }

    @Test void ledgerInsertFailureRollsBackWalletAndOperationTogether() {
        var request = request("100"); fund(request.ownerUserId(), "200");
        // A constraint fault after wallet mutation forces rollback of the same transaction.
        String constraint = "reject_" + UUID.randomUUID().toString().replace("-", "");
        jdbc.execute("ALTER TABLE payment_transactions ADD CONSTRAINT " + constraint
                + " CHECK (order_id <> '" + request.orderId() + "')");
        try {
            assertThrows(RuntimeException.class, () -> service.hold(request));
            assertMoney(request.ownerUserId(), "200", "0");
            assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM prepaid_hold_operations WHERE operation_id = ?",
                    Integer.class, request.operationId()));
        } finally { jdbc.execute("ALTER TABLE payment_transactions DROP CONSTRAINT " + constraint); }
        assertEquals("SUCCEEDED", service.hold(request).status());
    }

    private PrepaidHoldRequest request(String amount) {
        return new PrepaidHoldRequest(UUID.randomUUID(), UUID.randomUUID(), "ORD-TEST", UUID.randomUUID(), new BigDecimal(amount));
    }
    private void fund(UUID owner, String balance) {
        Wallet wallet = wallets.findByUserId(owner.toString()).orElseGet(() -> Wallet.builder().userId(owner.toString()).build());
        wallet.setBalance(new BigDecimal(balance)); wallets.save(wallet);
    }
    private void assertMoney(UUID owner, String balance, String held) {
        Wallet wallet = wallets.findByUserId(owner.toString()).orElseThrow();
        assertEquals(0, new BigDecimal(balance).compareTo(wallet.getBalance()));
        assertEquals(0, new BigDecimal(held).compareTo(wallet.getHoldBalance()));
    }
}
