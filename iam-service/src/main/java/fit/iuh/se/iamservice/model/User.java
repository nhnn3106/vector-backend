package fit.iuh.se.iamservice.model;

import jakarta.persistence.*;
import lombok.*;

import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.enums.LoginType;
import java.time.Instant;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

@Entity
@Table(name = "users")
@EntityListeners(org.springframework.data.jpa.domain.support.AuditingEntityListener.class)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class User {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(unique = true, length = 20)
    private String phoneNumber;

    @Column(unique = true, length = 100)
    private String email;

    @Column(length = 255)
    private String passwordHash;

    @Column(length = 100)
    private String displayName;

    @Column(length = 500)
    private String avatarUrl;

    @Column(nullable = false)
    @Builder.Default
    private boolean isPhoneVerified = false;

    @Column(nullable = false)
    @Builder.Default
    private boolean isRoleSelected = false;

    @Column(nullable = false)
    @Builder.Default
    private int failedLoginAttempts = 0;

    private Instant lockedUntil;

    /**
     * Khoá bởi quản trị viên (trang /admin/users) - khác hẳn khoá tạm 15 phút do
     * sai mật khẩu 5 lần (status LOCKED + lockedUntil). Khác null = đang bị khoá:
     * không đăng nhập/refresh được cho tới khi admin mở khoá, kể cả khi
     * lockedUntil đã qua. Cột nullable để ddl-auto=update thêm được vào bảng có sẵn.
     */
    private Instant adminLockedAt;

    @Column(length = 500)
    private String adminLockReason;

    /** Id tài khoản admin đã khoá (lịch sử đầy đủ nằm ở audit_logs). */
    private UUID adminLockedBy;

    /**
     * Khoá tạm có hạn của admin (xử lý tài xế làm mất kiện: 7/30 ngày). Null =
     * khoá tới khi admin mở. Hết hạn thì lần đăng nhập/refresh kế tiếp tự mở.
     */
    private Instant adminLockedUntil;

    /** Đang bị admin khoá (khoá có hạn đã quá hạn thì không còn tính). */
    public boolean isAdminLockActive() {
        return adminLockedAt != null && (adminLockedUntil == null || Instant.now().isBefore(adminLockedUntil));
    }

    /** Khoá có hạn của admin đã hết hạn: gỡ hết dấu khoá, trả tài khoản về hoạt động. */
    public boolean releaseExpiredAdminLock() {
        if (adminLockedAt == null || adminLockedUntil == null || Instant.now().isBefore(adminLockedUntil)) {
            return false;
        }
        adminLockedAt = null;
        adminLockReason = null;
        adminLockedBy = null;
        adminLockedUntil = null;
        if (status == fit.iuh.se.iamservice.enums.UserStatus.LOCKED) {
            status = fit.iuh.se.iamservice.enums.UserStatus.ACTIVE;
        }
        return true;
    }

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    @Builder.Default
    private UserStatus status = UserStatus.ACTIVE;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    @Builder.Default
    private LoginType loginType = LoginType.LOCAL;

    @ManyToMany(fetch = FetchType.EAGER)
    @JoinTable(
            name = "user_roles",
            joinColumns = @JoinColumn(name = "user_id"),
            inverseJoinColumns = @JoinColumn(name = "role_id")
    )
    @Builder.Default
    private Set<Role> roles = new HashSet<>();

    @Column(length = 255)
    private String providerId;

    @Column(nullable = false)
    @Builder.Default
    private boolean isEmailVerified = false;

    @org.springframework.data.annotation.CreatedDate
    @Column(nullable = false, updatable = false)
    private Instant createdAt;

    @org.springframework.data.annotation.LastModifiedDate
    @Column(nullable = false)
    private Instant updatedAt;

    private Instant deletedAt;

    @OneToOne(mappedBy = "user", cascade = CascadeType.ALL, fetch = FetchType.LAZY)
    private UserProfile userProfile;

    @OneToOne(mappedBy = "user", cascade = CascadeType.ALL, fetch = FetchType.LAZY)
    private Driver driverProfile;

    @OneToOne(mappedBy = "user", cascade = CascadeType.ALL, fetch = FetchType.LAZY)
    private Enterprise enterpriseProfile;
}
