package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.amqp.core.AcknowledgeMode;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.test.util.ReflectionTestUtils;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class AssignmentRetryPolicyTest {
    @Test void transientFailureRetriesThenSucceedsAndPermanentFailureRejectsImmediately() throws Throwable {
        var config = new RabbitMQConfig();
        var factory = config.assignmentListenerFactory(mock(ConnectionFactory.class), config.jsonMessageConverter());
        var container = factory.createListenerContainer();
        assertEquals(AcknowledgeMode.AUTO, container.getAcknowledgeMode());
        var advice = (MethodInterceptor) ((org.aopalliance.aop.Advice[]) ReflectionTestUtils.getField(container, "adviceChain"))[0];
        var invocation = mock(MethodInvocation.class);
        when(invocation.getArguments()).thenReturn(new Object[]{null, new Message(new byte[0], new MessageProperties())});
        AtomicInteger attempts = new AtomicInteger();
        when(invocation.proceed()).thenAnswer(call -> {
            if (attempts.incrementAndGet() < 3) throw new IllegalStateException("transient");
            return "committed";
        });
        assertEquals("committed", advice.invoke(invocation)); assertEquals(3, attempts.get());
        attempts.set(0);
        doAnswer(call -> {
            attempts.incrementAndGet(); throw new AmqpRejectAndDontRequeueException("invalid");
        }).when(invocation).proceed();
        assertRejected(() -> advice.invoke(invocation));
        assertEquals(1, attempts.get());
        attempts.set(0);
        doAnswer(call -> {
            attempts.incrementAndGet();
            throw new org.springframework.amqp.rabbit.support.ListenerExecutionFailedException("wrapped invalid",
                    new AmqpRejectAndDontRequeueException("invalid"), new Message(new byte[0], new MessageProperties()));
        }).when(invocation).proceed();
        assertRejected(() -> advice.invoke(invocation));
        assertEquals(1, attempts.get());
        assertEquals("vector.events", config.driverAssignedQueue().getArguments().get("x-dead-letter-exchange"));
        assertEquals("order.driver-assigned.failed", config.driverAssignedQueue().getArguments().get("x-dead-letter-routing-key"));
    }

    @Test void exhaustedTransientFailureRejectsForDlqInsteadOfSuccessfulReturn() throws Throwable {
        var config = new RabbitMQConfig();
        var container = config.assignmentListenerFactory(mock(ConnectionFactory.class), config.jsonMessageConverter()).createListenerContainer();
        var advice = (MethodInterceptor) ((org.aopalliance.aop.Advice[]) ReflectionTestUtils.getField(container, "adviceChain"))[0];
        var invocation = mock(MethodInvocation.class);
        when(invocation.getArguments()).thenReturn(new Object[]{null, new Message(new byte[0], new MessageProperties())});
        when(invocation.proceed()).thenThrow(new IllegalStateException("still unavailable"));
        assertRejected(() -> advice.invoke(invocation));
        verify(invocation, times(3)).proceed();
    }
    private void assertRejected(org.junit.jupiter.api.function.Executable call) {
        Throwable failure = assertThrows(RuntimeException.class, call);
        while (failure != null && !(failure instanceof AmqpRejectAndDontRequeueException)) failure = failure.getCause();
        assertNotNull(failure, "Container must receive reject/no-requeue cause rather than a successful return");
    }

}
