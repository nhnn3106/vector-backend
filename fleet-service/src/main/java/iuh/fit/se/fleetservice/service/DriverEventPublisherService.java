package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.event.DriverSetupCompletedEvent;

public interface DriverEventPublisherService {
    void publishDriverSetupCompleted(DriverSetupCompletedEvent event);
}
