package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;

public interface UserEventPublisherService {
    void publishDriverCreated(DriverUserCreatedEvent event);
    void publishBusinessCreated(BusinessUserCreatedEvent event);
}
