package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionSessionDto;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.entity.*;
import fit.iuh.se.paymentservice.repository.CodSettlementRepository;
import fit.iuh.se.paymentservice.repository.DriverEscrowRepository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import tools.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

@SpringBootTest(properties = {
        "spring.jpa.hibernate.ddl-auto=update",
        "spring.rabbitmq.listener.simple.auto-startup=false",
        "spring.rabbitmq.listener.direct.auto-startup=false",
        "sepay.webhook.api-key=test-key",
        "app.jwt.secret=01234567890123456789012345678901",
        "app.internal-api-key=internal-test-key",
        "app.company-account.bank-id=TEST",
        "app.company-account.bank-name=Test Bank",
        "app.company-account.number=000000",
        "app.company-account.holder=Vector Test"
})
@Testcontainers(disabledWithoutDocker = true)
class CodSettlementConcurrencyTest {
    private static final BigDecimal AMOUNT = new BigDecimal("400000.00");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired private CodSettlementService service;
    @Autowired private CodSettlementRepository settlementRepository;
    @Autowired private PaymentTransactionRepository transactionRepository;
    @Autowired private WalletRepository walletRepository;
    @Autowired private DriverEscrowRepository escrowRepository;
    @Autowired private ObjectMapper objectMapper;

    @MockitoBean private StringRedisTemplate redisTemplate;
    @MockitoBean private WalletKeyResolver walletKeyResolver;
    @MockitoBean private RabbitTemplate rabbitTemplate;

    @SuppressWarnings("unchecked")
    private final ValueOperations<String, String> valueOperations = mock(ValueOperations.class);

    @BeforeEach
    void resetDatabaseAndMocks() {
        transactionRepository.deleteAll();
        settlementRepository.deleteAll();
        escrowRepository.deleteAll();
        walletRepository.deleteAll();
        reset(redisTemplate, walletKeyResolver, rabbitTemplate, valueOperations);
        when(redisTemplate.opsForValue()).thenReturn(valueOperations);
    }

    @Test
    void serializesConcurrentCashAndQrAndMovesMoneyExactlyOnce() throws Exception {
        String orderId = "order-race";
        String fleetDriverId = "fleet-driver-race";
        String driverUserId = "iam-driver-race";
        String businessUserId = "business-race";
        saveWallet(driverUserId, BigDecimal.ZERO, AMOUNT);
        saveEscrow(orderId, driverUserId, AMOUNT);
        saveWallet(businessUserId, BigDecimal.ZERO, BigDecimal.ZERO);
        when(walletKeyResolver.resolveDriverOwner(fleetDriverId)).thenReturn(Optional.of(driverUserId));
        stubSession("RACECODE", session(orderId, "ORD-RACE", fleetDriverId, driverUserId, businessUserId, AMOUNT));

        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        Future<?> cash = executor.submit(() -> runAfter(start, () -> service.settleCash(
                event(orderId, "ORD-RACE", fleetDriverId, businessUserId, AMOUNT))));
        Future<?> qr = executor.submit(() -> runAfter(start,
                () -> service.settleQr("RACECODE", AMOUNT, "sepay-race")));
        start.countDown();
        cash.get(20, TimeUnit.SECONDS);
        qr.get(20, TimeUnit.SECONDS);
        executor.shutdownNow();

        CodSettlement settlement = settlementRepository.findByOrderIdAndDriverUserId(orderId, driverUserId).orElseThrow();
        Wallet driver = walletRepository.findByUserId(driverUserId).orElseThrow();
        Wallet business = walletRepository.findByUserId(businessUserId).orElseThrow();
        List<PaymentTransaction> ledger = transactionRepository.findByOrderId(orderId);

        assertTrue(settlement.getState() == CodSettlementState.CASH_SETTLED
                || settlement.getState() == CodSettlementState.QR_SETTLED);
        assertMoney(BigDecimal.ZERO, driver.getHoldBalance());
        assertMoney(AMOUNT, business.getBalance());
        assertMoney(settlement.getState() == CodSettlementState.QR_SETTLED ? AMOUNT : BigDecimal.ZERO,
                driver.getBalance());
        assertEquals(1, ledger.stream().filter(tx -> tx.getTransactionType()
                == TransactionType.COD_REMITTANCE_TO_BUSINESS && tx.getStatus() == TransactionStatus.SUCCESS).count());
        assertEquals(1, ledger.stream().filter(tx -> tx.getTransactionType()
                == (settlement.getState() == CodSettlementState.QR_SETTLED
                ? TransactionType.DRIVER_ESCROW_REFUND : TransactionType.DRIVER_ESCROW_REMITTED)).count());
        assertTrue(ledger.stream().filter(tx -> tx.getTransactionType() == TransactionType.UNMATCHED_SEPAY_TRANSFER)
                .allMatch(tx -> tx.getStatus() == TransactionStatus.NEEDS_REVIEW));
    }

    /**
     * F-01: cùng tài xế giao kiện 1 ở chuyến trước, nhận kiện 2 ở chuyến sau rồi
     * doanh nghiệp huỷ kiện chưa giao. Chỉ được nhả ký quỹ kiện 2; ký quỹ kiện 1
     * vẫn phải chuyển thành tiền hàng cho doanh nghiệp khi tất toán.
     */
    @Test
    void partialCancellationReleasesOnlyTheCancelledUnitAndTheDeliveredOneStillPaysTheBusiness() {
        BigDecimal unit = new BigDecimal("200000");
        saveWallet("driver-two-trips", BigDecimal.ZERO, AMOUNT);
        saveEscrow("order-two-trips", "driver-two-trips", AMOUNT);
        saveWallet("business-two-trips", BigDecimal.ZERO, BigDecimal.ZERO);
        when(walletKeyResolver.resolveDriverOwner("fleet-two-trips")).thenReturn(Optional.of("driver-two-trips"));
        CodCollectionContractDto cancelledUnit = contract("order-two-trips", "ORD-TWO", "fleet-two-trips",
                "driver-two-trips", "business-two-trips", unit);
        cancelledUnit.setPartialRelease(true);

        service.releaseEscrowForUnits(cancelledUnit);
        service.settleCash(event("order-two-trips", "ORD-TWO", "fleet-two-trips", "business-two-trips", unit));

        DriverEscrow escrow = escrowRepository.findByOrderIdAndDriverUserId("order-two-trips", "driver-two-trips")
                .orElseThrow();
        assertMoney(AMOUNT, escrow.getReleasedAmount());
        assertMoney(unit, walletRepository.findByUserId("business-two-trips").orElseThrow().getBalance());
        assertMoney(unit, walletRepository.findByUserId("driver-two-trips").orElseThrow().getBalance());
        assertMoney(BigDecimal.ZERO, walletRepository.findByUserId("driver-two-trips").orElseThrow().getHoldBalance());
        CodSettlement settlement = settlementRepository
                .findByOrderIdAndDriverUserId("order-two-trips", "driver-two-trips").orElseThrow();
        assertEquals(CodSettlementState.CASH_SETTLED, settlement.getState());
        assertMoney(unit, settlement.getAmount());
    }

    @Test
    void createsIndependentSettlementsForTwoDriversOnOneOrderCode() {
        String businessUserId = "business-shared";
        saveWallet("driver-one", BigDecimal.ZERO, new BigDecimal("150000"));
        saveEscrow("order-shared", "driver-one", new BigDecimal("150000"));
        saveWallet("driver-two", BigDecimal.ZERO, new BigDecimal("250000"));
        saveEscrow("order-shared", "driver-two", new BigDecimal("250000"));
        saveWallet(businessUserId, BigDecimal.ZERO, BigDecimal.ZERO);
        when(walletKeyResolver.resolveDriverOwner("fleet-one")).thenReturn(Optional.of("driver-one"));
        when(walletKeyResolver.resolveDriverOwner("fleet-two")).thenReturn(Optional.of("driver-two"));

        OrderDeliveredEvent firstDelivery = event("order-shared", "ORD-SHARED", "fleet-one", businessUserId,
                new BigDecimal("150000"));
        service.settleCash(firstDelivery);
        service.settleCash(firstDelivery);
        service.settleCash(event("order-shared", "ORD-SHARED", "fleet-two", businessUserId,
                new BigDecimal("250000")));

        assertEquals(2, settlementRepository.findAll().size());
        assertTrue(settlementRepository.findByOrderIdAndDriverUserId("order-shared", "driver-one").isPresent());
        assertTrue(settlementRepository.findByOrderIdAndDriverUserId("order-shared", "driver-two").isPresent());
        assertMoney(new BigDecimal("400000"), walletRepository.findByUserId(businessUserId).orElseThrow().getBalance());
        assertEquals(4, transactionRepository.findByOrderId("order-shared").size());
    }

    @Test
    void recordsEachLateBankTransferOnceWithoutChangingCashWinner() {
        saveWallet("driver-late", BigDecimal.ZERO, AMOUNT);
        saveEscrow("order-late", "driver-late", AMOUNT);
        saveWallet("business-late", BigDecimal.ZERO, BigDecimal.ZERO);
        when(walletKeyResolver.resolveDriverOwner("fleet-late")).thenReturn(Optional.of("driver-late"));
        CodCollectionContractDto contract = contract("order-late", "ORD-LATE", "fleet-late",
                "driver-late", "business-late", AMOUNT);
        CodSettlementService.QrIntent intent = service.prepareQr(contract);
        stubSession(intent.getCollectionCode(), session("order-late", "ORD-LATE", "fleet-late",
                "driver-late", "business-late", AMOUNT));
        service.settleCash(event("order-late", "ORD-LATE", "fleet-late", "business-late", AMOUNT));

        service.settleQr(intent.getCollectionCode(), AMOUNT, "late-ref-one");
        service.settleQr(intent.getCollectionCode(), AMOUNT, "late-ref-one");
        service.settleQr(intent.getCollectionCode(), AMOUNT, "late-ref-two");

        assertEquals(CodSettlementState.CASH_SETTLED, settlementRepository
                .findByOrderIdAndDriverUserId("order-late", "driver-late").orElseThrow().getState());
        assertMoney(AMOUNT, walletRepository.findByUserId("business-late").orElseThrow().getBalance());
        List<PaymentTransaction> reviews = transactionRepository.findByOrderId("order-late").stream()
                .filter(tx -> tx.getTransactionType() == TransactionType.UNMATCHED_SEPAY_TRANSFER).toList();
        assertEquals(2, reviews.size());
        assertTrue(reviews.stream().allMatch(tx -> tx.getStatus() == TransactionStatus.NEEDS_REVIEW));
        assertThrows(IllegalStateException.class, () -> service.prepareQr(contract));
    }

    @Test
    void settlesQrFromValidSessionEvenWhenSettlementRowDoesNotExist() {
        saveWallet("driver-session", BigDecimal.ZERO, AMOUNT);
        saveEscrow("order-session", "driver-session", AMOUNT);
        saveWallet("business-session", BigDecimal.ZERO, BigDecimal.ZERO);
        stubSession("SESSIONCODE", session("order-session", "ORD-SESSION", "fleet-session",
                "driver-session", "business-session", AMOUNT));

        service.settleQr("SESSIONCODE", AMOUNT, "session-ref");
        service.settleQr("SESSIONCODE", AMOUNT, "session-ref");
        when(walletKeyResolver.resolveDriverOwner("fleet-session")).thenReturn(Optional.of("driver-session"));
        service.settleCash(event("order-session", "ORD-SESSION", "fleet-session", "business-session", AMOUNT));

        CodSettlement settlement = settlementRepository
                .findByOrderIdAndDriverUserId("order-session", "driver-session").orElseThrow();
        assertEquals(CodSettlementState.QR_SETTLED, settlement.getState());
        assertEquals("session-ref", settlement.getWinningReferenceCode());
        assertMoney(AMOUNT, walletRepository.findByUserId("driver-session").orElseThrow().getBalance());
        assertMoney(AMOUNT, walletRepository.findByUserId("business-session").orElseThrow().getBalance());
        assertEquals(2, transactionRepository.findByOrderId("order-session").size());
    }

    @Test
    void wrongQrAmountStaysOpenAndCreatesReviewWithoutMovingMoney() {
        saveWallet("driver-wrong", BigDecimal.ZERO, AMOUNT);
        saveEscrow("order-wrong", "driver-wrong", AMOUNT);
        saveWallet("business-wrong", BigDecimal.ZERO, BigDecimal.ZERO);
        stubSession("WRONGCODE", session("order-wrong", "ORD-WRONG", "fleet-wrong",
                "driver-wrong", "business-wrong", AMOUNT));

        service.settleQr("WRONGCODE", new BigDecimal("399999"), "wrong-ref");

        assertEquals(CodSettlementState.OPEN, settlementRepository
                .findByOrderIdAndDriverUserId("order-wrong", "driver-wrong").orElseThrow().getState());
        assertMoney(AMOUNT, walletRepository.findByUserId("driver-wrong").orElseThrow().getHoldBalance());
        assertMoney(BigDecimal.ZERO, walletRepository.findByUserId("business-wrong").orElseThrow().getBalance());
        PaymentTransaction review = transactionRepository.findByReferenceCode("wrong-ref").orElseThrow();
        assertEquals(TransactionStatus.NEEDS_REVIEW, review.getStatus());
    }

    @Test
    void lostRedisSessionCannotDuplicateAnOpenSettlement() {
        saveWallet("driver-lost", BigDecimal.ZERO, AMOUNT);
        saveEscrow("order-lost", "driver-lost", AMOUNT);
        saveWallet("business-lost", BigDecimal.ZERO, BigDecimal.ZERO);
        CodCollectionContractDto contract = contract("order-lost", "ORD-LOST", "fleet-lost",
                "driver-lost", "business-lost", AMOUNT);
        CodSettlementService.QrIntent intent = service.prepareQr(contract);
        when(valueOperations.get(anyString())).thenReturn(null);

        service.settleQr(intent.getCollectionCode(), AMOUNT, "lost-ref");
        service.settleQr(intent.getCollectionCode(), AMOUNT, "lost-ref");

        assertEquals(CodSettlementState.OPEN, settlementRepository
                .findByOrderIdAndDriverUserId("order-lost", "driver-lost").orElseThrow().getState());
        assertMoney(AMOUNT, walletRepository.findByUserId("driver-lost").orElseThrow().getHoldBalance());
        assertMoney(BigDecimal.ZERO, walletRepository.findByUserId("business-lost").orElseThrow().getBalance());
        assertEquals(1, transactionRepository.findByReferenceCode("lost-ref").stream().count());
    }

    @Test
    void cancellationIsIdempotentAndRefundsEscrowOnce() {
        saveWallet("driver-cancel", BigDecimal.ZERO, AMOUNT);
        saveEscrow("order-cancel", "driver-cancel", AMOUNT);
        CodCollectionContractDto contract = contract("order-cancel", "ORD-CANCEL", "fleet-cancel",
                "driver-cancel", "business-cancel", AMOUNT);

        service.cancel(contract);
        service.cancel(contract);

        Wallet driver = walletRepository.findByUserId("driver-cancel").orElseThrow();
        assertMoney(AMOUNT, driver.getBalance());
        assertMoney(BigDecimal.ZERO, driver.getHoldBalance());
        assertEquals(1, transactionRepository.findByOrderId("order-cancel").stream()
                .filter(tx -> tx.getTransactionType() == TransactionType.DRIVER_ESCROW_REFUND).count());
    }

    @Test
    void zeroDeclaredValueShippingFeePaidByQrNeverTouchesBusinessWallet() {
        BigDecimal fee = new BigDecimal("17500.00");
        saveWallet("driver-fee", BigDecimal.ZERO, BigDecimal.ZERO);
        saveWallet("business-fee", BigDecimal.ZERO, BigDecimal.ZERO);
        when(walletKeyResolver.resolveDriverOwner("fleet-fee")).thenReturn(Optional.of("driver-fee"));
        CodCollectionContractDto contract = contract("order-fee", "ORD-FEE", "fleet-fee",
                "driver-fee", "business-fee", BigDecimal.ZERO);
        contract.setCollectionKind(CodCollectionContractDto.KIND_SHIPPING_FEE);
        contract.setShippingFee(fee);

        service.prepareQr(contract);
        DeliveryCollectionSessionDto session = session("order-fee", "ORD-FEE", "fleet-fee",
                "driver-fee", "business-fee", BigDecimal.ZERO);
        session.setCollectionKind(CodCollectionContractDto.KIND_SHIPPING_FEE);
        session.setShippingFee(fee);
        stubSession("FEECODE", session);
        service.settleQr("FEECODE", fee, "sepay-fee");

        CodSettlement settlement = settlementRepository.findByOrderIdAndDriverUserId("order-fee", "driver-fee").orElseThrow();
        assertEquals(CodSettlementState.QR_SETTLED, settlement.getState());
        assertEquals(CodCollectionContractDto.KIND_SHIPPING_FEE, settlement.getKind());
        assertMoney(BigDecimal.ZERO, walletRepository.findByUserId("business-fee").orElseThrow().getBalance());
        assertTrue(transactionRepository.findByOrderId("order-fee").isEmpty());
        assertTrue(service.settleShippingFeeOnDelivery("order-fee", "fleet-fee"));
    }

    @Test
    void shippingFeeQrAbandonedForCashIsClosedOnDelivery() {
        BigDecimal fee = new BigDecimal("17500.00");
        when(walletKeyResolver.resolveDriverOwner("fleet-fee-cash")).thenReturn(Optional.of("driver-fee-cash"));
        CodCollectionContractDto contract = contract("order-fee-cash", "ORD-FEE-CASH", "fleet-fee-cash",
                "driver-fee-cash", "business-fee-cash", BigDecimal.ZERO);
        contract.setCollectionKind(CodCollectionContractDto.KIND_SHIPPING_FEE);
        contract.setShippingFee(fee);
        service.prepareQr(contract);

        assertFalse(service.settleShippingFeeOnDelivery("order-fee-cash", "fleet-fee-cash"));
        assertEquals(CodSettlementState.CASH_SETTLED, settlementRepository
                .findByOrderIdAndDriverUserId("order-fee-cash", "driver-fee-cash").orElseThrow().getState());
        // Không có phiên QR nào: thu tiền mặt như cũ.
        when(walletKeyResolver.resolveDriverOwner("fleet-none")).thenReturn(Optional.of("driver-none"));
        assertFalse(service.settleShippingFeeOnDelivery("order-none", "fleet-none"));
    }

    private void stubSession(String code, DeliveryCollectionSessionDto session) {
        when(valueOperations.get("delivery-collection:" + code)).thenReturn(objectMapper.writeValueAsString(session));
    }

    @Test
    void cashDeliveryWithoutItsOwnEscrowNeverTakesAnotherOrdersHold() {
        // Ví tài xế đang giữ 400.000 cho đơn KHÁC; đơn này chưa từng được giữ
        // ký quỹ. Trước đây settleCash đọc hold_balance gộp và chuyển luôn tiền
        // của đơn kia cho doanh nghiệp.
        saveWallet("driver-short", BigDecimal.ZERO, AMOUNT);
        saveEscrow("order-other", "driver-short", AMOUNT);
        saveWallet("business-short", BigDecimal.ZERO, BigDecimal.ZERO);
        when(walletKeyResolver.resolveDriverOwner("fleet-short")).thenReturn(Optional.of("driver-short"));

        assertDoesNotThrow(() -> service.settleCash(
                event("order-short", "ORD-SHORT", "fleet-short", "business-short", AMOUNT)));

        Wallet driver = walletRepository.findByUserId("driver-short").orElseThrow();
        assertMoney(AMOUNT, driver.getHoldBalance());
        assertMoney(BigDecimal.ZERO, walletRepository.findByUserId("business-short").orElseThrow().getBalance());
        assertMoney(AMOUNT, escrowRepository.findByOrderIdAndDriverUserId("order-other", "driver-short")
                .orElseThrow().available());
        assertEquals(CodSettlementState.CASH_SETTLED, settlementRepository
                .findByOrderIdAndDriverUserId("order-short", "driver-short").orElseThrow().getState());
        assertTrue(transactionRepository.findByOrderId("order-short").stream()
                .anyMatch(tx -> tx.getStatus() == TransactionStatus.NEEDS_REVIEW));
    }

    private void saveEscrow(String orderId, String driverUserId, BigDecimal amount) {
        escrowRepository.save(DriverEscrow.builder()
                .orderId(orderId).driverUserId(driverUserId).heldAmount(amount).build());
    }

    private void saveWallet(String userId, BigDecimal balance, BigDecimal hold) {
        walletRepository.save(Wallet.builder().userId(userId).balance(balance).holdBalance(hold).build());
    }

    private DeliveryCollectionSessionDto session(String orderId, String orderCode, String fleetDriverId,
                                                   String driverUserId, String businessUserId, BigDecimal amount) {
        return DeliveryCollectionSessionDto.builder().orderId(orderId).orderCode(orderCode)
                .fleetDriverId(fleetDriverId).driverUserId(driverUserId).businessUserId(businessUserId)
                .declaredValue(amount).build();
    }

    private CodCollectionContractDto contract(String orderId, String orderCode, String fleetDriverId,
                                                String driverUserId, String businessUserId, BigDecimal amount) {
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId(orderId);
        contract.setOrderCode(orderCode);
        contract.setFleetDriverId(fleetDriverId);
        contract.setDriverUserId(driverUserId);
        contract.setBusinessUserId(businessUserId);
        contract.setDeclaredValue(amount);
        contract.setPaymentMethod("COD");
        contract.setCollectionEligible(true);
        return contract;
    }

    private OrderDeliveredEvent event(String orderId, String orderCode, String fleetDriverId,
                                       String businessUserId, BigDecimal amount) {
        return OrderDeliveredEvent.builder().orderId(orderId).orderCode(orderCode)
                .driverId(fleetDriverId).businessUserId(businessUserId).paymentMethod("COD")
                .declaredValue(amount).build();
    }

    private void runAfter(CountDownLatch start, Runnable action) {
        try {
            assertTrue(start.await(5, TimeUnit.SECONDS));
            action.run();
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(exception);
        }
    }

    private void assertMoney(BigDecimal expected, BigDecimal actual) {
        assertEquals(0, expected.compareTo(actual), () -> "Expected " + expected + " but was " + actual);
    }
}
