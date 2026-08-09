package fit.iuh.se.iamservice.config;

import org.springframework.amqp.core.*;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.support.converter.Jackson2JsonMessageConverter;
import org.springframework.amqp.support.converter.MessageConverter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;

@Configuration
public class RabbitMQConfig {

    public static final String EXCHANGE_NAME = "vector.events";
    public static final String ENTERPRISE_CREATED_QUEUE = "enterprise.created.queue";
    public static final String ENTERPRISE_CREATED_ROUTING_KEY = "enterprise.created";

    @Bean
    public DirectExchange eventExchange() {
        return new DirectExchange(EXCHANGE_NAME);
    }

    @Bean
    public Queue enterpriseCreatedQueue() {
        return new Queue(ENTERPRISE_CREATED_QUEUE, true);
    }

    @Bean
    public Binding enterpriseCreatedBinding(Queue enterpriseCreatedQueue, DirectExchange eventExchange) {
        return BindingBuilder.bind(enterpriseCreatedQueue).to(eventExchange).with(ENTERPRISE_CREATED_ROUTING_KEY);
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
