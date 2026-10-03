package fit.iuh.se.paymentservice;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

@Testcontainers(disabledWithoutDocker = true)
class PaymentFlywayMigrationTest {
    /**
     * Số script trong db/migration (V1 cod_settlements, V2 CHECK loại giao dịch hoàn ký quỹ,
     * V3 drop wallets.deposit_balance).
     */
    private static final int MIGRATION_COUNT = 4;

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @Test
    void migratesCleanDatabaseExactlyOnceAndRestartsWithoutError() throws Exception {
        String schema = schema("clean");
        createSchema(schema);
        Flyway flyway = flyway(schema);

        assertEquals(MIGRATION_COUNT, flyway.migrate().migrationsExecuted);
        assertTrue(tableExists(schema, "cod_settlements"));
        assertEquals(0, flyway.migrate().migrationsExecuted);
        assertEquals(1, successfulVersionOneRows(schema));
    }

    @Test
    void baselinesLegacySchemaAtZeroAndStillRunsVersionOne() throws Exception {
        String schema = schema("legacy");
        createSchema(schema);
        try (Connection connection = connection(); Statement statement = connection.createStatement()) {
            statement.execute("CREATE TABLE " + schema + ".wallets (id BIGSERIAL PRIMARY KEY)");
        }

        Flyway flyway = flyway(schema);
        assertEquals(MIGRATION_COUNT, flyway.migrate().migrationsExecuted);
        assertTrue(tableExists(schema, "cod_settlements"));
        assertEquals(0, flyway.migrate().migrationsExecuted);
        assertEquals(1, successfulVersionOneRows(schema));
    }

    @Test
    void adoptsSchemaWhereHibernateAlreadyCreatedCodSettlements() throws Exception {
        String schema = schema("hibernate_made");
        createSchema(schema);
        try (Connection connection = connection(); Statement statement = connection.createStatement()) {
            statement.execute("CREATE TABLE " + schema + ".wallets (id BIGSERIAL PRIMARY KEY)");
            statement.execute("CREATE TABLE " + schema + ".cod_settlements ("
                    + "id BIGSERIAL PRIMARY KEY, order_id VARCHAR(100), driver_user_id VARCHAR(100), "
                    + "state VARCHAR(24), winning_reference_code VARCHAR(100))");
        }

        Flyway flyway = flyway(schema);
        assertEquals(MIGRATION_COUNT, flyway.migrate().migrationsExecuted);
        assertEquals(0, flyway.migrate().migrationsExecuted);
        assertEquals(1, successfulVersionOneRows(schema));
    }

    private Flyway flyway(String schema) {
        return Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .defaultSchema(schema)
                .schemas(schema)
                .baselineOnMigrate(true)
                .baselineVersion("0")
                .locations("classpath:db/migration")
                .load();
    }

    private void createSchema(String schema) throws Exception {
        try (Connection connection = connection(); Statement statement = connection.createStatement()) {
            statement.execute("CREATE SCHEMA " + schema);
        }
    }

    private boolean tableExists(String schema, String table) throws Exception {
        try (Connection connection = connection(); Statement statement = connection.createStatement();
             ResultSet result = statement.executeQuery("SELECT to_regclass('" + schema + "." + table + "') IS NOT NULL")) {
            result.next();
            return result.getBoolean(1);
        }
    }

    private int successfulVersionOneRows(String schema) throws Exception {
        try (Connection connection = connection(); Statement statement = connection.createStatement();
             ResultSet result = statement.executeQuery("SELECT count(*) FROM " + schema
                     + ".flyway_schema_history WHERE version = '1' AND success")) {
            result.next();
            return result.getInt(1);
        }
    }

    private Connection connection() throws Exception {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private String schema(String prefix) {
        return prefix + "_" + UUID.randomUUID().toString().replace("-", "");
    }
}
