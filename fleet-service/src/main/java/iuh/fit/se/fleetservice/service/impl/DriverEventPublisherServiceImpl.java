package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.DriverSetupCompletedEvent;
import iuh.fit.se.fleetservice.service.DriverEventPublisherService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Service;

@Slf4j
@Service
public class DriverEventPublisherServiceImpl implements DriverEventPublisherService {

    private final RabbitTemplate rabbitTemplate;

    public DriverEventPublisherServiceImpl(RabbitTemplate rabbitTemplate) {
        this.rabbitTemplate = rabbitTemplate;
    }

    @Override
    public void publishDriverSetupCompleted(DriverSetupCompletedEvent event) {
        log.info("Publishing DriverSetupCompletedEvent for userId: {}", event.getUserId());
        rabbitTemplate.convertAndSend(
                RabbitMQConfig.DRIVER_EXCHANGE,
                RabbitMQConfig.DRIVER_SETUP_ROUTING_KEY,
                event
        );
    }
}
