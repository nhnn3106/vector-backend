package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.enums.CancellationReason;
import fit.iuh.se.orderservice.enums.CancellationStage;
import fit.iuh.se.orderservice.enums.FaultParty;
import fit.iuh.se.orderservice.enums.CancellationFinalAction;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CancellationResultResponse {
    private UUID requestId;
    private UUID operationKey;
    private UUID orderId;
    private CancellationStage stage;
    private CancellationReason reasonCode;
    private String reasonNote;
    private FaultParty faultParty;
    private BigDecimal feeAmount;
    private BigDecimal driverCompensationAmount;
    private String currency;
    private String policyVersion;
    private CancellationFinalAction finalAction;
    /** Present so legacy-compatible clients can keep merging the current order shape. */
    private OrderResponse order;
    private boolean replayed;
    private LocalDateTime createdAt;
    private List<CancellationDecisionResponse> decisions;
}
