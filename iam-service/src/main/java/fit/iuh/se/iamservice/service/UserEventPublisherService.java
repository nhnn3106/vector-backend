package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverDocumentSubmittedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;

public interface UserEventPublisherService {
    void publishDriverCreated(DriverUserCreatedEvent event);
    void publishBusinessCreated(BusinessUserCreatedEvent event);
    void publishDriverVerified(fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent event);
    void publishEnterpriseVerified(fit.iuh.se.iamservice.dto.event.EnterpriseVerifiedEvent event);
    void publishDriverDocumentSubmitted(DriverDocumentSubmittedEvent event);
    void publishKycReviewed(fit.iuh.se.iamservice.dto.event.KycReviewedEvent event);
    void publishAccountLockChanged(fit.iuh.se.iamservice.dto.event.UserAccountLockChangedEvent event);
    /** notification-service lưu chuông + push cho từng userIds; broadcastId chống gửi trùng. */
    void publishNotificationBroadcast(java.util.Map<String, Object> payload);
}
