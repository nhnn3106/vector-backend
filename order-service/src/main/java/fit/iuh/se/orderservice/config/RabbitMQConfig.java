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
    public static final String TASK_STATUS_CHANGED_ROUTING_KEY = "task.status.changed";
    public static final String TASK_STATUS_QUEUE = "order.task-status.queue";
    
    public static final String INCIDENT_REPORTED_ROUTING_KEY = "incident.reported";
    public static final String INCIDENT_QUEUE = "order.incident.queue";

    public static final String ACCIDENT_CONFIRMED_ROUTING_KEY = "accident.confirmed";
    public static final String ACCIDENT_CONFIRMED_QUEUE = "order.accident_confirmed.queue";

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

    // --- New Queues for Dispatcher ---
    public static final String DISPATCHER_ORDER_CREATED_QUEUE = "dispatcher.order_created.queue";
    public static final String DISPATCHER_ORDER_CANCELLATION_QUEUE = "dispatcher.order_cancellation.queue";
    public static final String DRIVER_ASSIGNED_QUEUE = "order.driver-assigned.queue";
    public static final String DRIVER_ASSIGNED_ROUTING_KEY = "driver.assigned";
    public static final String DISPATCH_ATTENTION_QUEUE = "order.dispatch-attention.queue";
    public static final String DISPATCH_ATTENTION_ROUTING_KEY = "dispatch.manual_intervention_required";
    public static final String ORDER_CANCELLATION_REQUESTED_ROUTING_KEY = "order.cancellation.requested";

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
        return new Queue(DRIVER_ASSIGNED_QUEUE, true);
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
