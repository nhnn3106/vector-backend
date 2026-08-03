package fit.iuh.se.iamservice.config;

import org.springframework.amqp.core.*;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.support.converter.Jackson2JsonMessageConverter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class RabbitMQConfig {

    public static final String USER_EXCHANGE = "user.exchange";
    public static final String DRIVER_CREATED_QUEUE = "driver.created.queue";
    public static final String BUSINESS_CREATED_QUEUE = "business.created.queue";
    public static final String DRIVER_CREATED_ROUTING_KEY = "user.driver.created";
    public static final String BUSINESS_CREATED_ROUTING_KEY = "user.business.created";

    public static final String DRIVER_EXCHANGE = "driver.exchange";
    public static final String DRIVER_SETUP_QUEUE = "driver.setup.queue";
    public static final String DRIVER_SETUP_ROUTING_KEY = "driver.setup.completed";

    @Bean
    public TopicExchange userExchange() {
        return new TopicExchange(USER_EXCHANGE);
    }

    @Bean
    public TopicExchange driverExchange() {
        return new TopicExchange(DRIVER_EXCHANGE);
    }

    @Bean
    public Queue driverCreatedQueue() {
        return new Queue(DRIVER_CREATED_QUEUE, true);
    }

    @Bean
    public Queue businessCreatedQueue() {
        return new Queue(BUSINESS_CREATED_QUEUE, true);
    }

    @Bean
    public Queue driverSetupQueue() {
        return new Queue(DRIVER_SETUP_QUEUE, true);
    }

    @Bean
    public Binding driverCreatedBinding(Queue driverCreatedQueue, TopicExchange userExchange) {
        return BindingBuilder.bind(driverCreatedQueue).to(userExchange).with(DRIVER_CREATED_ROUTING_KEY);
    }

    @Bean
    public Binding businessCreatedBinding(Queue businessCreatedQueue, TopicExchange userExchange) {
        return BindingBuilder.bind(businessCreatedQueue).to(userExchange).with(BUSINESS_CREATED_ROUTING_KEY);
    }

    @Bean
    public Binding driverSetupBinding(Queue driverSetupQueue, TopicExchange driverExchange) {
        return BindingBuilder.bind(driverSetupQueue).to(driverExchange).with(DRIVER_SETUP_ROUTING_KEY);
    }

    @Bean
    public Jackson2JsonMessageConverter messageConverter() {
        return new Jackson2JsonMessageConverter();
    }

    @Bean
    public RabbitTemplate rabbitTemplate(ConnectionFactory connectionFactory, Jackson2JsonMessageConverter messageConverter) {
        RabbitTemplate rabbitTemplate = new RabbitTemplate(connectionFactory);
        rabbitTemplate.setMessageConverter(messageConverter);
        return rabbitTemplate;
    }
}
