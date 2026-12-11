package fit.iuh.se.paymentservice.outbox;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.AmqpConnectException;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.support.converter.Jackson2JsonMessageConverter;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.net.ConnectException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * OutboxWriter + OutboxRelay trên Postgres thật (Testcontainers) và migration thật;
 * RabbitTemplate giả lập publisher confirm (ack / nack / mất kết nối broker).
 */
@Testcontainers(disabledWithoutDocker = true)
class OutboxRelayTest {

    private static final String MIGRATION = "src/main/resources/db/migration/V11__create_outbox_events.sql";

    static PostgreSQLContainer<?> postgres;
    static JdbcTemplate jdbc;
    static DataSourceTransactionManager txManager;

    private final RabbitTemplate rabbitTemplate = mock(RabbitTemplate.class);
    private final ConnectionFactory connectionFactory = mock(ConnectionFactory.class);
    private final Jackson2JsonMessageConverter converter = converter();
    private final List<Message> sent = new ArrayList<>();
    private final AtomicInteger brokerFailuresLeft = new AtomicInteger();
    private final java.util.Set<String> nackRoutingKeys = new java.util.HashSet<>();

    private OutboxRelay relay;
    private OutboxWriter writer;
    private TransactionTemplate tx;

    record SampleEvent(UUID orderId, String status, LocalDateTime timestamp) { }

    @BeforeAll
    static void startDatabase() throws Exception {
        postgres = new PostgreSQLContainer<>("postgres:16-alpine");
        postgres.start();
        DriverManagerDataSource ds = new DriverManagerDataSource(
                postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
        jdbc = new JdbcTemplate(ds);
        txManager = new DataSourceTransactionManager(ds);
        jdbc.execute(Files.readString(Path.of(MIGRATION)));
        // Chạy lại migration không lỗi (IF NOT EXISTS) — an toàn khi baseline lại.
        jdbc.execute(Files.readString(Path.of(MIGRATION)));
        jdbc.execute("CREATE TABLE business_rows (id UUID PRIMARY KEY, note TEXT)");
    }

    @AfterAll
    static void stopDatabase() {
        if (postgres != null) postgres.stop();
    }

    @BeforeEach
    void setUp() {
        jdbc.execute("TRUNCATE outbox_events, business_rows");
        when(rabbitTemplate.getMessageConverter()).thenReturn(converter);
        when(rabbitTemplate.getConnectionFactory()).thenReturn(connectionFactory);
        when(connectionFactory.isPublisherConfirms()).thenReturn(true);
        doAnswer(inv -> {
            if (brokerFailuresLeft.getAndUpdate(n -> Math.max(0, n - 1)) > 0) {
                throw new AmqpConnectException(new ConnectException("Connection refused"));
            }
            String routingKey = inv.getArgument(1);
            Message message = inv.getArgument(2);
            CorrelationData correlation = inv.getArgument(3);
            boolean nack = nackRoutingKeys.remove(routingKey);
            if (!nack) sent.add(message);
            correlation.getFuture().complete(new CorrelationData.Confirm(!nack, nack ? "rejected" : null));
            return null;
        }).when(rabbitTemplate).send(anyString(), anyString(), any(Message.class), any(CorrelationData.class));

        relay = new OutboxRelay(jdbc, rabbitTemplate, txManager);
        relay.enabled = false; // không chạy wakeUp nền; test gọi relayDue() trực tiếp
        relay.maxAttempts = 3;
        writer = new OutboxWriter(jdbc, rabbitTemplate, txManager, relay);
        tx = new TransactionTemplate(txManager);
    }

    @Test
    void publishesCommittedEventWithSameBodyHeadersExchangeAndRoutingKey() {
        SampleEvent event = new SampleEvent(UUID.randomUUID(), "DELIVERED", LocalDateTime.of(2026, 12, 11, 10, 30));
        tx.executeWithoutResult(s -> writer.enqueue("Order:" + event.orderId(), "OrderDelivered",
                "vector.events", "order.delivered", event));

        assertThat(relay.relayDue()).isEqualTo(1);

        assertThat(sent).hasSize(1);
        verify(rabbitTemplate).send(org.mockito.ArgumentMatchers.eq("vector.events"),
                org.mockito.ArgumentMatchers.eq("order.delivered"), any(Message.class), any(CorrelationData.class));
        Message direct = converter.toMessage(event, new MessageProperties());
        Message relayed = sent.get(0);
        assertThat(new String(relayed.getBody(), StandardCharsets.UTF_8))
                .isEqualTo(new String(direct.getBody(), StandardCharsets.UTF_8));
        assertThat(relayed.getMessageProperties().getHeaders())
                .containsEntry("__TypeId__", SampleEvent.class.getName());
        assertThat(relayed.getMessageProperties().getContentType()).isEqualTo("application/json");
        assertThat(relayed.getMessageProperties().getMessageId()).isNotBlank();

        Map<String, Object> row = jdbc.queryForMap("SELECT status, attempts, published_at FROM outbox_events");
        assertThat(row.get("status")).isEqualTo("PUBLISHED");
        assertThat(row.get("attempts")).isEqualTo(1);
        assertThat(row.get("published_at")).isNotNull();
        assertThat(relay.relayDue()).isZero();
        assertThat(sent).hasSize(1);
    }

    @Test
    void rolledBackTransactionLeavesNoEventAndNothingIsSent() {
        UUID id = UUID.randomUUID();
        assertThatThrownBy(() -> tx.executeWithoutResult(s -> {
            jdbc.update("INSERT INTO business_rows (id, note) VALUES (?, 'x')", id);
            writer.enqueue("Order:" + id, "OrderCreated", "vector.events", "order.created",
                    new SampleEvent(id, "CREATED", LocalDateTime.now()));
            throw new IllegalStateException("nghiệp vụ lỗi sau khi đã ghi event");
        })).isInstanceOf(IllegalStateException.class);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM business_rows", Integer.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM outbox_events", Integer.class)).isZero();
        assertThat(relay.relayDue()).isZero();
        verify(rabbitTemplate, never()).send(anyString(), anyString(), any(Message.class), any(CorrelationData.class));
    }

    @Test
    void enqueueInsideReadOnlyTransactionUsesOwnTransaction() {
        TransactionTemplate readOnly = new TransactionTemplate(txManager);
        readOnly.setReadOnly(true);
        readOnly.executeWithoutResult(s -> writer.enqueue("Order:R", "Test", "vector.events", "read.only",
                Map.of("routingKey", "read.only")));

        assertThat(jdbc.queryForObject("SELECT count(*) FROM outbox_events WHERE routing_key = 'read.only'",
                Integer.class)).isEqualTo(1);
        assertThat(relay.relayDue()).isEqualTo(1);
        assertThat(routingKeysSent()).containsExactly("read.only");
    }

    @Test
    void brokerDownKeepsEventPendingWithBackoffThenPublishesOnRetry() {
        enqueue("Order:A", "order.status.changed");
        brokerFailuresLeft.set(1);

        relay.relayDue();

        Map<String, Object> row = jdbc.queryForMap(
                "SELECT status, attempts, last_error, next_attempt_at > now() AS backoff FROM outbox_events");
        assertThat(row.get("status")).isEqualTo("PENDING");
        assertThat(row.get("attempts")).isEqualTo(1);
        assertThat((String) row.get("last_error")).contains("AmqpConnectException");
        assertThat(row.get("backoff")).isEqualTo(true);
        assertThat(relay.relayDue()).as("chưa tới hạn thử lại").isZero();

        makeDue();
        relay.relayDue();

        assertThat(jdbc.queryForObject("SELECT status FROM outbox_events", String.class)).isEqualTo("PUBLISHED");
        assertThat(jdbc.queryForObject("SELECT attempts FROM outbox_events", Integer.class)).isEqualTo(2);
        assertThat(sent).hasSize(1);
    }

    @Test
    void nackedPublishIsRetriedNotMarkedPublished() {
        enqueue("Order:A", "order.status.changed");
        nackRoutingKeys.add("order.status.changed");

        relay.relayDue();

        assertThat(jdbc.queryForObject("SELECT status FROM outbox_events", String.class)).isEqualTo("PENDING");
        assertThat(jdbc.queryForObject("SELECT last_error FROM outbox_events", String.class)).contains("nack");
    }

    @Test
    void marksFailedAfterMaxAttemptsAndStopsRetrying() {
        enqueue("Order:A", "order.status.changed");
        brokerFailuresLeft.set(100);

        for (int i = 0; i < 3; i++) {
            makeDue();
            relay.relayDue();
        }

        Map<String, Object> row = jdbc.queryForMap("SELECT status, attempts FROM outbox_events");
        assertThat(row.get("status")).isEqualTo("FAILED");
        assertThat(row.get("attempts")).isEqualTo(3);
        brokerFailuresLeft.set(0);
        makeDue();
        assertThat(relay.relayDue()).isZero();
        assertThat(sent).isEmpty();
    }

    @Test
    void keepsOrderWithinAggregateWhenEarlierEventIsWaitingForRetry() {
        enqueue("Order:A", "first");
        enqueue("Order:A", "second");
        enqueue("Order:B", "other");
        nackRoutingKeys.add("first"); // event đầu của Order:A bị broker từ chối

        relay.relayDue();

        assertThat(routingKeysSent()).containsExactly("other");
        makeDue();
        relay.relayDue();
        assertThat(routingKeysSent()).containsExactly("other", "first", "second");
    }

    @Test
    void cleanupDeletesOnlyOldPublishedEvents() {
        enqueue("Order:A", "old");
        enqueue("Order:B", "pending");
        relay.relayBatch();
        jdbc.update("UPDATE outbox_events SET published_at = now() - interval '100 hours' WHERE routing_key = 'old'");
        jdbc.update("UPDATE outbox_events SET status = 'PENDING', published_at = NULL WHERE routing_key = 'pending'");
        relay.enabled = true;

        assertThat(relay.cleanupPublished()).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT routing_key FROM outbox_events", String.class)).containsExactly("pending");
    }

    @Test
    void backoffGrowsExponentiallyAndIsCapped() {
        assertThat(relay.backoffMs(1)).isEqualTo(1_000);
        assertThat(relay.backoffMs(2)).isEqualTo(2_000);
        assertThat(relay.backoffMs(5)).isEqualTo(16_000);
        assertThat(relay.backoffMs(30)).isEqualTo(300_000);
    }

    private void enqueue(String aggregate, String routingKey) {
        tx.executeWithoutResult(s -> writer.enqueue(aggregate, "Test", "vector.events", routingKey,
                Map.of("routingKey", routingKey)));
    }

    private void makeDue() {
        jdbc.update("UPDATE outbox_events SET next_attempt_at = now() - interval '1 second' WHERE status = 'PENDING'");
    }

    private List<String> routingKeysSent() {
        List<String> keys = new ArrayList<>();
        for (Message m : sent) {
            keys.add(new String(m.getBody(), StandardCharsets.UTF_8).replaceAll(".*\"routingKey\":\"([^\"]+)\".*", "$1"));
        }
        return keys;
    }

    private static Jackson2JsonMessageConverter converter() {
        ObjectMapper mapper = new ObjectMapper();
        mapper.registerModule(new JavaTimeModule());
        return new Jackson2JsonMessageConverter(mapper);
    }
}
