package iuh.fit.se.fleetservice.repository;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import iuh.fit.se.fleetservice.entity.Drivers;

public interface DriversRepository extends JpaRepository<Drivers, UUID> {
    Optional<Drivers> findByUserId(UUID userId);
    /** Tài xế đã duyệt hồ sơ và không bị admin khoá — người nhận thông báo chung (vd. đổi bảng giá). */
    java.util.List<Drivers> findByVerifyStatusAndAccountLockedAtIsNullAndUserIdIsNotNull(
            iuh.fit.se.fleetservice.enums.DriverVerifyStatus verifyStatus);
    Optional<Drivers> findByCurrentVehicleId(UUID currentVehicleId);
    long countByStatus(iuh.fit.se.fleetservice.enums.DriverStatus status);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            INSERT INTO drivers
                (id, user_id, full_name, phone_number, license_number, license_class, national_id, status, verify_status)
            VALUES
                (:id, :userId, :fullName, :phoneNumber, :licenseNumber, :licenseClass, :nationalId, 'OFFLINE', 'PENDING')
            ON CONFLICT (user_id) DO UPDATE SET
                full_name = CASE
                    WHEN drivers.full_name IS NULL OR BTRIM(drivers.full_name) = '' THEN EXCLUDED.full_name
                    ELSE drivers.full_name
                END,
                phone_number = CASE
                    WHEN drivers.phone_number IS NULL OR BTRIM(drivers.phone_number) = '' THEN EXCLUDED.phone_number
                    ELSE drivers.phone_number
                END,
                license_number = CASE
                    WHEN drivers.license_number IS NULL OR BTRIM(drivers.license_number) = '' THEN EXCLUDED.license_number
                    ELSE drivers.license_number
                END,
                license_class = CASE
                    WHEN drivers.license_class IS NULL OR BTRIM(drivers.license_class) = '' THEN EXCLUDED.license_class
                    ELSE drivers.license_class
                END,
                national_id = CASE
                    WHEN drivers.national_id IS NULL OR BTRIM(drivers.national_id) = '' THEN EXCLUDED.national_id
                    ELSE drivers.national_id
                END,
                verify_status = CASE
                    WHEN drivers.verify_status = 'APPROVED' THEN 'APPROVED'
                    ELSE COALESCE(drivers.verify_status, 'PENDING')
                END
            """, nativeQuery = true)
    int upsertCreatedProjection(
            @Param("id") UUID id,
            @Param("userId") UUID userId,
            @Param("fullName") String fullName,
            @Param("phoneNumber") String phoneNumber,
            @Param("licenseNumber") String licenseNumber,
            @Param("licenseClass") String licenseClass,
            @Param("nationalId") String nationalId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            INSERT INTO drivers (id, user_id, status, verify_status)
            VALUES (:id, :userId, 'OFFLINE', 'APPROVED')
            ON CONFLICT (user_id) DO UPDATE SET
                verify_status = 'APPROVED'
            """, nativeQuery = true)
    int upsertApprovedProjection(@Param("id") UUID id, @Param("userId") UUID userId);
}
