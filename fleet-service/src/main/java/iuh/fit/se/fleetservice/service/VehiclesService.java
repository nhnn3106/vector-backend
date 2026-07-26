package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.vehicles.VehicleCreateRequest;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleResponse;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleUpdateRequest;

import java.util.List;
import java.util.UUID;

public interface VehiclesService {
    VehicleResponse create(VehicleCreateRequest request);
    VehicleResponse update(UUID id, VehicleUpdateRequest request);
    List<VehicleResponse> findAll();
    VehicleResponse findById(UUID id);
    VehicleResponse assignDriver(UUID vehicleId, UUID driverId);
    VehicleResponse revokeDriver(UUID vehicleId);
    VehicleResponse findStatus(UUID id);
}