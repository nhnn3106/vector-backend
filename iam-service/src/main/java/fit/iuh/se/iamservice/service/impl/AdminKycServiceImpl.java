package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.request.VerifyRequest;
import fit.iuh.se.iamservice.dto.response.DriverKycResponse;
import fit.iuh.se.iamservice.dto.response.EnterpriseKycResponse;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.AdminKycService;
import fit.iuh.se.iamservice.repository.RoleRepository;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent;
import fit.iuh.se.iamservice.dto.event.EnterpriseVerifiedEvent;
import fit.iuh.se.iamservice.dto.event.KycReviewedEvent;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import fit.iuh.se.iamservice.service.DocumentExpiry;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class AdminKycServiceImpl implements AdminKycService {

    private final DriverRepository driverRepository;
    private final DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    private final EnterpriseRepository enterpriseRepository;
    private final UserRepository userRepository;
    private final RoleRepository roleRepository;
    private final UserEventPublisherService userEventPublisher;

    @Override
    @Transactional(readOnly = true)
    public Page<DriverKycResponse> getDrivers(VerifyStatus status, Pageable pageable) {
        pageable = withUpdatedAtDesc(pageable);
        Page<Driver> drivers = (status != null)
                ? driverRepository.findByVerifyStatus(status, pageable)
                : driverRepository.findAll(pageable);

        return drivers.map(this::mapToDriverResponse);
    }

    @Override
    @Transactional(readOnly = true)
    public Page<EnterpriseKycResponse> getEnterprises(VerifyStatus status, Pageable pageable) {
        pageable = withUpdatedAtDesc(pageable);
        Page<Enterprise> enterprises = (status != null)
                ? enterpriseRepository.findByVerifyStatus(status, pageable)
                : enterpriseRepository.findAll(pageable);

        return enterprises.map(this::mapToEnterpriseResponse);
    }

    @Override
    @Transactional
    public DriverKycResponse verifyDriver(UUID driverId, VerifyRequest request, UUID adminId) {
        String rejectReason = validateReview(request);
        Driver driver = driverRepository.findById(driverId)
                .orElseThrow(() -> new RuntimeException("Driver not found"));

        User admin = userRepository.findById(adminId)
                .orElseThrow(() -> new RuntimeException("Admin not found"));

        if (request.getStatus() == VerifyStatus.APPROVED) {
            rejectIfDocumentsExpired(driver);
        }

        driver.setVerifyStatus(request.getStatus());
        driver.setRejectReason(rejectReason);
        driver.setVerifiedBy(admin);
        driver.setVerifiedAt(Instant.now());

        if (request.getStatus() == VerifyStatus.APPROVED) {
            User user = driver.getUser();
            Role driverRole = roleRepository.findByName(RoleType.DRIVER)
                    .orElseThrow(() -> new RuntimeException("Role DRIVER not found"));
            user.getRoles().add(driverRole);
            user.setRoleSelected(true);
            userRepository.save(user);

            userEventPublisher.publishDriverVerified(DriverVerifiedEvent.builder()
                    .userId(user.getId())
                    .driverId(driver.getId())
                    .role("DRIVER")
                    .verifyStatus("APPROVED")
                    .build());
        } else {
            // Từ chối (kể cả thu hồi hồ sơ đã duyệt): fleet phải biết để không cho
            // tài xế bật nhận chuyến nữa.
            userEventPublisher.publishDriverVerified(DriverVerifiedEvent.builder()
                    .userId(driver.getUser().getId())
                    .driverId(driver.getId())
                    .role("DRIVER")
                    .verifyStatus("REJECTED")
                    .build());
        }
        userEventPublisher.publishKycReviewed(KycReviewedEvent.builder()
                .userId(driver.getUser().getId())
                .subject("DRIVER")
                .verifyStatus(request.getStatus().name())
                .rejectReason(rejectReason)
                .build());

        Driver savedDriver = driverRepository.save(driver);
        return mapToDriverResponse(savedDriver);
    }

    /**
     * Không cho duyệt hồ sơ có GPLX hoặc giấy đăng kiểm đã hết hạn — cùng cách hiểu
     * "hết hạn" với job theo dõi giấy tờ ({@link DocumentExpiry}), nếu không job
     * 7h sáng sẽ thu hồi ngay hồ sơ admin vừa duyệt.
     */
    private void rejectIfDocumentsExpired(Driver driver) {
        LocalDate today = DocumentExpiry.today();
        List<String> expired = new ArrayList<>();
        DocumentExpiry.dateOf(driver.getLicenseExpiryDate())
                .filter(date -> DocumentExpiry.isExpired(date, today))
                .ifPresent(date -> expired.add("GPLX hết hạn ngày " + DocumentExpiry.format(date)));
        driverVehicleDocumentRepository.findByDriverId(driver.getId())
                .map(DriverVehicleDocument::getVehicleInspectionExpiryDate)
                .flatMap(DocumentExpiry::dateOf)
                .filter(date -> DocumentExpiry.isExpired(date, today))
                .ifPresent(date -> expired.add("giấy đăng kiểm hết hạn ngày " + DocumentExpiry.format(date)));
        if (!expired.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,
                    "Không thể duyệt hồ sơ: " + String.join(", ", expired) + ". Vui lòng yêu cầu tài xế cập nhật giấy tờ.");
        }
    }

    @Override
    @Transactional
    public EnterpriseKycResponse verifyEnterprise(UUID enterpriseId, VerifyRequest request, UUID adminId) {
        String rejectReason = validateReview(request);
        Enterprise enterprise = enterpriseRepository.findById(enterpriseId)
                .orElseThrow(() -> new RuntimeException("Enterprise not found"));

        User admin = userRepository.findById(adminId)
                .orElseThrow(() -> new RuntimeException("Admin not found"));

        enterprise.setVerifyStatus(request.getStatus());
        enterprise.setRejectReason(rejectReason);
        enterprise.setVerifiedBy(admin);
        enterprise.setVerifiedAt(Instant.now());

        if (request.getStatus() == VerifyStatus.APPROVED) {
            User user = enterprise.getUser();
            Role businessRole = roleRepository.findByName(RoleType.BUSINESS)
                    .orElseThrow(() -> new RuntimeException("Role BUSINESS not found"));
            user.getRoles().add(businessRole);
            user.setRoleSelected(true);
            userRepository.save(user);

            userEventPublisher.publishEnterpriseVerified(EnterpriseVerifiedEvent.builder()
                    .userId(user.getId())
                    .enterpriseId(enterprise.getId())
                    .role("BUSINESS")
                    .verifyStatus("APPROVED")
                    .companyLegalName(enterprise.getCompanyLegalName())
                    .phoneNumber(user.getPhoneNumber())
                    .streetAddress(enterprise.getStreetAddress())
                    .latitude(enterprise.getLatitude())
                    .longitude(enterprise.getLongitude())
                    .build());
        }

        userEventPublisher.publishKycReviewed(KycReviewedEvent.builder()
                .userId(enterprise.getUser().getId())
                .subject("ENTERPRISE")
                .verifyStatus(request.getStatus().name())
                .rejectReason(rejectReason)
                .build());

        Enterprise savedEnterprise = enterpriseRepository.save(enterprise);
        return mapToEnterpriseResponse(savedEnterprise);
    }

    /**
     * Chỉ nhận APPROVED/REJECTED. Từ chối bắt buộc có lý do (người bị từ chối cần biết
     * để sửa); duyệt thì xoá lý do cũ. Trả về lý do đã chuẩn hoá (null khi duyệt).
     */
    private static Pageable withUpdatedAtDesc(Pageable pageable) {
        return org.springframework.data.domain.PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(),
                org.springframework.data.domain.Sort.by(org.springframework.data.domain.Sort.Direction.DESC, "updatedAt"));
    }

    private String validateReview(VerifyRequest request) {
        if (request == null || (request.getStatus() != VerifyStatus.APPROVED && request.getStatus() != VerifyStatus.REJECTED)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Trạng thái duyệt phải là APPROVED hoặc REJECTED");
        }
        if (request.getStatus() == VerifyStatus.APPROVED) {
            return null;
        }
        String reason = request.getRejectReason() != null ? request.getRejectReason().trim() : "";
        if (reason.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Vui lòng nhập lý do từ chối");
        }
        return reason;
    }

    private DriverKycResponse mapToDriverResponse(Driver driver) {
        DriverVehicleDocument vehicleDocument = driverVehicleDocumentRepository
                .findByDriverId(driver.getId()).orElse(null);

        return DriverKycResponse.builder()
                .id(driver.getId())
                .userId(driver.getUser().getId())
                .phoneNumber(driver.getUser().getPhoneNumber())
                .email(driver.getUser().getEmail())
                .fullName(driver.getFullName())
                .avatarUrl(driver.getUser().getAvatarUrl())
                .nationalId(driver.getNationalId())
                .nationalIdFrontUrl(driver.getNationalIdFrontUrl())
                .nationalIdBackUrl(driver.getNationalIdBackUrl())
                .licenseNumber(driver.getLicenseNumber())
                .licenseClass(driver.getLicenseClass())
                .licenseFrontUrl(driver.getLicenseFrontUrl())
                .licenseBackUrl(driver.getLicenseBackUrl())
                .licenseExpiryDate(driver.getLicenseExpiryDate())
                .vehicleImageUrl(vehicleDocument != null ? vehicleDocument.getVehicleImageUrl() : null)
                .vehiclePlateNumber(vehicleDocument != null ? vehicleDocument.getVehiclePlateNumber() : null)
                .vehicleType(vehicleDocument != null ? vehicleDocument.getVehicleType() : null)
                .vehicleBrand(vehicleDocument != null ? vehicleDocument.getVehicleBrand() : null)
                .vehicleMaxWeightKg(vehicleDocument != null ? vehicleDocument.getVehicleMaxWeightKg() : null)
                .vehicleBoxLengthCm(vehicleDocument != null ? vehicleDocument.getVehicleBoxLengthCm() : null)
                .vehicleBoxWidthCm(vehicleDocument != null ? vehicleDocument.getVehicleBoxWidthCm() : null)
                .vehicleBoxHeightCm(vehicleDocument != null ? vehicleDocument.getVehicleBoxHeightCm() : null)
                .vehicleInspectionExpiryDate(vehicleDocument != null ? vehicleDocument.getVehicleInspectionExpiryDate() : null)
                .verifyStatus(driver.getVerifyStatus())
                .rejectReason(driver.getRejectReason())
                .verifiedAt(driver.getVerifiedAt())
                .createdAt(driver.getCreatedAt())
                .updatedAt(driver.getUpdatedAt())
                .build();
    }

    private EnterpriseKycResponse mapToEnterpriseResponse(Enterprise enterprise) {
        return EnterpriseKycResponse.builder()
                .id(enterprise.getId())
                .userId(enterprise.getUser().getId())
                .phoneNumber(enterprise.getUser().getPhoneNumber())
                .email(enterprise.getUser().getEmail())
                .companyLegalName(enterprise.getCompanyLegalName())
                .taxCode(enterprise.getTaxCode())
                .businessLicenseUrl(enterprise.getBusinessLicenseUrl())
                .longitude(enterprise.getLongitude())
                .latitude(enterprise.getLatitude())
                .streetAddress(enterprise.getStreetAddress())
                .verifyStatus(enterprise.getVerifyStatus())
                .rejectReason(enterprise.getRejectReason())
                .verifiedAt(enterprise.getVerifiedAt())
                .createdAt(enterprise.getCreatedAt())
                .updatedAt(enterprise.getUpdatedAt())
                .build();
    }
}
