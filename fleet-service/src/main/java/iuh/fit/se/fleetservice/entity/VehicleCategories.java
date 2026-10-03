package iuh.fit.se.fleetservice.entity;

import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import jakarta.persistence.*;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

@Entity
@Table(name = "vehicle_categories")
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VehicleCategories {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(unique = true, nullable = false)
    private String name;
    @Enumerated(EnumType.STRING)
    @Column(name = "vehicle_type")
    private VehicleType vehicleType;

    @Column(name = "max_weight")
    private Double maxWeight;

    @Column(name = "box_length")
    private Double boxLength;

    @Column(name = "box_width")
    private Double boxWidth;

    @Column(name = "box_height")
    private Double boxHeight;

    /** Lấy từ đăng kiểm (bảo ôn / đông lạnh); NONE với thùng thường. */
    @Enumerated(EnumType.STRING)
    @Column(name = "refrigeration", length = 16)
    @Builder.Default
    private Refrigeration refrigeration = Refrigeration.NONE;

    /** Admin đã đối chiếu đăng kiểm; chưa duyệt thì dispatch coi xe như NONE. */
    @Column(name = "refrigeration_verified")
    @Builder.Default
    private Boolean refrigerationVerified = false;

    /** Dòng cũ tạo trước khi có cột (ddl-auto=update để null) đọc như xe thường. */
    public Refrigeration getRefrigeration() {
        return refrigeration != null ? refrigeration : Refrigeration.NONE;
    }

    public Boolean getRefrigerationVerified() {
        return Boolean.TRUE.equals(refrigerationVerified);
    }
}
