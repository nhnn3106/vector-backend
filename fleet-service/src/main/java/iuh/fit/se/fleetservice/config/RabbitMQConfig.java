package iuh.fit.se.fleetservice.config;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.springframework.amqp.core.Binding;
import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.TopicExchange;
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
    public static final String ORDER_ASSIGNED_ROUTING_KEY = "order.assigned";
    public static final String ORDER_ASSIGNED_QUEUE = "fleet.order-assigned.queue";
    public static final String TASK_STATUS_CHANGED_ROUTING_KEY = "task.status.changed";
    public static final String INCIDENT_REPORTED_ROUTING_KEY = "incident.reported";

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
    public Queue orderAssignedQueue() {
        return new Queue(ORDER_ASSIGNED_QUEUE, true);
    }

    @Bean
    public Binding orderAssignedBinding(Queue orderAssignedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(orderAssignedQueue).to(eventExchange).with(ORDER_ASSIGNED_ROUTING_KEY);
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
