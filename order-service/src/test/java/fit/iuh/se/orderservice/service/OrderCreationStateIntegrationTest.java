package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.PrepaidHoldProperties;
import fit.iuh.se.orderservice.entities.*;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.*;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.*;
import fit.iuh.se.orderservice.service.impl.OrderServiceImpl;
import jakarta.persistence.EntityManagerFactory;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.orm.jpa.*;
import org.springframework.orm.jpa.vendor.HibernateJpaVendorAdapter;
import org.springframework.test.context.junit.jupiter.SpringJUnitConfig;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.testcontainers.containers.PostgreSQLContainer;

import javax.sql.DataSource;
import java.math.BigDecimal;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@SpringJUnitConfig(OrderCreationStateIntegrationTest.Config.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class OrderCreationStateIntegrationTest {
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");
    static { POSTGRES.start(); }

    @Configuration
    @EnableTransactionManagement(proxyTargetClass = true)
    @EnableJpaRepositories(basePackageClasses = OrderRepository.class)
    @ComponentScan(basePackageClasses = OrderMapper.class)
    @Import({OrderCreationState.class, OrderCreationJson.class, PrepaidHoldProperties.class,
            OrderCreationService.class, PrepaidHoldReconciler.class, fit.iuh.se.orderservice.client.PaymentGateway.class, EnterpriseLoyaltyService.class,
            EnterpriseLoyaltyPolicy.class, fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties.class})
    static class Config {
        @Bean DataSource dataSource() {
            return new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        }
        @Bean LocalContainerEntityManagerFactoryBean entityManagerFactory(DataSource dataSource) {
            var factory = new LocalContainerEntityManagerFactoryBean();
            factory.setDataSource(dataSource);
            factory.setPackagesToScan("fit.iuh.se.orderservice.entities");
            factory.setJpaVendorAdapter(new HibernateJpaVendorAdapter());
            // Build only the legacy fixture schema. Before tests the two new
            // tables are replaced with the actual migration, including CHECKs.
            factory.setJpaPropertyMap(Map.of("hibernate.hbm2ddl.auto", "create"));
            return factory;
        }
        @Bean PlatformTransactionManager transactionManager(EntityManagerFactory factory) {
            return new JpaTransactionManager(factory);
        }
        @Bean OrderServiceImpl orderService() { return mock(OrderServiceImpl.class); }
        @Bean OrderHistoryRepository histories() { return mock(OrderHistoryRepository.class); }
        @Bean org.springframework.web.client.RestTemplate restTemplate() { return new org.springframework.web.client.RestTemplate(); }
        @Bean io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry circuitBreakerRegistry() { return fit.iuh.se.orderservice.client.ResilienceConfig.defaultCircuitBreakerRegistry(); }
        @Bean io.github.resilience4j.retry.RetryRegistry retryRegistry() { return fit.iuh.se.orderservice.client.ResilienceConfig.defaultRetryRegistry(); }
        @Bean JdbcTemplate jdbcTemplate(DataSource dataSource) { return new JdbcTemplate(dataSource); }
    }

    @Autowired DataSource dataSource;
    @Autowired OrderCreationState state;
    @Autowired OrderRepository orders;
    @Autowired OrderCreateOperationRepository operations;
    @Autowired PrepaidHoldIntentRepository intents;
    @Autowired OrderServiceImpl orderService;
    @Autowired PrepaidHoldProperties properties;
    @Autowired OrderCreationService creation;
    @Autowired PrepaidHoldReconciler reconciler;
    @Autowired fit.iuh.se.orderservice.client.PaymentGateway paymentGateway;
    @Autowired io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry circuitBreakers;
    JdbcTemplate jdbc;

    @BeforeAll void migrations() {
        jdbc = new JdbcTemplate(dataSource);
        jdbc.execute("DROP TABLE prepaid_hold_intents");
        jdbc.execute("DROP TABLE order_create_operations");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V3__order_creation_financial_safety.sql"),
                new ClassPathResource("db/migration/V4__allow_payment_pending_order_status.sql")).execute(dataSource);
        jdbc.execute("ALTER TABLE orders DROP COLUMN loyalty_voucher_id, DROP COLUMN loyalty_voucher_code, DROP COLUMN loyalty_voucher_amount");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V5__enterprise_loyalty_vouchers.sql"),
                new ClassPathResource("db/migration/V10__promotion_campaigns.sql")).execute(dataSource);
    }
    @BeforeEach void resetCallbacks() {
        orderService = org.springframework.test.util.AopTestUtils.getUltimateTargetObject(orderService);
        reset(orderService);
        // Breaker dùng chung cả context: không để lỗi kết nối của test trước làm test sau bị chặn.
        circuitBreakers.circuitBreaker(fit.iuh.se.orderservice.client.ResilienceConfig.PAYMENT).reset();
    }

    @Test void prepaidIsDurablePendingAndReplayHasNoTerminalSnapshot() {
        UUID key = UUID.randomUUID(); Order order = order("PREPAID");
        state.initialize(key, order.getCustomerId(), "a".repeat(64), order);
        assertEquals(OrderStatus.PAYMENT_PENDING, orders.findById(order.getId()).orElseThrow().getStatus());
        var operation = operations.findById(key).orElseThrow();
        assertNull(operation.getResponseSnapshot()); assertNull(operation.getCompletedAt());
        assertEquals(202, state.result(key, order.getCustomerId(), "a".repeat(64)).httpStatus());
        verifyNoInteractions(orderService);
    }

    @Test void codResponseRoundTripsThroughJsonbAndWritesOrderCreatedInsideCommittingTransaction() {
        UUID key = UUID.randomUUID(); Order order = order("COD");
        doAnswer(invocation -> {
            // order.created đi qua outbox: phải ghi trong chính transaction tạo đơn
            // (beforeCommit), sau khi operation đã SUCCEEDED.
            assertTrue(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());
            assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM order_create_operations WHERE idempotency_key = ? AND status = 'SUCCEEDED'", Integer.class, key));
            return null;
        }).when(orderService).publishOrderCreatedEvent(any());
        state.initialize(key, order.getCustomerId(), "b".repeat(64), order);
        var result = state.result(key, order.getCustomerId(), "b".repeat(64));
        assertEquals(201, result.httpStatus()); assertTrue(result.body().contains("UNPAID"));
        assertEquals(result, state.result(key, order.getCustomerId(), "b".repeat(64)));
        assertEquals("jsonb", jdbc.queryForObject("SELECT pg_typeof(response_snapshot)::text FROM order_create_operations WHERE idempotency_key = ?", String.class, key));
        verify(orderService).publishOrderCreatedEvent(any());
    }

    @Test void sameKeyRaceRollsBackLosingProvisionalOrder() throws Exception {
        UUID key = UUID.randomUUID(), owner = UUID.randomUUID();
        long before = orders.count();
        try (var executor = Executors.newFixedThreadPool(2)) {
            var start = new CountDownLatch(1);
            Callable<Boolean> call = () -> {
                start.await(); Order order = order("PREPAID"); order.setCustomerId(owner);
                try { state.initialize(key, owner, "c".repeat(64), order); return true; }
                catch (org.springframework.dao.DataIntegrityViolationException expected) { return false; }
            };
            var a = executor.submit(call); var b = executor.submit(call); start.countDown();
            assertNotEquals(a.get(30, TimeUnit.SECONDS), b.get(30, TimeUnit.SECONDS));
        }
        assertEquals(before + 1, orders.count());
        assertEquals(202, state.result(key, owner, "c".repeat(64)).httpStatus());
        assertThrows(fit.iuh.se.orderservice.exception.ConflictException.class,
                () -> state.result(key, owner, "d".repeat(64)));
    }

    @Test void successFinalizesOnceAndTerminalReplayIsStable() {
        UUID key = UUID.randomUUID(); Order order = order("PREPAID");
        state.initialize(key, order.getCustomerId(), "e".repeat(64), order);
        var intent = intents.findByOrderId(order.getId()).orElseThrow();
        var claim = state.claim(intent.getOperationId()); assertNotNull(claim);
        assertNull(state.claim(intent.getOperationId()));
        state.succeeded(claim, 123L); state.succeeded(claim, 123L);
        assertEquals(OrderStatus.CREATED, orders.findById(order.getId()).orElseThrow().getStatus());
        assertEquals("HELD", orders.findById(order.getId()).orElseThrow().getPaymentStatus());
        assertEquals(201, state.result(key, order.getCustomerId(), "e".repeat(64)).httpStatus());
        verify(orderService, times(1)).publishOrderCreatedEvent(any());
    }

    @Test void localFinalizationRollbackLeavesLeaseForSuccessfulReconciliation() {
        UUID key = UUID.randomUUID(); Order order = order("PREPAID");
        state.initialize(key, order.getCustomerId(), "f".repeat(64), order);
        var intent = intents.findByOrderId(order.getId()).orElseThrow();
        var claim = state.claim(intent.getOperationId());
        jdbc.execute("ALTER TABLE orders ADD CONSTRAINT test_finalization_fault CHECK (status <> 'CREATED') NOT VALID");
        try { assertThrows(RuntimeException.class, () -> state.succeeded(claim, 456L)); }
        finally { jdbc.execute("ALTER TABLE orders DROP CONSTRAINT test_finalization_fault"); }
        assertEquals(OrderStatus.PAYMENT_PENDING, orders.findById(order.getId()).orElseThrow().getStatus());
        jdbc.update("UPDATE prepaid_hold_intents SET next_attempt_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE operation_id = ?", intent.getOperationId());
        state.succeeded(state.claim(intent.getOperationId()), 456L);
        assertEquals(201, state.result(key, order.getCustomerId(), "f".repeat(64)).httpStatus());
    }

    @Test void terminalFailureStaysNonDispatchableAndSnapshotReplays() {
        UUID key = UUID.randomUUID();
        UUID voucherId = UUID.randomUUID();
        Order order = orderWithVoucher("PREPAID", voucherId);
        state.initialize(key, order.getCustomerId(), "1".repeat(64), order);
        assertEquals("USED", voucherStatus(voucherId));
        var claim = state.claim(intents.findByOrderId(order.getId()).orElseThrow().getOperationId());
        state.failed(claim, "INSUFFICIENT_FUNDS", "Insufficient wallet balance", false, 409);
        var result = state.result(key, order.getCustomerId(), "1".repeat(64));
        assertEquals(409, result.httpStatus()); assertEquals(result, state.result(key, order.getCustomerId(), "1".repeat(64)));
        assertEquals(OrderStatus.PAYMENT_PENDING, orders.findById(order.getId()).orElseThrow().getStatus());
        assertEquals("AVAILABLE", voucherStatus(voucherId));
        assertNull(jdbc.queryForObject("SELECT used_order_id FROM enterprise_loyalty_vouchers WHERE id = ?",
                UUID.class, voucherId));
        assertNull(state.claim(claim.getOperationId())); verifyNoInteractions(orderService);
    }

    @Test void retryableErrorAndExhaustedLeaseRemainAuditable() {
        UUID key = UUID.randomUUID();
        UUID voucherId = UUID.randomUUID();
        Order order = orderWithVoucher("PREPAID", voucherId);
        state.initialize(key, order.getCustomerId(), "2".repeat(64), order);
        var id = intents.findByOrderId(order.getId()).orElseThrow().getOperationId();
        var claim = state.claim(id); state.failed(claim, "PAYMENT_UNAVAILABLE", "Timed out", true, 503);
        var retry = intents.findById(id).orElseThrow();
        assertEquals(PrepaidHoldIntentStatus.FAILED_RETRYABLE, retry.getStatus());
        assertNotNull(retry.getNextAttemptAt()); assertNull(retry.getCompletedAt());
        jdbc.update("UPDATE prepaid_hold_intents SET attempt_count = max_attempts, next_attempt_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE operation_id = ?", id);
        assertNull(state.claim(id));
        assertEquals(503, state.result(key, order.getCustomerId(), "2".repeat(64)).httpStatus());
        assertEquals("USED", voucherStatus(voucherId),
                "An unknown payment outcome must keep the voucher reserved for operator reconciliation");
        verifyNoInteractions(orderService);
    }

    @Test void httpResponseLossRetriesSameIdentityAndConverges() throws Exception {
        UUID key = UUID.randomUUID(); Order order = order("PREPAID");
        state.initialize(key, order.getCustomerId(), "3".repeat(64), order);
        UUID id = intents.findByOrderId(order.getId()).orElseThrow().getOperationId();
        var server = com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        var operationIds = new java.util.concurrent.CopyOnWriteArrayList<String>();
        server.createContext("/api/v1/payments/internal/prepaid-holds", exchange -> {
            var request = new com.fasterxml.jackson.databind.ObjectMapper().readTree(exchange.getRequestBody());
            operationIds.add(request.path("operationId").asText());
            assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM prepaid_hold_intents WHERE operation_id = ?", Integer.class, id));
            String response = "{\"operationId\":\"" + id + "\",\"orderId\":\"" + order.getId()
                    + "\",\"status\":\"SUCCEEDED\",\"amount\":100,\"transactionId\":77}";
            if (calls.incrementAndGet() == 1) { exchange.sendResponseHeaders(503, -1); }
            else {
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                byte[] bytes = response.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, bytes.length); exchange.getResponseBody().write(bytes);
            }
            exchange.close();
        });
        server.start();
        org.springframework.test.util.ReflectionTestUtils.setField(paymentGateway, "paymentServiceUrl", "http://127.0.0.1:" + server.getAddress().getPort());
        try {
            reconciler.attempt(id);
            assertEquals(PrepaidHoldIntentStatus.FAILED_RETRYABLE, intents.findById(id).orElseThrow().getStatus());
            assertEquals(202, state.result(key, order.getCustomerId(), "3".repeat(64)).httpStatus());
            jdbc.update("UPDATE prepaid_hold_intents SET next_attempt_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE operation_id = ?", id);
            reconciler.attempt(id);
            assertEquals(201, state.result(key, order.getCustomerId(), "3".repeat(64)).httpStatus());
            assertEquals(List.of(id.toString(), id.toString()), operationIds);
        } finally { server.stop(0); }
    }

    @Test void initializationFailureCannotCallPayment() {
        UUID key = UUID.randomUUID(); Order order = order("PREPAID");
        var request = fit.iuh.se.orderservice.dto.request.CreateOrderRequest.builder()
                .customerId(order.getCustomerId()).paymentMethod("PREPAID").build();
        order.setFinalAmount(null); // Violates the required local pricing contract before Payment.
        when(orderService.prepareOrder(any(), any())).thenReturn(order);
        long before = intents.count();
        assertThrows(RuntimeException.class, () -> creation.create(key, order.getCustomerId(), request, "Bearer test"));
        assertEquals(before, intents.count()); assertTrue(operations.findById(key).isEmpty());
    }

    @Test void concurrentVoucherRedemptionHasExactlyOneWinner() throws Exception {
        UUID voucherId = UUID.randomUUID(), owner = UUID.randomUUID(), enterpriseId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO enterprise_loyalty_vouchers
                (id, code, enterprise_id, owner_user_id, source_period_start, source_period_end,
                 delivered_order_count, historical_average_base_shipping_fee, milestone_order_count, milestone_rate,
                 voucher_amount, minimum_eligible_base_shipping_fee, status, issued_at, expires_at)
                VALUES (?, 'EV-RACE-1', ?, ?, CURRENT_TIMESTAMP - INTERVAL '1 day', CURRENT_TIMESTAMP,
                        20, 50000, 20, 0.20, 10000, 40000, 'AVAILABLE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '30 days')
                """, voucherId, enterpriseId, owner);

        long beforeOrders = orders.count();

        try (var executor = Executors.newFixedThreadPool(2)) {
            var start = new CountDownLatch(1);
            Callable<Boolean> createWithVoucher = () -> {
                start.await();
                Order order = order("PREPAID");
                order.setCustomerId(owner);
                order.setEnterpriseId(enterpriseId);
                order.setLoyaltyVoucherId(voucherId);
                order.setBaseShippingFee(new BigDecimal("50000"));
                order.setShippingFee(new BigDecimal("50000"));
                order.setFinalAmount(new BigDecimal("50000"));
                try {
                    state.initialize(UUID.randomUUID(), owner, "9".repeat(64), order);
                    return true;
                } catch (fit.iuh.se.orderservice.exception.ConflictException expected) {
                    return false;
                }
            };
            var a = executor.submit(createWithVoucher);
            var b = executor.submit(createWithVoucher);
            start.countDown();
            boolean resultA = a.get(30, TimeUnit.SECONDS);
            boolean resultB = b.get(30, TimeUnit.SECONDS);
            assertNotEquals(resultA, resultB, "Exactly one transaction must succeed in consuming the voucher");
        }

        // Database final state:
        String voucherStatus = jdbc.queryForObject("SELECT status FROM enterprise_loyalty_vouchers WHERE id = ?", String.class, voucherId);
        assertEquals("USED", voucherStatus);
        UUID usedOrderId = jdbc.queryForObject("SELECT used_order_id FROM enterprise_loyalty_vouchers WHERE id = ?", UUID.class, voucherId);
        assertNotNull(usedOrderId);

        assertEquals(beforeOrders + 1, orders.count());
        Order winnerOrder = orders.findById(usedOrderId).orElseThrow();
        assertEquals(voucherId, winnerOrder.getLoyaltyVoucherId());
        assertEquals("EV-RACE-1", winnerOrder.getLoyaltyVoucherCode());
        assertEquals(0, new BigDecimal("10000").compareTo(winnerOrder.getLoyaltyVoucherAmount()));
        assertEquals(0, new BigDecimal("40000").compareTo(winnerOrder.getFinalAmount()));
    }

    @Test void replayWithSameVoucherDoesNotDoubleConsumeAndMismatchThrowsConflict() {
        UUID voucherId = UUID.randomUUID(), owner = UUID.randomUUID(), enterpriseId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO enterprise_loyalty_vouchers
                (id, code, enterprise_id, owner_user_id, source_period_start, source_period_end,
                 delivered_order_count, historical_average_base_shipping_fee, milestone_order_count, milestone_rate,
                 voucher_amount, minimum_eligible_base_shipping_fee, status, issued_at, expires_at)
                VALUES (?, 'EV-REPLAY-1', ?, ?, CURRENT_TIMESTAMP - INTERVAL '1 day', CURRENT_TIMESTAMP,
                        20, 50000, 20, 0.20, 10000, 40000, 'AVAILABLE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '30 days')
                """, voucherId, enterpriseId, owner);

        UUID key = UUID.randomUUID();
        String fingerprint = "7".repeat(64);
        Order order = order("PREPAID");
        order.setCustomerId(owner);
        order.setEnterpriseId(enterpriseId);
        order.setLoyaltyVoucherId(voucherId);
        order.setBaseShippingFee(new BigDecimal("50000"));
        order.setShippingFee(new BigDecimal("50000"));
        order.setFinalAmount(new BigDecimal("50000"));

        UUID orderId = state.initialize(key, owner, fingerprint, order);
        assertEquals(orderId, order.getId());
        assertEquals("USED", jdbc.queryForObject("SELECT status FROM enterprise_loyalty_vouchers WHERE id = ?", String.class, voucherId));

        var replayResult = state.result(key, owner, fingerprint);
        assertEquals(202, replayResult.httpStatus());
        assertTrue(replayResult.body().contains("PAYMENT_PENDING"));

        assertThrows(fit.iuh.se.orderservice.exception.ConflictException.class,
                () -> state.result(key, owner, "8".repeat(64)));
    }

    private Order order(String payment) {
        return Order.builder().orderCode("ORD-" + UUID.randomUUID()).customerId(UUID.randomUUID())
                .enterpriseId(UUID.randomUUID()).paymentMethod(payment).finalAmount(new BigDecimal("100.00"))
                .shippingFee(new BigDecimal("100.00")).build();
    }

    private Order orderWithVoucher(String payment, UUID voucherId) {
        Order order = order(payment);
        order.setLoyaltyVoucherId(voucherId);
        order.setBaseShippingFee(new BigDecimal("50000"));
        order.setShippingFee(new BigDecimal("50000"));
        order.setFinalAmount(new BigDecimal("50000"));
        jdbc.update("""
                INSERT INTO enterprise_loyalty_vouchers
                (id, code, enterprise_id, owner_user_id, source_period_start, source_period_end,
                 delivered_order_count, historical_average_base_shipping_fee, milestone_order_count, milestone_rate,
                 voucher_amount, minimum_eligible_base_shipping_fee, status, issued_at, expires_at)
                VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP - INTERVAL '1 day', CURRENT_TIMESTAMP,
                        20, 50000, 20, 0.20, 10000, 40000, 'AVAILABLE', CURRENT_TIMESTAMP,
                        CURRENT_TIMESTAMP + INTERVAL '30 days')
                """, voucherId, "EV-FAIL-" + voucherId, order.getEnterpriseId(), order.getCustomerId());
        return order;
    }

    private String voucherStatus(UUID voucherId) {
        return jdbc.queryForObject("SELECT status FROM enterprise_loyalty_vouchers WHERE id = ?",
                String.class, voucherId);
    }
}
