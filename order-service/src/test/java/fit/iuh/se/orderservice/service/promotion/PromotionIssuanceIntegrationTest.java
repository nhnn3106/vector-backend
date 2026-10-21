package fit.iuh.se.orderservice.service.promotion;

import fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties;
import fit.iuh.se.orderservice.dto.request.PromotionCampaignRequest;
import fit.iuh.se.orderservice.dto.response.LoyaltyVoucherResponse;
import fit.iuh.se.orderservice.dto.response.PromotionCampaignResponse;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.service.EnterpriseLoyaltyPolicy;
import fit.iuh.se.orderservice.service.EnterpriseLoyaltyService;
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
import java.time.ZoneOffset;
import java.time.YearMonth;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.junit.jupiter.api.Assertions.*;

/** Phát voucher của chương trình khuyến mãi trên Postgres thật (khoá dòng, unique, quota, ngân sách). */
@SpringJUnitConfig(PromotionIssuanceIntegrationTest.Config.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class PromotionIssuanceIntegrationTest {

    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");
    static { POSTGRES.start(); }

    @Configuration
    @EnableTransactionManagement(proxyTargetClass = true)
    @EnableJpaRepositories(basePackageClasses = OrderRepository.class)
    @Import({PromotionIssuer.class, PromotionCampaignRepository.class, PromotionCampaignService.class,
            EnterpriseLoyaltyService.class, EnterpriseLoyaltyPolicy.class, EnterpriseLoyaltyProperties.class})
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
    @Autowired PromotionIssuer issuer;
    @Autowired PromotionCampaignService campaigns;
    @Autowired EnterpriseLoyaltyService loyalty;
    JdbcTemplate jdbc;

    private final UUID admin = UUID.randomUUID();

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
        jdbc.execute("DELETE FROM promotion_campaigns WHERE id <> '" + PromotionCampaign.MONTHLY_LOYALTY_ID + "'");
        jdbc.execute("UPDATE promotion_campaigns SET status = 'ACTIVE', issued_count = 0, issued_value = 0");
        jdbc.execute("DELETE FROM orders");
        jdbc.execute("DELETE FROM enterprise_tiers");
    }

    @Test
    void aMilestoneVoucherIsIssuedOnceWhenTheEnterpriseReachesN() {
        UUID enterprise = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        UUID id = activate(milestone("Đủ 3 đơn giảm 20.000đ", 3).build());

        deliver(enterprise, owner, 2, "40000");
        assertEquals(0, issuer.onOrderDelivered(enterprise, owner));
        deliver(enterprise, owner, 1, "40000");
        assertEquals(1, issuer.onOrderDelivered(enterprise, owner));
        assertEquals(0, issuer.onOrderDelivered(enterprise, owner), "the same milestone must not pay twice");

        List<LoyaltyVoucherResponse> vouchers = loyalty.campaignVouchers(id, 0, 10);
        assertEquals(1, vouchers.size());
        assertEquals(owner, vouchers.getFirst().ownerUserId());
        assertMoney(20000, vouchers.getFirst().voucherAmount());
        assertEquals("Đủ 3 đơn giảm 20.000đ", vouchers.getFirst().campaignName());
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM enterprise_loyalty_notification_outbox", Integer.class));
        PromotionCampaignResponse campaign = campaigns.get(id);
        assertEquals(1, campaign.issuedCount());
        assertTrue(campaign.conditionsLocked());
    }

    @Test
    void activationPaysEnterprisesThatAlreadyReachedTheMilestone() {
        UUID enterprise = UUID.randomUUID();
        deliver(enterprise, UUID.randomUUID(), 3, "40000");
        PromotionCampaignRequest request = milestone("Đã đủ từ trước", 3).countingWindow("LIFETIME").build();

        UUID id = activate(request);

        assertEquals(1, loyalty.campaignVouchers(id, 0, 10).size());
    }

    @Test
    void repeatableMilestonesStopAtTheLimitPerEnterprise() {
        UUID enterprise = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        UUID id = activate(milestone("Mỗi 2 đơn", 2).repeatable(true).maxPerEnterprise(2).build());
        deliver(enterprise, owner, 7, "40000");

        assertEquals(2, issuer.onOrderDelivered(enterprise, owner));
        assertEquals(2, loyalty.campaignVouchers(id, 0, 10).size());
    }

    @Test
    void quotaAndBudgetAreNeverExceeded() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        deliver(a, UUID.randomUUID(), 1, "40000");
        deliver(b, UUID.randomUUID(), 1, "40000");
        // 20% tối đa 30.000đ, ngân sách 50.000đ: chỉ đủ cho 1 voucher theo giá trị tối đa.
        UUID id = activate(milestone("Ngân sách nhỏ", 1).discountType("PERCENT").discountValue(new BigDecimal("0.2"))
                .maxDiscountAmount(new BigDecimal("30000")).budgetAmount(new BigDecimal("50000")).build());

        assertEquals(1, loyalty.campaignVouchers(id, 0, 10).size());
        assertMoney(30000, campaigns.get(id).issuedValue());
    }

    @Test
    void cheapOrdersDoNotCountTowardTheMilestone() {
        UUID enterprise = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        UUID id = activate(milestone("Chống đơn rác", 3).minCountedBaseFee(new BigDecimal("30000")).build());
        deliver(enterprise, owner, 5, "10000");
        deliver(enterprise, owner, 2, "35000");

        assertEquals(0, issuer.onOrderDelivered(enterprise, owner));
        assertEquals(0, loyalty.campaignVouchers(id, 0, 10).size());
    }

    @Test
    void targetsTiersAndNewEnterprisesNarrowWhoQualifies() {
        UUID gold = UUID.randomUUID();
        UUID silver = UUID.randomUUID();
        UUID outsider = UUID.randomUUID();
        for (UUID enterprise : List.of(gold, silver, outsider)) {
            deliver(enterprise, UUID.randomUUID(), 1, "40000");
        }
        jdbc.update("INSERT INTO enterprise_tiers (enterprise_id, owner_user_id, tier, delivered_orders, discount_rate, evaluated_at) VALUES (?, ?, 'VANG', 1, 0.05, now())",
                gold, UUID.randomUUID());
        jdbc.update("INSERT INTO enterprise_tiers (enterprise_id, owner_user_id, tier, delivered_orders, discount_rate, evaluated_at) VALUES (?, ?, 'BAC', 1, 0.03, now())",
                silver, UUID.randomUUID());

        UUID id = activate(milestone("Chỉ hạng Vàng", 1).eligibleTiers(List.of("VANG", "KIM_CUONG"))
                .targetEnterpriseIds(List.of(gold, silver)).build());

        List<LoyaltyVoucherResponse> vouchers = loyalty.campaignVouchers(id, 0, 10);
        assertEquals(1, vouchers.size());
        assertEquals(gold, vouchers.getFirst().enterpriseId());
    }

    @Test
    void newEnterpriseOnlyExcludesEnterprisesWithEarlierOrders() {
        UUID veteran = UUID.randomUUID();
        UUID newcomer = UUID.randomUUID();
        insertOrder(veteran, UUID.randomUUID(), "DELIVERED", "40000", LocalDateTime.now().minusDays(40),
                LocalDateTime.now().minusDays(40));
        deliver(veteran, UUID.randomUUID(), 1, "40000");
        deliver(newcomer, UUID.randomUUID(), 1, "40000");

        UUID id = activate(milestone("Chào doanh nghiệp mới", 1).newEnterpriseOnly(true).build());

        List<LoyaltyVoucherResponse> vouchers = loyalty.campaignVouchers(id, 0, 10);
        assertEquals(1, vouchers.size());
        assertEquals(newcomer, vouchers.getFirst().enterpriseId());
    }

    @Test
    void simultaneousDeliveriesAtTheMilestoneIssueExactlyOneVoucher() throws Exception {
        UUID enterprise = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        UUID id = activate(milestone("Đua nhau", 2).build());
        deliver(enterprise, owner, 2, "40000");

        CountDownLatch start = new CountDownLatch(1);
        Callable<Integer> task = () -> { start.await(); return issuer.onOrderDelivered(enterprise, owner); };
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            List<Future<Integer>> results = List.of(pool.submit(task), pool.submit(task), pool.submit(task), pool.submit(task));
            start.countDown();
            int total = 0;
            for (Future<Integer> result : results) total += result.get();
            assertEquals(1, total);
        } finally {
            pool.shutdownNow();
        }
        assertEquals(1, loyalty.campaignVouchers(id, 0, 10).size());
    }

    @Test
    void aBulkCampaignEnteredInVietnamTimeCanGrantImmediatelyAndRoundTrips() {
        UUID enterprise = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        insertOrder(enterprise, owner, "CREATED", "40000",
                null, LocalDateTime.now(ZoneOffset.UTC));
        LocalDateTime startVietnam = LocalDateTime.now(VietnamTime.ZONE).minusMinutes(1).withNano(0);
        LocalDateTime endVietnam = startVietnam.plusMinutes(15);
        PromotionCampaignResponse created = campaigns.create(base("Immediate Vietnam time grant")
                .triggerType("BULK_GRANT")
                .startsAt(startVietnam).endsAt(endVietnam).build(), admin);

        assertEquals(startVietnam, created.startsAt());
        assertEquals(endVietnam, created.endsAt());
        assertEquals(VietnamTime.toUtc(startVietnam), jdbc.queryForObject(
                "SELECT starts_at FROM promotion_campaigns WHERE id = ?", LocalDateTime.class, created.id()));
        campaigns.activate(created.id());
        issuer.bulkGrant(created.id());

        assertEquals(1, campaigns.get(created.id()).issuedCount());
        assertEquals(1, loyalty.campaignVouchers(created.id(), 0, 10).size());
        issuer.bulkGrant(created.id());
        assertEquals(1, campaigns.get(created.id()).issuedCount(), "retry must not issue another voucher");
    }

    @Test
    void bulkGrantGivesEachEligibleEnterpriseOneMoreVoucherUpToTheLimit() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        deliver(a, UUID.randomUUID(), 1, "40000");
        insertOrder(b, UUID.randomUUID(), "CANCELED", "40000", null, LocalDateTime.now());
        PromotionCampaignRequest request = base("Tết 2027").triggerType("BULK_GRANT").requiredCompletedOrders(1)
                .maxPerEnterprise(2).build();
        UUID id = activate(request);

        assertEquals(1, campaigns.grant(id).issued(), "b has no completed order yet");
        assertEquals(1, campaigns.grant(id).issued());
        assertEquals(0, campaigns.grant(id).issued(), "limit per enterprise reached");
        assertEquals(2, loyalty.campaignVouchers(id, 0, 10).size());
    }

    @Test
    void previewEstimatesWithoutIssuing() {
        deliver(UUID.randomUUID(), UUID.randomUUID(), 3, "40000");
        deliver(UUID.randomUUID(), UUID.randomUUID(), 1, "40000");

        PromotionIssuer.Preview preview = campaigns.preview(milestone("Xem trước", 3).build());

        assertEquals(1, preview.eligibleEnterprises());
        assertEquals(1, preview.vouchersToIssue());
        assertMoney(20000, preview.estimatedMaxCost());
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM enterprise_loyalty_vouchers", Integer.class));
    }

    @Test
    void onceIssuedOnlyNameQuotaBudgetAndEndDateCanChange() {
        UUID enterprise = UUID.randomUUID();
        deliver(enterprise, UUID.randomUUID(), 1, "40000");
        UUID id = activate(milestone("Ban đầu", 1).totalQuota(10).build());

        PromotionCampaignResponse updated = campaigns.update(id, milestone("Đổi tên", 5).totalQuota(20)
                .discountValue(new BigDecimal("99000")).build());
        assertEquals("Đổi tên", updated.name());
        assertEquals(20, updated.totalQuota());
        assertEquals(1, updated.requiredCompletedOrders(), "conditions stay locked");
        assertMoney(20000, updated.discountValue());

        assertThrows(BadRequestException.class, () -> campaigns.update(id, milestone("Giảm quota", 1).totalQuota(5).build()));
    }

    @Test
    void revokedVouchersCannotBeUsedAndGiveTheBudgetBack() {
        UUID enterprise = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        deliver(enterprise, owner, 1, "40000");
        UUID id = activate(milestone("Thu hồi", 1).build());
        LoyaltyVoucherResponse voucher = loyalty.campaignVouchers(id, 0, 10).getFirst();

        campaigns.revokeVoucher(voucher.id(), admin);

        assertThrows(ConflictException.class, () -> loyalty.eligible(voucher.id(), enterprise, owner, new BigDecimal("40000")));
        assertEquals("REVOKED", loyalty.campaignVouchers(id, 0, 10).getFirst().status());
        assertMoney(0, campaigns.get(id).issuedValue());
        assertThrows(ConflictException.class, () -> campaigns.revokeVoucher(voucher.id(), admin));
    }

    @Test
    void vouchersOfAPausedCampaignStayUsableButServiceTypeIsEnforced() {
        UUID enterprise = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        deliver(enterprise, owner, 1, "40000");
        UUID id = activate(milestone("Chỉ STANDARD", 1).serviceTypes(List.of("STANDARD"))
                .discountType("PERCENT").discountValue(new BigDecimal("0.25")).maxDiscountAmount(new BigDecimal("15000"))
                .minOrderBaseFee(new BigDecimal("30000")).build());
        campaigns.pause(id);
        LoyaltyVoucherResponse voucher = loyalty.campaignVouchers(id, 0, 10).getFirst();

        LoyaltyVoucherResponse usable = loyalty.eligible(voucher.id(), enterprise, owner, new BigDecimal("40000"), "STANDARD");
        assertMoney(10000, EnterpriseLoyaltyService.discountFor(usable, new BigDecimal("40000")));
        assertMoney(15000, EnterpriseLoyaltyService.discountFor(usable, new BigDecimal("90000")));
        assertThrows(ConflictException.class,
                () -> loyalty.eligible(voucher.id(), enterprise, owner, new BigDecimal("40000"), "EXPRESS"));
        assertThrows(ConflictException.class,
                () -> loyalty.eligible(voucher.id(), enterprise, owner, new BigDecimal("20000"), "STANDARD"));
    }

    @Test
    void theMonthlyLoyaltyCampaignIsEditableAndPausable() {
        UUID enterprise = UUID.randomUUID();
        YearMonth month = YearMonth.now().minusMonths(1);
        LocalDateTime mid = month.atDay(15).atTime(12, 0);
        for (int i = 0; i < 5; i++) {
            insertOrder(enterprise, UUID.fromString("11111111-1111-1111-1111-111111111111"), "DELIVERED", "40000", mid, mid);
        }
        campaigns.update(PromotionCampaign.MONTHLY_LOYALTY_ID, PromotionCampaignRequest.builder()
                .loyaltyMilestones(List.of(new PromotionCampaignRequest.Milestone(5, new BigDecimal("0.10"))))
                .maxDiscountAmount(new BigDecimal("50000")).voucherValidDays(10).build());

        campaigns.pause(PromotionCampaign.MONTHLY_LOYALTY_ID);
        assertEquals(0, loyalty.issue(month), "a paused monthly campaign issues nothing");

        campaigns.activate(PromotionCampaign.MONTHLY_LOYALTY_ID);
        assertEquals(1, loyalty.issue(month));
        LoyaltyVoucherResponse voucher = loyalty.campaignVouchers(PromotionCampaign.MONTHLY_LOYALTY_ID, 0, 10).getFirst();
        assertMoney(4000, voucher.voucherAmount());
        assertEquals(5, voucher.milestoneOrderCount());
        assertThrows(ConflictException.class, () -> campaigns.end(PromotionCampaign.MONTHLY_LOYALTY_ID));
    }

    // ---------------------------------------------------------------- helpers

    private UUID activate(PromotionCampaignRequest request) {
        UUID id = campaigns.create(request, admin).id();
        campaigns.activate(id);
        return id;
    }

    private PromotionCampaignRequest.PromotionCampaignRequestBuilder base(String name) {
        return PromotionCampaignRequest.builder().name(name).discountType("FIXED")
                .discountValue(new BigDecimal("20000")).startsAt(LocalDateTime.now().minusDays(1))
                .endsAt(LocalDateTime.now().plusDays(30));
    }

    private PromotionCampaignRequest.PromotionCampaignRequestBuilder milestone(String name, int required) {
        return base(name).triggerType("ORDER_MILESTONE").requiredCompletedOrders(required)
                .countingWindow("CAMPAIGN_PERIOD");
    }

    private void deliver(UUID enterprise, UUID owner, int count, String baseFee) {
        for (int i = 0; i < count; i++) {
            insertOrder(enterprise, owner, "DELIVERED", baseFee, LocalDateTime.now(), LocalDateTime.now());
        }
    }

    private void insertOrder(UUID enterprise, UUID owner, String status, String baseFee,
                             LocalDateTime deliveredAt, LocalDateTime createdAt) {
        UUID id = UUID.randomUUID();
        // Một doanh nghiệp luôn chỉ có một chủ: dùng lại chủ đã có nếu doanh nghiệp đã có đơn.
        List<UUID> existing = jdbc.queryForList(
                "SELECT customer_id FROM orders WHERE enterprise_id = ? LIMIT 1", UUID.class, enterprise);
        jdbc.update("""
                INSERT INTO orders (id, order_code, customer_id, enterprise_id, status, payment_method, payment_status,
                                    base_shipping_fee, shipping_fee, final_amount, delivered_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 'PREPAID', 'PAID', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                """, id, "ORD-" + id.toString().substring(0, 8), existing.isEmpty() ? owner : existing.getFirst(),
                enterprise, status, new BigDecimal(baseFee), new BigDecimal(baseFee), new BigDecimal(baseFee),
                deliveredAt, createdAt);
    }

    private static void assertMoney(long expected, BigDecimal actual) {
        assertEquals(0, BigDecimal.valueOf(expected).compareTo(actual), () -> "expected " + expected + " but was " + actual);
    }
}
