package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.dto.event.DriverSetupCompletedEvent;
import iuh.fit.se.fleetservice.outbox.OutboxWriter;
import iuh.fit.se.fleetservice.service.DriverEventPublisherService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

@Slf4j
@Service
public class DriverEventPublisherServiceImpl implements DriverEventPublisherService {

    private final OutboxWriter outbox;

    public DriverEventPublisherServiceImpl(OutboxWriter outbox) {
        this.outbox = outbox;
    }

    @Override
    public void publishDriverSetupCompleted(DriverSetupCompletedEvent event) {
        log.info("Publishing DriverSetupCompletedEvent for userId: {}", event.getUserId());
        outbox.enqueue(
                "User:" + event.getUserId(),
                "DriverSetupCompleted",
                RabbitMQConfig.DRIVER_EXCHANGE,
                RabbitMQConfig.DRIVER_SETUP_ROUTING_KEY,
                event
        );
    }
}
