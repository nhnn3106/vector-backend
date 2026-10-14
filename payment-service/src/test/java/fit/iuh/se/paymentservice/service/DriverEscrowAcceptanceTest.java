package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.*;
import fit.iuh.se.paymentservice.repository.*;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;
import java.util.concurrent.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Offline repository doubles exercise actual ledger code, not database concurrency or rollback. */
class DriverEscrowAcceptanceTest {
    private static final String FIRST = "00000000-0000-4000-8000-000000000001";
    private static final String SECOND = "00000000-0000-4000-8000-000000000002";
    private final WalletRepository wallets = mock(WalletRepository.class);
    private final DriverEscrowRepository escrows = mock(DriverEscrowRepository.class);
    private final PaymentTransactionRepository transactions = mock(PaymentTransactionRepository.class);
    private final Map<Long, PaymentTransaction> rows = new LinkedHashMap<>();
    private final Map<String, DriverEscrow> balances = new HashMap<>();
    private Wallet wallet;
    private DriverEscrowLedger ledger;
    private long sequence;

    @BeforeEach
    void setUp() {
        wallet = Wallet.builder().id(1L).userId("driver").balance(new BigDecimal("1000.00")).build();
        ledger = new DriverEscrowLedger(escrows, wallets, transactions);
        when(wallets.findByUserIdWithLock("driver")).thenReturn(Optional.of(wallet));
        when(wallets.save(any())).thenAnswer(call -> call.getArgument(0));
        when(transactions.findByReferenceCode(anyString())).thenAnswer(call -> rows.values().stream()
                .filter(tx -> call.getArgument(0).equals(tx.getReferenceCode())).findFirst());
        when(transactions.save(any())).thenAnswer(call -> {
            PaymentTransaction tx = call.getArgument(0);
            if (tx.getId() == null) tx.setId(++sequence);
            rows.put(tx.getId(), tx);
            return tx;
        });
        when(transactions.findByWalletAndReferenceTypeAndStatus(any(), anyString(), any())).thenAnswer(call -> rows.values().stream()
                .filter(tx -> tx.getWallet() == call.getArgument(0) && tx.getReferenceType().equals(call.getArgument(1))
                        && tx.getStatus() == call.getArgument(2)).toList());
        doAnswer(call -> {
            String order = call.getArgument(0);
            balances.putIfAbsent(order, DriverEscrow.builder().orderId(order).driverUserId("driver").build());
            return null;
        }).when(escrows).insertIfAbsent(anyString(), anyString(), nullable(String.class));
        when(escrows.findForUpdate(anyString(), eq("driver"))).thenAnswer(call -> Optional.ofNullable(balances.get(call.getArgument(0))));
        when(escrows.save(any())).thenAnswer(call -> call.getArgument(0));
    }

    private DriverEscrowLedger.HoldRequest hold(String order) {
        return new DriverEscrowLedger.HoldRequest(order, "ORD", new BigDecimal("200.00"), "ESCROW-HOLD:manifest:" + order);
    }

    private DriverEscrowLedger.ReleaseRequest receipt(DriverEscrowLedger.BatchReceipt response) {
        var reservation = response.reservations().getFirst();
        return new DriverEscrowLedger.ReleaseRequest(reservation.holdKey(), reservation.reservationId());
    }

    private long refundCount() {
        return rows.values().stream().filter(tx -> tx.getTransactionType() == TransactionType.DRIVER_ESCROW_REFUND).count();
    }

    @Test
    void twoCallersShareReceiptButOnlyTheOwnerCanCompensate() throws Exception {
        // Explicit synchronized transaction double: never presented as a real PostgreSQL lock test.
        Object transactionBoundary = new Object();
        CountDownLatch firstDone = new CountDownLatch(1);
        try (ExecutorService executor = Executors.newFixedThreadPool(2)) {
            Future<DriverEscrowLedger.BatchReceipt> winner = executor.submit(() -> {
                synchronized (transactionBoundary) {
                    var result = ledger.holdBatch("driver", FIRST, List.of(hold("order")));
                    firstDone.countDown(); return result;
                }
            });
            Future<DriverEscrowLedger.BatchReceipt> loser = executor.submit(() -> {
                assertTrue(firstDone.await(5, TimeUnit.SECONDS));
                synchronized (transactionBoundary) {
                    return ledger.holdBatch("driver", SECOND, List.of(hold("order")));
                }
            });
            var won = winner.get(5, TimeUnit.SECONDS); var lost = loser.get(5, TimeUnit.SECONDS);
            assertEquals(won.reservations(), lost.reservations());
            assertEquals(FIRST, lost.reservations().getFirst().ownerOperationId());
            ledger.releaseHolds("driver", SECOND, List.of(receipt(lost)));
            assertEquals(new BigDecimal("800.00"), wallet.getBalance());
            assertEquals(new BigDecimal("200.00"), wallet.getHoldBalance());
            assertEquals(0, refundCount());
        }
    }

    @Test
    void retryAndDoubleCompensationDoNotMoveMoneyTwice() {
        var first = ledger.holdBatch("driver", FIRST, List.of(hold("order")));
        assertEquals(first, ledger.holdBatch("driver", FIRST, List.of(hold("order"))));
        ledger.releaseHolds("driver", FIRST, List.of(receipt(first)));
        ledger.releaseHolds("driver", FIRST, List.of(receipt(first)));
        assertEquals(new BigDecimal("1000.00"), wallet.getBalance());
        assertEquals(BigDecimal.ZERO.setScale(2), wallet.getHoldBalance());
        assertEquals(1, refundCount());
        assertThrows(IllegalStateException.class, () -> ledger.holdBatch("driver", FIRST, List.of(hold("order"))));
    }

    @Test
    void oldCompensationCannotReleaseAReplacementReservationWithTheSameStableKey() {
        var old = ledger.holdBatch("driver", FIRST, List.of(hold("order")));
        ledger.releaseHolds("driver", FIRST, List.of(receipt(old)));
        var current = ledger.holdBatch("driver", SECOND, List.of(hold("order")));
        assertNotEquals(old.reservations().getFirst().reservationId(), current.reservations().getFirst().reservationId());
        ledger.releaseHolds("driver", FIRST, List.of(receipt(old)));
        assertEquals(new BigDecimal("200.00"), wallet.getHoldBalance());
        assertEquals(1, refundCount());
    }

    @Test
    void cancellationBeforeDelayedHoldIsADurableFence() {
        ledger.releaseHolds("driver", FIRST, List.of(new DriverEscrowLedger.ReleaseRequest(hold("order").holdKey(), null)));
        DriverEscrowLedger restarted = new DriverEscrowLedger(escrows, wallets, transactions);
        assertThrows(IllegalStateException.class, () -> restarted.holdBatch("driver", FIRST, List.of(hold("order"))));
        assertEquals(new BigDecimal("1000.00"), wallet.getBalance());
        assertEquals(0, refundCount());
    }

    @Test
    void uncertainHoldCanBeRecoveredByOperationIdentityWithoutKnowingReservationId() {
        ledger.holdBatch("driver", FIRST, List.of(hold("order")));
        new DriverEscrowLedger(escrows, wallets, transactions).releaseHolds("driver", FIRST,
                List.of(new DriverEscrowLedger.ReleaseRequest(hold("order").holdKey(), null)));
        assertEquals(new BigDecimal("1000.00"), wallet.getBalance());
        assertEquals(1, refundCount());
    }

    @Test
    void releaseCancelsAllOwnedRowsEvenIfTheCallerLostPartOfItsReceipt() {
        var batch = ledger.holdBatch("driver", FIRST, List.of(hold("a"), hold("b")));
        ledger.releaseHolds("driver", FIRST, List.of(receipt(batch)));
        assertEquals(new BigDecimal("1000.00"), wallet.getBalance());
        assertEquals(2, refundCount());
    }

    @Test
    void forgedReservationIdAndKeyOnlyReleaseAreRefused() {
        var batch = ledger.holdBatch("driver", FIRST, List.of(hold("order")));
        assertThrows(IllegalStateException.class, () -> ledger.releaseHolds("driver", FIRST,
                List.of(new DriverEscrowLedger.ReleaseRequest(hold("order").holdKey(), 999L))));
        assertThrows(IllegalArgumentException.class, () -> ledger.releaseHolds("driver", List.of(hold("order").holdKey())));
        assertEquals(new BigDecimal("200.00"), wallet.getHoldBalance());
        assertEquals(0, refundCount());
        assertNotNull(batch);
    }

    @Test
    void walletLockPrecedesAllReservationReadsOnCompensation() {
        var batch = ledger.holdBatch("driver", FIRST, List.of(hold("order")));
        clearInvocations(wallets, transactions);
        ledger.releaseHolds("driver", FIRST, List.of(receipt(batch)));
        var order = inOrder(wallets, transactions);
        order.verify(wallets).insertIfAbsent("driver");
        order.verify(wallets).findByUserIdWithLock("driver");
        order.verify(transactions).findByReferenceCode("ESCROW-ATTEMPT:" + FIRST);
        order.verify(transactions).findByWalletAndReferenceTypeAndStatus(wallet, "DRIVER_ESCROW:" + FIRST, TransactionStatus.PENDING);
    }

    @Test
    void insufficientBalanceAndChangedRetryInputFailClosed() {
        wallet.setBalance(new BigDecimal("100.00"));
        assertThrows(IllegalStateException.class, () -> ledger.holdBatch("driver", FIRST, List.of(hold("order"))));
        assertEquals(BigDecimal.ZERO, wallet.getHoldBalance());
        wallet.setBalance(new BigDecimal("1000.00"));
        ledger.holdBatch("driver", FIRST, List.of(hold("order")));
        assertThrows(IllegalArgumentException.class, () -> ledger.holdBatch("driver", FIRST, List.of(hold("changed"))));
    }

    @Test
    void legacyOrderHoldIsIdempotentAndItsReceiptNeverGrantsNewCallerOwnership() {
        ledger.hold("driver", "order", "ORD", new BigDecimal("200.00"), hold("order").holdKey());
        var response = ledger.holdBatch("driver", FIRST, List.of(hold("order")));
        assertNull(response.reservations().getFirst().ownerOperationId());
        ledger.releaseHolds("driver", FIRST, List.of(receipt(response)));
        assertEquals(new BigDecimal("200.00"), wallet.getHoldBalance());
        assertEquals(0, refundCount());
    }
}
