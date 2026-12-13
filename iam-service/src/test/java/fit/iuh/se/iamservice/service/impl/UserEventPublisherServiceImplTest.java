package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import fit.iuh.se.iamservice.outbox.OutboxWriter;

import java.util.UUID;

import static org.mockito.Mockito.verify;

@ExtendWith(MockitoExtension.class)
class UserEventPublisherServiceImplTest {
    @Mock private OutboxWriter outbox;
    @InjectMocks private UserEventPublisherServiceImpl publisher;

    @Test
    void publishesDriverCreatedWithProductionContract() {
        DriverUserCreatedEvent event = DriverUserCreatedEvent.builder()
                .userId(UUID.randomUUID()).email("driver@vector.test")
                .phoneNumber("0900000000").displayName("Driver One")
                .licenseNumber("B2-123").licenseClass("B2").build();

        publisher.publishDriverCreated(event);

        verify(outbox).enqueue("User:" + event.getUserId(), "DriverCreated",
                RabbitMQConfig.USER_EXCHANGE, RabbitMQConfig.DRIVER_CREATED_ROUTING_KEY, event);
    }

    @Test
    void publishesDriverVerifiedWithProductionContract() {
        DriverVerifiedEvent event = DriverVerifiedEvent.builder()
                .userId(UUID.randomUUID()).driverId(UUID.randomUUID())
                .role("DRIVER").verifyStatus("APPROVED").build();

        publisher.publishDriverVerified(event);

        verify(outbox).enqueue("User:" + event.getUserId(), "DriverVerified",
                RabbitMQConfig.USER_EXCHANGE, RabbitMQConfig.DRIVER_VERIFIED_ROUTING_KEY, event);
    }
}
