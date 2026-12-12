package iuh.fit.se.fleetservice.outbox;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * fleet-service mới bật Flyway: DB đang chạy (bảng nghiệp vụ do ddl-auto tạo, chưa có
 * flyway_schema_history) phải được baseline ở 0 rồi chạy V1 tạo outbox_events,
 * giữ nguyên dữ liệu cũ; khởi động lại thì không chạy gì thêm.
 */
@Testcontainers(disabledWithoutDocker = true)
class OutboxFlywayMigrationTest {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @Test
    void baselinesExistingDdlAutoSchemaAndCreatesOutboxTable() {
        JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
        jdbc.execute("CREATE TABLE legacy_business_table (id INT PRIMARY KEY)");
        jdbc.execute("INSERT INTO legacy_business_table VALUES (1)");

        Flyway flyway = Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .baselineOnMigrate(true).baselineVersion("0")
                .load();

        assertThat(flyway.migrate().migrationsExecuted).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT to_regclass('public.outbox_events') IS NOT NULL", Boolean.class)).isTrue();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM legacy_business_table", Integer.class)).isEqualTo(1);
        assertThat(flyway.migrate().migrationsExecuted).isZero();
    }
}
