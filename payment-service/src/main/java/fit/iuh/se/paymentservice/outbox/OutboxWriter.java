package fit.iuh.se.paymentservice.outbox;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Transactional outbox: thay cho {@code rabbitTemplate.convertAndSend(...)}.
 *
 * Event được chuyển thành message AMQP bằng đúng MessageConverter của RabbitTemplate
 * (body JSON + header {@code __TypeId__}...) rồi ghi vào bảng {@code outbox_events}
 * TRONG transaction đang chạy (PROPAGATION_REQUIRED). Transaction rollback thì
 * event biến mất cùng thay đổi nghiệp vụ; commit xong thì {@link OutboxRelay}
 * mới gửi lên broker. Gọi ngoài transaction thì tự mở một transaction ngắn chỉ
 * để ghi bản ghi outbox.
 *
 * Không gọi từ {@code afterCommit()}/{@code @TransactionalEventListener(AFTER_COMMIT)}:
 * lúc đó transaction đã commit, câu INSERT sẽ không bao giờ được commit.
 */
@Component
public class OutboxWriter {

    static final String INSERT_SQL = """
            INSERT INTO outbox_events
                (message_id, aggregate, event_type, exchange, routing_key, payload, headers, content_type)
            VALUES (?, ?, ?, ?, ?, CAST(? AS json), CAST(? AS json), ?)
            """;

    private final JdbcTemplate jdbc;
    private final RabbitTemplate rabbitTemplate;
    private final TransactionTemplate transactionTemplate;
    private final TransactionTemplate newTransactionTemplate;
    private final OutboxRelay relay;
    private final ObjectMapper headerMapper = new ObjectMapper();

    public OutboxWriter(JdbcTemplate jdbc, RabbitTemplate rabbitTemplate,
                        PlatformTransactionManager transactionManager, OutboxRelay relay) {
        this.jdbc = jdbc;
        this.rabbitTemplate = rabbitTemplate;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.newTransactionTemplate = new TransactionTemplate(transactionManager);
        this.newTransactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.relay = relay;
    }

    /**
     * @param aggregate  khoá thứ tự (vd "Order:&lt;id&gt;"): các event cùng aggregate được gửi
     *                   đúng thứ tự ghi; null = không ràng buộc thứ tự
     * @param eventType  tên event để tra cứu/vận hành (không gửi đi)
     */
    public void enqueue(String aggregate, String eventType, String exchange, String routingKey, Object event) {
        Message message = rabbitTemplate.getMessageConverter().toMessage(event, new MessageProperties());
        MessageProperties props = message.getMessageProperties();
        String payload = new String(message.getBody(), charset(props));
        String headers = toJson(props.getHeaders());
        UUID messageId = UUID.randomUUID();
        Object[] args = {messageId, aggregate, eventType, exchange, routingKey, payload, headers,
                props.getContentType()};
        if (TransactionSynchronizationManager.isActualTransactionActive()
                && TransactionSynchronizationManager.isCurrentTransactionReadOnly()) {
            // Transaction chỉ-đọc không có thay đổi nghiệp vụ để gắn kèm, và Postgres
            // từ chối INSERT trong đó: ghi outbox bằng transaction riêng.
            newTransactionTemplate.executeWithoutResult(status -> jdbc.update(INSERT_SQL, args));
            relay.wakeUp();
            return;
        }
        transactionTemplate.executeWithoutResult(status -> jdbc.update(INSERT_SQL, args));
        wakeRelayAfterCommit();
    }

    private void wakeRelayAfterCommit() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    relay.wakeUp();
                }
            });
        } else {
            relay.wakeUp();
        }
    }

    private static java.nio.charset.Charset charset(MessageProperties props) {
        String encoding = props.getContentEncoding();
        return encoding == null ? StandardCharsets.UTF_8 : java.nio.charset.Charset.forName(encoding);
    }

    private String toJson(Map<String, Object> headers) {
        try {
            return headerMapper.writeValueAsString(headers == null ? Map.of() : new LinkedHashMap<>(headers));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Không serialize được header AMQP của event outbox", e);
        }
    }
}
