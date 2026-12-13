package fit.iuh.se.orderservice.config;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.springframework.amqp.core.*;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.support.converter.Jackson2JsonMessageConverter;
import org.springframework.amqp.support.converter.MessageConverter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class RabbitMQConfig {

    public static final String EXCHANGE_NAME = "vector.events";
    
    public static final String ORDER_CREATED_ROUTING_KEY = "order.created";
    public static final String ORDER_STATUS_CHANGED_ROUTING_KEY = "order.status.changed";
    public static final String ORDER_DELIVERED_ROUTING_KEY = "order.delivered";
    public static final String ORDER_RETURNED_ROUTING_KEY = "order.returned";
    /** Hồ sơ thiếu/mất kiện đã chốt → payment-service đền/hoàn/trừ tài xế. */
    public static final String PARCEL_CLAIM_DECIDED_ROUTING_KEY = "parcel.claim.decided";
    public static final String TASK_STATUS_CHANGED_ROUTING_KEY = "task.status.changed";
    public static final String TASK_STATUS_QUEUE = "order.task-status.queue";
    
    public static final String INCIDENT_REPORTED_ROUTING_KEY = "incident.reported";
    public static final String INCIDENT_QUEUE = "order.incident.queue";

    public static final String ACCIDENT_CONFIRMED_ROUTING_KEY = "accident.confirmed";
    public static final String ACCIDENT_CONFIRMED_QUEUE = "order.accident_confirmed.queue";
    /** Điều phối viên nhập điểm bàn giao cho sự cố không GPS (dispatcher-service). */
    public static final String HANDOFF_LOCATED_ROUTING_KEY = "dispatch.handoff.located";
    public static final String HANDOFF_LOCATED_QUEUE = "order.handoff-located.queue";

    @Bean
    public TopicExchange eventExchange() {
        return new TopicExchange(EXCHANGE_NAME);
    }

    @Bean
    public Queue taskStatusQueue() {
        return new Queue(TASK_STATUS_QUEUE, true);
    }

    @Bean
    public Queue incidentQueue() {
        return new Queue(INCIDENT_QUEUE, true);
    }

    @Bean
    public Queue accidentConfirmedQueue() {
        return new Queue(ACCIDENT_CONFIRMED_QUEUE, true);
    }

    @Bean
    public Binding accidentConfirmedBinding(Queue accidentConfirmedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(accidentConfirmedQueue).to(eventExchange).with(ACCIDENT_CONFIRMED_ROUTING_KEY);
    }

    @Bean
    public Queue handoffLocatedQueue() {
        return QueueBuilder.durable(HANDOFF_LOCATED_QUEUE).deadLetterExchange(EXCHANGE_NAME)
                .deadLetterRoutingKey("order.handoff-located.failed").build();
    }

    @Bean
    public Binding handoffLocatedBinding(Queue handoffLocatedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(handoffLocatedQueue).to(eventExchange).with(HANDOFF_LOCATED_ROUTING_KEY);
    }

    // --- New Queues for Dispatcher ---
    public static final String DISPATCHER_ORDER_CREATED_QUEUE = "dispatcher.order_created.queue";
    public static final String DISPATCHER_ORDER_CANCELLATION_QUEUE = "dispatcher.order_cancellation.queue";
    public static final String DRIVER_ASSIGNED_QUEUE = "order.driver-assigned.queue";
    public static final String DRIVER_ASSIGNED_ROUTING_KEY = "driver.assigned";
    public static final String DISPATCH_ATTENTION_QUEUE = "order.dispatch-attention.queue";
    public static final String DISPATCH_ATTENTION_ROUTING_KEY = "dispatch.manual_intervention_required";
    public static final String ORDER_CANCELLATION_REQUESTED_ROUTING_KEY = "order.cancellation.requested";
    public static final String ORDER_GOODS_PAID_CHANGED_ROUTING_KEY = "order.goods-paid.changed";
    public static final String DISPATCHER_ORDER_GOODS_PAID_QUEUE = "dispatcher.order_goods_paid.queue";

    @Bean
    public Queue dispatcherOrderGoodsPaidQueue() {
        return new Queue(DISPATCHER_ORDER_GOODS_PAID_QUEUE, true);
    }

    @Bean
    public Binding dispatcherOrderGoodsPaidBinding(Queue dispatcherOrderGoodsPaidQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherOrderGoodsPaidQueue).to(eventExchange)
                .with(ORDER_GOODS_PAID_CHANGED_ROUTING_KEY);
    }

    @Bean
    public Queue dispatcherOrderCreatedQueue() {
        return new Queue(DISPATCHER_ORDER_CREATED_QUEUE, true);
    }

    @Bean
    public Queue dispatcherOrderCancellationQueue() {
        return new Queue(DISPATCHER_ORDER_CANCELLATION_QUEUE, true);
    }

    @Bean
    public Queue driverAssignedQueue() {
        return QueueBuilder.durable(DRIVER_ASSIGNED_QUEUE).deadLetterExchange(EXCHANGE_NAME)
                .deadLetterRoutingKey("order.driver-assigned.failed").build();
    }

    @Bean
    public Queue assignmentDeadLetterQueue() { return QueueBuilder.durable("order.driver-assigned.dlq").build(); }

    @Bean
    public Binding assignmentDeadLetterBinding(Queue assignmentDeadLetterQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(assignmentDeadLetterQueue).to(eventExchange).with("order.driver-assigned.failed");
    }

    @Bean
    public org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory assignmentListenerFactory(
            ConnectionFactory connectionFactory, MessageConverter jsonMessageConverter) {
        var factory = new org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory();
        factory.setConnectionFactory(connectionFactory);
        factory.setMessageConverter(jsonMessageConverter);
        factory.setAcknowledgeMode(AcknowledgeMode.AUTO);
        factory.setDefaultRequeueRejected(false);
        factory.setAdviceChain(org.springframework.amqp.rabbit.config.RetryInterceptorBuilder.stateless()
                .configureRetryPolicy(policy -> policy.maxRetries(2).delay(java.time.Duration.ofMillis(500))
                        .multiplier(2).maxDelay(java.time.Duration.ofSeconds(2))
                        .predicate(failure -> {
                            for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
                                if (cause instanceof org.springframework.amqp.AmqpRejectAndDontRequeueException) return false;
                            }
                            return true;
                        }))
                .recoverer(new org.springframework.amqp.rabbit.retry.RejectAndDontRequeueRecoverer()).build());
        return factory;
    }

    @Bean
    public Queue dispatchAttentionQueue() {
        return new Queue(DISPATCH_ATTENTION_QUEUE, true);
    }

    @Bean
    public Binding taskStatusBinding(Queue taskStatusQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(taskStatusQueue).to(eventExchange).with(TASK_STATUS_CHANGED_ROUTING_KEY);
    }

    @Bean
    public Binding incidentBinding(Queue incidentQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(incidentQueue).to(eventExchange).with(INCIDENT_REPORTED_ROUTING_KEY);
    }

    @Bean
    public Binding dispatcherBinding(Queue dispatcherOrderCreatedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherOrderCreatedQueue).to(eventExchange).with(ORDER_CREATED_ROUTING_KEY);
    }

    @Bean
    public Binding dispatcherOrderCancellationBinding(Queue dispatcherOrderCancellationQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherOrderCancellationQueue)
                .to(eventExchange)
                .with(ORDER_CANCELLATION_REQUESTED_ROUTING_KEY);
    }

    @Bean
    public Binding driverAssignedBinding(Queue driverAssignedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(driverAssignedQueue).to(eventExchange).with(DRIVER_ASSIGNED_ROUTING_KEY);
    }

    @Bean
    public Binding dispatchAttentionBinding(Queue dispatchAttentionQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatchAttentionQueue).to(eventExchange).with(DISPATCH_ATTENTION_ROUTING_KEY);
    }

    // --- Đổi bảng giá (ai-routing-service phát), order-service soạn thông báo theo hạng ---
    public static final String PRICING_CHANGE_NOTICE_ROUTING_KEY = "pricing.change.notice";
    public static final String PRICING_CHANGE_QUEUE = "order.pricing-change.queue";

    @Bean
    public Queue pricingChangeQueue() {
        // Lỗi (iam/fleet tạm chết) thử lại vài lần rồi sang DLQ, không mất mốc thông báo.
        return QueueBuilder.durable(PRICING_CHANGE_QUEUE).deadLetterExchange(EXCHANGE_NAME)
                .deadLetterRoutingKey("order.pricing-change.failed").build();
    }

    @Bean
    public Binding pricingChangeBinding(Queue pricingChangeQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(pricingChangeQueue).to(eventExchange).with(PRICING_CHANGE_NOTICE_ROUTING_KEY);
    }

    @Bean
    public Queue pricingChangeDeadLetterQueue() { return QueueBuilder.durable("order.pricing-change.dlq").build(); }

    @Bean
    public Binding pricingChangeDeadLetterBinding(Queue pricingChangeDeadLetterQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(pricingChangeDeadLetterQueue).to(eventExchange).with("order.pricing-change.failed");
    }

    @Bean
    public MessageConverter jsonMessageConverter() {
        ObjectMapper objectMapper = new ObjectMapper();
        objectMapper.registerModule(new JavaTimeModule());
        // A raw ObjectMapper (unlike Spring Boot's autoconfigured bean) defaults to
        // failing on any JSON field a listener's DTO doesn't declare — a publisher
        // adding a field (e.g. fleet-service's AccidentConfirmedEvent gaining lat/lng)
        // must not silently break every listener here that hasn't caught up yet.
        objectMapper.configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        return new Jackson2JsonMessageConverter(objectMapper);
    }

    @Bean
    public RabbitTemplate rabbitTemplate(ConnectionFactory connectionFactory, MessageConverter jsonMessageConverter) {
        RabbitTemplate template = new RabbitTemplate(connectionFactory);
        template.setMessageConverter(jsonMessageConverter);
        return template;
    }
}
