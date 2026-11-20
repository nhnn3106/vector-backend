package fit.iuh.se.orderservice.realtime;

import fit.iuh.se.orderservice.enums.OrderStatus;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Map;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.doThrow;

class OrderRealtimeStompRelayTest {

    static final SimpMessagingTemplate TEMPLATE = mock(SimpMessagingTemplate.class);

    @Configuration
    @EnableTransactionManagement
    static class Config {
        @Bean SimpMessagingTemplate messagingTemplate() { return TEMPLATE; }
        @Bean PlatformTransactionManager transactionManager() { return new NoopTransactionManager(); }
        @Bean OrderRealtimeStompRelay relay(SimpMessagingTemplate t) { return new OrderRealtimeStompRelay(t); }
    }

    static class NoopTransactionManager extends AbstractPlatformTransactionManager {
        @Override protected Object doGetTransaction() { return new Object(); }
        @Override protected void doBegin(Object tx, TransactionDefinition def) { }
        @Override protected void doCommit(DefaultTransactionStatus status) { }
        @Override protected void doRollback(DefaultTransactionStatus status) { }
    }

    private AnnotationConfigApplicationContext ctx;
    private OrderRealtimeNotifier notifier;
    private TransactionTemplate tx;

    private final UUID orderId = UUID.randomUUID();
    private final UUID customerId = UUID.randomUUID();
    private final UUID driverId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        reset(TEMPLATE);
        ctx = new AnnotationConfigApplicationContext(Config.class);
        notifier = new OrderRealtimeNotifier(ctx);
        tx = new TransactionTemplate(ctx.getBean(PlatformTransactionManager.class));
    }

    @AfterEach
    void tearDown() { ctx.close(); }

    private Map<String, String> statusPayload() {
        return Map.of("orderId", orderId.toString(), "status", "DELAYED", "driverId", driverId.toString());
    }

    @Test
    void commitPushesBothTopicsAfterCommitOnly() {
        tx.executeWithoutResult(s -> {
            notifier.publish(OrderRealtimeEvent.statusChanged(orderId, customerId, OrderStatus.DELAYED, driverId));
            verifyNoMoreInteractions(TEMPLATE);
        });
        verify(TEMPLATE).convertAndSend("/topic/orders/" + orderId, (Object) statusPayload());
        verify(TEMPLATE).convertAndSend("/topic/customers/" + customerId + "/orders", (Object) statusPayload());
        verifyNoMoreInteractions(TEMPLATE);
    }

    @Test
    void commitWithoutCustomerPushesOnlyOrderTopic() {
        tx.executeWithoutResult(s ->
                notifier.publish(OrderRealtimeEvent.statusChanged(orderId, null, OrderStatus.DELAYED, driverId)));
        verify(TEMPLATE).convertAndSend("/topic/orders/" + orderId, (Object) statusPayload());
        verifyNoMoreInteractions(TEMPLATE);
    }

    @Test
    void dispatchAttentionPushesOnlyOrderTopic() {
        tx.executeWithoutResult(s ->
                notifier.publish(OrderRealtimeEvent.dispatchAttention(orderId, OrderStatus.DELAYED, "lý do")));
        verify(TEMPLATE).convertAndSend("/topic/orders/" + orderId, (Object) Map.of(
                "orderId", orderId.toString(), "status", "DELAYED",
                "eventType", "DISPATCH_ATTENTION", "message", "lý do"));
        verifyNoMoreInteractions(TEMPLATE);
    }

    @Test
    void rollbackPushesNothing() {
        tx.executeWithoutResult(s -> {
            notifier.publish(OrderRealtimeEvent.statusChanged(orderId, customerId, OrderStatus.DELAYED, driverId));
            s.setRollbackOnly();
        });
        verify(TEMPLATE, never()).convertAndSend(any(String.class), any(Object.class));
    }

    @Test
    void outsideTransactionPushesImmediately() {
        notifier.publish(OrderRealtimeEvent.statusChanged(orderId, customerId, OrderStatus.DELAYED, driverId));
        verify(TEMPLATE).convertAndSend("/topic/orders/" + orderId, (Object) statusPayload());
        verify(TEMPLATE).convertAndSend("/topic/customers/" + customerId + "/orders", (Object) statusPayload());
    }

    @Test
    void sendFailureIsSwallowed() {
        doThrow(new RuntimeException("boom")).when(TEMPLATE).convertAndSend(eq("/topic/orders/" + orderId), any(Object.class));
        notifier.publish(OrderRealtimeEvent.statusChanged(orderId, customerId, OrderStatus.DELAYED, driverId));
    }
}
