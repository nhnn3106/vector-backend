package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.dto.vehicles.VehicleCreateRequest;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleResponse;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.VehiclesService;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

@Service
@Transactional
public class VehiclesServiceImpl implements VehiclesService {

    private final VehiclesRepository vehiclesRepository;
    private final DriversRepository driversRepository;

    public VehiclesServiceImpl(VehiclesRepository vehiclesRepository, DriversRepository driversRepository) {
        this.vehiclesRepository = vehiclesRepository;
        this.driversRepository = driversRepository;
    }

    @Override
    public VehicleResponse create(VehicleCreateRequest request) {
        vehiclesRepository.findByPlateNumber(request.getPlateNumber()).ifPresent(existing -> {
            throw new BusinessRuleViolationException("Vehicle plate number already exists");
        });

        Vehicles vehicle = Vehicles.builder()
                .plateNumber(request.getPlateNumber())
                .vehicleType(request.getVehicleType())
                .maxWeight(request.getMaxWeight())
                .boxLength(request.getBoxLength())
                .boxWidth(request.getBoxWidth())
                .boxHeight(request.getBoxHeight())
                .build();

        return toResponse(vehiclesRepository.save(vehicle));
    }

    @Override
    public VehicleResponse update(UUID id, VehicleUpdateRequest request) {
        Vehicles vehicle = getVehicle(id);
        if (request.getPlateNumber() != null && !request.getPlateNumber().isBlank()) {
            vehiclesRepository.findByPlateNumber(request.getPlateNumber()).ifPresent(existing -> {
                if (!existing.getId().equals(id)) {
                    throw new BusinessRuleViolationException("Vehicle plate number already exists");
                }
            });
            vehicle.setPlateNumber(request.getPlateNumber());
        }
        if (request.getVehicleType() != null) vehicle.setVehicleType(request.getVehicleType());
        if (request.getMaxWeight() != null) vehicle.setMaxWeight(request.getMaxWeight());
        if (request.getBoxLength() != null) vehicle.setBoxLength(request.getBoxLength());
        if (request.getBoxWidth() != null) vehicle.setBoxWidth(request.getBoxWidth());
        if (request.getBoxHeight() != null) vehicle.setBoxHeight(request.getBoxHeight());

        return toResponse(vehiclesRepository.save(vehicle));
    }

    @Override
    @Transactional(readOnly = true)
    public List<VehicleResponse> findAll() {
        return vehiclesRepository.findAll().stream().map(this::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public VehicleResponse findById(UUID id) {
        return toResponse(getVehicle(id));
    }

    @Override
    public VehicleResponse assignDriver(UUID vehicleId, UUID driverId) {
        Vehicles vehicle = getVehicle(vehicleId);
        Drivers driver = getDriver(driverId);

        if (vehicle.getCurrentDriverId() != null && !vehicle.getCurrentDriverId().equals(driverId)) {
            throw new BusinessRuleViolationException("Vehicle is already assigned to another driver");
        }
        if (driver.getCurrentVehicleId() != null && !driver.getCurrentVehicleId().equals(vehicleId)) {
            throw new BusinessRuleViolationException("Driver is already assigned to another vehicle");
        }

        vehicle.setCurrentDriverId(driverId);
        driver.setCurrentVehicleId(vehicleId);
        driver.setStatus(iuh.fit.se.fleetservice.enums.DriverStatus.BUSY);

        vehiclesRepository.save(vehicle);
        driversRepository.save(driver);

        return toResponse(vehicle);
    }

    @Override
    public VehicleResponse revokeDriver(UUID vehicleId) {
        Vehicles vehicle = getVehicle(vehicleId);
        if (vehicle.getCurrentDriverId() == null) {
            throw new BusinessRuleViolationException("Vehicle is not assigned to any driver");
        }

        Drivers driver = getDriver(vehicle.getCurrentDriverId());
        vehicle.setCurrentDriverId(null);
        driver.setCurrentVehicleId(null);
        if (driver.getStatus() == iuh.fit.se.fleetservice.enums.DriverStatus.BUSY) {
            driver.setStatus(iuh.fit.se.fleetservice.enums.DriverStatus.AVAILABLE);
        }

        vehiclesRepository.save(vehicle);
        driversRepository.save(driver);

        return toResponse(vehicle);
    }

    @Override
    @Transactional(readOnly = true)
    public VehicleResponse findStatus(UUID id) {
        return toResponse(getVehicle(id));
    }

    private Vehicles getVehicle(UUID id) {
        return vehiclesRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Vehicle not found: " + id));
    }

    private Drivers getDriver(UUID id) {
        return driversRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Driver not found: " + id));
    }

    private VehicleResponse toResponse(Vehicles vehicle) {
        return VehicleResponse.builder()
                .id(vehicle.getId())
                .plateNumber(vehicle.getPlateNumber())
                .vehicleType(vehicle.getVehicleType())
                .maxWeight(vehicle.getMaxWeight())
                .boxLength(vehicle.getBoxLength())
                .boxWidth(vehicle.getBoxWidth())
                .boxHeight(vehicle.getBoxHeight())
                .currentDriverId(vehicle.getCurrentDriverId())
                .status(vehicle.getStatus())
                .build();
    }
}