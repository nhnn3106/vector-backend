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
     * Số script V*.sql trong db/migration — đếm từ classpath để thêm migration mới
     * không phải sửa lại hằng số này.
     */
    private static final int MIGRATION_COUNT = countVersionedMigrations();

    private static int countVersionedMigrations() {
        try {
            java.net.URL dir = PaymentFlywayMigrationTest.class.getClassLoader().getResource("db/migration");
            if (dir == null) {
                throw new IllegalStateException("db/migration not found on classpath");
            }
            try (java.util.stream.Stream<java.nio.file.Path> files = java.nio.file.Files.list(java.nio.file.Paths.get(dir.toURI()))) {
                int count = (int) files.map(p -> p.getFileName().toString())
                        .filter(name -> name.matches("V\\d+__.+\\.sql"))
                        .count();
                if (count == 0) {
                    throw new IllegalStateException("no versioned migrations found in " + dir);
                }
                return count;
            }
        } catch (Exception e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @Test
    void migratesCleanDatabaseExactlyOnceAndRestartsWithoutError() throws Exception {
        String schema = schema("clean");
        createSchema(schema);
        Flyway flyway = flyway(schema);

        assertEquals(MIGRATION_COUNT, flyway.migrate().migrationsExecuted);
        assertTrue(tableExists(schema, "cod_settlements"));
        assertTrue(tableExists(schema, "platform_revenue_entries"));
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
        assertTrue(tableExists(schema, "platform_revenue_entries"));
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

    @Test
    void backfillsDriverEscrowsFromLegacyTransactions() throws Exception {
        String schema = schema("escrow_backfill");
        createSchema(schema);
        try (Connection connection = connection(); Statement statement = connection.createStatement()) {
            statement.execute("CREATE TABLE " + schema + ".wallets (id BIGSERIAL PRIMARY KEY, user_id VARCHAR(100))");
            statement.execute("CREATE TABLE " + schema + ".payment_transactions (id BIGSERIAL PRIMARY KEY, "
                    + "wallet_id BIGINT, order_id VARCHAR(255), transaction_type VARCHAR(50), amount NUMERIC(19,2))");
            statement.execute("INSERT INTO " + schema + ".wallets (id, user_id) VALUES (1, 'driver-a')");
            statement.execute("INSERT INTO " + schema + ".payment_transactions (wallet_id, order_id, transaction_type, amount) VALUES "
                    // Đơn 1: giữ 300k, chưa trả — còn 300k.
                    + "(1, 'order-1', 'DRIVER_ESCROW_HOLD', 300000),"
                    // Đơn 2: giữ 200k, đã trả 200k — còn 0.
                    + "(1, 'order-2', 'DRIVER_ESCROW_HOLD', 200000), (1, 'order-2', 'DRIVER_ESCROW_REFUND', 200000),"
                    // Đơn 3: chưa từng giữ nhưng bị "trả" nhầm từ hold_balance gộp — không tạo dòng.
                    + "(1, 'order-3', 'DRIVER_ESCROW_REFUND', 50000),"
                    // Đơn 4: giữ 100k nhưng đã ra 150k (lấy nhầm) — chặn ở 100k.
                    + "(1, 'order-4', 'DRIVER_ESCROW_HOLD', 100000), (1, 'order-4', 'DRIVER_ESCROW_REMITTED', 150000)");
        }

        assertEquals(MIGRATION_COUNT, flyway(schema).migrate().migrationsExecuted);

        try (Connection connection = connection(); Statement statement = connection.createStatement();
             ResultSet result = statement.executeQuery("SELECT order_id, held_amount, released_amount FROM "
                     + schema + ".driver_escrows WHERE driver_user_id = 'driver-a' ORDER BY order_id")) {
            assertTrue(result.next());
            assertEquals("order-1", result.getString(1));
            assertEquals(0, new java.math.BigDecimal("300000").compareTo(result.getBigDecimal(2)));
            assertEquals(0, java.math.BigDecimal.ZERO.compareTo(result.getBigDecimal(3)));
            assertTrue(result.next());
            assertEquals("order-2", result.getString(1));
            assertEquals(0, new java.math.BigDecimal("200000").compareTo(result.getBigDecimal(3)));
            assertTrue(result.next());
            assertEquals("order-4", result.getString(1));
            assertEquals(0, new java.math.BigDecimal("100000").compareTo(result.getBigDecimal(3)));
            org.junit.jupiter.api.Assertions.assertFalse(result.next());
        }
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
