package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.dto.drivers.DriverCreateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverResponse;
import iuh.fit.se.fleetservice.dto.drivers.DriverStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.service.DriversService;
import iuh.fit.se.fleetservice.service.DriverEventPublisherService;
import iuh.fit.se.fleetservice.dto.event.DriverSetupCompletedEvent;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

@Service
@Transactional
public class DriversServiceImpl implements DriversService {

    private final DriversRepository driversRepository;
    private final DriverEventPublisherService driverEventPublisherService;

    public DriversServiceImpl(DriversRepository driversRepository, DriverEventPublisherService driverEventPublisherService) {
        this.driversRepository = driversRepository;
        this.driverEventPublisherService = driverEventPublisherService;
    }

    @Override
    public DriverResponse create(DriverCreateRequest request) {
        driversRepository.findByUserId(request.getUserId()).ifPresent(existing -> {
            throw new BusinessRuleViolationException("Driver profile already exists for this user");
        });

        Drivers driver = Drivers.builder()
                .userId(request.getUserId())
                .licenseNumber(request.getLicenseNumber())
                .status(DriverStatus.AVAILABLE)
                .build();

        Drivers savedDriver = driversRepository.save(driver);

        driverEventPublisherService.publishDriverSetupCompleted(
                DriverSetupCompletedEvent.builder()
                        .userId(savedDriver.getUserId())
                        .driverStatus("ACTIVE")
                        .build()
        );

        return toResponse(savedDriver);
    }

    @Override
    public DriverResponse update(UUID id, DriverUpdateRequest request) {
        Drivers driver = getDriver(id);
        driver.setLicenseNumber(request.getLicenseNumber());
        return toResponse(driversRepository.save(driver));
    }

    @Override
    @Transactional(readOnly = true)
    public List<DriverResponse> findAll() {
        return driversRepository.findAll().stream().map(this::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public DriverResponse findById(UUID id) {
        return toResponse(getDriver(id));
    }

    @Override
    @Transactional(readOnly = true)
    public DriverResponse findByUserId(UUID userId) {
        return toResponse(driversRepository.findByUserId(userId)
                .orElseThrow(() -> new ResourceNotFoundException("Driver not found for user: " + userId)));
    }

    @Override
    public DriverResponse updateStatus(UUID id, DriverStatusUpdateRequest request) {
        Drivers driver = getDriver(id);
        if (driver.getCurrentVehicleId() == null && request.getStatus() == DriverStatus.BUSY) {
            throw new BusinessRuleViolationException("Driver cannot be BUSY without an assigned vehicle");
        }

        driver.setStatus(request.getStatus());
        return toResponse(driversRepository.save(driver));
    }

    private Drivers getDriver(UUID id) {
        return driversRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Driver not found: " + id));
    }

    private DriverResponse toResponse(Drivers driver) {
        return DriverResponse.builder()
                .id(driver.getId())
                .userId(driver.getUserId())
                .fullName(driver.getFullName())
                .phoneNumber(driver.getPhoneNumber())
                .licenseNumber(driver.getLicenseNumber())
                .licenseClass(driver.getLicenseClass())
                .licenseIssueDate(driver.getLicenseIssueDate())
                .licenseExpiryDate(driver.getLicenseExpiryDate())
                .licenseFrontImageUrl(driver.getLicenseFrontImageUrl())
                .licenseBackImageUrl(driver.getLicenseBackImageUrl())
                .currentVehicleId(driver.getCurrentVehicleId())
                .status(driver.getStatus())
                .build();
    }
}
