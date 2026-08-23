package fit.iuh.se.paymentservice.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;

@Entity
@Table(name = "driver_advances_t0")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverAdvanceT0 {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "advance_code", nullable = false, unique = true, length = 50)
    private String advanceCode; // e.g. ADV-1700012345

    @Column(name = "driver_id", nullable = false, length = 100)
    private String driverId;

    @Column(name = "manifest_id", nullable = false, length = 100)
    private String manifestId;

    @Column(name = "manifest_code", length = 100)
    private String manifestCode;

    @Column(name = "trip_earnings", nullable = false, precision = 19, scale = 2)
    private BigDecimal tripEarnings; // e.g. 500,000 VND

    @Column(name = "fee_rate", nullable = false, precision = 5, scale = 4)
    @Builder.Default
    private BigDecimal feeRate = BigDecimal.valueOf(0.015); // 1.5% instant cashout fee

    @Column(name = "fee_amount", nullable = false, precision = 19, scale = 2)
    private BigDecimal feeAmount; // 7,500 VND

    @Column(name = "net_disbursed", nullable = false, precision = 19, scale = 2)
    private BigDecimal netDisbursed; // 492,500 VND credited to driver wallet instantly

    @Column(name = "status", nullable = false, length = 20)
    @Builder.Default
    private String status = "DISBURSED"; // DISBURSED instantly at T+0

    @CreationTimestamp
    @Column(name = "disbursed_at", updatable = false)
    private LocalDateTime disbursedAt;
}
