package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.*;
import fit.iuh.se.paymentservice.listener.PaymentTransactionNotifyListener;
import fit.iuh.se.paymentservice.repository.*;
import org.junit.jupiter.api.Test;
import fit.iuh.se.paymentservice.outbox.OutboxWriter;

import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class WalletServiceEscrowBoundaryTest {
    private final WalletRepository wallets = mock(WalletRepository.class);
    private final PaymentTransactionRepository transactions = mock(PaymentTransactionRepository.class);
    private final WalletKeyResolver resolver = mock(WalletKeyResolver.class);
    private final DriverEscrowLedger ledger = mock(DriverEscrowLedger.class);
    private final WalletService service = new WalletService(wallets, transactions, null, null, resolver,
            null, null, null, ledger, null);

    @Test
    void canonicalWalletIsResolvedBeforeCallingTransactionalLedger() throws Exception {
        when(resolver.canonical("fleet-driver")).thenReturn("iam-driver");
        var hold = new DriverEscrowLedger.HoldRequest("order", "ORD", BigDecimal.TEN, "ESCROW-HOLD:manifest:order");
        var receipt = new DriverEscrowLedger.BatchReceipt("operation", List.of());
        when(ledger.holdBatch("iam-driver", "operation", List.of(hold))).thenReturn(receipt);
        assertSame(receipt, service.holdDriverEscrowBatch("fleet-driver", "operation", List.of(hold)));
        var release = new DriverEscrowLedger.ReleaseRequest(hold.holdKey(), 1L);
        service.releaseDriverEscrowHolds("fleet-driver", "operation", List.of(release));
        verify(ledger).releaseHolds("iam-driver", "operation", List.of(release));
        // Resolver can call Fleet: the facade must not start a DB transaction across that HTTP call.
        assertNull(WalletService.class.getMethod("holdDriverEscrowBatch", String.class, String.class, List.class)
                .getAnnotation(org.springframework.transaction.annotation.Transactional.class));
        assertNull(WalletService.class.getMethod("releaseDriverEscrowHolds", String.class, String.class, List.class)
                .getAnnotation(org.springframework.transaction.annotation.Transactional.class));
        assertNotNull(DriverEscrowLedger.class.getMethod("releaseHolds", String.class, String.class, List.class)
                .getAnnotation(org.springframework.transaction.annotation.Transactional.class));
    }

    @Test
    void legacyPickupBatchStillUsesStableKeysWithoutClaimingCompensationRights() {
        when(resolver.canonical("driver")).thenReturn("driver");
        var holds = List.of(new DriverEscrowLedger.HoldRequest("order", "ORD", BigDecimal.TEN, "ESCROW-HOLD:manifest:order"));
        var response = service.holdDriverEscrowBatch("driver", null, holds);
        assertNull(response.operationId()); assertTrue(response.reservations().isEmpty());
        verify(ledger).holdBatch("driver", holds);
    }

    @Test
    void fencingMetadataIsRetainedButDoesNotAppearAsMoneyMovementOrNotification() {
        var wallet = Wallet.builder().id(1L).userId("driver").balance(BigDecimal.ZERO).build();
        when(resolver.canonical("driver")).thenReturn("driver");
        when(wallets.findByUserId("driver")).thenReturn(Optional.of(wallet));
        var marker = PaymentTransaction.builder().wallet(wallet).amount(BigDecimal.ZERO)
                .referenceType("ESCROW_ACCEPTANCE_OPERATION").transactionType(TransactionType.DRIVER_ESCROW_HOLD)
                .status(TransactionStatus.CANCELLED).build();
        var movement = PaymentTransaction.builder().wallet(wallet).amount(BigDecimal.TEN)
                .transactionType(TransactionType.DRIVER_ESCROW_REFUND).status(TransactionStatus.SUCCESS).build();
        when(transactions.findByWalletIdOrderByCreatedAtDesc(1L)).thenReturn(List.of(marker, movement));
        assertEquals(List.of(movement), service.getTransactionsByUserId("driver"));
        OutboxWriter outbox = mock(OutboxWriter.class);
        new PaymentTransactionNotifyListener(new org.springframework.beans.factory.support.StaticListableBeanFactory(
                java.util.Map.of("outboxWriter", outbox)).getBeanProvider(OutboxWriter.class)).onUpdated(marker);
        verifyNoInteractions(outbox);
    }
}
