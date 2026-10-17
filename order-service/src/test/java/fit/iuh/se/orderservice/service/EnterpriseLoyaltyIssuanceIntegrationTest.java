package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties;
import fit.iuh.se.orderservice.dto.response.LoyaltyVoucherResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import jakarta.persistence.EntityManagerFactory;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.LocalContainerEntityManagerFactoryBean;
import org.springframework.orm.jpa.vendor.HibernateJpaVendorAdapter;
import org.springframework.test.context.junit.jupiter.SpringJUnitConfig;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.testcontainers.containers.PostgreSQLContainer;

import javax.sql.DataSource;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;

@SpringJUnitConfig(EnterpriseLoyaltyIssuanceIntegrationTest.Config.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class EnterpriseLoyaltyIssuanceIntegrationTest {

    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");
    static { POSTGRES.start(); }

    private static final ZoneId VN_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");

    @Configuration
    @EnableTransactionManagement(proxyTargetClass = true)
    @EnableJpaRepositories(basePackageClasses = OrderRepository.class)
    @Import({EnterpriseLoyaltyService.class, EnterpriseLoyaltyPolicy.class, EnterpriseLoyaltyProperties.class})
    static class Config {
        @Bean DataSource dataSource() {
            return new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        }
        @Bean LocalContainerEntityManagerFactoryBean entityManagerFactory(DataSource dataSource) {
            var factory = new LocalContainerEntityManagerFactoryBean();
            factory.setDataSource(dataSource);
            factory.setPackagesToScan("fit.iuh.se.orderservice.entities");
            factory.setJpaVendorAdapter(new HibernateJpaVendorAdapter());
            factory.setJpaPropertyMap(Map.of("hibernate.hbm2ddl.auto", "create"));
            return factory;
        }
        @Bean PlatformTransactionManager transactionManager(EntityManagerFactory factory) {
            return new JpaTransactionManager(factory);
        }
        @Bean JdbcTemplate jdbcTemplate(DataSource dataSource) { return new JdbcTemplate(dataSource); }
    }

    @Autowired DataSource dataSource;
    @Autowired EnterpriseLoyaltyService loyaltyService;
    @Autowired EnterpriseLoyaltyProperties properties;
    @Autowired PlatformTransactionManager transactionManager;
    JdbcTemplate jdbc;

    @BeforeAll
    void migrations() {
        jdbc = new JdbcTemplate(dataSource);
        jdbc.execute("DROP TABLE IF EXISTS prepaid_hold_intents");
        jdbc.execute("DROP TABLE IF EXISTS order_create_operations");
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V3__order_creation_financial_safety.sql"),
                new ClassPathResource("db/migration/V4__allow_payment_pending_order_status.sql")
        ).execute(dataSource);
        jdbc.execute("ALTER TABLE orders DROP COLUMN IF EXISTS loyalty_voucher_id, DROP COLUMN IF EXISTS loyalty_voucher_code, DROP COLUMN IF EXISTS loyalty_voucher_amount");
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V5__enterprise_loyalty_vouchers.sql"),
                new ClassPathResource("db/migration/V7__enterprise_loyalty_notification_outbox.sql"),
                new ClassPathResource("db/migration/V10__promotion_campaigns.sql"))
                .execute(dataSource);
    }

    @BeforeEach
    void cleanData() {
        jdbc.execute("DELETE FROM enterprise_loyalty_notification_outbox");
        jdbc.execute("DELETE FROM enterprise_loyalty_vouchers");
        jdbc.execute("DELETE FROM orders");
    }

    private void insertOrder(UUID orderId, UUID customerId, UUID enterpriseId, String status,
                             BigDecimal baseShippingFee, BigDecimal shippingFee, LocalDateTime deliveredAt) {
        jdbc.update("""
                INSERT INTO orders (id, order_code, customer_id, enterprise_id, status, payment_method, payment_status,
                                    base_shipping_fee, shipping_fee, final_amount, delivered_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 'PREPAID', 'HELD', ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, orderId, "ORD-" + orderId.toString().substring(0, 8), customerId, enterpriseId,
                status, baseShippingFee, shippingFee, shippingFee, deliveredAt);
    }

    @Test
    @DisplayName("Issuance filters: only DELIVERED counted; CANCELED, RETURNING, RETURNED, and non-enterprise excluded")
    void testOnlyDeliveredEnterpriseOrdersCounted() {
        UUID enterpriseId = UUID.randomUUID();
        UUID ownerId = UUID.randomUUID();
        YearMonth targetMonth = YearMonth.of(2026, 9);
        LocalDateTime midMonth = targetMonth.atDay(15).atTime(10, 0)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();

        // 20 DELIVERED orders for this enterprise
        for (int i = 0; i < 20; i++) {
            insertOrder(UUID.randomUUID(), ownerId, enterpriseId, "DELIVERED",
                    new BigDecimal("40000"), new BigDecimal("38000"), midMonth);
        }

        // Add excluded orders:
        insertOrder(UUID.randomUUID(), ownerId, enterpriseId, OrderStatus.CANCELED.name(), new BigDecimal("40000"), new BigDecimal("40000"), midMonth);
        insertOrder(UUID.randomUUID(), ownerId, enterpriseId, OrderStatus.RETURNING.name(), new BigDecimal("40000"), new BigDecimal("40000"), midMonth);
        insertOrder(UUID.randomUUID(), ownerId, enterpriseId, OrderStatus.RETURNED.name(), new BigDecimal("40000"), new BigDecimal("40000"), midMonth);
        // Non-enterprise order (enterpriseId = null)
        insertOrder(UUID.randomUUID(), ownerId, null, "DELIVERED", new BigDecimal("40000"), new BigDecimal("40000"), midMonth);

        int issued = loyaltyService.issue(targetMonth);
        assertEquals(1, issued, "Exactly one voucher should be issued for the enterprise");

        List<LoyaltyVoucherResponse> vouchers = loyaltyService.adminList(0, 10);
        assertEquals(1, vouchers.size());
        LoyaltyVoucherResponse v = vouchers.getFirst();
        assertEquals(20, v.deliveredOrderCount(), "Only DELIVERED orders should be counted");
        assertEquals(20, v.milestoneOrderCount());
        assertEquals(0, new BigDecimal("0.20").compareTo(v.milestoneRate()));
    }

    @Test
    @DisplayName("Historical average uses baseShippingFee; shippingFee / tier discount does NOT lower average")
    void testHistoricalAverageUsesBaseShippingFee() {
        UUID enterpriseId = UUID.randomUUID();
        UUID ownerId = UUID.randomUUID();
        YearMonth targetMonth = YearMonth.of(2026, 9);
        LocalDateTime midMonth = targetMonth.atDay(10).atTime(14, 0)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();

        // 20 orders: baseShippingFee = 50,000, but shippingFee = 30,000 (after heavy tier discounts)
        for (int i = 0; i < 20; i++) {
            insertOrder(UUID.randomUUID(), ownerId, enterpriseId, "DELIVERED",
                    new BigDecimal("50000"), new BigDecimal("30000"), midMonth);
        }

        loyaltyService.issue(targetMonth);

        LoyaltyVoucherResponse v = loyaltyService.adminList(0, 10).getFirst();
        assertEquals(0, new BigDecimal("50000").compareTo(v.historicalAverageBaseShippingFee()),
                "Average must be computed on baseShippingFee, not discounted shippingFee");
        // 20% of 50,000 = 10,000
        assertEquals(0, new BigDecimal("10000").compareTo(v.voucherAmount()));
        // 80% of 50,000 = 40,000
        assertEquals(0, new BigDecimal("40000").compareTo(v.minimumEligibleBaseShippingFee()));
    }

    @Test
    @DisplayName("Time boundaries: only previous calendar month; current-month and older orders excluded; VN zone respected")
    void testCalendarMonthAndTimezoneBoundaries() {
        UUID enterpriseId = UUID.randomUUID();
        UUID ownerId = UUID.randomUUID();
        YearMonth targetMonth = YearMonth.of(2026, 9);

        // 19 orders comfortably in September
        LocalDateTime midSept = targetMonth.atDay(15).atTime(12, 0)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
        for (int i = 0; i < 19; i++) {
            insertOrder(UUID.randomUUID(), ownerId, enterpriseId, "DELIVERED",
                    new BigDecimal("50000"), new BigDecimal("50000"), midSept);
        }

        // 1 order at the very last second of September in Asia/Ho_Chi_Minh: 2026-09-30 23:59:59
        LocalDateTime lastSecondSept = targetMonth.atEndOfMonth().atTime(23, 59, 59)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
        insertOrder(UUID.randomUUID(), ownerId, enterpriseId, "DELIVERED",
                new BigDecimal("50000"), new BigDecimal("50000"), lastSecondSept);

        // 1 order at the first second of October in Asia/Ho_Chi_Minh: 2026-10-01 00:00:00 (excluded from Sept)
        LocalDateTime firstSecondOct = YearMonth.of(2026, 10).atDay(1).atTime(0, 0, 0)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
        insertOrder(UUID.randomUUID(), ownerId, enterpriseId, "DELIVERED",
                new BigDecimal("50000"), new BigDecimal("50000"), firstSecondOct);

        // 1 older order in August: 2026-08-31 23:59:59 VN (excluded from Sept)
        LocalDateTime lastSecondAug = YearMonth.of(2026, 8).atEndOfMonth().atTime(23, 59, 59)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
        insertOrder(UUID.randomUUID(), ownerId, enterpriseId, "DELIVERED",
                new BigDecimal("50000"), new BigDecimal("50000"), lastSecondAug);

        // When evaluating September: exactly 19 + 1 = 20 orders should be counted
        loyaltyService.issue(targetMonth);

        List<LoyaltyVoucherResponse> vouchers = loyaltyService.adminList(0, 10);
        assertEquals(1, vouchers.size());
        assertEquals(20, vouchers.getFirst().deliveredOrderCount(),
                "Must include exactly the 20 orders falling into the September VN calendar month");
    }

    @Test
    @DisplayName("Milestones: 20->20%, 50->30%, 100->50%, metadata sourcePeriod and expiry correct")
    void testMilestonesAndMetadata() {
        UUID ent20 = UUID.randomUUID(), ent50 = UUID.randomUUID(), ent100 = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        YearMonth targetMonth = YearMonth.of(2026, 8);
        LocalDateTime time = targetMonth.atDay(15).atTime(12, 0)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();

        for (int i = 0; i < 20; i++) insertOrder(UUID.randomUUID(), owner, ent20, "DELIVERED", new BigDecimal("50000"), new BigDecimal("50000"), time);
        for (int i = 0; i < 50; i++) insertOrder(UUID.randomUUID(), owner, ent50, "DELIVERED", new BigDecimal("50000"), new BigDecimal("50000"), time);
        for (int i = 0; i < 100; i++) insertOrder(UUID.randomUUID(), owner, ent100, "DELIVERED", new BigDecimal("50000"), new BigDecimal("50000"), time);

        loyaltyService.issue(targetMonth);

        var v20 = loyaltyService.list(owner, ent20, true, 0, 10).getFirst();
        var v50 = loyaltyService.list(owner, ent50, true, 0, 10).getFirst();
        var v100 = loyaltyService.list(owner, ent100, true, 0, 10).getFirst();

        assertEquals(0, new BigDecimal("0.20").compareTo(v20.milestoneRate()));
        assertEquals(0, new BigDecimal("0.30").compareTo(v50.milestoneRate()));
        assertEquals(0, new BigDecimal("0.50").compareTo(v100.milestoneRate()));

        assertEquals(LocalDateTime.of(2026, 8, 1, 0, 0), v20.sourcePeriodStart());
        assertEquals(LocalDateTime.of(2026, 9, 1, 0, 0), v20.sourcePeriodEnd());
        long daysUntilExpiry = ChronoUnit.DAYS.between(v20.issuedAt(), v20.expiresAt());
        assertEquals(30, daysUntilExpiry, "Expiry should be approximately issuedAt + 30 days");
    }

    @Test
    @DisplayName("Issuance idempotency: invoking issue twice for same enterprise and period produces exactly 1 voucher row")
    void testIssuanceIdempotency() {
        UUID enterpriseId = UUID.randomUUID();
        UUID ownerId = UUID.randomUUID();
        YearMonth targetMonth = YearMonth.of(2026, 9);
        LocalDateTime midMonth = targetMonth.atDay(15).atTime(12, 0)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();

        for (int i = 0; i < 20; i++) {
            insertOrder(UUID.randomUUID(), ownerId, enterpriseId, "DELIVERED",
                    new BigDecimal("50000"), new BigDecimal("50000"), midMonth);
        }

        int firstRun = loyaltyService.issue(targetMonth);
        assertEquals(1, firstRun, "First issuance should insert 1 voucher");

        int secondRun = loyaltyService.issue(targetMonth);
        assertEquals(0, secondRun, "Second issuance must be idempotent (0 inserted due to ON CONFLICT DO NOTHING)");

        Integer voucherCount = jdbc.queryForObject(
                "SELECT count(*) FROM enterprise_loyalty_vouchers WHERE enterprise_id = ?",
                Integer.class, enterpriseId);
        assertEquals(1, voucherCount, "Exactly 1 voucher row must exist in the database");
    }

    @Test
    @DisplayName("Ownership negative test: User B cannot list, query eligibility, or consume User A's voucher")
    void testOwnershipIsolation() {
        UUID enterpriseA = UUID.randomUUID();
        UUID userA = UUID.randomUUID();
        UUID enterpriseB = UUID.randomUUID();
        UUID userB = UUID.randomUUID();
        YearMonth targetMonth = YearMonth.of(2026, 9);
        LocalDateTime midMonth = targetMonth.atDay(15).atTime(12, 0)
                .atZone(VN_ZONE).withZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();

        for (int i = 0; i < 20; i++) {
            insertOrder(UUID.randomUUID(), userA, enterpriseA, "DELIVERED",
                    new BigDecimal("50000"), new BigDecimal("50000"), midMonth);
        }
        loyaltyService.issue(targetMonth);

        LoyaltyVoucherResponse voucherA = loyaltyService.list(userA, enterpriseA, true, 0, 10).getFirst();
        assertNotNull(voucherA);

        // 1. User B lists vouchers -> returns empty list
        List<LoyaltyVoucherResponse> userBVouchers = loyaltyService.list(userB, enterpriseA, false, 0, 10);
        assertTrue(userBVouchers.isEmpty(), "User B must not see User A's vouchers");

        // 2. User B checks eligibility on User A's voucher -> ConflictException
        assertThrows(ConflictException.class, () ->
                loyaltyService.eligible(voucherA.id(), enterpriseA, userB, new BigDecimal("50000")));

        // 3. User A checks eligibility with wrong enterprise (enterprise B) -> ConflictException
        assertThrows(ConflictException.class, () ->
                loyaltyService.eligible(voucherA.id(), enterpriseB, userA, new BigDecimal("50000")));

        // 4. User B attempts to consume User A's voucher on an order -> ConflictException
        Order maliciousOrder = Order.builder()
                .id(UUID.randomUUID())
                .orderCode("ORD-MALICIOUS")
                .customerId(userB)
                .enterpriseId(enterpriseA)
                .loyaltyVoucherId(voucherA.id())
                .baseShippingFee(new BigDecimal("50000"))
                .build();
        assertThrows(ConflictException.class, () ->
                new org.springframework.transaction.support.TransactionTemplate(transactionManager).execute(statusCallback -> {
                    loyaltyService.consume(maliciousOrder);
                    return null;
                }));

        // Voucher in DB must remain AVAILABLE
        String status = jdbc.queryForObject(
                "SELECT status FROM enterprise_loyalty_vouchers WHERE id = ?",
                String.class, voucherA.id());
        assertEquals("AVAILABLE", status);
    }
}
