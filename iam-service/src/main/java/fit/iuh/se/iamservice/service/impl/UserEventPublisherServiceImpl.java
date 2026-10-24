package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverDocumentSubmittedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Service;

@Slf4j
@Service
public class UserEventPublisherServiceImpl implements UserEventPublisherService {

    private final RabbitTemplate rabbitTemplate;

    public UserEventPublisherServiceImpl(RabbitTemplate rabbitTemplate) {
        this.rabbitTemplate = rabbitTemplate;
    }

    @Override
    public void publishDriverCreated(DriverUserCreatedEvent event) {
        log.info("Publishing DriverUserCreatedEvent for userId: {}", event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.DRIVER_CREATED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishBusinessCreated(BusinessUserCreatedEvent event) {
        log.info("Publishing BusinessUserCreatedEvent for userId: {}", event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.BUSINESS_CREATED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishDriverVerified(fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent event) {
        log.info("Publishing DriverVerifiedEvent for userId: {}", event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.DRIVER_VERIFIED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishEnterpriseVerified(fit.iuh.se.iamservice.dto.event.EnterpriseVerifiedEvent event) {
        log.info("Publishing EnterpriseVerifiedEvent for userId: {}", event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.USER_BUSINESS_VERIFIED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishKycReviewed(fit.iuh.se.iamservice.dto.event.KycReviewedEvent event) {
        log.info("Publishing KycReviewedEvent ({} {}) for userId: {}", event.getSubject(), event.getVerifyStatus(), event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.KYC_REVIEWED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishAccountLockChanged(fit.iuh.se.iamservice.dto.event.UserAccountLockChangedEvent event) {
        log.info("Publishing UserAccountLockChangedEvent (locked={}) for userId: {}", event.isLocked(), event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.USER_ACCOUNT_LOCK_CHANGED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishNotificationBroadcast(java.util.Map<String, Object> payload) {
        log.info("Publishing notification broadcast {}", payload.get("broadcastId"));
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.NOTIFICATION_BROADCAST_ROUTING_KEY,
                payload
        );
    }

    @Override
    public void publishDriverDocumentSubmitted(DriverDocumentSubmittedEvent event) {
        log.info("Publishing DriverDocumentSubmittedEvent for userId: {}", event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.DRIVER_DOCUMENT_SUBMITTED_ROUTING_KEY,
                event
        );
    }
}
