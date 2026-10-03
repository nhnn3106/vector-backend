package fit.iuh.se.orderservice.dto.event;

import fit.iuh.se.orderservice.enums.CancellationReason;
import fit.iuh.se.orderservice.enums.CancellationStage;
import fit.iuh.se.orderservice.enums.CancellationStageSource;
import fit.iuh.se.orderservice.enums.FaultParty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Instructs Dispatcher to remove uncollected units from a route or add a
 * return stop for units that are already on a vehicle. Payment is deliberately
 * outside this operational event.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderCancellationRequestedEvent implements Serializable {
    /** C1 correlation fields; nullable when consuming events from older publishers. */
    private UUID requestId;
    private UUID operationKey;
    private CancellationStage stage;
    private CancellationStageSource stageSource;
    private CancellationReason reasonCode;
    private FaultParty faultParty;
    private String policyVersion;

    private UUID orderId;
    private List<UUID> cancelShipmentUnitIds;
    private List<UUID> returnShipmentUnitIds;
    private boolean cancelWholeOrder;
    private boolean returnWholeOrder;
    private String reason;
    private UUID requestedByUserId;
    private LocalDateTime timestamp;
}
