package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverSetupCompletedEvent;
import fit.iuh.se.iamservice.enums.DriverStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

@Slf4j
@Component
public class UserEventListener {

    private final DriverRepository driverRepository;

    public UserEventListener(DriverRepository driverRepository) {
        this.driverRepository = driverRepository;
    }

    @RabbitListener(queues = RabbitMQConfig.DRIVER_CREATED_QUEUE)
    public void handleDriverCreated(DriverUserCreatedEvent event) {
        log.info("Received DriverUserCreatedEvent from queue: {}", event);
    }

    @RabbitListener(queues = RabbitMQConfig.BUSINESS_CREATED_QUEUE)
    public void handleBusinessCreated(BusinessUserCreatedEvent event) {
        log.info("Received BusinessUserCreatedEvent from queue: {}", event);
    }

    @RabbitListener(queues = RabbitMQConfig.DRIVER_SETUP_QUEUE)
    public void handleDriverSetupCompleted(DriverSetupCompletedEvent event) {
        log.info("Received DriverSetupCompletedEvent from queue: {}", event);
        driverRepository.findByUserId(event.getUserId()).ifPresentOrElse(driver -> {
            try {
                DriverStatus status = DriverStatus.valueOf(event.getDriverStatus().toUpperCase());
                driver.setDriverStatus(status);
                driverRepository.save(driver);
                log.info("Successfully updated driver status to {} for user: {}", status, event.getUserId());
            } catch (IllegalArgumentException e) {
                log.error("Invalid driver status received: {}", event.getDriverStatus());
            }
        }, () -> log.warn("Driver for user ID {} not found while processing DriverSetupCompletedEvent", event.getUserId()));
    }
}
