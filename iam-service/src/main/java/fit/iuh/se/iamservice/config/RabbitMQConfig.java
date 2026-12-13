package fit.iuh.se.iamservice.config;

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
    public static final String ENTERPRISE_CREATED_ROUTING_KEY = "enterprise.created";
    public static final String USER_BUSINESS_VERIFIED_ROUTING_KEY = "user.business.verified";
    /** notification-service nghe để báo kết quả duyệt KYC cho tài xế/doanh nghiệp. */
    public static final String KYC_REVIEWED_ROUTING_KEY = "user.kyc.reviewed";
    /** notification-service: chuông + push cho danh sách userIds (vd. báo giấy tờ sắp hết hạn). */
    public static final String NOTIFICATION_BROADCAST_ROUTING_KEY = "notification.broadcast";
    
    // --- Queues for Dispatcher ---
    public static final String DISPATCHER_ENTERPRISE_CREATED_QUEUE = "dispatcher.enterprise_created.queue";
    public static final String DISPATCHER_USER_BUSINESS_VERIFIED_QUEUE = "dispatcher.user_business_verified.queue";

    public static final String USER_EXCHANGE = "user.exchange";
    public static final String DRIVER_CREATED_ROUTING_KEY = "user.driver.created";
    public static final String DRIVER_VERIFIED_ROUTING_KEY = "user.driver.verified";
    public static final String BUSINESS_CREATED_ROUTING_KEY = "user.business.created";
    public static final String DRIVER_DOCUMENT_SUBMITTED_ROUTING_KEY = "user.driver.document_submitted";
    /** Admin khoá/mở khoá tài khoản (UserAccountLockChangedEvent) - fleet-service nghe để chặn nhận chuyến. */
    public static final String USER_ACCOUNT_LOCK_CHANGED_ROUTING_KEY = "user.account.lock_changed";

    /** order-service: áp mức xử lý tài xế sau khi admin chốt hồ sơ thiếu kiện (khoá 7/30 ngày, khoá hẳn). */
    public static final String DRIVER_SANCTION_APPLY_ROUTING_KEY = "driver.sanction.apply";
    public static final String IAM_DRIVER_SANCTION_QUEUE = "iam.driver_sanction.queue";

    public static final String DRIVER_EXCHANGE = "driver.exchange";
    public static final String DRIVER_SETUP_QUEUE = "driver.setup.queue";
    public static final String DRIVER_SETUP_ROUTING_KEY = "driver.setup.completed";

    @Bean
    public TopicExchange eventExchange() {
        return new TopicExchange(EXCHANGE_NAME);
    }

    @Bean
    public TopicExchange userExchange() {
        return new TopicExchange(USER_EXCHANGE);
    }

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
    public Queue iamDriverSanctionQueue() {
        return new Queue(IAM_DRIVER_SANCTION_QUEUE, true);
    }

    @Bean
    public Binding iamDriverSanctionBinding(Queue iamDriverSanctionQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(iamDriverSanctionQueue).to(eventExchange).with(DRIVER_SANCTION_APPLY_ROUTING_KEY);
    }

    // --- Dispatcher Queues & Bindings ---
    @Bean
    public Queue dispatcherEnterpriseCreatedQueue() {
        return new Queue(DISPATCHER_ENTERPRISE_CREATED_QUEUE, true);
    }

    @Bean
    public Binding dispatcherEnterpriseCreatedBinding(Queue dispatcherEnterpriseCreatedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherEnterpriseCreatedQueue).to(eventExchange).with(ENTERPRISE_CREATED_ROUTING_KEY);
    }

    @Bean
    public Queue dispatcherUserBusinessVerifiedQueue() {
        return new Queue(DISPATCHER_USER_BUSINESS_VERIFIED_QUEUE, true);
    }

    @Bean
    public Binding dispatcherUserBusinessVerifiedBinding(Queue dispatcherUserBusinessVerifiedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherUserBusinessVerifiedQueue).to(eventExchange).with(USER_BUSINESS_VERIFIED_ROUTING_KEY);
    }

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

    @Bean
    public RabbitTemplate rabbitTemplate(ConnectionFactory connectionFactory, MessageConverter jsonMessageConverter) {
        RabbitTemplate template = new RabbitTemplate(connectionFactory);
        template.setMessageConverter(jsonMessageConverter);
        return template;
    }
}
