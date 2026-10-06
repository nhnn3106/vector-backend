package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.TrackingLinkResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.TrackingTokens;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderTrackingRepository;
import jakarta.persistence.EntityManagerFactory;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataIntegrityViolationException;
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
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;

import javax.sql.DataSource;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;

/**
 * V6 (backfill + unique index) và các truy vấn của OrderTrackingRepository trên
 * PostgreSQL thật — gồm gán token muộn cho dòng chèn tay sau migration.
 */
@SpringJUnitConfig(OrderTrackingTokenIntegrationTest.Config.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class OrderTrackingTokenIntegrationTest {
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");
    static { POSTGRES.start(); }

    @Configuration
    @EnableTransactionManagement(proxyTargetClass = true)
    @EnableJpaRepositories(basePackageClasses = OrderTrackingRepository.class)
    @Import(OrderTrackingService.class)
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
        @Bean OrderHistoryRepository orderHistoryRepository() {
            return mock(OrderHistoryRepository.class);
        }
        @Bean TrackingDriverDirectory trackingDriverDirectory() {
            return mock(TrackingDriverDirectory.class);
        }
    }

    @Autowired DataSource dataSource;
    @Autowired EntityManagerFactory entityManagerFactory;
    @Autowired PlatformTransactionManager transactionManager;
    @Autowired OrderTrackingRepository repository;
    @Autowired OrderTrackingService service;
    JdbcTemplate jdbc;

    private final UUID legacyA = UUID.randomUUID();
    private final UUID legacyB = UUID.randomUUID();

    @BeforeAll
    void migrate() {
        jdbc = new JdbcTemplate(dataSource);
        // Đơn có từ trước V6: chưa có token.
        insertLegacyOrder(legacyA, "ORD-000001-AAAA");
        insertLegacyOrder(legacyB, "ORD-000002-BBBB");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V6__order_tracking_token.sql"))
                .execute(dataSource);
    }

    @Test
    void migrationBackfillsDistinctUrlSafeTokensBehindAUniqueIndex() {
        List<String> tokens = jdbc.queryForList(
                "SELECT tracking_token FROM orders WHERE id IN (?, ?)", String.class, legacyA, legacyB);
        assertEquals(2, tokens.size());
        tokens.forEach(token -> {
            assertNotNull(token);
            assertEquals(22, token.length(), token);
            assertTrue(TrackingTokens.isWellFormed(token), token);
        });
        assertNotEquals(tokens.get(0), tokens.get(1));

        assertThrows(DataIntegrityViolationException.class, () -> jdbc.update(
                "UPDATE orders SET tracking_token = (SELECT tracking_token FROM orders WHERE id = ?) WHERE id = ?",
                legacyA, legacyB));
    }

    @Test
    void persistedOrderGetsTokenAndIsFoundByIt() {
        UUID id = new TransactionTemplate(transactionManager).execute(status -> {
            var em = org.springframework.orm.jpa.EntityManagerFactoryUtils
                    .getTransactionalEntityManager(entityManagerFactory);
            Order order = Order.builder()
                    .orderCode("ORD-000003-CCCC")
                    .customerId(UUID.randomUUID())
                    .status(OrderStatus.CREATED)
                    .build();
            order.setContact(OrderContact.builder().receiverName("Nguyễn Văn An").build());
            em.persist(order);
            return order.getId();
        });
        String token = jdbc.queryForObject("SELECT tracking_token FROM orders WHERE id = ?", String.class, id);
        assertTrue(TrackingTokens.isWellFormed(token));

        Order found = new TransactionTemplate(transactionManager).execute(status ->
                repository.findByTrackingToken(token).orElseThrow());
        assertEquals(id, found.getId());
        assertEquals("Nguyễn Văn An", found.getContact().getReceiverName());
        assertTrue(repository.findByTrackingToken(TrackingTokens.newToken()).isEmpty());
    }

    @Test
    void rowInsertedWithoutTokenAfterMigrationGetsOneLazilyAndKeepsIt() {
        UUID owner = UUID.randomUUID();
        UUID seeded = UUID.randomUUID();
        insertLegacyOrder(seeded, "ORD-000004-DDDD");
        jdbc.update("UPDATE orders SET customer_id = ?, updated_at = ? WHERE id = ?",
                owner, LocalDateTime.of(2026, 9, 1, 0, 0), seeded);

        TrackingLinkResponse first = service.issueLink(seeded, owner, false);
        TrackingLinkResponse second = service.issueLink(seeded, owner, false);

        assertTrue(TrackingTokens.isWellFormed(first.getToken()));
        assertEquals(first.getToken(), second.getToken(), "lấy link lần hai không được đổi token");
        assertEquals("/track/" + first.getToken(), first.getPath());
        Integer overwritten = new TransactionTemplate(transactionManager).execute(status ->
                repository.assignTokenIfMissing(seeded, TrackingTokens.newToken()));
        assertEquals(0, overwritten);
        // Gán token không được chạm updated_at (mốc giao của đơn cũ trong báo cáo hạng).
        assertEquals(LocalDateTime.of(2026, 9, 1, 0, 0),
                jdbc.queryForObject("SELECT updated_at FROM orders WHERE id = ?", LocalDateTime.class, seeded));
    }

    private void insertLegacyOrder(UUID id, String code) {
        jdbc.update("INSERT INTO orders (id, order_code, loyalty_voucher_amount, status, created_at, updated_at) "
                + "VALUES (?, ?, 0, 'CREATED', now(), now())", id, code);
    }
}
