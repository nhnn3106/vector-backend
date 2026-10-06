package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.event.UserAccountLockChangedEvent;
import fit.iuh.se.iamservice.dto.request.AdminAccountLockRequest;
import fit.iuh.se.iamservice.dto.response.AdminUserDetailResponse;
import fit.iuh.se.iamservice.dto.response.AdminUserLockHistoryEntry;
import fit.iuh.se.iamservice.dto.response.AdminUserSummaryResponse;
import fit.iuh.se.iamservice.dto.response.DriverKycResponse;
import fit.iuh.se.iamservice.dto.response.EnterpriseKycResponse;
import fit.iuh.se.iamservice.enums.AdminAccountStatus;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.model.AuditLog;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.model.Session;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.AdminUserRepository;
import fit.iuh.se.iamservice.repository.AuditLogRepository;
import fit.iuh.se.iamservice.repository.DriverVehicleDocumentRepository;
import fit.iuh.se.iamservice.repository.SessionRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.AdminUserService;
import fit.iuh.se.iamservice.service.AuthService;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import jakarta.persistence.criteria.Join;
import jakarta.persistence.criteria.JoinType;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Root;
import jakarta.persistence.criteria.Subquery;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.util.StringUtils;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Trang quản trị tài khoản. Khoá tài khoản có hiệu lực ở 3 tầng:
 * <ol>
 *   <li>iam-service: đăng nhập (mật khẩu/Google), refresh token và token giả lập
 *       đều bị từ chối với thông báo tiếng Việt (xem AuthServiceImpl);</li>
 *   <li>phiên đang mở bị thu hồi ngay bằng cơ chế single-session có sẵn
 *       (revoked:sid:* + kênh session:revoked) - gateway/socket đá ra tức thì;</li>
 *   <li>event user.account.lock_changed cho fleet-service: tài xế bị khoá không
 *       được bật nhận chuyến; chuyến đang chạy dở KHÔNG bị huỷ tự động.</li>
 * </ol>
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class AdminUserServiceImpl implements AdminUserService {

    static final String ACTION_LOCKED = "ACCOUNT_LOCKED";
    static final String ACTION_UNLOCKED = "ACCOUNT_UNLOCKED";
    static final String AUDIT_TARGET_USER = "USER";
    static final int MAX_REASON_LENGTH = 500;

    private final AdminUserRepository adminUserRepository;
    private final UserRepository userRepository;
    private final SessionRepository sessionRepository;
    private final DriverVehicleDocumentRepository driverVehicleDocumentRepository;
    private final AuditLogRepository auditLogRepository;
    private final AuthService authService;
    private final UserEventPublisherService userEventPublisher;

    @Override
    @Transactional(readOnly = true)
    public Page<AdminUserSummaryResponse> searchUsers(String query, List<RoleType> roles, AdminAccountStatus status,
                                                      VerifyStatus kycStatus, Pageable pageable) {
        Specification<User> specification = buildSpecification(query, roles, status, kycStatus, Instant.now());
        return adminUserRepository.findAll(specification, pageable).map(this::toSummary);
    }

    @Override
    @Transactional(readOnly = true)
    public AdminUserDetailResponse getUser(UUID userId) {
        return toDetail(requireUser(userId));
    }

    @Override
    @Transactional
    public AdminUserDetailResponse lockUser(UUID userId, AdminAccountLockRequest request, UUID adminId) {
        String reason = normalizeReason(request, true);
        if (userId.equals(adminId)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Không thể tự khoá tài khoản của chính mình.");
        }
        User user = requireUser(userId);
        if (hasRole(user, RoleType.SUPER_ADMIN)) {
            // Tránh admin khoá chéo nhau (mất quyền quản trị cả hệ thống); khoá tài
            // khoản quản trị phải làm trực tiếp trên DB.
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Không thể khoá tài khoản quản trị viên (SUPER_ADMIN).");
        }
        if (user.getAdminLockedAt() != null) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Tài khoản này đã bị khoá trước đó.");
        }
        User admin = requireAdmin(adminId);

        Instant now = Instant.now();
        user.setStatus(UserStatus.LOCKED);
        user.setAdminLockedAt(now);
        user.setAdminLockReason(reason);
        user.setAdminLockedBy(admin.getId());
        // Khoá của admin thay thế khoá tạm do sai mật khẩu (nếu đang có).
        user.setLockedUntil(null);
        user.setFailedLoginAttempts(0);
        userRepository.save(user);

        auditLogRepository.save(AuditLog.builder()
                .actorUser(admin)
                .action(ACTION_LOCKED)
                .targetType(AUDIT_TARGET_USER)
                .targetId(user.getId())
                .metadata(reason)
                .build());

        // Đá ra khỏi mọi thiết bị ngay: xoá session (refresh chết), đánh dấu
        // revoked:sid:* (access token còn hạn bị gateway từ chối) và phát
        // session:revoked để các socket đang mở ngắt kết nối.
        authService.revokeAllSessions(user.getId());

        publishAfterCommit(UserAccountLockChangedEvent.builder()
                .userId(user.getId())
                .locked(true)
                .reason(reason)
                .roles(new ArrayList<>(roleNames(user)))
                .actorUserId(admin.getId())
                .build());

        log.info("Admin {} locked user {} ({})", admin.getId(), user.getId(), reason);
        return toDetail(user);
    }

    @Override
    @Transactional
    public AdminUserDetailResponse unlockUser(UUID userId, AdminAccountLockRequest request, UUID adminId) {
        String note = normalizeReason(request, false);
        User user = requireUser(userId);
        boolean wasAdminLocked = user.getAdminLockedAt() != null;
        if (!wasAdminLocked && user.getStatus() != UserStatus.LOCKED) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Tài khoản đang không bị khoá.");
        }
        User admin = requireAdmin(adminId);

        user.setStatus(UserStatus.ACTIVE);
        user.setAdminLockedAt(null);
        user.setAdminLockReason(null);
        user.setAdminLockedBy(null);
        user.setLockedUntil(null);
        user.setFailedLoginAttempts(0);
        userRepository.save(user);

        auditLogRepository.save(AuditLog.builder()
                .actorUser(admin)
                .action(ACTION_UNLOCKED)
                .targetType(AUDIT_TARGET_USER)
                .targetId(user.getId())
                .metadata(note)
                .build());

        if (wasAdminLocked) {
            // Mở khoá chỉ gỡ chặn; tài xế vẫn phải tự bật nhận chuyến lại trên app.
            publishAfterCommit(UserAccountLockChangedEvent.builder()
                    .userId(user.getId())
                    .locked(false)
                    .reason(note)
                    .roles(new ArrayList<>(roleNames(user)))
                    .actorUserId(admin.getId())
                    .build());
        }

        log.info("Admin {} unlocked user {}", admin.getId(), user.getId());
        return toDetail(user);
    }

    // ---------------------------------------------------------------- query

    /**
     * Bộ lọc động cho danh sách. Hồ sơ tài xế/doanh nghiệp chỉ join (LEFT) khi
     * cần tìm/lọc theo chúng; lọc vai trò dùng EXISTS để không nhân bản dòng.
     */
    static Specification<User> buildSpecification(String query, List<RoleType> roles, AdminAccountStatus status,
                                                  VerifyStatus kycStatus, Instant now) {
        String keyword = StringUtils.hasText(query) ? query.trim() : null;
        return (root, criteriaQuery, cb) -> {
            List<Predicate> predicates = new ArrayList<>();

            Join<User, Driver> driver = null;
            Join<User, Enterprise> enterprise = null;
            if (keyword != null || kycStatus != null) {
                driver = root.join("driverProfile", JoinType.LEFT);
                enterprise = root.join("enterpriseProfile", JoinType.LEFT);
            }

            if (roles != null && !roles.isEmpty()) {
                Subquery<UUID> roleQuery = criteriaQuery.subquery(UUID.class);
                Root<User> roleOwner = roleQuery.from(User.class);
                Join<User, Role> role = roleOwner.join("roles");
                roleQuery.select(roleOwner.get("id"))
                        .where(cb.equal(roleOwner.get("id"), root.get("id")), role.get("name").in(roles));
                predicates.add(cb.exists(roleQuery));
            }

            if (status != null) {
                Predicate adminLocked = cb.isNotNull(root.get("adminLockedAt"));
                Predicate tempLocked = cb.and(
                        cb.isNull(root.get("adminLockedAt")),
                        cb.equal(root.get("status"), UserStatus.LOCKED),
                        cb.isNotNull(root.get("lockedUntil")),
                        cb.greaterThan(root.<Instant>get("lockedUntil"), now));
                switch (status) {
                    case LOCKED -> predicates.add(adminLocked);
                    case TEMP_LOCKED -> predicates.add(tempLocked);
                    case ACTIVE -> predicates.add(cb.and(cb.not(adminLocked), cb.not(tempLocked)));
                }
            }

            if (kycStatus != null) {
                predicates.add(cb.or(
                        cb.equal(driver.get("verifyStatus"), kycStatus),
                        cb.equal(enterprise.get("verifyStatus"), kycStatus)));
            }

            if (keyword != null) {
                String pattern = "%" + escapeLike(keyword.toLowerCase(Locale.ROOT)) + "%";
                List<Predicate> matches = new ArrayList<>();
                matches.add(cb.like(cb.lower(root.<String>get("displayName")), pattern, '\\'));
                matches.add(cb.like(cb.lower(root.<String>get("email")), pattern, '\\'));
                matches.add(cb.like(root.<String>get("phoneNumber"), pattern, '\\'));
                matches.add(cb.like(cb.lower(enterprise.<String>get("companyLegalName")), pattern, '\\'));
                matches.add(cb.like(cb.lower(enterprise.<String>get("taxCode")), pattern, '\\'));
                matches.add(cb.like(cb.lower(driver.<String>get("fullName")), pattern, '\\'));
                // SĐT gõ kiểu "0901 234 567" / "+84901234567" vẫn khớp số lưu dạng 0901234567.
                for (String phone : phoneSearchForms(keyword)) {
                    matches.add(cb.like(root.<String>get("phoneNumber"), "%" + phone + "%"));
                }
                predicates.add(cb.or(matches.toArray(new Predicate[0])));
            }

            return cb.and(predicates.toArray(new Predicate[0]));
        };
    }

    static List<String> phoneSearchForms(String keyword) {
        if (!keyword.matches("[+\\d\\s.()-]+")) {
            return List.of();
        }
        String digits = keyword.replaceAll("\\D", "");
        if (digits.length() < 3) {
            return List.of();
        }
        List<String> forms = new ArrayList<>();
        forms.add(digits);
        if (digits.startsWith("84") && digits.length() > 3) {
            forms.add("0" + digits.substring(2));
        }
        return forms;
    }

    private static String escapeLike(String value) {
        return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }

    // ---------------------------------------------------------------- mapping

    AdminUserSummaryResponse toSummary(User user) {
        Driver driver = user.getDriverProfile();
        Enterprise enterprise = user.getEnterpriseProfile();
        Set<String> roles = roleNames(user);
        String accountType = accountType(roles, driver, enterprise);
        VerifyStatus kycStatus = switch (accountType) {
            case "DRIVER" -> driver != null ? driver.getVerifyStatus() : null;
            case "BUSINESS" -> enterprise != null ? enterprise.getVerifyStatus() : null;
            default -> driver != null ? driver.getVerifyStatus()
                    : enterprise != null ? enterprise.getVerifyStatus() : null;
        };
        AdminAccountStatus status = accountStatus(user, Instant.now());

        return AdminUserSummaryResponse.builder()
                .id(user.getId())
                .displayName(user.getDisplayName())
                .email(user.getEmail())
                .phoneNumber(user.getPhoneNumber())
                .avatarUrl(user.getAvatarUrl())
                .roles(roles)
                .accountType(accountType)
                .companyLegalName(enterprise != null ? enterprise.getCompanyLegalName() : null)
                .taxCode(enterprise != null ? enterprise.getTaxCode() : null)
                .driverFullName(driver != null ? driver.getFullName() : null)
                .kycStatus(kycStatus)
                .accountStatus(status.name())
                .lockedAt(user.getAdminLockedAt())
                .lockReason(user.getAdminLockReason())
                .temporarilyLockedUntil(status == AdminAccountStatus.TEMP_LOCKED ? user.getLockedUntil() : null)
                .createdAt(user.getCreatedAt())
                .deletedAt(user.getDeletedAt())
                .build();
    }

    private AdminUserDetailResponse toDetail(User user) {
        List<Session> sessions = sessionRepository.findByUser_Id(user.getId());
        Instant now = Instant.now();
        Instant lastLoginAt = sessions.stream()
                .map(Session::getCreatedAt)
                .filter(Objects::nonNull)
                .max(Comparator.naturalOrder())
                .orElse(null);
        int activeSessions = (int) sessions.stream()
                .filter(session -> !session.isRevoked() && session.getExpiresAt() != null && session.getExpiresAt().isAfter(now))
                .count();

        String lockedByName = null;
        if (user.getAdminLockedBy() != null) {
            lockedByName = userRepository.findById(user.getAdminLockedBy()).map(this::displayLabel).orElse(null);
        }

        List<AdminUserLockHistoryEntry> history = auditLogRepository
                .findByTargetTypeAndTargetIdAndActionInOrderByCreatedAtDesc(
                        AUDIT_TARGET_USER, user.getId(), List.of(ACTION_LOCKED, ACTION_UNLOCKED))
                .stream()
                .map(entry -> AdminUserLockHistoryEntry.builder()
                        .action(entry.getAction())
                        .reason(entry.getMetadata())
                        .actorUserId(entry.getActorUser() != null ? entry.getActorUser().getId() : null)
                        .actorName(entry.getActorUser() != null ? displayLabel(entry.getActorUser()) : null)
                        .createdAt(entry.getCreatedAt())
                        .build())
                .collect(Collectors.toList());

        return AdminUserDetailResponse.builder()
                .account(toSummary(user))
                .phoneVerified(user.isPhoneVerified())
                .emailVerified(user.isEmailVerified())
                .loginType(user.getLoginType() != null ? user.getLoginType().name() : null)
                .updatedAt(user.getUpdatedAt())
                .failedLoginAttempts(user.getFailedLoginAttempts())
                .lockedById(user.getAdminLockedBy())
                .lockedByName(lockedByName)
                .lastLoginAt(lastLoginAt)
                .activeSessions(activeSessions)
                .enterprise(user.getEnterpriseProfile() != null ? toEnterpriseResponse(user.getEnterpriseProfile(), user) : null)
                .driver(user.getDriverProfile() != null ? toDriverResponse(user.getDriverProfile(), user) : null)
                .lockHistory(history)
                .build();
    }

    private DriverKycResponse toDriverResponse(Driver driver, User user) {
        DriverVehicleDocument vehicle = driverVehicleDocumentRepository.findByDriverId(driver.getId()).orElse(null);
        return DriverKycResponse.builder()
                .id(driver.getId())
                .userId(user.getId())
                .phoneNumber(user.getPhoneNumber())
                .email(user.getEmail())
                .fullName(driver.getFullName())
                .avatarUrl(user.getAvatarUrl())
                .nationalId(driver.getNationalId())
                .nationalIdFrontUrl(driver.getNationalIdFrontUrl())
                .nationalIdBackUrl(driver.getNationalIdBackUrl())
                .licenseNumber(driver.getLicenseNumber())
                .licenseClass(driver.getLicenseClass())
                .licenseFrontUrl(driver.getLicenseFrontUrl())
                .licenseBackUrl(driver.getLicenseBackUrl())
                .vehicleImageUrl(vehicle != null ? vehicle.getVehicleImageUrl() : null)
                .vehiclePlateNumber(vehicle != null ? vehicle.getVehiclePlateNumber() : null)
                .vehicleType(vehicle != null ? vehicle.getVehicleType() : null)
                .vehicleBrand(vehicle != null ? vehicle.getVehicleBrand() : null)
                .vehicleMaxWeightKg(vehicle != null ? vehicle.getVehicleMaxWeightKg() : null)
                .vehicleBoxLengthCm(vehicle != null ? vehicle.getVehicleBoxLengthCm() : null)
                .vehicleBoxWidthCm(vehicle != null ? vehicle.getVehicleBoxWidthCm() : null)
                .vehicleBoxHeightCm(vehicle != null ? vehicle.getVehicleBoxHeightCm() : null)
                .vehicleInspectionExpiryDate(vehicle != null ? vehicle.getVehicleInspectionExpiryDate() : null)
                .verifyStatus(driver.getVerifyStatus())
                .rejectReason(driver.getRejectReason())
                .verifiedAt(driver.getVerifiedAt())
                .createdAt(driver.getCreatedAt())
                .updatedAt(driver.getUpdatedAt())
                .build();
    }

    private EnterpriseKycResponse toEnterpriseResponse(Enterprise enterprise, User user) {
        return EnterpriseKycResponse.builder()
                .id(enterprise.getId())
                .userId(user.getId())
                .phoneNumber(user.getPhoneNumber())
                .email(user.getEmail())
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

    static AdminAccountStatus accountStatus(User user, Instant now) {
        if (user.getAdminLockedAt() != null) {
            return AdminAccountStatus.LOCKED;
        }
        if (user.getStatus() == UserStatus.LOCKED && user.getLockedUntil() != null && now.isBefore(user.getLockedUntil())) {
            return AdminAccountStatus.TEMP_LOCKED;
        }
        return AdminAccountStatus.ACTIVE;
    }

    private static String accountType(Set<String> roles, Driver driver, Enterprise enterprise) {
        if (roles.contains(RoleType.SUPER_ADMIN.name())) return "ADMIN";
        if (roles.contains(RoleType.DISPATCHER.name())) return "DISPATCHER";
        if (roles.contains(RoleType.BUSINESS.name()) || (enterprise != null && driver == null)) return "BUSINESS";
        if (roles.contains(RoleType.DRIVER.name()) || driver != null) return "DRIVER";
        return "UNASSIGNED";
    }

    private static Set<String> roleNames(User user) {
        if (user.getRoles() == null) {
            return new TreeSet<>();
        }
        return user.getRoles().stream()
                .filter(role -> role.getName() != null)
                .map(role -> role.getName().name())
                .collect(Collectors.toCollection(TreeSet::new));
    }

    private static boolean hasRole(User user, RoleType roleType) {
        return roleNames(user).contains(roleType.name());
    }

    private String displayLabel(User user) {
        if (StringUtils.hasText(user.getDisplayName())) return user.getDisplayName();
        if (StringUtils.hasText(user.getEmail())) return user.getEmail();
        return user.getPhoneNumber();
    }

    // ---------------------------------------------------------------- helpers

    private User requireUser(UUID userId) {
        return userRepository.findById(userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Không tìm thấy tài khoản."));
    }

    private User requireAdmin(UUID adminId) {
        return userRepository.findById(adminId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN, "Không xác định được tài khoản quản trị."));
    }

    private static String normalizeReason(AdminAccountLockRequest request, boolean required) {
        String reason = request != null && request.getReason() != null ? request.getReason().trim() : "";
        if (required && reason.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Vui lòng nhập lý do khoá tài khoản.");
        }
        if (reason.length() > MAX_REASON_LENGTH) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Lý do tối đa " + MAX_REASON_LENGTH + " ký tự.");
        }
        return reason.isEmpty() ? null : reason;
    }

    /**
     * Chỉ phát event khi transaction đã commit - khoá bị rollback thì fleet không
     * được nhận lệnh chặn tài xế. Rabbit lỗi chỉ ghi log: đăng nhập/phiên đã bị
     * chặn trong iam, và tài xế mất GPS sau khi bị đá ra cũng tự rơi về OFFLINE.
     */
    private void publishAfterCommit(UserAccountLockChangedEvent event) {
        Runnable publish = () -> {
            try {
                userEventPublisher.publishAccountLockChanged(event);
            } catch (RuntimeException exception) {
                log.error("Could not publish account lock change for user {}: {}", event.getUserId(), exception.getMessage());
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    publish.run();
                }
            });
        } else {
            publish.run();
        }
    }
}
