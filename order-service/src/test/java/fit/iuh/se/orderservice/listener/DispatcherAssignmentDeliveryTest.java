package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.DriverAssignedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.OrderService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.transaction.*;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.util.Optional;
import java.util.UUID;
import java.util.List;
import java.util.concurrent.*;
import java.util.concurrent.locks.ReentrantLock;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.*;

/** Deterministic transaction/uniqueness double; NOT PostgreSQL concurrency verification. */
class DispatcherAssignmentDeliveryTest {
    OrderService orders;
    DriverEscrowService escrow;
    OrderRepository repository;
    JdbcTemplate jdbc;
    DispatcherEventListener listener;
    DriverAssignedEvent event;
    Message message;
    Order order;
    OfflineTransaction transaction;

    @BeforeEach void setup() {
        orders = mock(OrderService.class); escrow = mock(DriverEscrowService.class);
        repository = mock(OrderRepository.class); jdbc = mock(JdbcTemplate.class);
        transaction = new OfflineTransaction();
        listener = new DispatcherEventListener(orders, escrow, repository, mock(OrderHistoryRepository.class),
                mock(SimpMessagingTemplate.class), jdbc, transaction);
        event = DriverAssignedEvent.builder().orderId(UUID.randomUUID()).driverId(UUID.randomUUID())
                .manifestId(UUID.randomUUID()).shipmentUnitIds(List.of(UUID.randomUUID())).build();
        var properties = new MessageProperties(); properties.setMessageId(UUID.randomUUID().toString());
        message = new Message(new byte[0], properties);
        order = Order.builder().id(event.getOrderId()).status(OrderStatus.CREATED).build();
        when(repository.findById(event.getOrderId())).thenReturn(Optional.of(order));
        when(jdbc.queryForObject(anyString(), eq(Boolean.class), any(UUID.class)))
                .thenAnswer(call -> transaction.committedMarker);
        when(jdbc.update(anyString(), any(UUID.class))).thenAnswer(call -> {
            assertTrue(transaction.lock.isHeldByCurrentThread());
            assertTrue(call.getArgument(0, String.class).contains("ON CONFLICT (event_id) DO NOTHING"));
            if (transaction.committedMarker) return 0;
            transaction.pendingMarker = true; return 1;
        });
        when(orders.updateOrderStatus(eq(event.getOrderId()), any())).thenAnswer(call -> {
            assertTrue(transaction.pendingMarker); transaction.pendingEffects++; return null;
        });
        doAnswer(call -> { assertFalse(transaction.lock.isHeldByCurrentThread()); return null; })
                .when(escrow).ensureAssignmentEscrow(any(), any(), any(), any());
        doAnswer(call -> { assertTrue(transaction.lock.isHeldByCurrentThread()); return null; })
                .when(escrow).applyAssignmentUnits(any(), any(), any());
    }

    @Test void successfulCommitDeduplicatesReplayWithoutAdditionalPaymentOrBusinessEffects() {
        listener.handleDriverAssigned(event, message);
        listener.handleDriverAssigned(event, message);
        assertTrue(transaction.committedMarker); assertEquals(1, transaction.committedEffects);
        verify(orders, times(1)).updateOrderStatus(any(), any());
        verify(escrow, times(1)).ensureAssignmentEscrow(any(), any(), any(), any());
        verify(escrow, times(1)).applyAssignmentUnits(order, event.getDriverId(), event.getShipmentUnitIds());
    }

    @Test void businessFailureRollsBackMarkerAndPropagatesUntilSuccessfulRetry() {
        when(orders.updateOrderStatus(any(), any())).thenThrow(new IllegalStateException("business failed"));
        assertThrows(IllegalStateException.class, () -> listener.handleDriverAssigned(event, message));
        assertFalse(transaction.committedMarker); assertEquals(0, transaction.committedEffects);
        assertEquals(1, transaction.rollbacks);
        doAnswer(call -> { transaction.pendingEffects++; return null; }).when(orders).updateOrderStatus(any(), any());
        listener.handleDriverAssigned(event, message);
        assertTrue(transaction.committedMarker); assertEquals(1, transaction.committedEffects);
    }

    @Test void unitBindingFailureRollsBackPreviouslyStagedBusinessChangeAndMarker() {
        doThrow(new IllegalStateException("unit write failed")).when(escrow).applyAssignmentUnits(any(), any(), any());
        assertThrows(IllegalStateException.class, () -> listener.handleDriverAssigned(event, message));
        assertFalse(transaction.committedMarker); assertEquals(0, transaction.committedEffects);
    }

    @Test void contactFailureIsNotSwallowedOrAcknowledged() {
        event.setPickupAddress("handoff"); order.setContact(OrderContact.builder().build());
        when(repository.save(any())).thenThrow(new IllegalStateException("contact failed"));
        assertThrows(IllegalStateException.class, () -> listener.handleDriverAssigned(event, message));
        assertFalse(transaction.committedMarker); assertEquals(0, transaction.committedEffects);
    }

    @Test void paymentFailureLeavesInboxUnclaimedAndDoesNotReturnSuccessfully() {
        doThrow(new IllegalStateException("Payment down")).when(escrow).ensureAssignmentEscrow(any(), any(), any(), any());
        assertThrows(IllegalStateException.class, () -> listener.handleDriverAssigned(event, message));
        assertEquals(0, transaction.begins); verifyNoInteractions(orders);
    }

    @Test void commitFailurePropagatesAndCannotBeAcked() {
        transaction.failCommit = true;
        assertThrows(TransactionSystemException.class, () -> listener.handleDriverAssigned(event, message));
        assertFalse(transaction.committedMarker);
    }

    @Test void concurrentDuplicatesApplyOnceUnderTransactionalUniquenessDouble() throws Exception {
        CountDownLatch bothPrechecked = new CountDownLatch(2);
        doAnswer(call -> {
            assertFalse(transaction.lock.isHeldByCurrentThread());
            bothPrechecked.countDown(); assertTrue(bothPrechecked.await(5, TimeUnit.SECONDS)); return null;
        }).when(escrow).ensureAssignmentEscrow(any(), any(), any(), any());
        try (ExecutorService workers = Executors.newFixedThreadPool(2)) {
            Future<?> first = workers.submit(() -> listener.handleDriverAssigned(event, message));
            Future<?> second = workers.submit(() -> listener.handleDriverAssigned(event, message));
            first.get(5, TimeUnit.SECONDS); second.get(5, TimeUnit.SECONDS);
        }
        assertEquals(1, transaction.committedEffects);
        verify(orders, times(1)).updateOrderStatus(any(), any());
        verify(escrow, times(1)).applyAssignmentUnits(any(), any(), any());
    }

    @Test void handlerDoesNotCompleteBeforeBusinessTransactionCommits() throws Exception {
        CountDownLatch processing = new CountDownLatch(1), release = new CountDownLatch(1);
        doAnswer(call -> { processing.countDown(); assertTrue(release.await(5, TimeUnit.SECONDS)); return null; })
                .when(escrow).applyAssignmentUnits(any(), any(), any());
        try (ExecutorService worker = Executors.newSingleThreadExecutor()) {
            Future<?> handling = worker.submit(() -> listener.handleDriverAssigned(event, message));
            try {
                assertTrue(processing.await(5, TimeUnit.SECONDS));
                assertFalse(handling.isDone()); assertFalse(transaction.committedMarker);
            } finally { release.countDown(); }
            handling.get(5, TimeUnit.SECONDS); assertTrue(transaction.committedMarker);
        }
    }

    @Test void terminalAndPaymentPendingDeliveriesDoNotMutateBusinessState() {
        for (OrderStatus status : List.of(OrderStatus.CANCELED, OrderStatus.DELIVERED, OrderStatus.PAYMENT_PENDING)) {
            setup(); order.setStatus(status); listener.handleDriverAssigned(event, message);
            assertTrue(transaction.committedMarker); verifyNoInteractions(orders, escrow);
        }
    }

    @Test void invalidIdentityIsPermanentAndLegacyIdentityIsStableForEquivalentUnitSets() {
        message.getMessageProperties().setMessageId("invalid");
        assertThrows(AmqpRejectAndDontRequeueException.class, () -> listener.handleDriverAssigned(event, message));
        message.getMessageProperties().setMessageId(null);
        UUID u1 = UUID.randomUUID(), u2 = UUID.randomUUID();
        event.setShipmentUnitIds(List.of(u1, u2)); UUID first = DispatcherEventListener.assignmentEventId(event, message);
        event.setShipmentUnitIds(List.of(u2, u1, u1));
        assertEquals(first, DispatcherEventListener.assignmentEventId(event, message));
        event.setOrderId(null);
        assertThrows(AmqpRejectAndDontRequeueException.class, () -> listener.handleDriverAssigned(event, message));
    }

    private static class OfflineTransaction implements PlatformTransactionManager {
        final ReentrantLock lock = new ReentrantLock();
        volatile boolean committedMarker;
        boolean pendingMarker, failCommit;
        int pendingEffects, committedEffects, begins, rollbacks;
        @Override public TransactionStatus getTransaction(TransactionDefinition definition) {
            lock.lock(); begins++; pendingMarker = false; pendingEffects = 0; return new SimpleTransactionStatus();
        }
        @Override public void commit(TransactionStatus status) {
            try {
                if (failCommit) throw new TransactionSystemException("commit failed");
                committedMarker |= pendingMarker; committedEffects += pendingEffects;
            } finally { pendingMarker = false; pendingEffects = 0; lock.unlock(); }
        }
        @Override public void rollback(TransactionStatus status) {
            pendingMarker = false; pendingEffects = 0; rollbacks++; lock.unlock();
        }
    }
}
