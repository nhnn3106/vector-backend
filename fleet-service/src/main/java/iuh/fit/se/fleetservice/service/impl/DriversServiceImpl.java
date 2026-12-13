package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.dto.drivers.DriverCreateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverResponse;
import iuh.fit.se.fleetservice.dto.drivers.DriverStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.DriverVerifyStatus;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.service.DriversService;
import iuh.fit.se.fleetservice.service.DriverEventPublisherService;
import iuh.fit.se.fleetservice.dto.event.DriverSetupCompletedEvent;
import iuh.fit.se.fleetservice.dto.event.DriverStatusChangedEvent;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@Service
@Transactional
public class DriversServiceImpl implements DriversService {

    private final DriversRepository driversRepository;
    private final DriverEventPublisherService driverEventPublisherService;
    private final FleetEventPublisher fleetEventPublisher;

    public DriversServiceImpl(DriversRepository driversRepository, DriverEventPublisherService driverEventPublisherService, FleetEventPublisher fleetEventPublisher) {
        this.driversRepository = driversRepository;
        this.driverEventPublisherService = driverEventPublisherService;
        this.fleetEventPublisher = fleetEventPublisher;
    }

    @Override
    public DriverResponse create(DriverCreateRequest request) {
        driversRepository.findByUserId(request.getUserId()).ifPresent(existing -> {
            throw new BusinessRuleViolationException("Driver profile already exists for this user");
        });

        // Starts OFFLINE/PENDING regardless of who creates the row — only the
        // iam-service KYC approval event (see UserEventListener) may flip
        // verifyStatus to APPROVED, which is what updateStatus requires
        // before this driver can go AVAILABLE/BUSY and receive dispatch.
        Drivers driver = Drivers.builder()
                .userId(request.getUserId())
                .licenseNumber(request.getLicenseNumber())
                .status(DriverStatus.OFFLINE)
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
    public List<java.util.Map<String, UUID>> notificationRecipients() {
        return driversRepository
                .findByVerifyStatusAndAccountLockedAtIsNullAndUserIdIsNotNull(
                        iuh.fit.se.fleetservice.enums.DriverVerifyStatus.APPROVED)
                .stream()
                .map(driver -> java.util.Map.of("driverId", driver.getId(), "userId", driver.getUserId()))
                .toList();
    }

    @Override
    public DriverResponse updateStatus(UUID id, DriverStatusUpdateRequest request) {
        Drivers driver = getDriver(id);
        if (driver.getStatus() == DriverStatus.INCIDENT) {
            throw new BusinessRuleViolationException(
                    "Driver has an open accident incident — resolve the incident before changing status");
        }
        if (request.getStatus() == DriverStatus.INCIDENT) {
            throw new BusinessRuleViolationException(
                    "Driver status INCIDENT can only be set by the accident-handling flow, not via this endpoint");
        }
        if (driver.getCurrentVehicleId() == null && request.getStatus() == DriverStatus.BUSY) {
            throw new BusinessRuleViolationException("Driver cannot be BUSY without an assigned vehicle");
        }
        // Bị thu hồi KYC khi đang chạy chuyến: lúc xong chuyến dispatcher trả về
        // AVAILABLE — không được mở lại nhận chuyến, cũng không để kẹt BUSY mãi.
        if (request.getStatus() == DriverStatus.AVAILABLE
                && driver.getStatus() == DriverStatus.BUSY
                && driver.getVerifyStatus() != DriverVerifyStatus.APPROVED) {
            driver.setStatus(DriverStatus.OFFLINE);
            return toResponse(driversRepository.save(driver));
        }
        // Tài khoản bị admin khoá (iam-service): giống KYC bị thu hồi - xong chuyến
        // dở thì về OFFLINE, không được tự bật AVAILABLE. BUSY vẫn cho đặt để khớp
        // với chuyến đã nhận trước lúc bị khoá (không huỷ chuyến tự động).
        if (driver.getAccountLockedAt() != null && request.getStatus() == DriverStatus.AVAILABLE) {
            if (driver.getStatus() == DriverStatus.BUSY) {
                driver.setStatus(DriverStatus.OFFLINE);
                return toResponse(driversRepository.save(driver));
            }
            throw new BusinessRuleViolationException(
                    "Tài khoản tài xế đang bị khoá — không thể bật nhận chuyến");
        }
        // Chờ khoá theo hồ sơ khiếu nại: xong chuyến thì về OFFLINE, không bật lại được.
        if (driver.getDispatchHoldAt() != null && request.getStatus() == DriverStatus.AVAILABLE) {
            if (driver.getStatus() == DriverStatus.BUSY) {
                driver.setStatus(DriverStatus.OFFLINE);
                return toResponse(driversRepository.save(driver));
            }
            throw new BusinessRuleViolationException(
                    "Tài khoản sắp bị khoá theo hồ sơ khiếu nại — không thể nhận chuyến mới");
        }
        if (request.getStatus() != DriverStatus.OFFLINE
                && driver.getVerifyStatus() != DriverVerifyStatus.APPROVED) {
            throw new BusinessRuleViolationException(
                    "Driver KYC has not been approved yet — cannot go online or receive dispatch");
        }

        DriverStatus previousStatus = driver.getStatus();
        driver.setStatus(request.getStatus());
        DriverResponse response = toResponse(driversRepository.save(driver));

        // Dispatcher keeps a WAITING_FOR_DRIVER queue for orders it couldn't
        // assign; this is the signal that lets it retry immediately instead
        // of waiting for its next periodic recovery tick.
        if (previousStatus != DriverStatus.AVAILABLE && request.getStatus() == DriverStatus.AVAILABLE) {
            fleetEventPublisher.publishDriverStatusChanged(
                    DriverStatusChangedEvent.builder()
                            .driverId(driver.getId())
                            .previousStatus(previousStatus.name())
                            .newStatus(request.getStatus().name())
                            .timestamp(LocalDateTime.now())
                            .build()
            );
        }

        return response;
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
                .avatarUrl(driver.getAvatarUrl())
                .licenseFrontImageUrl(driver.getLicenseFrontImageUrl())
                .licenseBackImageUrl(driver.getLicenseBackImageUrl())
                .currentVehicleId(driver.getCurrentVehicleId())
                .status(driver.getStatus())
                .verifyStatus(driver.getVerifyStatus())
                .accountLocked(driver.getAccountLockedAt() != null)
                .accountLockedAt(driver.getAccountLockedAt())
                .dispatchHold(driver.getDispatchHoldAt() != null)
                .build();
    }
}
