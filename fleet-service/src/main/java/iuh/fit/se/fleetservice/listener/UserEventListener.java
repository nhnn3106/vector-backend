package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.DriverUserCreatedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Slf4j
@Component
@RequiredArgsConstructor
public class UserEventListener {

    private final DriversRepository driversRepository;

    @RabbitListener(queues = RabbitMQConfig.FLEET_DRIVER_CREATED_QUEUE)
    @Transactional
    public void handleDriverCreatedEvent(DriverUserCreatedEvent event) {
        log.info("Received DriverUserCreatedEvent from iam-service for userId: {}", event.getUserId());
        
        try {
            if (driversRepository.findByUserId(event.getUserId()).isPresent()) {
                log.warn("Driver record already exists for userId: {}", event.getUserId());
                return;
            }

            Drivers newDriver = Drivers.builder()
                    .userId(event.getUserId())
                    .fullName(event.getDisplayName())
                    .phoneNumber(event.getPhoneNumber())
                    .status(DriverStatus.OFFLINE)
                    .build();

            driversRepository.save(newDriver);
            log.info("Successfully created new Driver record for userId: {}", event.getUserId());
        } catch (Exception e) {
            log.error("Failed to process DriverUserCreatedEvent for userId: {}: {}", event.getUserId(), e.getMessage());
            throw e;
        }
    }
}
