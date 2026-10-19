package fit.iuh.se.orderservice.service.promotion;

import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;

class VietnamTimeTest {

    @Test
    void aCampaignStartingAt1943VietnamTimeHasStartedBy2003VietnamTime() {
        // Lỗi gặp 19/10/2026: lưu thẳng 19:43 (giờ VN) rồi so với now() UTC nên tới
        // 02:43 sáng hôm sau mới coi là bắt đầu.
        LocalDateTime startsAtUtc = VietnamTime.toUtc(LocalDateTime.of(2026, 10, 19, 19, 43));
        LocalDateTime nowUtc = LocalDateTime.of(2026, 10, 19, 13, 3); // 20:03 giờ VN

        assertEquals(LocalDateTime.of(2026, 10, 19, 12, 43), startsAtUtc);
        assertFalse(nowUtc.isBefore(startsAtUtc));
    }

    @Test
    void conversionCrossesMidnightAndRoundTrips() {
        LocalDateTime vietnam = LocalDateTime.of(2026, 1, 1, 0, 0);

        assertEquals(LocalDateTime.of(2025, 12, 31, 17, 0), VietnamTime.toUtc(vietnam));
        assertEquals(vietnam, VietnamTime.toVietnam(VietnamTime.toUtc(vietnam)));
    }

    @Test
    void anOpenEndStaysOpen() {
        assertNull(VietnamTime.toUtc(null));
        assertNull(VietnamTime.toVietnam(null));
    }
}
