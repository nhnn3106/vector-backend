package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.RabbitMQConfig;
import iuh.fit.se.fleetservice.config.DemoFleetFixture;
import iuh.fit.se.fleetservice.dto.event.DriverDocumentSubmittedEvent;
import iuh.fit.se.fleetservice.dto.event.DriverUserCreatedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.VehicleType;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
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

    @RabbitListener(queues = RabbitMQConfig.FLEET_DRIVER_CREATED_QUEUE)
    @Transactional
    public void handleDriverCreatedEvent(DriverUserCreatedEvent event) {
        log.info("Received DriverUserCreatedEvent from iam-service for userId: {}", event.getUserId());

        try {
            Drivers driver = driversRepository.findByUserId(event.getUserId()).orElseGet(() -> {
                Drivers newDriver = Drivers.builder()
                        .userId(event.getUserId())
                        .fullName(event.getDisplayName())
                        .phoneNumber(event.getPhoneNumber())
                        .status(DriverStatus.OFFLINE)
                        .build();
                log.info("Created Fleet driver projection for userId: {}", event.getUserId());
                return driversRepository.save(newDriver);
            });

            demoFleetFixtureProvider.ifAvailable(fixture -> fixture.ensureVehicleForDemoDriver(event, driver));
        } catch (Exception e) {
            log.error("Failed to process DriverUserCreatedEvent for userId: {}: {}", event.getUserId(), e.getMessage());
            throw e;
        }
    }

    /**
     * Mirrors a driver's self-declared license/vehicle documents from
     * iam-service. Purely an alias copy for ops visibility here — it never
     * touches {@code currentDriverId}/{@code currentVehicleId}, since that
     * link means "eligible for dispatch" and this data hasn't been reviewed
     * by anyone yet.
     */
    @RabbitListener(queues = RabbitMQConfig.FLEET_DRIVER_DOCUMENT_SUBMITTED_QUEUE)
    @Transactional
    public void handleDriverDocumentSubmitted(DriverDocumentSubmittedEvent event) {
        log.info("Received DriverDocumentSubmittedEvent for userId: {}", event.getUserId());

        try {
            driversRepository.findByUserId(event.getUserId()).ifPresentOrElse(driver -> {
                if (event.getLicenseImageUrl() != null && !event.getLicenseImageUrl().isBlank()) {
                    driver.setLicenseFrontImageUrl(event.getLicenseImageUrl());
                    driversRepository.save(driver);
                }
            }, () -> log.warn("No Fleet driver projection yet for userId: {}; license alias skipped.", event.getUserId()));

            if (event.getVehiclePlateNumber() != null && !event.getVehiclePlateNumber().isBlank()) {
                upsertVehicleAlias(event);
            }
        } catch (Exception e) {
            log.error("Failed to process DriverDocumentSubmittedEvent for userId {}: {}", event.getUserId(), e.getMessage());
            throw e;
        }
    }

    /**
     * Drivers here are freelancers registering their own vehicle (not a
     * shared company fleet), and a giấy đăng kiểm does print cargo-box
     * dimensions and payload capacity — so this alias arrives fully
     * dispatch-eligible, not a placeholder ops must classify first. Ops still
     * has the normal vehicle edit screen (with the certificate photo linked
     * alongside it) to correct anything the driver declared or the OCR
     * misread — that comparison, not a separate review queue, is the
     * verification step.
     */
    private void upsertVehicleAlias(DriverDocumentSubmittedEvent event) {
        Vehicles vehicle = vehiclesRepository.findByPlateNumber(event.getVehiclePlateNumber())
                .orElseGet(() -> Vehicles.builder()
                        .plateNumber(event.getVehiclePlateNumber())
                        .vehicleCategories(vehicleCategoryRepository.save(VehicleCategories.builder()
                                .name("driver-declared-" + event.getVehiclePlateNumber())
                                .build()))
                        .build());

        VehicleCategories category = vehicle.getVehicleCategories();
        if (event.getVehicleType() != null) category.setVehicleType(guessVehicleType(event.getVehicleType()));
        if (event.getVehicleMaxWeightKg() != null) category.setMaxWeight(event.getVehicleMaxWeightKg());
        if (event.getVehicleBoxLengthCm() != null) category.setBoxLength(event.getVehicleBoxLengthCm());
        if (event.getVehicleBoxWidthCm() != null) category.setBoxWidth(event.getVehicleBoxWidthCm());
        if (event.getVehicleBoxHeightCm() != null) category.setBoxHeight(event.getVehicleBoxHeightCm());
        vehicleCategoryRepository.save(category);

        vehicle.setBrand(event.getVehicleBrand());
        vehicle.setInspectionCertificateImageUrl(event.getVehicleImageUrl());
        vehicle.setInspectionExpiryDate(parseVietnameseDate(event.getVehicleInspectionExpiryDate()));
        vehiclesRepository.save(vehicle);
        log.info("Synced Fleet vehicle alias for self-declared plate: {}", event.getVehiclePlateNumber());
    }

    private VehicleType guessVehicleType(String declaredType) {
        if (declaredType == null || declaredType.isBlank()) {
            return null;
        }
        String normalized = declaredType.toLowerCase(Locale.ROOT);
        if (normalized.contains("tải") || normalized.contains("truck")) {
            return VehicleType.TRUCK;
        }
        if (normalized.contains("máy") || normalized.contains("motorbike") || normalized.contains("scooter")) {
            return VehicleType.MOTORBIKE;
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
