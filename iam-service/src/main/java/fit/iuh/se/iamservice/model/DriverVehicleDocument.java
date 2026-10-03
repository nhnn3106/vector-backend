package fit.iuh.se.iamservice.model;

import jakarta.persistence.*;
import lombok.*;
import org.springframework.data.annotation.CreatedDate;
import org.springframework.data.annotation.LastModifiedDate;
import org.springframework.data.jpa.domain.support.AuditingEntityListener;

import java.time.Instant;
import java.util.UUID;

/**
 * The vehicle a driver self-declares at registration (often AI-read from a
 * photo of their giấy đăng kiểm). Purely self-declared: Fleet still owns the
 * real Vehicle record and reconciles this claim during onboarding review —
 * see {@code driver.document_submitted} which mirrors it into fleet-service.
 *
 * The driver's own license photo has a home already ({@link Driver#getLicenseFrontUrl()}),
 * so it is written there directly rather than duplicated here.
 */
@Entity
@Table(name = "driver_vehicle_documents")
@EntityListeners(AuditingEntityListener.class)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverVehicleDocument {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @OneToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "driver_id", nullable = false, unique = true)
    private Driver driver;

    @Column(length = 500)
    private String vehicleImageUrl;

    @Column(length = 20)
    private String vehiclePlateNumber;

    @Column(length = 50)
    private String vehicleType;

    @Column(length = 50)
    private String vehicleBrand;

    private Double vehicleMaxWeightKg;

    private Double vehicleBoxLengthCm;

    private Double vehicleBoxWidthCm;

    private Double vehicleBoxHeightCm;

    @Column(length = 20)
    private String vehicleInspectionExpiryDate;

    /**
     * NONE / CHILLED / FROZEN, do server suy từ vehicleType ("bảo ôn" / "đông lạnh")
     * lúc nộp — không lấy giá trị app gửi lên.
     */
    @Column(length = 16)
    private String vehicleRefrigeration;

    /** Quyết định riêng của admin về năng lực lạnh; null = chưa duyệt (mỗi lần nộp lại đều về null). */
    private Boolean refrigerationApproved;

    @Column(length = 500)
    private String refrigerationRejectReason;

    @CreatedDate
    @Column(nullable = false, updatable = false)
    private Instant createdAt;

    @LastModifiedDate
    @Column(nullable = false)
    private Instant updatedAt;
}
