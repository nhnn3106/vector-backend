package iuh.fit.se.fleetservice.config;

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

    public static final String DRIVER_EXCHANGE = "driver.exchange";
    public static final String DRIVER_SETUP_QUEUE = "driver.setup.queue";
    public static final String DRIVER_SETUP_ROUTING_KEY = "driver.setup.completed";

    public static final String EXCHANGE_NAME = "vector.events";
    
    public static final String MANIFEST_CREATED_ROUTING_KEY = "manifest.created";
    public static final String MANIFEST_CREATED_QUEUE = "fleet.manifest-created.queue";
    
    public static final String TASK_STATUS_CHANGED_ROUTING_KEY = "task.status.changed";
    public static final String INCIDENT_REPORTED_ROUTING_KEY = "incident.reported";

    // Fleet -> Dispatcher: lets Dispatcher retry WAITING_FOR_DRIVER orders the
    // moment a driver becomes AVAILABLE, instead of waiting for its next
    // periodic recovery tick.
    public static final String DRIVER_STATUS_CHANGED_ROUTING_KEY = "driver.status.changed";
    public static final String DISPATCHER_DRIVER_STATUS_CHANGED_QUEUE = "dispatcher.driver_status_changed.queue";
    
    // External events from iam-service
    public static final String USER_EXCHANGE = "user.exchange";
    public static final String DRIVER_CREATED_ROUTING_KEY = "user.driver.created";
    public static final String FLEET_DRIVER_CREATED_QUEUE = "fleet.driver.created.queue";
    public static final String DRIVER_DOCUMENT_SUBMITTED_ROUTING_KEY = "user.driver.document_submitted";
    public static final String FLEET_DRIVER_DOCUMENT_SUBMITTED_QUEUE = "fleet.driver.document_submitted.queue";
    
    // External events from location-service
    public static final String LOCATION_DRIVER_LOST_QUEUE = "location_driver_lost_queue";
    public static final String LOCATION_DRIVER_RECOVERED_QUEUE = "fleet.driver_location_recovered.queue";

    @Bean
    public TopicExchange driverExchange() {
        return new TopicExchange(DRIVER_EXCHANGE);
    }

    @Bean
    public Queue driverSetupQueue() {
        return new Queue(DRIVER_SETUP_QUEUE, true);
    }

    @Bean
    public Binding driverSetupBinding(Queue driverSetupQueue, TopicExchange driverExchange) {
        return BindingBuilder.bind(driverSetupQueue).to(driverExchange).with(DRIVER_SETUP_ROUTING_KEY);
    }

    @Bean
    public TopicExchange eventExchange() {
        return new TopicExchange(EXCHANGE_NAME);
    }

    @Bean
    public Queue manifestCreatedQueue() {
        return new Queue(MANIFEST_CREATED_QUEUE, true);
    }

    @Bean
    public Binding manifestCreatedBinding(Queue manifestCreatedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(manifestCreatedQueue).to(eventExchange).with(MANIFEST_CREATED_ROUTING_KEY);
    }

    @Bean
    public TopicExchange userExchange() {
        return new TopicExchange(USER_EXCHANGE);
    }

    @Bean
    public Queue fleetDriverCreatedQueue() {
        return new Queue(FLEET_DRIVER_CREATED_QUEUE, true);
    }

    @Bean
    public Binding fleetDriverCreatedBinding(Queue fleetDriverCreatedQueue, TopicExchange userExchange) {
        return BindingBuilder.bind(fleetDriverCreatedQueue).to(userExchange).with(DRIVER_CREATED_ROUTING_KEY);
    }

    @Bean
    public Queue fleetDriverDocumentSubmittedQueue() {
        return new Queue(FLEET_DRIVER_DOCUMENT_SUBMITTED_QUEUE, true);
    }

    @Bean
    public Binding fleetDriverDocumentSubmittedBinding(Queue fleetDriverDocumentSubmittedQueue, TopicExchange userExchange) {
        return BindingBuilder.bind(fleetDriverDocumentSubmittedQueue).to(userExchange).with(DRIVER_DOCUMENT_SUBMITTED_ROUTING_KEY);
    }

    @Bean
    public Queue locationDriverLostQueue() {
        return new Queue(LOCATION_DRIVER_LOST_QUEUE, true);
    }

    @Bean
    public Queue locationDriverRecoveredQueue() {
        return new Queue(LOCATION_DRIVER_RECOVERED_QUEUE, true);
    }

    @Bean
    public Queue dispatcherDriverStatusChangedQueue() {
        return new Queue(DISPATCHER_DRIVER_STATUS_CHANGED_QUEUE, true);
    }

    @Bean
    public Binding dispatcherDriverStatusChangedBinding(Queue dispatcherDriverStatusChangedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherDriverStatusChangedQueue).to(eventExchange).with(DRIVER_STATUS_CHANGED_ROUTING_KEY);
    }

    @Bean
    public MessageConverter jsonMessageConverter() {
        ObjectMapper objectMapper = new ObjectMapper();
        objectMapper.registerModule(new JavaTimeModule());
        return new Jackson2JsonMessageConverter(objectMapper);
    }

    @Bean
    public RabbitTemplate rabbitTemplate(ConnectionFactory connectionFactory, MessageConverter jsonMessageConverter) {
        RabbitTemplate template = new RabbitTemplate(connectionFactory);
        template.setMessageConverter(jsonMessageConverter);
        return template;
    }
}
