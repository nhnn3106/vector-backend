package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.drivers.DriverCreateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverResponse;
import iuh.fit.se.fleetservice.dto.drivers.DriverStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverUpdateRequest;

import java.util.List;
import java.util.UUID;

public interface DriversService {
    DriverResponse create(DriverCreateRequest request);
    DriverResponse update(UUID id, DriverUpdateRequest request);
    List<DriverResponse> findAll();
    DriverResponse findById(UUID id);
    DriverResponse updateStatus(UUID id, DriverStatusUpdateRequest request);
}