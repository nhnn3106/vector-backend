package fit.iuh.se.paymentservice.outbox;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Luồng thật của payment-service: JPA entity listener của PaymentTransaction ghi
 * "wallet.transaction.recorded" vào outbox trong cùng transaction lưu bút toán.
 */
@SpringBootTest(properties = {
        "spring.rabbitmq.listener.simple.auto-startup=false", "spring.rabbitmq.listener.direct.auto-startup=false",
        "outbox.relay.enabled=false",
        "sepay.webhook.api-key=test", "app.jwt.secret=01234567890123456789012345678901",
        "app.internal-api-key=test", "app.company-account.bank-id=TEST", "app.company-account.bank-name=TEST",
        "app.company-account.number=0", "app.company-account.holder=Test"})
@Testcontainers(disabledWithoutDocker = true)
class PaymentOutboxJpaIntegrationTest {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired WalletRepository wallets;
    @Autowired PaymentTransactionRepository transactions;
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager transactionManager;

    @Test
    void committedTransactionWritesWalletEventToOutbox() {
        String userId = UUID.randomUUID().toString();
        new TransactionTemplate(transactionManager).executeWithoutResult(s -> recordDeposit(userId));

        Map<String, Object> row = jdbc.queryForMap(
                "SELECT exchange, routing_key, aggregate, status, payload::text AS payload FROM outbox_events WHERE aggregate = ?",
                "Wallet:" + userId);
        assertThat(row.get("exchange")).isEqualTo("vector.events");
        assertThat(row.get("routing_key")).isEqualTo("wallet.transaction.recorded");
        assertThat(row.get("status")).isEqualTo("PENDING");
        assertThat((String) row.get("payload")).contains(userId).contains("\"transactionType\":\"DEPOSIT\"");
    }

    @Test
    void rolledBackTransactionLeavesNoWalletEvent() {
        String userId = UUID.randomUUID().toString();
        assertThatThrownBy(() -> new TransactionTemplate(transactionManager).executeWithoutResult(s -> {
            recordDeposit(userId);
            throw new IllegalStateException("lỗi sau khi đã lưu bút toán");
        })).isInstanceOf(IllegalStateException.class);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM outbox_events WHERE aggregate = ?", Integer.class,
                "Wallet:" + userId)).isZero();
        assertThat(wallets.findByUserId(userId)).isEmpty();
    }

    private void recordDeposit(String userId) {
        Wallet wallet = wallets.save(Wallet.builder().userId(userId).balance(new BigDecimal("100000")).build());
        transactions.saveAndFlush(PaymentTransaction.builder().wallet(wallet).amount(new BigDecimal("100000"))
                .transactionType(TransactionType.DEPOSIT).status(TransactionStatus.SUCCESS)
                .description("Nạp tiền test").build());
    }
}
