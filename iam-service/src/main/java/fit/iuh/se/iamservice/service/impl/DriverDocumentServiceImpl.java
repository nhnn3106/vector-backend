package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.event.DriverDocumentSubmittedEvent;
import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.DocumentExpiry;
import fit.iuh.se.iamservice.service.DriverDocumentService;
import fit.iuh.se.iamservice.service.IdentityMatch;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class DriverDocumentServiceImpl implements DriverDocumentService {

    private final DriverRepository driverRepository;
    private final UserRepository userRepository;
    private final DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    private final UserEventPublisherService userEventPublisherService;

    @Override
    @Transactional
    public AuthResponse submitDocuments(UUID userId, DriverVehicleDocumentRequest request) {
        Driver driver = driverRepository.findByUserId(userId).orElse(null);
        if (driver == null) {
            return AuthResponse.builder().status(404).message("Không tìm thấy hồ sơ tài xế.").build();
        }
        // Nền tảng chỉ nhận xe tải/van chở hàng (đã bỏ MOTORBIKE).
        if (isMotorbike(request.getVehicleType())) {
            return AuthResponse.builder().status(400)
                    .message("Vector chỉ nhận xe tải hoặc xe van chở hàng, không nhận xe máy.").build();
        }
        String identityProblem = identityProblem(request);
        if (identityProblem != null) {
            return AuthResponse.builder().status(400).message(identityProblem).build();
        }
        if (trimToNull(request.getNationalIdFrontImageUrl()) == null
                || trimToNull(request.getNationalIdBackImageUrl()) == null) {
            return AuthResponse.builder().status(400)
                    .message("Vui lòng chụp ảnh CCCD cả mặt trước và mặt sau.").build();
        }

        // Tài xế có thể sửa tay hạn AI đã đọc, nên kiểm lại ở đây chứ không chỉ ở bước quét.
        LocalDate today = DocumentExpiry.today();
        String licenseExpiryDate;
        DocumentExpiry.Parsed licenseExpiry = DocumentExpiry.parse(request.getLicenseExpiryDate());
        if (licenseExpiry instanceof DocumentExpiry.NoExpiry) {
            licenseExpiryDate = "Không thời hạn";
        } else if (licenseExpiry instanceof DocumentExpiry.Dated dated) {
            if (DocumentExpiry.isExpired(dated.date(), today)) {
                return AuthResponse.builder().status(400)
                        .message("Giấy phép lái xe đã hết hạn (hạn đến ngày " + DocumentExpiry.format(dated.date())
                                + "). Vui lòng dùng GPLX còn hạn.").build();
            }
            licenseExpiryDate = DocumentExpiry.format(dated.date());
        } else {
            return AuthResponse.builder().status(400)
                    .message("Vui lòng nhập hạn GPLX theo dạng dd/MM/yyyy.").build();
        }
        String inspectionExpiryDate;
        if (DocumentExpiry.parse(request.getVehicleInspectionExpiryDate()) instanceof DocumentExpiry.Dated dated) {
            // Đăng kiểm hết hạn vẫn nhận (app chỉ cảnh báo); chỉ bắt buộc đúng định dạng ngày.
            inspectionExpiryDate = DocumentExpiry.format(dated.date());
        } else {
            return AuthResponse.builder().status(400)
                    .message("Vui lòng nhập hạn đăng kiểm theo dạng dd/MM/yyyy.").build();
        }

        // Sửa thông tin định danh chỉ khi hồ sơ chưa được duyệt (nộp lại sau khi bị từ chối).
        if (driver.getVerifyStatus() != VerifyStatus.APPROVED) {
            String nationalId = trimToNull(request.getNationalId());
            if (nationalId != null && !nationalId.equals(driver.getNationalId())) {
                if (driverRepository.findByNationalId(nationalId).isPresent()) {
                    return AuthResponse.builder().status(400).message("Số CCCD đã được đăng ký").build();
                }
                driver.setNationalId(nationalId);
            }
            String licenseNumber = trimToNull(request.getLicenseNumber());
            if (licenseNumber != null && !licenseNumber.equals(driver.getLicenseNumber())) {
                if (driverRepository.findByLicenseNumber(licenseNumber).isPresent()) {
                    return AuthResponse.builder().status(400).message("Số GPLX đã được đăng ký").build();
                }
                driver.setLicenseNumber(licenseNumber);
            }
            String licenseClass = trimToNull(request.getLicenseClass());
            if (licenseClass != null) {
                driver.setLicenseClass(licenseClass);
            }
            String fullName = trimToNull(request.getFullName());
            if (fullName != null) {
                driver.setFullName(fullName);
                driver.getUser().setDisplayName(fullName);
            }
        }

        // Nộp lại sau khi bị từ chối: hồ sơ quay về chờ duyệt, xoá lý do cũ.
        boolean resubmitted = driver.getVerifyStatus() == VerifyStatus.REJECTED;
        if (resubmitted) {
            driver.setVerifyStatus(VerifyStatus.PENDING);
            driver.setRejectReason(null);
            driver.setVerifiedAt(null);
            driver.setVerifiedBy(null);
        }
        driverRepository.save(driver);

        // Hồ sơ đã duyệt thì ảnh chân dung/CCCD/GPLX đã được admin đối chiếu: không ghi đè
        // im lặng (đổi sang khuôn mặt khác mà không ai duyệt lại), giống như danh tính ở trên.
        // Muốn đổi thì hồ sơ phải bị thu hồi/từ chối rồi nộp lại.
        if (driver.getVerifyStatus() != VerifyStatus.APPROVED) {
            // The license and CCCD photos already have a home on Driver itself;
            // write through instead of duplicating them in the vehicle-document table.
            if (request.getLicenseImageUrl() != null && !request.getLicenseImageUrl().isBlank()) {
                driver.setLicenseFrontUrl(request.getLicenseImageUrl());
            }
            driver.setNationalIdFrontUrl(request.getNationalIdFrontImageUrl().trim());
            driver.setNationalIdBackUrl(request.getNationalIdBackImageUrl().trim());
            driver.setLicenseExpiryDate(licenseExpiryDate);
            driverRepository.save(driver);
            // Selfie chụp khi đăng ký là ảnh đại diện của tài xế (admin đối chiếu với
            // GPLX khi duyệt KYC; doanh nghiệp thấy khi tài xế nhận đơn của họ).
            if (request.getPortraitImageUrl() != null && !request.getPortraitImageUrl().isBlank()) {
                driver.getUser().setAvatarUrl(request.getPortraitImageUrl());
                userRepository.save(driver.getUser());
            }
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
        document.setVehicleInspectionExpiryDate(inspectionExpiryDate);
        driverVehicleDocumentRepository.save(document);

        // Hồ sơ đã duyệt giữ nguyên ảnh cũ: event cũng phải mang ảnh đang lưu, nếu không fleet
        // sẽ ghi avatar mới còn iam thì giữ avatar cũ (hai bên lệch nhau).
        boolean keepStoredPhotos = driver.getVerifyStatus() == VerifyStatus.APPROVED;
        String eventPortraitUrl = keepStoredPhotos ? driver.getUser().getAvatarUrl() : request.getPortraitImageUrl();
        String eventLicenseImageUrl = keepStoredPhotos ? driver.getLicenseFrontUrl() : request.getLicenseImageUrl();
        try {
            userEventPublisherService.publishDriverDocumentSubmitted(DriverDocumentSubmittedEvent.builder()
                    .userId(userId)
                    .driverId(driver.getId())
                    .fullName(driver.getFullName())
                    .licenseNumber(driver.getLicenseNumber())
                    .licenseClass(driver.getLicenseClass())
                    .nationalId(driver.getNationalId())
                    .portraitImageUrl(eventPortraitUrl)
                    .licenseImageUrl(eventLicenseImageUrl)
                    .vehicleImageUrl(request.getVehicleImageUrl())
                    .vehiclePlateNumber(request.getVehiclePlateNumber())
                    .vehicleType(request.getVehicleType())
                    .vehicleBrand(request.getVehicleBrand())
                    .vehicleMaxWeightKg(request.getVehicleMaxWeightKg())
                    .vehicleBoxLengthCm(request.getVehicleBoxLengthCm())
                    .vehicleBoxWidthCm(request.getVehicleBoxWidthCm())
                    .vehicleBoxHeightCm(request.getVehicleBoxHeightCm())
                    .vehicleInspectionExpiryDate(inspectionExpiryDate)
                    .build());
        } catch (Exception e) {
            // The record is already saved; fleet-service's alias copy will
            // simply lag until the next submission or a manual resync.
            log.error("Failed to publish DriverDocumentSubmittedEvent for driver {}: {}", driver.getId(), e.getMessage(), e);
        }

        log.info("Saved registration documents for driver: {}", driver.getId());
        return AuthResponse.builder().status(200).message("Đã lưu giấy tờ thành công").build();
    }

    /**
     * CCCD và GPLX phải cùng một người (họ tên + ngày sinh). Gửi một phần bốn trường là thiếu
     * dữ liệu để so nên báo lỗi; không gửi trường nào thì bỏ qua (app cũ chưa gửi).
     */
    static String identityProblem(DriverVehicleDocumentRequest request) {
        String idName = trimToNull(request.getNationalIdFullName());
        String idBirth = trimToNull(request.getNationalIdDateOfBirth());
        String licName = trimToNull(request.getLicenseFullName());
        String licBirth = trimToNull(request.getLicenseDateOfBirth());
        if (idName == null && idBirth == null && licName == null && licBirth == null) {
            return null;
        }
        if (idName == null || idBirth == null || licName == null || licBirth == null) {
            return "Chưa đọc đủ họ tên và ngày sinh trên CCCD và GPLX để đối chiếu. "
                    + "Vui lòng chụp lại ảnh rõ nét hơn.";
        }
        return IdentityMatch.mismatchMessage(idName, idBirth, licName, licBirth);
    }

    private static boolean isMotorbike(String vehicleType) {
        if (vehicleType == null || vehicleType.isBlank()) {
            return false;
        }
        // Model/bàn phím có thể trả chữ có dấu ở dạng tổ hợp (NFD).
        String text = java.text.Normalizer.normalize(vehicleType, java.text.Normalizer.Form.NFC).toLowerCase(java.util.Locale.ROOT);
        return text.contains("mô tô") || text.contains("xe máy") || text.contains("gắn máy")
                || text.contains("motorbike") || text.contains("scooter");
    }

    private static String trimToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
