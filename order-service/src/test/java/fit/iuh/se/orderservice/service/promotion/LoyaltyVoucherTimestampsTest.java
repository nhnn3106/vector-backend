package fit.iuh.se.orderservice.service.promotion;

import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.dto.response.LoyaltyVoucherResponse;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LoyaltyVoucherTimestampsTest {
    @Test
    void voucherInstantsCarryUtcSoClientsCanDisplayVietnamTime() throws Exception {
        LocalDateTime issued = LocalDateTime.of(2026, 10, 21, 1, 2, 0);
        var voucher = new LoyaltyVoucherResponse(UUID.randomUUID(), "TEST-VOUCHER", null, null,
                null, null, null, null, null, null, null, null, "AVAILABLE",
                issued, issued.plusDays(30), issued.plusMinutes(1), null, null, null,
                null, null, "FIXED", null, List.of(), issued.plusMinutes(2));
        var mapper = new ObjectMapper().findAndRegisterModules();
        var json = mapper.readTree(mapper.writeValueAsString(voucher));

        for (String field : List.of("issuedAt", "expiresAt", "usedAt", "revokedAt")) {
            assertTrue(json.get(field).asText().endsWith("Z"), field);
        }
        assertEquals("2026-10-21T01:02:00.000Z", json.get("issuedAt").asText());
        assertEquals(8, Instant.parse(json.get("issuedAt").asText()).atZone(
                java.time.ZoneId.of("Asia/Ho_Chi_Minh")).getHour());
    }
}
