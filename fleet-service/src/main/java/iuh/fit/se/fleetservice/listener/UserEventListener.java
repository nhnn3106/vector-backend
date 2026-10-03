package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.config.DemoFleetFixture;
import iuh.fit.se.fleetservice.dto.event.DriverDocumentSubmittedEvent;
import iuh.fit.se.fleetservice.dto.event.DriverUserCreatedEvent;
import iuh.fit.se.fleetservice.dto.event.DriverVerifiedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.DriverProjectionService;
import iuh.fit.se.fleetservice.service.VehicleCategoryOwnership;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.text.Normalizer;
import java.util.Locale;

@Slf4j
@Component
@RequiredArgsConstructor
public class UserEventListener {

    private static final DateTimeFormatter VN_DATE_FORMAT = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    private final DriversRepository driversRepository;
    private final VehiclesRepository vehiclesRepository;
    private final VehicleCategoryRepository vehicleCategoryRepository;
    private final ObjectProvider<DemoFleetFixture> demoFleetFixtureProvider;
    private final DriverProjectionService driverProjectionService;
    private final VehicleCategoryOwnership vehicleCategoryOwnership;

    @RabbitListener(queues = RabbitMQConfig.FLEET_DRIVER_CREATED_QUEUE)
    @Transactional
    public void handleDriverCreatedEvent(DriverUserCreatedEvent event) {
        log.info("Received DriverUserCreatedEvent from iam-service for userId: {}", event.getUserId());

        try {
            DriverProjectionService.ProjectionResult result = driverProjectionService.applyCreated(event);
            Drivers driver = driverProjectionService.requireProjection(event.getUserId());
            log.info("Processed eventType=user.driver.created userId={} result={}", event.getUserId(), result);
            demoFleetFixtureProvider.ifAvailable(fixture -> fixture.ensureVehicleForDemoDriver(event, driver));
        } catch (Exception e) {
            log.error("Failed to process DriverUserCreatedEvent for userId: {}: {}", event.getUserId(), e.getMessage());
            throw e;
        }
    }

    /**
     * Mirrors a driver's self-declared license/vehicle documents from
     * iam-service. Drivers here are freelancers who own the one vehicle they
     * drive (not a shared company fleet assigned by ops), so the vehicle
     * alias below links {@code currentDriverId}/{@code currentVehicleId} the
     * moment it's declared — there's no separate fleet to pick from and
     * nothing for ops to "assign". Ops still has the normal vehicle edit
     * screen (with the certificate photo linked alongside it) to correct
     * anything the driver declared or the OCR misread — that comparison, not
     * a pre-dispatch review queue, is the verification step.
     */
    @RabbitListener(queues = RabbitMQConfig.FLEET_DRIVER_DOCUMENT_SUBMITTED_QUEUE)
    @Transactional
    public void handleDriverDocumentSubmitted(DriverDocumentSubmittedEvent event) {
        log.info("Received DriverDocumentSubmittedEvent for userId: {}", event.getUserId());

        try {
            driversRepository.findByUserId(event.getUserId()).ifPresentOrElse(driver -> {
                if (event.getLicenseImageUrl() != null && !event.getLicenseImageUrl().isBlank()) {
                    driver.setLicenseFrontImageUrl(event.getLicenseImageUrl());
                }
                if (event.getPortraitImageUrl() != null && !event.getPortraitImageUrl().isBlank()) {
                    driver.setAvatarUrl(event.getPortraitImageUrl());
                }
                // Tài xế nộp lại hồ sơ có thể đã sửa họ tên / GPLX.
                if (event.getFullName() != null && !event.getFullName().isBlank()) {
                    driver.setFullName(event.getFullName());
                }
                if (event.getLicenseNumber() != null && !event.getLicenseNumber().isBlank()) {
                    driver.setLicenseNumber(event.getLicenseNumber());
                }
                if (event.getLicenseClass() != null && !event.getLicenseClass().isBlank()) {
                    driver.setLicenseClass(event.getLicenseClass());
                }
                if (event.getNationalId() != null && !event.getNationalId().isBlank()) {
                    driver.setNationalId(event.getNationalId().trim());
                }
                if (isMotorbike(event.getVehicleType())) {
                    // iam đã chặn lúc nộp; đây là chốt chặn thứ hai cho event cũ/lạc.
                    log.warn("Skipping vehicle alias for driver {}: motorbikes are not accepted (declared \"{}\").",
                            driver.getId(), event.getVehicleType());
                    driversRepository.save(driver);
                } else if (event.getVehiclePlateNumber() != null && !event.getVehiclePlateNumber().isBlank()) {
                    upsertVehicleAlias(event, driver);
                } else {
                    driversRepository.save(driver);
                }
            }, () -> log.warn("No Fleet driver projection yet for userId: {}; license alias skipped.", event.getUserId()));
        } catch (Exception e) {
            log.error("Failed to process DriverDocumentSubmittedEvent for userId {}: {}", event.getUserId(), e.getMessage());
            throw e;
        }
    }

    /**
     * iam-service only publishes this after an admin approves a driver's KYC
     * (see AdminKycServiceImpl#verifyDriver). Until this lands, the driver
     * projection stays at its default PENDING verifyStatus and
     * DriversServiceImpl#updateStatus refuses to let the driver go
     * AVAILABLE/BUSY — closing the gap where an unverified driver could self
     * register and immediately start receiving real dispatch.
     */
    @RabbitListener(queues = RabbitMQConfig.FLEET_DRIVER_VERIFIED_QUEUE)
    @Transactional
    public void handleDriverVerifiedEvent(DriverVerifiedEvent event) {
        log.info("Received DriverVerifiedEvent from iam-service for userId: {}", event.getUserId());

        try {
            DriverProjectionService.ProjectionResult result = driverProjectionService.applyVerified(event);
            log.info("Processed eventType=user.driver.verified userId={} result={}", event.getUserId(), result);
            applyRefrigerationReview(event);
        } catch (Exception e) {
            log.error("Failed to process DriverVerifiedEvent for userId {}: {}", event.getUserId(), e.getMessage());
            throw e;
        }
    }

    private void upsertVehicleAlias(DriverDocumentSubmittedEvent event, Drivers driver) {
        Vehicles vehicle = vehiclesRepository.findByPlateNumber(event.getVehiclePlateNumber())
                .orElseGet(() -> Vehicles.builder()
                        .plateNumber(event.getVehiclePlateNumber())
                        .vehicleCategories(vehicleCategoryRepository.save(VehicleCategories.builder()
                                .name("driver-declared-" + event.getVehiclePlateNumber())
                                .build()))
                        .build());

        // Biển số trùng với xe một tài xế KHÁC đã khai (gõ nhầm/OCR đọc sai) —
        // không được âm thầm cướp xe của người ta sang chủ mới; giữ nguyên chủ
        // cũ, chỉ ghi log để ops đối chiếu qua ảnh đăng kiểm đã lưu.
        if (vehicle.getCurrentDriverId() != null && !vehicle.getCurrentDriverId().equals(driver.getId())) {
            log.warn("Plate {} already linked to a different driver ({}); skipping alias for driver {}.",
                    event.getVehiclePlateNumber(), vehicle.getCurrentDriverId(), driver.getId());
            return;
        }

        // Xe đang dùng chung loại (vd xe demo) thì tách loại riêng trước khi ghi thông số tự khai.
        VehicleCategories category = vehicleCategoryOwnership.ownedCategory(vehicle, "driver-declared-");
        if (event.getVehicleType() != null) category.setVehicleType(guessVehicleType(event.getVehicleType()));
        if (event.getVehicleMaxWeightKg() != null) category.setMaxWeight(event.getVehicleMaxWeightKg());
        if (event.getVehicleBoxLengthCm() != null) category.setBoxLength(event.getVehicleBoxLengthCm());
        if (event.getVehicleBoxWidthCm() != null) category.setBoxWidth(event.getVehicleBoxWidthCm());
        if (event.getVehicleBoxHeightCm() != null) category.setBoxHeight(event.getVehicleBoxHeightCm());
        // Năng lực lạnh theo đăng kiểm; mỗi lần khai lại đều phải chờ admin duyệt lại.
        category.setRefrigeration(parseRefrigeration(event.getVehicleRefrigeration()));
        category.setRefrigerationVerified(false);
        vehicleCategoryRepository.save(category);

        vehicle.setBrand(event.getVehicleBrand());
        vehicle.setInspectionCertificateImageUrl(event.getVehicleImageUrl());
        vehicle.setInspectionExpiryDate(parseVietnameseDate(event.getVehicleInspectionExpiryDate()));
        vehicle.setCurrentDriverId(driver.getId());
        Vehicles savedVehicle = vehiclesRepository.save(vehicle);

        driver.setCurrentVehicleId(savedVehicle.getId());
        driversRepository.save(driver);
        log.info("Linked Fleet vehicle {} to freelance driver {}", event.getVehiclePlateNumber(), driver.getId());
    }

    /**
     * Ghi quyết định của admin về năng lực lạnh lên loại xe hiện tại của tài
     * xế. Từ chối cả hồ sơ cũng tắt luôn. Xe thường (null) giữ nguyên.
     */
    private void applyRefrigerationReview(DriverVerifiedEvent event) {
        boolean rejected = "REJECTED".equals(event.getVerifyStatus());
        if (!rejected && event.getRefrigerationVerified() == null) {
            return;
        }
        boolean verified = !rejected && Boolean.TRUE.equals(event.getRefrigerationVerified());
        driversRepository.findByUserId(event.getUserId())
                .map(Drivers::getCurrentVehicleId)
                .flatMap(vehiclesRepository::findById)
                .map(Vehicles::getVehicleCategories)
                .ifPresentOrElse(category -> {
                    category.setRefrigerationVerified(verified);
                    vehicleCategoryRepository.save(category);
                    log.info("Refrigeration {} for driver userId={} (category {}, {}).",
                            verified ? "verified" : "not verified", event.getUserId(), category.getId(),
                            category.getRefrigeration());
                }, () -> log.warn("No vehicle to apply refrigeration review for userId={}.", event.getUserId()));
    }

    private static Refrigeration parseRefrigeration(String value) {
        if (value == null) {
            return Refrigeration.NONE;
        }
        try {
            return Refrigeration.valueOf(value);
        } catch (IllegalArgumentException e) {
            return Refrigeration.NONE;
        }
    }

    private static boolean isMotorbike(String declaredType) {
        if (declaredType == null || declaredType.isBlank()) {
            return false;
        }
        String normalized = Normalizer.normalize(declaredType, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
        return normalized.contains("mô tô") || normalized.contains("xe máy") || normalized.contains("gắn máy")
                || normalized.contains("motorbike") || normalized.contains("scooter");
    }

    private VehicleType guessVehicleType(String declaredType) {
        if (declaredType == null || declaredType.isBlank()) {
            return null;
        }
        String normalized = declaredType.toLowerCase(Locale.ROOT);
        if (normalized.contains("tải") || normalized.contains("truck")) {
            return VehicleType.TRUCK;
        }
        if (normalized.contains("van") || normalized.contains("bán tải")) {
            return VehicleType.VAN;
        }
        return null;
    }

    private LocalDate parseVietnameseDate(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return LocalDate.parse(value.trim(), VN_DATE_FORMAT);
        } catch (DateTimeParseException e) {
            log.warn("Could not parse inspection expiry date '{}', leaving it blank for ops to fill in.", value);
            return null;
        }
    }
}
