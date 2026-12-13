package iuh.fit.se.fleetservice.dto.drivers;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.UUID;

import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.DriverVerifyStatus;
import lombok.Builder;
import lombok.Value;

@Value
@Builder
public class DriverResponse {
    UUID id;
    UUID userId;
    String fullName;
    String phoneNumber;
    /** URL S3 gốc (bucket private) - xem qua storage-service /v1/upload/driver-portrait/view-url. */
    String avatarUrl;
    String licenseNumber;
    String licenseClass;
    LocalDate licenseIssueDate;
    LocalDate licenseExpiryDate;
    String licenseFrontImageUrl;
    String licenseBackImageUrl;
    UUID currentVehicleId;
    DriverStatus status;
    DriverVerifyStatus verifyStatus;
    /** Tài khoản bị admin khoá (iam-service) - dispatcher không mời nhận chuyến/đơn ghép. */
    boolean accountLocked;
    LocalDateTime accountLockedAt;
    /** Chờ khoá theo hồ sơ khiếu nại: chạy nốt chuyến, không nhận chuyến mới. */
    boolean dispatchHold;
}