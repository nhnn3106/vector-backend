package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverSetupCompletedEvent;
import fit.iuh.se.iamservice.enums.DriverStatus;
import fit.iuh.se.iamservice.repository.UserRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;

@Slf4j
@Component
public class UserEventListener {

    private final UserRepository userRepository;

    public UserEventListener(UserRepository userRepository) {
        this.userRepository = userRepository;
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
        userRepository.findById(event.getUserId()).ifPresentOrElse(user -> {
            try {
                DriverStatus status = DriverStatus.valueOf(event.getDriverStatus().toUpperCase());
                user.setDriverStatus(status);
                userRepository.save(user);
                log.info("Successfully updated driver status to {} for user: {}", status, user.getId());
            } catch (IllegalArgumentException e) {
                log.error("Invalid driver status received: {}", event.getDriverStatus());
            }
        }, () -> log.warn("User ID {} not found while processing DriverSetupCompletedEvent", event.getUserId()));
    }
}
