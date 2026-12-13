package iuh.fit.se.fleetservice.entity;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.UUID;

import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.DriverVerifyStatus;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Entity
@Table(name = "drivers")
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Drivers {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "user_id", unique = true, nullable = false)
    private UUID userId;

    @Column(name = "full_name")
    private String fullName;

    @Column(name = "phone_number")
    private String phoneNumber;

    @Column(name = "license_number")
    private String licenseNumber;

    @Column(name = "license_class", length = 20)
    private String licenseClass;

    /** Số CCCD, bản sao từ iam-service (nguồn gốc) qua user.driver.created / document.submitted. */
    @Column(name = "national_id", length = 20)
    private String nationalId;

    @Column(name = "license_issue_date")
    private LocalDate licenseIssueDate;

    @Column(name = "license_expiry_date")
    private LocalDate licenseExpiryDate;

    /** Ảnh chân dung tài xế (đồng bộ từ iam-service, xem DriverDocumentSubmittedEvent). */
    @Column(name = "avatar_url", length = 500)
    private String avatarUrl;

    @Column(name = "license_front_image_url", length = 500)
    private String licenseFrontImageUrl;

    @Column(name = "license_back_image_url", length = 500)
    private String licenseBackImageUrl;

    @Column(name = "current_vehicle_id", unique = true)
    private UUID currentVehicleId;

    @Enumerated(EnumType.STRING)
    @Builder.Default
    private DriverStatus status = DriverStatus.AVAILABLE;

    /** Mirrors iam-service KYC state; gates whether the driver may go AVAILABLE/BUSY. */
    @Column(name = "verify_status")
    @Enumerated(EnumType.STRING)
    @Builder.Default
    private DriverVerifyStatus verifyStatus = DriverVerifyStatus.PENDING;

    /**
     * Admin khoá tài khoản bên iam-service (event user.account.lock_changed). Khác
     * null = không được bật AVAILABLE / nhận chuyến mới; chuyến đang chạy dở vẫn
     * giữ BUSY cho tới khi xong (không tự huỷ). Nullable để ddl-auto=update thêm được.
     */
    @Column(name = "account_locked_at")
    private LocalDateTime accountLockedAt;

    /**
     * Chờ khoá theo hồ sơ khiếu nại (order-service, driver.dispatch-hold): tài xế
     * chạy nốt chuyến đang có nhưng không nhận chuyến mới; xong chuyến thì về
     * OFFLINE và iam khoá thật. Gỡ khi lệnh khoá từ iam tới.
     */
    @Column(name = "dispatch_hold_at")
    private LocalDateTime dispatchHoldAt;
}
