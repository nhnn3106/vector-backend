package fit.iuh.se.paymentservice.outbox;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.AmqpConnectException;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Gửi các bản ghi {@code outbox_events} PENDING lên RabbitMQ.
 *
 * Mỗi lô: một transaction khoá {@code FOR UPDATE SKIP LOCKED} (nhiều instance chạy
 * song song không gửi trùng), gửi từng message và CHỜ publisher confirm, rồi đánh
 * dấu PUBLISHED. Lỗi thì tăng attempts và hẹn lại theo backoff luỹ thừa; quá
 * {@code outbox.relay.max-attempts} lần thì FAILED (không tự gửi nữa, cần người xem).
 *
 * Thứ tự: một event chỉ được chọn khi không còn event PENDING nào cũ hơn cùng
 * aggregate, nên các event của cùng một đơn/tài khoản đi đúng thứ tự ghi.
 *
 * Bảo đảm at-least-once: broker đã nhận nhưng chưa kịp UPDATE thì lần sau gửi lại,
 * consumer phải chịu được trùng (message_id của AMQP = outbox message_id).
 */
@Slf4j
@Component
public class OutboxRelay {

    static final String SELECT_DUE_SQL = """
            SELECT o.id, o.message_id, o.exchange, o.routing_key, o.payload::text AS payload,
                   o.headers::text AS headers, o.content_type, o.attempts
            FROM outbox_events o
            WHERE o.status = 'PENDING' AND o.next_attempt_at <= now()
              AND NOT EXISTS (
                    SELECT 1 FROM outbox_events e
                    WHERE e.aggregate = o.aggregate AND e.status = 'PENDING' AND e.id < o.id)
            ORDER BY o.id
            LIMIT ?
            FOR UPDATE OF o SKIP LOCKED
            """;

    private final JdbcTemplate jdbc;
    private final RabbitTemplate rabbitTemplate;
    private final TransactionTemplate transactionTemplate;
    private final ObjectMapper headerMapper = new ObjectMapper();
    private final ExecutorService wakeExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "outbox-relay-wake");
        t.setDaemon(true);
        return t;
    });
    private final AtomicBoolean wakePending = new AtomicBoolean();
    private final AtomicBoolean warnedNoConfirms = new AtomicBoolean();

    @Value("${outbox.relay.enabled:true}")
    boolean enabled = true;
    @Value("${outbox.relay.batch-size:50}")
    int batchSize = 50;
    @Value("${outbox.relay.max-attempts:20}")
    int maxAttempts = 20;
    @Value("${outbox.relay.confirm-timeout-ms:5000}")
    long confirmTimeoutMs = 5000;
    @Value("${outbox.relay.backoff-initial-ms:1000}")
    long backoffInitialMs = 1000;
    @Value("${outbox.relay.backoff-max-ms:300000}")
    long backoffMaxMs = 300_000;
    @Value("${outbox.relay.max-batches-per-run:20}")
    int maxBatchesPerRun = 20;
    @Value("${outbox.cleanup.retention-hours:72}")
    int retentionHours = 72;

    public OutboxRelay(JdbcTemplate jdbc, RabbitTemplate rabbitTemplate, PlatformTransactionManager transactionManager) {
        this.jdbc = jdbc;
        this.rabbitTemplate = rabbitTemplate;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
    }

    /** Lưới an toàn: quét định kỳ (event ghi ngoài luồng wakeUp, event đang chờ backoff). */
    @Scheduled(fixedDelayString = "${outbox.relay.poll-delay-ms:1000}",
            initialDelayString = "${outbox.relay.initial-delay-ms:5000}")
    public void poll() {
        if (!enabled) return;
        try {
            relayDue();
        } catch (Exception e) {
            log.warn("[OUTBOX] Vòng gửi outbox lỗi: {}", e.getMessage(), e);
        }
    }

    /** Gọi sau commit để gửi ngay, không đợi vòng poll (gộp nhiều lần gọi liên tiếp). */
    public void wakeUp() {
        if (!enabled || !wakePending.compareAndSet(false, true)) return;
        try {
            wakeExecutor.execute(() -> {
                wakePending.set(false);
                poll();
            });
        } catch (Exception e) {
            wakePending.set(false);
        }
    }

    /** Gửi hết event đến hạn (tối đa {@code maxBatchesPerRun} lô); trả về số event đã xử lý. */
    public int relayDue() {
        int total = 0;
        for (int i = 0; i < maxBatchesPerRun; i++) {
            int processed = relayBatch();
            total += processed;
            if (processed == 0) break;
        }
        return total;
    }

    /** Một lô trong một transaction; trả về số bản ghi đã thử gửi. */
    public int relayBatch() {
        Integer processed = transactionTemplate.execute(status -> {
            List<Row> rows = jdbc.query(SELECT_DUE_SQL, (rs, n) -> new Row(
                    rs.getLong("id"),
                    rs.getObject("message_id", UUID.class),
                    rs.getString("exchange"),
                    rs.getString("routing_key"),
                    rs.getString("payload"),
                    rs.getString("headers"),
                    rs.getString("content_type"),
                    rs.getInt("attempts")), batchSize);
            for (Row row : rows) {
                try {
                    send(row);
                    jdbc.update("""
                            UPDATE outbox_events
                            SET status = 'PUBLISHED', published_at = now(), attempts = attempts + 1, last_error = NULL
                            WHERE id = ?
                            """, row.id());
                } catch (AmqpConnectException brokerDown) {
                    // Không kết nối được broker: các bản ghi còn lại chắc chắn cũng lỗi,
                    // dừng lô để không đốt attempts của chúng và không giữ khoá lâu.
                    markFailedAttempt(row, brokerDown);
                    return 0;
                } catch (Exception failure) {
                    markFailedAttempt(row, failure);
                }
            }
            return rows.size();
        });
        return processed == null ? 0 : processed;
    }

    private void send(Row row) throws Exception {
        MessageProperties props = new MessageProperties();
        props.setContentType(row.contentType());
        props.setContentEncoding(StandardCharsets.UTF_8.name());
        props.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
        props.setMessageId(row.messageId().toString());
        Map<String, Object> headers = headerMapper.readValue(row.headers(), new TypeReference<>() { });
        headers.forEach(props::setHeader);
        Message message = new Message(row.payload().getBytes(StandardCharsets.UTF_8), props);

        if (!rabbitTemplate.getConnectionFactory().isPublisherConfirms()) {
            if (warnedNoConfirms.compareAndSet(false, true)) {
                log.warn("[OUTBOX] Chưa bật spring.rabbitmq.publisher-confirm-type=correlated: "
                        + "gửi không chờ confirm, không phát hiện được message broker từ chối.");
            }
            rabbitTemplate.send(row.exchange(), row.routingKey(), message);
            return;
        }
        CorrelationData correlation = new CorrelationData(row.messageId().toString());
        rabbitTemplate.send(row.exchange(), row.routingKey(), message, correlation);
        CorrelationData.Confirm confirm = correlation.getFuture().get(confirmTimeoutMs, TimeUnit.MILLISECONDS);
        if (!confirm.ack()) {
            throw new IllegalStateException("Broker nack: " + confirm.reason());
        }
    }

    private void markFailedAttempt(Row row, Exception failure) {
        int attempts = row.attempts() + 1;
        String error = truncate(failure.getClass().getSimpleName() + ": " + failure.getMessage());
        if (attempts >= maxAttempts) {
            log.error("[OUTBOX] Event {} ({} -> {}) FAILED sau {} lần: {}",
                    row.id(), row.exchange(), row.routingKey(), attempts, error);
            jdbc.update("UPDATE outbox_events SET status = 'FAILED', attempts = ?, last_error = ? WHERE id = ?",
                    attempts, error, row.id());
            return;
        }
        long delayMs = backoffMs(attempts);
        log.warn("[OUTBOX] Gửi event {} ({} -> {}) lỗi lần {}, thử lại sau {} ms: {}",
                row.id(), row.exchange(), row.routingKey(), attempts, delayMs, error);
        jdbc.update("""
                UPDATE outbox_events
                SET attempts = ?, last_error = ?, next_attempt_at = now() + (? * interval '1 millisecond')
                WHERE id = ?
                """, attempts, error, delayMs, row.id());
    }

    long backoffMs(int attempts) {
        long delay = backoffInitialMs;
        for (int i = 1; i < attempts && delay < backoffMaxMs; i++) delay *= 2;
        return Math.min(delay, backoffMaxMs);
    }

    /** Dọn event đã gửi quá hạn giữ; FAILED giữ lại để tra soát. */
    @Scheduled(cron = "${outbox.cleanup.cron:0 17 * * * *}")
    public int cleanupPublished() {
        if (!enabled) return 0;
        int deleted = jdbc.update("""
                DELETE FROM outbox_events
                WHERE id IN (SELECT id FROM outbox_events
                             WHERE status = 'PUBLISHED' AND published_at < now() - (? * interval '1 hour')
                             LIMIT 10000)
                """, retentionHours);
        if (deleted > 0) log.info("[OUTBOX] Đã dọn {} event đã gửi.", deleted);
        return deleted;
    }

    @PreDestroy
    void shutdown() {
        wakeExecutor.shutdownNow();
    }

    private static String truncate(String text) {
        return text == null || text.length() <= 1000 ? text : text.substring(0, 1000);
    }

    record Row(long id, UUID messageId, String exchange, String routingKey, String payload,
               String headers, String contentType, int attempts) {
    }
}
