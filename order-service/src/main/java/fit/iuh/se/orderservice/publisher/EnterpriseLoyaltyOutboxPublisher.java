package fit.iuh.se.orderservice.publisher;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.config.RabbitMQConfig;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.UUID;

@Slf4j
@Component
@RequiredArgsConstructor
public class EnterpriseLoyaltyOutboxPublisher {
    private final JdbcTemplate jdbc;
    private final RabbitTemplate rabbitTemplate;
    private final ObjectMapper objectMapper = new ObjectMapper();

    @Scheduled(fixedDelayString = "${loyalty.enterprise.outbox-delay-ms:5000}")
    public void publishPending() {
        var events = jdbc.queryForList("""
                SELECT event_id, event_type, payload::text AS payload
                FROM enterprise_loyalty_notification_outbox
                WHERE status = 'PENDING' AND next_attempt_at <= CURRENT_TIMESTAMP
                ORDER BY created_at LIMIT 50
                """);
        for (var event : events) publish(event);
    }

    private void publish(Map<String, Object> event) {
        UUID eventId = (UUID) event.get("event_id");
        try {
            Map<String, Object> payload = objectMapper.readValue((String) event.get("payload"), new TypeReference<>() { });
            rabbitTemplate.convertAndSend(RabbitMQConfig.EXCHANGE_NAME, (String) event.get("event_type"), payload);
            jdbc.update("""
                    UPDATE enterprise_loyalty_notification_outbox
                    SET status = 'PUBLISHED', published_at = CURRENT_TIMESTAMP, last_error = NULL
                    WHERE event_id = ? AND status = 'PENDING'
                    """, eventId);
        } catch (Exception failure) {
            log.warn("Could not publish loyalty event {}", eventId, failure);
            jdbc.update("""
                    UPDATE enterprise_loyalty_notification_outbox
                    SET attempt_count = attempt_count + 1,
                        next_attempt_at = CURRENT_TIMESTAMP + INTERVAL '30 seconds', last_error = ?
                    WHERE event_id = ? AND status = 'PENDING'
                    """, failure.getMessage(), eventId);
        }
    }
}
