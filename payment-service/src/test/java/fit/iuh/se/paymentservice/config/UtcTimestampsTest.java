package fit.iuh.se.paymentservice.config;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class UtcTimestampsTest {
    private final JsonMapper mapper = JsonMapper.builder().addModule(UtcTimestamps.module()).build();

    @Test
    void localDateTimesAreWrittenAsUtcInstants() {
        LocalDateTime utc = LocalDateTime.of(2026, 10, 11, 15, 16, 45, 925_734_000);

        String json = mapper.writeValueAsString(Map.of("requestedAt", utc));

        assertEquals("{\"requestedAt\":\"2026-10-11T15:16:45.925Z\"}", json);
        // Trình duyệt ở VN đọc ra 22:16, không còn 15:16.
        assertEquals(22, OffsetDateTime.parse("2026-10-11T15:16:45.925Z")
                .atZoneSameInstant(ZoneId.of("Asia/Ho_Chi_Minh")).getHour());
    }

    @Test
    void entitiesReturnedByControllersCarryTheSuffix() {
        PaymentTransaction tx = PaymentTransaction.builder()
                .createdAt(LocalDateTime.of(2026, 10, 11, 0, 5)).build();

        String json = mapper.writeValueAsString(tx);

        assertTrue(json.contains("\"createdAt\":\"2026-10-11T00:05:00.000Z\""), json);
    }
}
