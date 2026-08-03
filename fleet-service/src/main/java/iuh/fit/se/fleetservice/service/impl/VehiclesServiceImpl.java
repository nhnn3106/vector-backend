package iuh.fit.se.fleetservice.service.impl;

import java.util.List;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import iuh.fit.se.fleetservice.dto.vehicles.VehicleCreateRequest;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleResponse;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.VehiclesService;
import lombok.RequiredArgsConstructor;

@Service
@Transactional
@RequiredArgsConstructor
public class VehiclesServiceImpl implements VehiclesService {

    private final VehiclesRepository vehiclesRepository;
    private final DriversRepository driversRepository;
    private final VehicleCategoryRepository vehicleCategoryRepository;

    @Override
    public VehicleResponse create(VehicleCreateRequest request) {
        vehiclesRepository.findByPlateNumber(request.getPlateNumber()).ifPresent(existing -> {
            throw new BusinessRuleViolationException("Vehicle plate number already exists");
        });

        Vehicles vehicle = Vehicles.builder()
                .plateNumber(request.getPlateNumber())
                .vehicleCategories(buildCategory(request))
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

        VehicleCategories category = vehicle.getVehicleCategories();
        if (category == null) {
            category = new VehicleCategories();
        }

        boolean hasCategoryUpdate = false;
        if (request.getVehicleType() != null) {
            category.setVehicleType(request.getVehicleType());
            hasCategoryUpdate = true;
        }
        if (request.getMaxWeight() != null) {
            category.setMaxWeight(request.getMaxWeight());
            hasCategoryUpdate = true;
        }
        if (request.getBoxLength() != null) {
            category.setBoxLength(request.getBoxLength());
            hasCategoryUpdate = true;
        }
        if (request.getBoxWidth() != null) {
            category.setBoxWidth(request.getBoxWidth());
            hasCategoryUpdate = true;
        }
        if (request.getBoxHeight() != null) {
            category.setBoxHeight(request.getBoxHeight());
            hasCategoryUpdate = true;
        }

        if (hasCategoryUpdate) {
            if (category.getId() == null) {
                category.setName("vehicle-" + vehicle.getPlateNumber());
            }
            vehicle.setVehicleCategories(vehicleCategoryRepository.save(category));
        }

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

        // Self-healing: if any OTHER driver currently points to this vehicle, clear their assignment first
        driversRepository.findByCurrentVehicleId(vehicleId).ifPresent(otherDriver -> {
            if (!otherDriver.getId().equals(driverId)) {
                otherDriver.setCurrentVehicleId(null);
                otherDriver.setStatus(iuh.fit.se.fleetservice.enums.DriverStatus.AVAILABLE);
                driversRepository.save(otherDriver);
            }
        });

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

    private VehicleCategories buildCategory(VehicleCreateRequest request) {
        VehicleCategories category = VehicleCategories.builder()
                .name("vehicle-" + request.getPlateNumber())
                .vehicleType(request.getVehicleType())
                .maxWeight(request.getMaxWeight())
                .boxLength(request.getBoxLength())
                .boxWidth(request.getBoxWidth())
                .boxHeight(request.getBoxHeight())
                .build();
        return vehicleCategoryRepository.save(category);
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
        VehicleCategories category = vehicle.getVehicleCategories();
        return VehicleResponse.builder()
                .id(vehicle.getId())
                .plateNumber(vehicle.getPlateNumber())
                .vehicleType(category != null ? category.getVehicleType() : null)
                .maxWeight(category != null ? category.getMaxWeight() : null)
                .boxLength(category != null ? category.getBoxLength() : null)
                .boxWidth(category != null ? category.getBoxWidth() : null)
                .boxHeight(category != null ? category.getBoxHeight() : null)
                .currentDriverId(vehicle.getCurrentDriverId())
                .status(vehicle.getStatus())
                .build();
    }
}