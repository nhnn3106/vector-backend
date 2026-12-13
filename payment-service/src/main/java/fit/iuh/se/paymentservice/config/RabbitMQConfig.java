package fit.iuh.se.paymentservice.config;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.springframework.amqp.core.Binding;
import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.DirectExchange;
import org.springframework.amqp.core.TopicExchange;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.rabbit.retry.MessageRecoverer;
import org.springframework.amqp.rabbit.retry.RepublishMessageRecoverer;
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

    public static final String ORDER_RETURNED_QUEUE = "payment.order-returned.queue";
    public static final String ORDER_RETURNED_ROUTING_KEY = "order.returned";
    public static final String PARCEL_CLAIM_DECIDED_QUEUE = "payment.parcel-claim-decided.queue";
    public static final String PARCEL_CLAIM_DECIDED_ROUTING_KEY = "parcel.claim.decided";

    /**
     * Message mà listener xử lý lỗi sau hết số lần thử (spring.rabbitmq.listener.simple.retry.*)
     * được chuyển sang đây kèm stacktrace trong header, thay vì requeue vô hạn
     * chặn cả hàng đợi. Không dùng x-dead-letter trên các queue cũ: đổi tham số
     * queue đã tồn tại khiến RabbitMQ từ chối khai báo lại lúc khởi động.
     */
    public static final String FAILED_EXCHANGE = "payment.failed.exchange";
    public static final String FAILED_QUEUE = "payment.failed.queue";
    public static final String FAILED_ROUTING_KEY = "payment.failed";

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

    @Bean
    public Queue orderReturnedQueue() {
        return new Queue(ORDER_RETURNED_QUEUE, true);
    }

    @Bean
    public Binding orderReturnedBinding(Queue orderReturnedQueue, TopicExchange vectorEventsExchange) {
        return BindingBuilder.bind(orderReturnedQueue).to(vectorEventsExchange).with(ORDER_RETURNED_ROUTING_KEY);
    }

    @Bean
    public Queue parcelClaimDecidedQueue() {
        return new Queue(PARCEL_CLAIM_DECIDED_QUEUE, true);
    }

    @Bean
    public Binding parcelClaimDecidedBinding(Queue parcelClaimDecidedQueue, TopicExchange vectorEventsExchange) {
        return BindingBuilder.bind(parcelClaimDecidedQueue).to(vectorEventsExchange).with(PARCEL_CLAIM_DECIDED_ROUTING_KEY);
    }

    @Bean
    public DirectExchange paymentFailedExchange() {
        return new DirectExchange(FAILED_EXCHANGE);
    }

    @Bean
    public Queue paymentFailedQueue() {
        return new Queue(FAILED_QUEUE, true);
    }

    @Bean
    public Binding paymentFailedBinding(Queue paymentFailedQueue, DirectExchange paymentFailedExchange) {
        return BindingBuilder.bind(paymentFailedQueue).to(paymentFailedExchange).with(FAILED_ROUTING_KEY);
    }

    /** Spring Boot gắn bean này vào retry của listener container (xem application.properties). */
    @Bean
    public MessageRecoverer paymentFailedMessageRecoverer(RabbitTemplate rabbitTemplate) {
        return new RepublishMessageRecoverer(rabbitTemplate, FAILED_EXCHANGE, FAILED_ROUTING_KEY);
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
