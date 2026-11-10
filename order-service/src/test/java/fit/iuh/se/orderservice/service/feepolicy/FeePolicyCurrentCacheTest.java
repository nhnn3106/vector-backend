package fit.iuh.se.orderservice.service.feepolicy;

import fit.iuh.se.orderservice.config.TierProperties;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * current() được gọi ở mỗi lần báo giá/tạo đơn: phải dùng cache (không lấy kết nối DB
 * mỗi lần — nguyên nhân cạn pool khi tải) nhưng vẫn đổi đúng giờ lịch kế tiếp có hiệu lực.
 */
class FeePolicyCurrentCacheTest {

    private static final OffsetDateTime T0 = OffsetDateTime.of(2026, 11, 10, 0, 0, 0, 0, ZoneOffset.UTC);
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final AtomicInteger effectiveQueries = new AtomicInteger();
    private final List<OffsetDateTime> upcoming = new ArrayList<>();
    private FeePolicyService service;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        service = new FeePolicyService(jdbc, new TierProperties(), new BigDecimal("0.5"), 30, 7);
        when(jdbc.query(anyString(), any(org.springframework.jdbc.core.RowMapper.class), any(Object[].class)))
                .thenAnswer(invocation -> {
                    String sql = invocation.getArgument(0);
                    if (sql.contains("effective_at <=")) {
                        effectiveQueries.incrementAndGet();
                        return List.of(); // không có lịch -> mặc định
                    }
                    return List.copyOf(upcoming);
                });
    }

    private void at(OffsetDateTime time) {
        service.setClock(Clock.fixed(time.toInstant(), ZoneOffset.UTC));
    }

    @Test
    void reusesCurrentPolicyWithinTtl() {
        at(T0);
        service.current();
        at(T0.plusSeconds(10));
        service.current();
        service.current();
        assertThat(effectiveQueries).hasValue(1);

        at(T0.plus(FeePolicyService.CURRENT_TTL).plusSeconds(1));
        service.current();
        assertThat(effectiveQueries).hasValue(2);
    }

    @Test
    void neverCachesPastNextEffectiveAt() {
        upcoming.add(T0.plusSeconds(5));
        at(T0);
        service.current();
        at(T0.plusSeconds(5));
        service.current();
        assertThat(effectiveQueries).hasValue(2);
    }

    @Test
    void evictForcesReload() {
        at(T0);
        service.current();
        service.evictCurrent();
        service.current();
        assertThat(effectiveQueries).hasValue(2);
    }
}
