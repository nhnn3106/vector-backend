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
import iuh.fit.se.fleetservice.service.VehicleCategoryOwnership;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.VehiclesService;
import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Service
@Transactional
@RequiredArgsConstructor
@Slf4j
public class VehiclesServiceImpl implements VehiclesService {

    private final VehiclesRepository vehiclesRepository;
    private final DriversRepository driversRepository;
    private final VehicleCategoryRepository vehicleCategoryRepository;
    private final VehicleCategoryOwnership vehicleCategoryOwnership;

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

        // Sửa một xe không được đổi các xe khác dùng chung loại.
        VehicleCategories category = vehicleCategoryOwnership.ownedCategory(vehicle, "vehicle-");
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
        if (request.getRefrigeration() != null || request.getRefrigerationVerified() != null) {
            // Chỉ admin sửa được năng lực lạnh sau khi duyệt — giữ dấu vết thay đổi.
            log.info("AUDIT vehicle {} refrigeration {}/{} -> {}/{}", vehicle.getPlateNumber(),
                    category.getRefrigeration(), category.getRefrigerationVerified(),
                    request.getRefrigeration() != null ? request.getRefrigeration() : category.getRefrigeration(),
                    request.getRefrigerationVerified() != null ? request.getRefrigerationVerified() : category.getRefrigerationVerified());
        }
        if (request.getRefrigeration() != null) {
            category.setRefrigeration(request.getRefrigeration());
            hasCategoryUpdate = true;
        }
        if (request.getRefrigerationVerified() != null) {
            category.setRefrigerationVerified(request.getRefrigerationVerified());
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
    public List<VehicleResponse> findAll(VehicleType vehicleType) {
        List<Vehicles> vehicles;
        if (vehicleType != null) {
            vehicles = vehiclesRepository.findByVehicleCategories_VehicleType(vehicleType);
        } else {
            vehicles = vehiclesRepository.findAll();
        }
        return vehicles.stream().map(this::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public VehicleResponse findById(UUID id) {
        return toResponse(getVehicle(id));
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
                .refrigeration(request.getRefrigeration() != null ? request.getRefrigeration() : Refrigeration.NONE)
                .refrigerationVerified(Boolean.TRUE.equals(request.getRefrigerationVerified()))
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
                .refrigeration(category != null ? category.getRefrigeration() : Refrigeration.NONE)
                .refrigerationVerified(category != null && category.getRefrigerationVerified())
                .brand(vehicle.getBrand())
                .color(vehicle.getColor())
                .registrationCertificateFrontImageUrl(vehicle.getRegistrationCertificateFrontImageUrl())
                .registrationCertificateBackImageUrl(vehicle.getRegistrationCertificateBackImageUrl())
                .inspectionExpiryDate(vehicle.getInspectionExpiryDate())
                .inspectionCertificateImageUrl(vehicle.getInspectionCertificateImageUrl())
                .currentDriverId(vehicle.getCurrentDriverId())
                .status(vehicle.getStatus())
                .build();
    }
}