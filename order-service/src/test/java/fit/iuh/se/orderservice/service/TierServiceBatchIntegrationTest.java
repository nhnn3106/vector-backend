package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.entities.DriverDeliveryOutcome;
import fit.iuh.se.orderservice.entities.DriverRating;
import fit.iuh.se.orderservice.entities.DriverTier;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.repositories.*;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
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
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * T8 / MT 8.3: xét hạng theo lô phải ra đúng kết quả của cách cũ (2 query cho mỗi tài xế)
 * và số câu SQL không tăng theo số tài xế.
 */
@SpringJUnitConfig(TierServiceBatchIntegrationTest.Config.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class TierServiceBatchIntegrationTest {
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");
    static { POSTGRES.start(); }

    @Configuration
    @EnableTransactionManagement(proxyTargetClass = true)
    @EnableJpaRepositories(basePackageClasses = OrderRepository.class)
    @Import({TierService.class, TierPolicy.class, TierProperties.class})
    static class Config {
        @Bean DataSource dataSource() {
            return new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        }
        @Bean LocalContainerEntityManagerFactoryBean entityManagerFactory(DataSource dataSource) {
            var factory = new LocalContainerEntityManagerFactoryBean();
            factory.setDataSource(dataSource);
            factory.setPackagesToScan("fit.iuh.se.orderservice.entities");
            factory.setJpaVendorAdapter(new HibernateJpaVendorAdapter());
            factory.setJpaPropertyMap(Map.of(
                    "hibernate.hbm2ddl.auto", "create",
                    "hibernate.generate_statistics", "true",
                    "hibernate.jdbc.batch_size", "50",
                    "hibernate.order_inserts", "true",
                    "hibernate.order_updates", "true"));
            return factory;
        }
        @Bean PlatformTransactionManager transactionManager(EntityManagerFactory factory) {
            return new JpaTransactionManager(factory);
        }
        @Bean FeePolicyService feePolicyService() {
            FeePolicyService service = mock(FeePolicyService.class);
            Map<MembershipTier, BigDecimal> discount = new EnumMap<>(MembershipTier.class);
            Map<MembershipTier, BigDecimal> fee = new EnumMap<>(MembershipTier.class);
            for (MembershipTier tier : MembershipTier.values()) {
                discount.put(tier, new BigDecimal("0.01"));
                fee.put(tier, new BigDecimal("0.0" + (tier.ordinal() + 1)));
            }
            when(service.current()).thenReturn(new FeePolicyService.Effective(null,
                    new FeePolicy(discount, fee, new BigDecimal("0.5"))));
            return service;
        }
        @Bean JdbcTemplate jdbcTemplate(DataSource dataSource) { return new JdbcTemplate(dataSource); }
    }

    @Autowired TierService tierService;
    @Autowired TierPolicy policy;
    @Autowired TierProperties properties;
    @Autowired DriverRatingRepository ratings;
    @Autowired DriverDeliveryOutcomeRepository outcomes;
    @Autowired DriverTierRepository tiers;
    @Autowired EntityManagerFactory emf;
    @Autowired JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        jdbc.execute("TRUNCATE driver_ratings, driver_delivery_outcomes, driver_tiers");
        properties.getDriver().setRatingWindow(3);
    }

    /** Dữ liệu mẫu: 0..5 đánh giá mỗi tài xế (cửa sổ = 3 nên có người bị cắt), kết quả giao đủ kiểu. */
    private List<UUID> seed(int drivers, boolean preexistingTiers) {
        List<UUID> ids = new ArrayList<>();
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        for (int i = 0; i < drivers; i++) {
            UUID driverId = UUID.randomUUID();
            ids.add(driverId);
            for (int r = 0; r < (i + 1) % 6; r++) {
                DriverRating rating = ratings.save(DriverRating.builder().orderId(UUID.randomUUID()).driverId(driverId)
                        .businessUserId(UUID.randomUUID()).stars(1 + (i + r) % 5).build());
                jdbc.update("UPDATE driver_ratings SET created_at = ? WHERE id = ?", now.minusHours(r * 5L + i), rating.getId());
            }
            for (int o = 0; o < (i % 4) * 4; o++) {
                outcomes.save(DriverDeliveryOutcome.builder().taskId(UUID.randomUUID()).driverId(driverId)
                        .orderId(UUID.randomUUID())
                        .outcome(o % 5 == 0 ? DriverDeliveryOutcome.FAILED : DriverDeliveryOutcome.SUCCESS)
                        .completedAt(now.minusDays(o % 2 == 0 ? 1 : 200)) // một nửa nằm ngoài cửa sổ 90 ngày
                        .onTime(o % 3 == 0 ? null : o % 3 == 1).build());
            }
            if (preexistingTiers) {
                tiers.save(oldTier(driverId, MembershipTier.DONG, now));
            }
        }
        // Tài xế đã có hạng nhưng không còn rating/kết quả nào: vẫn phải được xét lại.
        UUID idle = UUID.randomUUID();
        ids.add(idle);
        tiers.save(oldTier(idle, MembershipTier.VANG, now));
        return ids;
    }

    private DriverTier oldTier(UUID driverId, MembershipTier tier, LocalDateTime now) {
        return DriverTier.builder().driverId(driverId).tier(tier)
                .avgRating(BigDecimal.ONE).ratingCount(9).successRate(BigDecimal.ONE).onTimeRate(BigDecimal.ONE)
                .deliveryCount(9).platformFeeRate(BigDecimal.ZERO).evaluatedAt(now.minusDays(7)).build();
    }

    /** Cách cũ: 2 query cho mỗi tài xế. */
    private TierPolicy.DriverEvaluation oracle(UUID driverId, int[] ratingCountOut) {
        TierProperties.Driver config = properties.getDriver();
        LocalDateTime since = LocalDateTime.now(ZoneOffset.UTC).minusDays(config.getOutcomeWindowDays());
        List<DriverRating> rs = ratings.findByDriverIdOrderByCreatedAtDesc(driverId, PageRequest.of(0, config.getRatingWindow()));
        List<DriverDeliveryOutcome> os = outcomes.findByDriverIdAndCompletedAtAfter(driverId, since);
        long sum = rs.stream().mapToLong(DriverRating::getStars).sum();
        int success = (int) os.stream().filter(o -> DriverDeliveryOutcome.SUCCESS.equals(o.getOutcome())).count();
        int timed = (int) os.stream().filter(o -> o.getOnTime() != null).count();
        int onTime = (int) os.stream().filter(o -> Boolean.TRUE.equals(o.getOnTime())).count();
        ratingCountOut[0] = rs.size();
        return policy.evaluateDriver(new TierPolicy.DriverStats(sum, rs.size(), success, os.size() - success, onTime, timed));
    }

    @Test
    void batchedRecomputeMatchesPerDriverQueries() {
        List<UUID> ids = seed(14, false);

        TierService.RecomputeSummary summary = tierService.recomputeAll();

        assertEquals(ids.size(), summary.drivers());
        assertEquals(ids.size(), tiers.count());
        boolean sawTruncatedWindow = false;
        for (UUID id : ids) {
            int[] count = new int[1];
            TierPolicy.DriverEvaluation expected = oracle(id, count);
            DriverTier actual = tiers.findById(id).orElseThrow();
            assertEquals(expected.tier(), actual.getTier(), "tier " + id);
            assertEquals(0, expected.avgRating().compareTo(actual.getAvgRating()), "avg " + id);
            assertEquals(count[0], actual.getRatingCount(), "ratingCount " + id);
            assertEquals(0, expected.successRate().compareTo(actual.getSuccessRate()), "success " + id);
            assertEquals(0, expected.onTimeRate().compareTo(actual.getOnTimeRate()), "onTime " + id);
            assertEquals(expected.deliveryCount(), actual.getDeliveryCount(), "deliveries " + id);
            assertEquals(0, new BigDecimal("0.0" + (expected.tier().ordinal() + 1)).compareTo(actual.getPlatformFeeRate()),
                    "platformFeeRate " + id);
            sawTruncatedWindow |= count[0] == 3;
        }
        assertTrue(sawTruncatedWindow, "du lieu mau phai co tai xe bi cat boi cua so rating");
        // Tài xế không còn rating/kết quả nào bị xét lại về 0.
        DriverTier idle = tiers.findById(ids.get(ids.size() - 1)).orElseThrow();
        assertEquals(0, idle.getRatingCount());
        assertEquals(0, idle.getDeliveryCount());
    }

    private long statementsForRecompute(int drivers) {
        seed(drivers, true);
        Statistics stats = emf.unwrap(SessionFactory.class).getStatistics();
        stats.clear();
        tierService.recomputeAll();
        long count = stats.getPrepareStatementCount();
        System.out.println("[T8 MT8.3] recomputeAll voi " + (drivers + 1) + " tai xe: " + count + " cau SQL (prepared)");
        return count;
    }

    @Test
    void sqlStatementCountDoesNotGrowWithDriverCount() {
        long small = statementsForRecompute(3);
        jdbc.execute("TRUNCATE driver_ratings, driver_delivery_outcomes, driver_tiers");
        long large = statementsForRecompute(40);
        assertTrue(large <= small + 1, "small=" + small + " large=" + large);
    }
}
