package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import fit.iuh.se.orderservice.entities.claim.ParcelClaimEvent;
import fit.iuh.se.orderservice.entities.claim.ParcelClaimUnit;
import fit.iuh.se.orderservice.service.FleetDriverResolver;
import fit.iuh.se.orderservice.service.claim.ParcelClaimService;
import io.swagger.v3.oas.annotations.Operation;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import com.fasterxml.jackson.annotation.JsonFormat;
import fit.iuh.se.orderservice.config.UtcTimestamps;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Báo thiếu/mất kiện: doanh nghiệp, người nhận (công khai) và admin xét duyệt. */
@RestController
@RequestMapping("/api/v1/orders")
@RequiredArgsConstructor
public class ParcelClaimController {

    private static final Set<String> ADMIN_ROLES = Set.of("ROLE_SUPER_ADMIN");

    private final ParcelClaimService claimService;
    private final FleetDriverResolver fleetDriverResolver;

    public record CreateClaimRequest(List<UUID> unitIds, String description, List<String> evidenceUrls) {}
    public record ReplyRequest(String note, List<String> evidenceUrls) {}
    public record RecipientReportRequest(String phoneLast4, Integer receivedCount, String description) {}
    public record NoteRequest(String note) {}
    public record DecisionRequest(String outcome, BigDecimal approvedAmount, String sanction, String note) {}

    public record ClaimUnitResponse(UUID shipmentUnitId, String unitCode, String itemName, UUID driverId,
                                    BigDecimal declaredValue, boolean goodsPaid, BigDecimal fareShare,
                                    boolean escrowStillHeld) {}
    public record ClaimEventResponse(String actorType, String fromStatus, String toStatus, String note,
                                     @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime createdAt) {}
    public record EvidenceResponse(UUID shipmentUnitId, String taskType, String taskStatus, String eventType,
                                   String status, String description, String evidenceImageUrl, UUID driverId,
                                   @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime createdAt) {}
    public record ClaimResponse(UUID id, String claimCode, UUID orderId, String orderCode, String source,
                                String status, String liability, String reason, String description,
                                List<String> evidenceUrls, BigDecimal requestedAmount, BigDecimal approvedAmount,
                                BigDecimal fareRefundAmount, String driverSanction, String decisionNote,
                                @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime decidedAt, @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime dueAt, @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime createdAt,
                                @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime updatedAt, List<ClaimUnitResponse> units,
                                List<ClaimEventResponse> events, List<EvidenceResponse> evidence,
                                Map<String, Long> reputation, Integer totalUnits, @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime deliveredAt,
                                String paymentMethod, String sanctionStatus,
                                @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime sanctionAppliedAt,
                                String driverExplanation,
                                @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN) LocalDateTime driverExplainedAt) {}

    // ------------------------------------------------------------ doanh nghiệp

    @Operation(summary = "Business reports missing parcels of a delivered order (≤ 24h)")
    @PostMapping("/{orderId}/claims")
    public ResponseEntity<ApiResponse<ClaimResponse>> create(@PathVariable UUID orderId,
                                                             @RequestBody CreateClaimRequest body,
                                                             Authentication authentication) {
        UUID caller = CallerIdentity.userId(authentication);
        ParcelClaim claim = claimService.createByBusiness(orderId, caller,
                body == null ? null : body.unitIds(), body == null ? null : body.description(),
                body == null ? null : body.evidenceUrls());
        return ok(toResponse(claim, true, false));
    }

    @GetMapping("/{orderId}/claims")
    public ResponseEntity<ApiResponse<List<ClaimResponse>>> listForOrder(@PathVariable UUID orderId,
                                                                         Authentication authentication) {
        UUID caller = CallerIdentity.userId(authentication);
        return ok(claimService.listForOrder(orderId, caller).stream().map(c -> toResponse(c, true, false)).toList());
    }

    @GetMapping("/claims/mine")
    public ResponseEntity<ApiResponse<List<ClaimResponse>>> mine(Authentication authentication) {
        UUID caller = CallerIdentity.userId(authentication);
        return ok(claimService.listForBusiness(caller).stream().map(c -> toResponse(c, false, false)).toList());
    }

    @GetMapping("/claims/{claimId}")
    public ResponseEntity<ApiResponse<ClaimResponse>> get(@PathVariable UUID claimId, Authentication authentication) {
        UUID caller = CallerIdentity.userId(authentication);
        return ok(toResponse(claimService.getForBusiness(claimId, caller), true, false));
    }

    @PostMapping("/claims/{claimId}/reply")
    public ResponseEntity<ApiResponse<ClaimResponse>> reply(@PathVariable UUID claimId, @RequestBody ReplyRequest body,
                                                            Authentication authentication) {
        UUID caller = CallerIdentity.userId(authentication);
        return ok(toResponse(claimService.replyByBusiness(claimId, caller, body.note(), body.evidenceUrls()), true, false));
    }

    @PostMapping("/claims/{claimId}/dismiss")
    public ResponseEntity<ApiResponse<ClaimResponse>> dismiss(@PathVariable UUID claimId,
                                                              @RequestBody(required = false) NoteRequest body,
                                                              Authentication authentication) {
        UUID caller = CallerIdentity.userId(authentication);
        return ok(toResponse(claimService.dismissByBusiness(claimId, caller, body == null ? null : body.note()), true, false));
    }

    // ------------------------------------------------------------ tài xế

    @Operation(summary = "Driver: claims involving my parcels")
    @GetMapping("/claims/driver")
    public ResponseEntity<ApiResponse<List<ClaimResponse>>> driverList(Authentication authentication) {
        UUID driverId = fleetDriverResolver.resolveFleetDriverId(CallerIdentity.userId(authentication));
        return ok(claimService.listForDriver(driverId).stream().map(c -> toDriverResponse(c, false)).toList());
    }

    @GetMapping("/claims/driver/{claimId}")
    public ResponseEntity<ApiResponse<ClaimResponse>> driverGet(@PathVariable UUID claimId, Authentication authentication) {
        UUID driverId = fleetDriverResolver.resolveFleetDriverId(CallerIdentity.userId(authentication));
        return ok(toDriverResponse(claimService.getForDriver(claimId, driverId), true));
    }

    @Operation(summary = "Driver: send an explanation for a claim (reopens review when info was requested)")
    @PostMapping("/claims/driver/{claimId}/explanation")
    public ResponseEntity<ApiResponse<ClaimResponse>> driverExplain(@PathVariable UUID claimId, @RequestBody NoteRequest body,
                                                                    Authentication authentication) {
        UUID caller = CallerIdentity.userId(authentication);
        UUID driverId = fleetDriverResolver.resolveFleetDriverId(caller);
        return ok(toDriverResponse(claimService.explainByDriver(claimId, driverId, caller,
                body == null ? null : body.note()), true));
    }

    // ------------------------------------------------------------ người nhận (công khai)

    @Operation(summary = "Recipient reports a shortage from the public tracking page",
            description = "No login. Requires the last 4 digits of the recipient phone. Only notifies the business.")
    @PostMapping("/track/{token}/missing-report")
    public ResponseEntity<ApiResponse<Map<String, String>>> recipientReport(@PathVariable String token,
                                                                            @RequestBody RecipientReportRequest body) {
        ParcelClaim claim = claimService.reportByRecipient(token, body.phoneLast4(), body.receivedCount(), body.description());
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(Map.of("status", claim.getStatus().name())));
    }

    // ------------------------------------------------------------ admin

    @GetMapping("/admin/claims")
    public ResponseEntity<ApiResponse<List<ClaimResponse>>> adminList(@RequestParam(required = false) String status,
                                                                      Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        return ok(claimService.listForAdmin(status).stream().map(c -> toResponse(c, false, false)).toList());
    }

    @GetMapping("/admin/claims/{claimId}")
    public ResponseEntity<ApiResponse<ClaimResponse>> adminGet(@PathVariable UUID claimId, Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        return ok(toResponse(claimService.getForAdmin(claimId), true, true));
    }

    @PostMapping("/admin/claims/{claimId}/review")
    public ResponseEntity<ApiResponse<ClaimResponse>> startReview(@PathVariable UUID claimId, Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        return ok(toResponse(claimService.startReview(claimId, CallerIdentity.userId(authentication)), true, true));
    }

    @PostMapping("/admin/claims/{claimId}/need-info")
    public ResponseEntity<ApiResponse<ClaimResponse>> needInfo(@PathVariable UUID claimId, @RequestBody NoteRequest body,
                                                               Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        return ok(toResponse(claimService.requestInfo(claimId, CallerIdentity.userId(authentication), body.note()), true, true));
    }

    @PostMapping("/admin/claims/{claimId}/decision")
    public ResponseEntity<ApiResponse<ClaimResponse>> decide(@PathVariable UUID claimId, @RequestBody DecisionRequest body,
                                                             Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        ParcelClaim claim = claimService.decide(claimId, CallerIdentity.userId(authentication), body.outcome(),
                body.approvedAmount(), body.sanction(), body.note());
        return ok(toResponse(claim, true, true));
    }

    // ------------------------------------------------------------ ánh xạ

    private ClaimResponse toResponse(ParcelClaim claim, boolean detail, boolean admin) {
        return toResponse(claim, detail, admin, false);
    }

    /** Tài xế: không có bằng chứng nội bộ, uy tín DN hay mô tả của DN ngoài phần chung. */
    private ClaimResponse toDriverResponse(ParcelClaim claim, boolean detail) {
        return toResponse(claim, detail, false, true);
    }

    private ClaimResponse toResponse(ParcelClaim claim, boolean detail, boolean admin, boolean driverView) {
        Order order = detail ? claimService.order(claim.getOrderId()).orElse(null) : null;
        List<ClaimUnitResponse> units = claim.getUnits().stream().map(this::toUnit).toList();
        List<ClaimEventResponse> events = detail
                ? claimService.events(claim.getId()).stream()
                        // Giải trình của tài xế chỉ admin và chính tài xế xem.
                        .filter(e -> admin || driverView || !"DRIVER".equals(e.getActorType()) || e.getNote() == null
                                || !e.getNote().startsWith("Tài xế giải trình"))
                        .map(this::toEvent).toList() : List.of();
        List<EvidenceResponse> evidence = admin
                ? claimService.evidenceHistory(claim.getOrderId()).stream().map(this::toEvidence).toList() : List.of();
        return new ClaimResponse(claim.getId(), claim.getClaimCode(), claim.getOrderId(), claim.getOrderCode(),
                claim.getSource().name(), claim.getStatus().name(), claim.getLiability(), claim.getReason(),
                claim.getDescription(), claimService.evidenceUrls(claim), claim.getRequestedAmount(),
                claim.getApprovedAmount(), claim.getFareRefundAmount(),
                admin || driverView || claim.getStatus().name().startsWith("APPROVED") ? claim.getDriverSanction() : null,
                claim.getDecisionNote(), claim.getDecidedAt(), claim.getDueAt(), claim.getCreatedAt(),
                claim.getUpdatedAt(), units, events, evidence, admin ? claimService.reputation(claim) : Map.of(),
                order != null ? order.getShipmentUnits().size() : null,
                order != null ? order.getDeliveredAt() : null,
                order != null ? order.getPaymentMethod() : null,
                admin || driverView ? claim.getSanctionStatus() : null,
                admin || driverView ? claim.getSanctionAppliedAt() : null,
                admin || driverView ? claim.getDriverExplanation() : null,
                admin || driverView ? claim.getDriverExplainedAt() : null);
    }

    private ClaimUnitResponse toUnit(ParcelClaimUnit unit) {
        return new ClaimUnitResponse(unit.getShipmentUnitId(), unit.getUnitCode(), unit.getItemName(), unit.getDriverId(),
                unit.getDeclaredValue(), unit.isGoodsPaid(), unit.getFareShare(), unit.isEscrowStillHeld());
    }

    private ClaimEventResponse toEvent(ParcelClaimEvent event) {
        return new ClaimEventResponse(event.getActorType(), event.getFromStatus(), event.getToStatus(), event.getNote(),
                event.getCreatedAt());
    }

    private EvidenceResponse toEvidence(OrderHistory history) {
        return new EvidenceResponse(history.getShipmentUnitId(), history.getTaskType(), history.getTaskStatus(),
                history.getEventType(), history.getStatus() != null ? history.getStatus().name() : null,
                history.getDescription(), history.getEvidenceImageUrl(), history.getDriverId(), history.getCreatedAt());
    }

    private static <T> ResponseEntity<ApiResponse<T>> ok(T data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(ApiResponse.success(data));
    }
}
