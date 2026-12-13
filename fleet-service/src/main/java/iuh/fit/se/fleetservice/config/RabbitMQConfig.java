package iuh.fit.se.fleetservice.config;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.springframework.amqp.core.*;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.rabbit.config.RetryInterceptorBuilder;
import org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.rabbit.retry.RepublishMessageRecoverer;
import org.springframework.amqp.support.converter.Jackson2JsonMessageConverter;
import org.springframework.amqp.support.converter.MessageConverter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.beans.factory.annotation.Value;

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
    // Fleet -> Dispatcher: incident.reported (hiện chỉ còn NETWORK_ISSUE, tai nạn
    // đi riêng qua accident.confirmed). Was missing — dispatcher-service's
    // @EventPattern('incident.reported') had no queue registered for it in
    // main.ts, so this event never actually reached dispatcher-service.
    public static final String DISPATCHER_INCIDENT_REPORTED_QUEUE = "dispatcher.incident_reported.queue";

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

    // iam-service publishes this only after an admin approves a driver's KYC —
    // fleet must mirror it before that driver may go AVAILABLE/BUSY.
    public static final String DRIVER_VERIFIED_ROUTING_KEY = "user.driver.verified";
    public static final String FLEET_DRIVER_VERIFIED_QUEUE = "fleet.driver.verified.queue";
    // iam-service: admin khoá / mở khoá tài khoản (trang /admin/users) - tài xế bị
    // khoá phải rời trạng thái AVAILABLE và không được bật nhận chuyến lại.
    public static final String USER_ACCOUNT_LOCK_CHANGED_ROUTING_KEY = "user.account.lock_changed";
    public static final String FLEET_USER_ACCOUNT_LOCK_CHANGED_QUEUE = "fleet.user.account_lock_changed.queue";
    // order-service: chờ khoá tài xế theo hồ sơ khiếu nại (chạy nốt chuyến, không nhận chuyến mới).
    public static final String DRIVER_DISPATCH_HOLD_ROUTING_KEY = "driver.dispatch-hold";
    public static final String FLEET_DRIVER_DISPATCH_HOLD_QUEUE = "fleet.driver_dispatch_hold.queue";
    public static final String FLEET_LISTENER_DLX = "fleet.listener.dlx";
    public static final String FLEET_LISTENER_DLQ = "fleet.listener.dlq";

    // External events from location-service
    public static final String LOCATION_DRIVER_LOST_QUEUE = "location_driver_lost_queue";
    public static final String LOCATION_DRIVER_RECOVERED_QUEUE = "fleet.driver_location_recovered.queue";
    // 5-minute hard timeout while BUSY, published directly by location-service alongside the 60s soft one.
    public static final String LOCATION_DRIVER_LOST_CRITICAL_QUEUE = "location_driver_lost_critical_queue";

    // Fleet -> Dispatcher: push the "are you OK?" prompt down the driver's socket.
    public static final String ACCIDENT_CHECK_REQUIRED_ROUTING_KEY = "accident.check_required";
    public static final String DISPATCHER_ACCIDENT_CHECK_REQUIRED_QUEUE = "dispatcher.accident_check_required.queue";

    // Fleet -> Dispatcher + Order: accident confirmed (reported or auto-confirmed after timeout).
    public static final String ACCIDENT_CONFIRMED_ROUTING_KEY = "accident.confirmed";
    public static final String DISPATCHER_ACCIDENT_CONFIRMED_QUEUE = "dispatcher.accident_confirmed.queue";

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
    public Queue fleetDriverVerifiedQueue() {
        return new Queue(FLEET_DRIVER_VERIFIED_QUEUE, true);
    }

    @Bean
    public Binding fleetDriverVerifiedBinding(Queue fleetDriverVerifiedQueue, TopicExchange userExchange) {
        return BindingBuilder.bind(fleetDriverVerifiedQueue).to(userExchange).with(DRIVER_VERIFIED_ROUTING_KEY);
    }

    @Bean
    public Queue fleetDriverDispatchHoldQueue() {
        return new Queue(FLEET_DRIVER_DISPATCH_HOLD_QUEUE, true);
    }

    @Bean
    public Binding fleetDriverDispatchHoldBinding(Queue fleetDriverDispatchHoldQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(fleetDriverDispatchHoldQueue).to(eventExchange).with(DRIVER_DISPATCH_HOLD_ROUTING_KEY);
    }

    @Bean
    public Queue fleetUserAccountLockChangedQueue() {
        return new Queue(FLEET_USER_ACCOUNT_LOCK_CHANGED_QUEUE, true);
    }

    @Bean
    public Binding fleetUserAccountLockChangedBinding(Queue fleetUserAccountLockChangedQueue, TopicExchange userExchange) {
        return BindingBuilder.bind(fleetUserAccountLockChangedQueue).to(userExchange).with(USER_ACCOUNT_LOCK_CHANGED_ROUTING_KEY);
    }

    @Bean
    public TopicExchange fleetListenerDeadLetterExchange() {
        return new TopicExchange(FLEET_LISTENER_DLX, true, false);
    }

    @Bean
    public Queue fleetListenerDeadLetterQueue() {
        return QueueBuilder.durable(FLEET_LISTENER_DLQ).build();
    }

    @Bean
    public Binding fleetListenerDeadLetterBinding(
            Queue fleetListenerDeadLetterQueue,
            TopicExchange fleetListenerDeadLetterExchange) {
        return BindingBuilder.bind(fleetListenerDeadLetterQueue)
                .to(fleetListenerDeadLetterExchange).with("#");
    }

    @Bean
    public Queue locationDriverLostQueue() {
        return new Queue(LOCATION_DRIVER_LOST_QUEUE, true);
    }

    @Bean
    public Queue locationDriverLostCriticalQueue() {
        return new Queue(LOCATION_DRIVER_LOST_CRITICAL_QUEUE, true);
    }

    @Bean
    public Queue locationDriverRecoveredQueue() {
        return new Queue(LOCATION_DRIVER_RECOVERED_QUEUE, true);
    }

    @Bean
    public Queue dispatcherAccidentCheckRequiredQueue() {
        return new Queue(DISPATCHER_ACCIDENT_CHECK_REQUIRED_QUEUE, true);
    }

    @Bean
    public Binding dispatcherAccidentCheckRequiredBinding(Queue dispatcherAccidentCheckRequiredQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherAccidentCheckRequiredQueue).to(eventExchange).with(ACCIDENT_CHECK_REQUIRED_ROUTING_KEY);
    }

    @Bean
    public Queue dispatcherAccidentConfirmedQueue() {
        return new Queue(DISPATCHER_ACCIDENT_CONFIRMED_QUEUE, true);
    }

    @Bean
    public Binding dispatcherAccidentConfirmedBinding(Queue dispatcherAccidentConfirmedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherAccidentConfirmedQueue).to(eventExchange).with(ACCIDENT_CONFIRMED_ROUTING_KEY);
    }

    @Bean
    public Queue dispatcherIncidentReportedQueue() {
        return new Queue(DISPATCHER_INCIDENT_REPORTED_QUEUE, true);
    }

    @Bean
    public Binding dispatcherIncidentReportedBinding(Queue dispatcherIncidentReportedQueue, TopicExchange eventExchange) {
        return BindingBuilder.bind(dispatcherIncidentReportedQueue).to(eventExchange).with(INCIDENT_REPORTED_ROUTING_KEY);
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
        // A raw ObjectMapper (unlike Spring Boot's autoconfigured bean) defaults to
        // failing on any JSON field a listener's DTO doesn't declare. Publishers
        // (e.g. dispatcher-service's manifest.created, which serializes its full
        // TypeORM entity) routinely send more fields than any one consumer needs —
        // this must not break message consumption every time a publisher adds a field.
        objectMapper.configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        // Without this, JavaTimeModule still serializes LocalDateTime as a numeric
        // [year,month,day,...] array (Jackson's WRITE_DATES_AS_TIMESTAMPS default).
        // Fine for another Java consumer (its own JavaTimeModule deserializer
        // auto-detects array vs string), but dispatcher-service (Node) forwards
        // fields like AccidentCheckRequiredEvent.deadline straight through to the
        // driver app's `new Date(...)`, which cannot parse an array — it silently
        // produces an Invalid Date (NaN countdown, a confirm button that never
        // locks). Write ISO-8601 strings instead so every consumer can read them.
        objectMapper.disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
        return new Jackson2JsonMessageConverter(objectMapper);
    }

    @Bean
    public RabbitTemplate rabbitTemplate(ConnectionFactory connectionFactory, MessageConverter jsonMessageConverter) {
        RabbitTemplate template = new RabbitTemplate(connectionFactory);
        template.setMessageConverter(jsonMessageConverter);
        return template;
    }

    @Bean
    public SimpleRabbitListenerContainerFactory rabbitListenerContainerFactory(
            ConnectionFactory connectionFactory,
            MessageConverter jsonMessageConverter,
            RabbitTemplate rabbitTemplate,
            @Value("${spring.rabbitmq.listener.simple.auto-startup:true}") boolean autoStartup) {
        RepublishMessageRecoverer recoverer = new RepublishMessageRecoverer(
                rabbitTemplate, FLEET_LISTENER_DLX, "failed");
        var retry = RetryInterceptorBuilder.stateless()
                .maxRetries(2)
                .backOffOptions(500, 2.0, 5_000)
                .recoverer(recoverer)
                .build();

        SimpleRabbitListenerContainerFactory factory = new SimpleRabbitListenerContainerFactory();
        factory.setConnectionFactory(connectionFactory);
        factory.setMessageConverter(jsonMessageConverter);
        factory.setDefaultRequeueRejected(false);
        factory.setAutoStartup(autoStartup);
        factory.setAdviceChain(retry);
        return factory;
    }
}
