package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverDocumentSubmittedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;
import fit.iuh.se.iamservice.outbox.OutboxWriter;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

@Slf4j
@Service
/**
 * Event tài khoản đi qua transactional outbox (ghi cùng transaction của người gọi,
 * OutboxRelay gửi sau commit). Exchange/routing key/định dạng message giữ nguyên.
 */
public class UserEventPublisherServiceImpl implements UserEventPublisherService {

    private final OutboxWriter outbox;

    public UserEventPublisherServiceImpl(OutboxWriter outbox) {
        this.outbox = outbox;
    }

    @Override
    public void publishDriverCreated(DriverUserCreatedEvent event) {
        log.info("Publishing DriverUserCreatedEvent for userId: {}", event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "DriverCreated",
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.DRIVER_CREATED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishBusinessCreated(BusinessUserCreatedEvent event) {
        log.info("Publishing BusinessUserCreatedEvent for userId: {}", event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "BusinessCreated",
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.BUSINESS_CREATED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishDriverVerified(fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent event) {
        log.info("Publishing DriverVerifiedEvent for userId: {}", event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "DriverVerified",
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.DRIVER_VERIFIED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishEnterpriseVerified(fit.iuh.se.iamservice.dto.event.EnterpriseVerifiedEvent event) {
        log.info("Publishing EnterpriseVerifiedEvent for userId: {}", event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "UserBusinessVerified",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.USER_BUSINESS_VERIFIED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishKycReviewed(fit.iuh.se.iamservice.dto.event.KycReviewedEvent event) {
        log.info("Publishing KycReviewedEvent ({} {}) for userId: {}", event.getSubject(), event.getVerifyStatus(), event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "KycReviewed",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.KYC_REVIEWED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishAccountLockChanged(fit.iuh.se.iamservice.dto.event.UserAccountLockChangedEvent event) {
        log.info("Publishing UserAccountLockChangedEvent (locked={}) for userId: {}", event.isLocked(), event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "UserAccountLockChanged",
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.USER_ACCOUNT_LOCK_CHANGED_ROUTING_KEY,
                event
        );
    }

    @Override
    public void publishNotificationBroadcast(java.util.Map<String, Object> payload) {
        log.info("Publishing notification broadcast {}", payload.get("broadcastId"));
        outbox.enqueue(
                null,
                "NotificationBroadcast",
                RabbitMQConfig.EXCHANGE_NAME,
                RabbitMQConfig.NOTIFICATION_BROADCAST_ROUTING_KEY,
                payload
        );
    }

    @Override
    public void publishDriverDocumentSubmitted(DriverDocumentSubmittedEvent event) {
        log.info("Publishing DriverDocumentSubmittedEvent for userId: {}", event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "DriverDocumentSubmitted",
                RabbitMQConfig.USER_EXCHANGE,
                RabbitMQConfig.DRIVER_DOCUMENT_SUBMITTED_ROUTING_KEY,
                event
        );
    }
}
