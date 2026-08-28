package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.event.DriverDocumentSubmittedEvent;
import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.service.DriverDocumentService;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class DriverDocumentServiceImpl implements DriverDocumentService {

    private final DriverRepository driverRepository;
    private final DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    private final UserEventPublisherService userEventPublisherService;

    @Override
    @Transactional
    public AuthResponse submitDocuments(UUID userId, DriverVehicleDocumentRequest request) {
        Driver driver = driverRepository.findByUserId(userId).orElse(null);
        if (driver == null) {
            return AuthResponse.builder().status(404).message("Không tìm thấy hồ sơ tài xế.").build();
        }

        // The license photo already has a home on Driver itself; write
        // through instead of duplicating it in the vehicle-document table.
        if (request.getLicenseImageUrl() != null && !request.getLicenseImageUrl().isBlank()) {
            driver.setLicenseFrontUrl(request.getLicenseImageUrl());
            driverRepository.save(driver);
        }

        DriverVehicleDocument document = driverVehicleDocumentRepository.findByDriverId(driver.getId())
                .orElseGet(() -> DriverVehicleDocument.builder().driver(driver).build());
        document.setVehicleImageUrl(request.getVehicleImageUrl());
        document.setVehiclePlateNumber(request.getVehiclePlateNumber());
        document.setVehicleType(request.getVehicleType());
        document.setVehicleBrand(request.getVehicleBrand());
        document.setVehicleMaxWeightKg(request.getVehicleMaxWeightKg());
        document.setVehicleBoxLengthCm(request.getVehicleBoxLengthCm());
        document.setVehicleBoxWidthCm(request.getVehicleBoxWidthCm());
        document.setVehicleBoxHeightCm(request.getVehicleBoxHeightCm());
        document.setVehicleInspectionExpiryDate(request.getVehicleInspectionExpiryDate());
        driverVehicleDocumentRepository.save(document);

        try {
            userEventPublisherService.publishDriverDocumentSubmitted(DriverDocumentSubmittedEvent.builder()
                    .userId(userId)
                    .driverId(driver.getId())
                    .licenseImageUrl(request.getLicenseImageUrl())
                    .vehicleImageUrl(request.getVehicleImageUrl())
                    .vehiclePlateNumber(request.getVehiclePlateNumber())
                    .vehicleType(request.getVehicleType())
                    .vehicleBrand(request.getVehicleBrand())
                    .vehicleMaxWeightKg(request.getVehicleMaxWeightKg())
                    .vehicleBoxLengthCm(request.getVehicleBoxLengthCm())
                    .vehicleBoxWidthCm(request.getVehicleBoxWidthCm())
                    .vehicleBoxHeightCm(request.getVehicleBoxHeightCm())
                    .vehicleInspectionExpiryDate(request.getVehicleInspectionExpiryDate())
                    .build());
        } catch (Exception e) {
            // The record is already saved; fleet-service's alias copy will
            // simply lag until the next submission or a manual resync.
            log.error("Failed to publish DriverDocumentSubmittedEvent for driver {}: {}", driver.getId(), e.getMessage(), e);
        }

        log.info("Saved registration documents for driver: {}", driver.getId());
        return AuthResponse.builder().status(200).message("Đã lưu giấy tờ thành công").build();
    }
}
