package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.request.UpdateOrderStatusRequest;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.mapper.OrderMapper;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.*;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import java.util.Optional;
import java.util.UUID;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class AssignmentStatusNotificationTest {
    @Mock OrderRepository orders;
    @Mock OrderHistoryRepository histories;
    @Mock OrderMapper mapper;
    @Mock SimpMessagingTemplate sockets;
    @InjectMocks OrderServiceImpl service;

    @Test void assignmentNotificationWaitsForBusinessCommit() {
        TransactionSynchronizationManager.initSynchronization();
        try {
            UUID id = stageAssignment();
            verifyNoInteractions(sockets);
            TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
            verify(sockets).convertAndSend(eq("/topic/orders/" + id), any(Object.class));
        } finally { TransactionSynchronizationManager.clearSynchronization(); }
    }

    @Test void rollbackCompletionDoesNotNotifyRolledBackAssignment() {
        TransactionSynchronizationManager.initSynchronization();
        try {
            stageAssignment();
            TransactionSynchronizationManager.getSynchronizations().forEach(sync -> sync.afterCompletion(TransactionSynchronization.STATUS_ROLLED_BACK));
            verifyNoInteractions(sockets);
        } finally { TransactionSynchronizationManager.clearSynchronization(); }
    }

    @Test void postCommitSocketFailureDoesNotReportBusinessTransactionFailure() {
        TransactionSynchronizationManager.initSynchronization();
        try {
            stageAssignment();
            doThrow(new IllegalStateException("socket unavailable")).when(sockets).convertAndSend(anyString(), any(Object.class));
            assertDoesNotThrow(() -> TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit));
        } finally { TransactionSynchronizationManager.clearSynchronization(); }
    }

    private UUID stageAssignment() {
        Order order = Order.builder().id(UUID.randomUUID()).status(OrderStatus.CREATED).build();
        when(orders.findById(order.getId())).thenReturn(Optional.of(order));
        when(orders.save(order)).thenReturn(order);
        service.updateOrderStatus(order.getId(), UpdateOrderStatusRequest.builder()
                .status(OrderStatus.ASSIGNED).driverId(UUID.randomUUID()).build());
        return order.getId();
    }
}
