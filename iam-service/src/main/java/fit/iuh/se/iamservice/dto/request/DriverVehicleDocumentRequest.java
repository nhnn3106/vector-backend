package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.Size;
import lombok.Getter;
import lombok.Setter;

/**
 * Submitted by the driver-app after uploading both registration photos to
 * storage-service (which requires a logged-in token, so this always runs
 * after {@code POST /v1/auth/register-driver}, never during it).
 */
@Getter
@Setter
public class DriverVehicleDocumentRequest {

    // Thông tin định danh - chỉ gửi khi NỘP LẠI hồ sơ bị từ chối (sửa sai sót).
    // Bỏ qua nếu hồ sơ đã được duyệt: tài xế đã duyệt không được tự đổi danh tính.
    @Size(max = 100, message = "Họ tên quá dài")
    private String fullName;

    @jakarta.validation.constraints.Pattern(regexp = "^[0-9]{9,12}$", message = "Số CCCD không hợp lệ")
    private String nationalId;

    @Size(max = 50, message = "Số GPLX quá dài")
    private String licenseNumber;

    @Size(max = 20, message = "Hạng GPLX quá dài")
    private String licenseClass;

    // Họ tên + ngày sinh như đọc được trên từng giấy tờ (dd/MM/yyyy). Gửi cả bốn thì iam-service
    // kiểm CCCD và GPLX là của cùng một người; không gửi thì bỏ qua (app cũ).
    @Size(max = 100, message = "Họ tên trên CCCD quá dài")
    private String nationalIdFullName;

    @Size(max = 20, message = "Ngày sinh trên CCCD quá dài")
    private String nationalIdDateOfBirth;

    @Size(max = 100, message = "Họ tên trên GPLX quá dài")
    private String licenseFullName;

    @Size(max = 20, message = "Ngày sinh trên GPLX quá dài")
    private String licenseDateOfBirth;

    /** Ảnh chân dung (selfie) chụp khi đăng ký - dùng làm ảnh đại diện của tài xế. */
    @Size(max = 500, message = "Portrait image URL must not exceed 500 characters")
    private String portraitImageUrl;

    /** Ảnh CCCD hai mặt - admin đối chiếu số CCCD tài xế khai khi duyệt KYC. */
    @Size(max = 500, message = "National ID front image URL must not exceed 500 characters")
    private String nationalIdFrontImageUrl;

    @Size(max = 500, message = "National ID back image URL must not exceed 500 characters")
    private String nationalIdBackImageUrl;

    @Size(max = 500, message = "License image URL must not exceed 500 characters")
    private String licenseImageUrl;

    /** Hạn GPLX dd/MM/yyyy hoặc "Không thời hạn". */
    @Size(max = 20, message = "License expiry date must not exceed 20 characters")
    private String licenseExpiryDate;

    @Size(max = 500, message = "Vehicle image URL must not exceed 500 characters")
    private String vehicleImageUrl;

    @Size(max = 20, message = "Vehicle plate number must not exceed 20 characters")
    private String vehiclePlateNumber;

    @Size(max = 50, message = "Vehicle type must not exceed 50 characters")
    private String vehicleType;

    @Size(max = 50, message = "Vehicle brand must not exceed 50 characters")
    private String vehicleBrand;

    private Double vehicleMaxWeightKg;

    private Double vehicleBoxLengthCm;

    private Double vehicleBoxWidthCm;

    private Double vehicleBoxHeightCm;

    @Size(max = 20, message = "Vehicle inspection expiry date must not exceed 20 characters")
    private String vehicleInspectionExpiryDate;
}
