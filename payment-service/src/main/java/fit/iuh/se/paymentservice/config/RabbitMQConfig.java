package fit.iuh.se.paymentservice.config;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.springframework.amqp.core.Binding;
import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.TopicExchange;
import org.springframework.amqp.support.converter.Jackson2JsonMessageConverter;
import org.springframework.amqp.support.converter.MessageConverter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class RabbitMQConfig {

    public static final String VECTOR_EVENTS_EXCHANGE = "vector.events";
    
    public static final String PAYMENT_EXCHANGE = "payment.exchange";
    public static final String PAYMENT_COMPLETED_QUEUE = "payment.completed.queue";
    public static final String PAYMENT_COMPLETED_ROUTING_KEY = "payment.order.completed";

    public static final String ORDER_DELIVERED_QUEUE = "payment.order-delivered.queue";
    public static final String ORDER_DELIVERED_ROUTING_KEY = "order.delivered";
    
    // Global Event Exchange
    @Bean
    public TopicExchange vectorEventsExchange() {
        return new TopicExchange(VECTOR_EVENTS_EXCHANGE);
    }
    
    @Bean
    public TopicExchange paymentExchange() {
        return new TopicExchange(PAYMENT_EXCHANGE);
    }

    @Bean
    public Queue paymentCompletedQueue() {
        return new Queue(PAYMENT_COMPLETED_QUEUE, true);
    }

    @Bean
    public Queue orderDeliveredQueue() {
        return new Queue(ORDER_DELIVERED_QUEUE, true);
    }

    @Bean
    public Binding paymentCompletedBinding(Queue paymentCompletedQueue, TopicExchange paymentExchange) {
        return BindingBuilder.bind(paymentCompletedQueue).to(paymentExchange).with(PAYMENT_COMPLETED_ROUTING_KEY);
    }

    @Bean
    public Binding orderDeliveredBinding(Queue orderDeliveredQueue, TopicExchange vectorEventsExchange) {
        return BindingBuilder.bind(orderDeliveredQueue).to(vectorEventsExchange).with(ORDER_DELIVERED_ROUTING_KEY);
    }

    // Không đăng ký JavaTimeModule thì mọi event mang field kiểu LocalDateTime
    // (ví dụ OrderDeliveredEvent.deliveredAt) sẽ bị reject ngay ở bước convert
    // message — trước khi chạm vào listener — nên escrow tài xế/COD/trip payout
    // không bao giờ được tất toán dù order-service đã publish đúng.
    @Bean
    public MessageConverter jsonMessageConverter() {
        ObjectMapper objectMapper = new ObjectMapper();
        objectMapper.registerModule(new JavaTimeModule());
        // A raw ObjectMapper (unlike Spring Boot's autoconfigured bean) defaults to
        // failing on any JSON field a listener's DTO doesn't declare — a publisher
        // adding a field to an event must not silently break every listener here.
        objectMapper.configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        return new Jackson2JsonMessageConverter(objectMapper);
    }
}
