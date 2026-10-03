package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.enums.*;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CancellationDecisionResponse {
    private UUID decisionId;
    private UUID shipmentUnitId;
    private CancellationStage stage;
    private CancellationStageSource stageSource;
    private CancellationReason reasonCode;
    private String reasonNote;
    private FaultParty faultParty;
    private BigDecimal feeAmount;
    private BigDecimal driverCompensationAmount;
    private String currency;
    private String policyVersion;
    private CancellationDecisionStatus status;
    private UUID paymentOperationId;
    private LocalDateTime createdAt;
    private LocalDateTime resolvedAt;
}
