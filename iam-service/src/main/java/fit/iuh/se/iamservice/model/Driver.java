package fit.iuh.se.iamservice.model;

import fit.iuh.se.iamservice.enums.DriverStatus;
import jakarta.persistence.*;
import lombok.*;
import org.springframework.data.annotation.CreatedDate;
import org.springframework.data.annotation.LastModifiedDate;
import org.springframework.data.jpa.domain.support.AuditingEntityListener;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "drivers")
@EntityListeners(AuditingEntityListener.class)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Driver {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @OneToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "user_id", nullable = false, unique = true)
    private User user;

    @Column(nullable = false, length = 100)
    private String fullName;

    @Column(nullable = false, unique = true, length = 50)
    private String nationalId;

    @Column(nullable = false, length = 500)
    private String nationalIdFrontUrl;

    @Column(nullable = false, length = 500)
    private String nationalIdBackUrl;

    @Column(nullable = false, unique = true, length = 50)
    private String licenseNumber;

    @Column(nullable = false, length = 20)
    private String licenseClass;

    @Column(nullable = false, length = 500)
    private String licenseFrontUrl;

    @Column(nullable = false, length = 500)
    private String licenseBackUrl;

    /** Hạn GPLX dd/MM/yyyy (hoặc "Không thời hạn") như in trên thẻ; null với hồ sơ cũ chưa khai. */
    @Column(length = 20)
    private String licenseExpiryDate;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    @Builder.Default
    private VerifyStatus verifyStatus = VerifyStatus.PENDING;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    @Builder.Default
    private DriverStatus driverStatus = DriverStatus.NONE;

    @Column(columnDefinition = "TEXT")
    private String rejectReason;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "verified_by")
    private User verifiedBy;

    private Instant verifiedAt;

    private Instant expiresAt;

    @CreatedDate
    @Column(nullable = false, updatable = false)
    private Instant createdAt;

    @LastModifiedDate
    @Column(nullable = false)
    private Instant updatedAt;
}
