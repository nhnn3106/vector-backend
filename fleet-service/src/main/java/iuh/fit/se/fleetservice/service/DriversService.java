package iuh.fit.se.fleetservice.service;

import java.util.List;
import java.util.UUID;

import iuh.fit.se.fleetservice.dto.drivers.DriverCreateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverResponse;
import iuh.fit.se.fleetservice.dto.drivers.DriverStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverUpdateRequest;

public interface DriversService {
    DriverResponse create(DriverCreateRequest request);
    DriverResponse update(UUID id, DriverUpdateRequest request);
    List<DriverResponse> findAll();
    DriverResponse findById(UUID id);
    DriverResponse findByUserId(UUID userId);
    /** (driverId, userId) của mọi tài xế đã duyệt, không bị khoá. */
    List<java.util.Map<String, UUID>> notificationRecipients();
    DriverResponse updateStatus(UUID id, DriverStatusUpdateRequest request);
}
