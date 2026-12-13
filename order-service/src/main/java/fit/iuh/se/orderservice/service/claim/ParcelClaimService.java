package fit.iuh.se.orderservice.service.claim;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.dto.event.ParcelClaimDecidedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.claim.*;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.*;
import fit.iuh.se.orderservice.service.GoodsCollection;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.hibernate.Hibernate;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.util.*;
import java.util.stream.Collectors;

/**
 * Hồ sơ thiếu/mất kiện (PLAN_BaoThieuKien.md): mở hồ sơ, DN/người nhận báo,
 * admin xét duyệt và phát {@code parcel.claim.decided} cho payment-service.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ParcelClaimService {

    /** Hạn báo sau khi giao (Q2: 24 giờ cho cả DN lẫn người nhận) và hạn phản đối lấy thiếu (Q15). */
    static final long REPORT_WINDOW_HOURS = 24;
    static final long NEED_INFO_HOURS = 72;
    static final int MAX_RECIPIENT_REPORTS = 3;
    static final Set<String> SANCTIONS = Set.of("NONE", "WARNING", "SUSPEND_7D", "SUSPEND_30D", "BAN");

    private final ParcelClaimRepository claimRepository;
    private final ParcelClaimEventRepository eventRepository;
    private final OrderRepository orderRepository;
    private final OrderTrackingRepository orderTrackingRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final OrderHistoryRepository orderHistoryRepository;
    private final OrderEventPublisher orderEventPublisher;
    private final ClaimNotifier notifier;
    private final ClaimSanctionService sanctionService;
    /** order-service không đăng ký bean ObjectMapper (Jackson 2): dùng instance riêng như OutboxRelay. */
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final SecureRandom random = new SecureRandom();

    // ---------------------------------------------------------------- mở hồ sơ

    /** Tài xế bấm "Giao thiếu": ký quỹ các kiện này còn giữ (order.delivered không tính chúng). */
    @Transactional
    public ParcelClaim openDriverDeclared(Order order, List<ShipmentUnit> lostUnits, TaskStatusChangedEvent event) {
        ParcelClaim claim = openClaimFor(order);
        boolean fresh = claim.getId() == null;
        if (fresh) {
            claim.setId(UUID.randomUUID());
            claim.setSource(ClaimSource.DRIVER_DECLARED);
            claim.setStatus(ClaimStatus.OPEN);
            claim.setReason(event.getMissingReason() != null ? event.getMissingReason() : "MISSING_ON_ARRIVAL");
            claim.setDescription(event.getNotes());
        }
        List<ShipmentUnit> all = shipmentUnitRepository.findByOrderId(order.getId());
        addUnits(claim, order, lostUnits, all, true);
        save(claim, null, "DRIVER", fresh ? null : claim.getStatus().name(), claim.getStatus().name(),
                "Tài xế giao thiếu " + lostUnits.size() + " kiện: "
                        + lostUnits.stream().map(ShipmentUnit::getUnitCode).collect(Collectors.joining(", ")));
        if (fresh) {
            notifier.send(claim, ClaimNotifier.opened(claim));
        }
        return claim;
    }

    @Transactional
    public ParcelClaim createByBusiness(UUID orderId, UUID callerId, List<UUID> unitIds, String description,
                                        List<String> evidenceUrls) {
        Order order = requireOwnedOrder(orderId, callerId);
        if (unitIds == null || unitIds.isEmpty()) {
            throw new BadRequestException("Chọn ít nhất một kiện bị thiếu.");
        }
        List<ShipmentUnit> all = shipmentUnitRepository.findByOrderId(orderId);
        List<ShipmentUnit> chosen = all.stream().filter(unit -> unitIds.contains(unit.getId())).toList();
        if (chosen.size() != new HashSet<>(unitIds).size()) {
            throw new BadRequestException("Có kiện không thuộc đơn này.");
        }
        boolean pickupDispute = chosen.stream().allMatch(ParcelClaimService::notHandedOver);
        if (!pickupDispute && !chosen.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)) {
            throw new BadRequestException("Chỉ báo được kiện đã giao, hoặc kiện tài xế khai shop không giao.");
        }
        LocalDateTime since = pickupDispute
                ? chosen.stream().map(ShipmentUnit::getUpdatedAt).filter(Objects::nonNull).max(LocalDateTime::compareTo).orElse(null)
                : order.getDeliveredAt();
        if (since == null || since.plusHours(REPORT_WINDOW_HOURS).isBefore(LocalDateTime.now())) {
            throw new ConflictException("Đã quá " + REPORT_WINDOW_HOURS + " giờ, không báo được nữa.");
        }
        ParcelClaim claim = openClaimFor(order);
        boolean fresh = claim.getId() == null;
        if (!fresh && claim.getSource() == ClaimSource.DRIVER_DECLARED) {
            throw new ConflictException("Đơn đã có hồ sơ " + claim.getClaimCode() + " đang xử lý.");
        }
        if (fresh) {
            claim.setId(UUID.randomUUID());
            claim.setSource(pickupDispute ? ClaimSource.PICKUP_DISPUTE : ClaimSource.BUSINESS);
            claim.setStatus(ClaimStatus.OPEN);
            claim.setReason(pickupDispute ? "PICKUP_DISPUTE" : "MISSING_AFTER_DELIVERY");
        } else if (claim.getStatus() == ClaimStatus.AWAITING_BUSINESS) {
            claim.setStatus(ClaimStatus.OPEN);
            claim.setSource(pickupDispute ? ClaimSource.PICKUP_DISPUTE : ClaimSource.BUSINESS);
        }
        claim.setDescription(joinText(claim.getDescription(), description));
        claim.setEvidenceUrls(mergeUrls(claim.getEvidenceUrls(), evidenceUrls));
        addUnits(claim, order, chosen, all, false);
        save(claim, callerId, "BUSINESS", fresh ? null : "AWAITING_BUSINESS", claim.getStatus().name(),
                "Doanh nghiệp báo thiếu " + chosen.size() + " kiện.");
        notifier.send(claim, ClaimNotifier.opened(claim));
        return claim;
    }

    /** Người nhận báo qua trang tra cứu: chỉ là tín hiệu, DN xác nhận mới thành hồ sơ (Q1). */
    @Transactional
    public ParcelClaim reportByRecipient(String token, String phoneLast4, Integer receivedCount, String description) {
        Order order = orderTrackingRepository.findByTrackingToken(token)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy đơn."));
        String phone = order.getContact() != null ? order.getContact().getReceiverPhone() : null;
        String digits = phone == null ? "" : phone.replaceAll("\\D", "");
        if (phoneLast4 == null || digits.length() < 4 || !digits.endsWith(phoneLast4.trim())) {
            throw new ForbiddenException("4 số cuối số điện thoại không đúng.");
        }
        if (order.getDeliveredAt() == null || order.getDeliveredAt().plusHours(REPORT_WINDOW_HOURS).isBefore(LocalDateTime.now())) {
            throw new ConflictException("Đơn chưa giao hoặc đã quá " + REPORT_WINDOW_HOURS + " giờ sau khi giao.");
        }
        List<ParcelClaim> history = claimRepository.findByOrderIdOrderByCreatedAtDesc(order.getId());
        long recipientReports = history.stream().filter(c -> c.getSource() == ClaimSource.RECIPIENT).count();
        if (recipientReports >= MAX_RECIPIENT_REPORTS) {
            throw new ConflictException("Đơn đã được báo " + MAX_RECIPIENT_REPORTS + " lần.");
        }
        Optional<ParcelClaim> open = history.stream().filter(c -> c.getStatus().isOpen()).findFirst();
        int total = shipmentUnitRepository.findByOrderId(order.getId()).size();
        String note = "Người nhận báo chỉ nhận " + (receivedCount == null ? "?" : receivedCount) + "/" + total + " kiện."
                + (description == null || description.isBlank() ? "" : " " + description.trim());
        if (open.isPresent()) {
            ParcelClaim claim = open.get();
            claim.setDescription(joinText(claim.getDescription(), note));
            save(claim, null, "RECIPIENT", claim.getStatus().name(), claim.getStatus().name(), note);
            return claim;
        }
        ParcelClaim claim = newClaim(order);
        claim.setId(UUID.randomUUID());
        claim.setSource(ClaimSource.RECIPIENT);
        claim.setStatus(ClaimStatus.AWAITING_BUSINESS);
        claim.setReason("MISSING_AFTER_DELIVERY");
        claim.setDescription(note);
        claim.setRequestedAmount(BigDecimal.ZERO);
        claim.setDueAt(LocalDateTime.now().plusHours(REPORT_WINDOW_HOURS));
        save(claim, null, "RECIPIENT", null, ClaimStatus.AWAITING_BUSINESS.name(), note);
        notifier.send(claim, ClaimNotifier.opened(claim));
        return claim;
    }

    @Transactional
    public ParcelClaim dismissByBusiness(UUID claimId, UUID callerId, String note) {
        ParcelClaim claim = requireClaim(claimId);
        requireOwnedOrder(claim.getOrderId(), callerId);
        if (claim.getStatus() != ClaimStatus.AWAITING_BUSINESS) {
            throw new ConflictException("Chỉ bỏ qua được báo của người nhận đang chờ xác nhận.");
        }
        transition(claim, ClaimStatus.DISMISSED, callerId, "BUSINESS", note == null ? "Doanh nghiệp bỏ qua báo của người nhận." : note);
        return claim;
    }

    @Transactional
    public ParcelClaim replyByBusiness(UUID claimId, UUID callerId, String note, List<String> evidenceUrls) {
        ParcelClaim claim = requireClaim(claimId);
        requireOwnedOrder(claim.getOrderId(), callerId);
        if (claim.getStatus() != ClaimStatus.NEED_INFO) {
            throw new ConflictException("Hồ sơ không ở trạng thái cần bổ sung.");
        }
        claim.setDescription(joinText(claim.getDescription(), note));
        claim.setEvidenceUrls(mergeUrls(claim.getEvidenceUrls(), evidenceUrls));
        claim.setDueAt(null);
        transition(claim, ClaimStatus.UNDER_REVIEW, callerId, "BUSINESS", note == null ? "Doanh nghiệp đã bổ sung." : note);
        return claim;
    }

    // ---------------------------------------------------------------- admin

    @Transactional
    public ParcelClaim startReview(UUID claimId, UUID adminId) {
        ParcelClaim claim = requireClaim(claimId);
        if (claim.getStatus() != ClaimStatus.OPEN) {
            throw new ConflictException("Chỉ nhận xử lý hồ sơ đang mở.");
        }
        transition(claim, ClaimStatus.UNDER_REVIEW, adminId, "ADMIN", "Admin nhận xử lý.");
        return claim;
    }

    @Transactional
    public ParcelClaim requestInfo(UUID claimId, UUID adminId, String note) {
        ParcelClaim claim = requireClaim(claimId);
        if (claim.getStatus() != ClaimStatus.OPEN && claim.getStatus() != ClaimStatus.UNDER_REVIEW) {
            throw new ConflictException("Hồ sơ không ở trạng thái xét duyệt.");
        }
        if (note == null || note.isBlank()) {
            throw new BadRequestException("Ghi rõ cần bổ sung gì.");
        }
        claim.setDueAt(LocalDateTime.now().plusHours(NEED_INFO_HOURS));
        transition(claim, ClaimStatus.NEED_INFO, adminId, "ADMIN", note.trim());
        notifier.send(claim, ClaimNotifier.needInfo(claim, note.trim()));
        return claim;
    }

    /**
     * Chốt hồ sơ. outcome: DRIVER_FAULT / PLATFORM / REJECTED. Số đền mặc định = giá
     * khai, admin chỉ giảm được. Mức xử lý tài xế admin chọn tay (Q8), chỉ khi lỗi tài xế.
     */
    @Transactional
    public ParcelClaim decide(UUID claimId, UUID adminId, String outcome, BigDecimal approvedAmount,
                              String sanction, String note) {
        ParcelClaim claim = requireClaim(claimId);
        if (claim.getStatus() != ClaimStatus.OPEN && claim.getStatus() != ClaimStatus.UNDER_REVIEW) {
            throw new ConflictException("Hồ sơ không ở trạng thái xét duyệt.");
        }
        if (note == null || note.isBlank()) {
            throw new BadRequestException("Lý do quyết định là bắt buộc.");
        }
        if (claim.getUnits().isEmpty()) {
            throw new ConflictException("Hồ sơ chưa có kiện nào.");
        }
        String normalized = outcome == null ? "" : outcome.toUpperCase();
        ClaimStatus target;
        String liability;
        switch (normalized) {
            case "DRIVER_FAULT" -> { target = ClaimStatus.APPROVED; liability = "DRIVER"; }
            case "PLATFORM" -> { target = ClaimStatus.APPROVED_PLATFORM; liability = "PLATFORM"; }
            case "REJECTED" -> { target = ClaimStatus.REJECTED; liability = "NONE"; }
            default -> throw new BadRequestException("Kết luận không hợp lệ.");
        }
        String chosenSanction = sanction == null ? "NONE" : sanction.toUpperCase();
        if (!SANCTIONS.contains(chosenSanction)) {
            throw new BadRequestException("Mức xử lý tài xế không hợp lệ.");
        }
        if (!"DRIVER".equals(liability)) {
            chosenSanction = "NONE";
        }
        BigDecimal requested = claim.getRequestedAmount() == null ? BigDecimal.ZERO : claim.getRequestedAmount();
        BigDecimal approved = target == ClaimStatus.REJECTED ? BigDecimal.ZERO
                : approvedAmount == null ? requested : approvedAmount;
        if (approved.signum() < 0 || approved.compareTo(requested) > 0) {
            throw new BadRequestException("Số đền phải từ 0 tới giá khai (" + requested + ").");
        }
        claim.setLiability(liability);
        claim.setApprovedAmount(approved);
        claim.setFareRefundAmount(target == ClaimStatus.REJECTED ? BigDecimal.ZERO
                : claim.getUnits().stream().map(u -> nz(u.getFareShare())).reduce(BigDecimal.ZERO, BigDecimal::add));
        claim.setDriverSanction(chosenSanction);
        claim.setDecidedBy(adminId);
        claim.setDecidedAt(LocalDateTime.now());
        claim.setDecisionNote(note.trim());
        transition(claim, target, adminId, "ADMIN", note.trim()
                + ("NONE".equals(chosenSanction) ? "" : " · Xử lý tài xế: " + chosenSanction));

        if (target != ClaimStatus.REJECTED) {
            markUnitsLost(claim);
        }
        publishDecision(claim, requested, approved);
        sanctionService.onDecided(claim);
        claimRepository.save(claim);
        notifier.send(claim, ClaimNotifier.decided(claim));
        return claim;
    }

    // ---------------------------------------------------------------- job

    /**
     * Tự đóng hồ sơ quá hạn: người nhận báo mà DN không xác nhận trong 24 giờ →
     * DISMISSED; cần bổ sung mà quá 72 giờ → REJECTED (trả ký quỹ còn giữ, không đền).
     */
    @Transactional
    public int closeExpired() {
        LocalDateTime now = LocalDateTime.now();
        int closed = 0;
        for (ParcelClaim claim : claimRepository.findByStatusAndDueAtBefore(ClaimStatus.AWAITING_BUSINESS, now)) {
            transition(claim, ClaimStatus.DISMISSED, null, "SYSTEM",
                    "Quá " + REPORT_WINDOW_HOURS + " giờ doanh nghiệp không xác nhận, tự bỏ qua.");
            notifier.send(claim, ClaimNotifier.autoClosed(claim));
            closed++;
        }
        for (ParcelClaim claim : claimRepository.findByStatusAndDueAtBefore(ClaimStatus.NEED_INFO, now)) {
            String note = "Quá " + NEED_INFO_HOURS + " giờ không bổ sung thông tin, hồ sơ tự bác.";
            BigDecimal requested = claim.getRequestedAmount() == null ? BigDecimal.ZERO : claim.getRequestedAmount();
            claim.setLiability("NONE");
            claim.setApprovedAmount(BigDecimal.ZERO);
            claim.setFareRefundAmount(BigDecimal.ZERO);
            claim.setDriverSanction("NONE");
            claim.setSanctionStatus(ClaimSanctionService.NONE);
            claim.setDecidedAt(now);
            claim.setDecisionNote(note);
            transition(claim, ClaimStatus.REJECTED, null, "SYSTEM", note);
            publishDecision(claim, requested, BigDecimal.ZERO);
            notifier.send(claim, ClaimNotifier.autoClosed(claim));
            closed++;
        }
        return closed;
    }

    // ---------------------------------------------------------------- tài xế

    @Transactional(readOnly = true)
    public List<ParcelClaim> listForDriver(UUID fleetDriverId) {
        return claimRepository.findForDriver(fleetDriverId);
    }

    @Transactional(readOnly = true)
    public ParcelClaim getForDriver(UUID claimId, UUID fleetDriverId) {
        return requireDriverClaim(claimId, fleetDriverId);
    }

    /**
     * Tài xế gửi giải trình. Hồ sơ đang cần bổ sung thì quay lại xét duyệt (như DN
     * bổ sung); hồ sơ đã chốt thì không nhận nữa.
     */
    @Transactional
    public ParcelClaim explainByDriver(UUID claimId, UUID fleetDriverId, UUID actorUserId, String note) {
        ParcelClaim claim = requireDriverClaim(claimId, fleetDriverId);
        if (note == null || note.isBlank()) {
            throw new BadRequestException("Nhập nội dung giải trình.");
        }
        String text = note.trim();
        if (text.length() > 2000) {
            throw new BadRequestException("Giải trình tối đa 2000 ký tự.");
        }
        if (!claim.getStatus().isOpen() || claim.getStatus() == ClaimStatus.AWAITING_BUSINESS) {
            throw new ConflictException("Hồ sơ không còn nhận giải trình.");
        }
        claim.setDriverExplanation(joinText(claim.getDriverExplanation(), text));
        claim.setDriverExplainedAt(LocalDateTime.now());
        if (claim.getStatus() == ClaimStatus.NEED_INFO) {
            claim.setDueAt(null);
            transition(claim, ClaimStatus.UNDER_REVIEW, actorUserId, "DRIVER", "Tài xế giải trình: " + text);
        } else {
            save(claim, actorUserId, "DRIVER", claim.getStatus().name(), claim.getStatus().name(),
                    "Tài xế giải trình: " + text);
        }
        return claim;
    }

    private ParcelClaim requireDriverClaim(UUID claimId, UUID fleetDriverId) {
        ParcelClaim claim = requireClaim(claimId);
        boolean mine = fleetDriverId != null && claim.getUnits().stream()
                .anyMatch(unit -> fleetDriverId.equals(unit.getDriverId()));
        if (!mine) {
            // Không lộ hồ sơ của tài xế khác.
            throw new ResourceNotFoundException("Không tìm thấy hồ sơ.");
        }
        return claim;
    }

    // ---------------------------------------------------------------- đọc

    @Transactional(readOnly = true)
    public List<ParcelClaim> listForBusiness(UUID callerId) {
        return claimRepository.findByBusinessUserIdOrderByCreatedAtDesc(callerId);
    }

    @Transactional(readOnly = true)
    public List<ParcelClaim> listForOrder(UUID orderId, UUID callerId) {
        requireOwnedOrder(orderId, callerId);
        return claimRepository.findByOrderIdOrderByCreatedAtDesc(orderId);
    }

    @Transactional(readOnly = true)
    public List<ParcelClaim> listForAdmin(String status) {
        if (status == null || status.isBlank() || "ALL".equalsIgnoreCase(status)) {
            return claimRepository.findAllByOrderByCreatedAtDesc();
        }
        if ("PENDING".equalsIgnoreCase(status)) {
            return claimRepository.findByStatusInOrderByCreatedAtDesc(
                    List.of(ClaimStatus.OPEN, ClaimStatus.UNDER_REVIEW, ClaimStatus.NEED_INFO, ClaimStatus.AWAITING_BUSINESS));
        }
        return claimRepository.findByStatusInOrderByCreatedAtDesc(List.of(ClaimStatus.valueOf(status.toUpperCase())));
    }

    @Transactional(readOnly = true)
    public ParcelClaim getForBusiness(UUID claimId, UUID callerId) {
        ParcelClaim claim = requireClaim(claimId);
        requireOwnedOrder(claim.getOrderId(), callerId);
        return claim;
    }

    @Transactional(readOnly = true)
    public ParcelClaim getForAdmin(UUID claimId) {
        return requireClaim(claimId);
    }

    @Transactional(readOnly = true)
    public List<ParcelClaimEvent> events(UUID claimId) {
        return eventRepository.findByClaimIdOrderByCreatedAtAsc(claimId);
    }

    /** Ảnh lấy/giao hàng của đơn (đã đóng dấu mã kiện) cho màn admin. */
    @Transactional(readOnly = true)
    public List<OrderHistory> evidenceHistory(UUID orderId) {
        return orderHistoryRepository.findByOrderIdOrderByCreatedAtDesc(orderId).stream()
                .filter(h -> h.getEvidenceImageUrl() != null || h.getShipmentUnitId() != null)
                .toList();
    }

    @Transactional(readOnly = true)
    public Map<String, Long> reputation(ParcelClaim claim) {
        Map<String, Long> result = new LinkedHashMap<>();
        if (claim.getBusinessUserId() != null) {
            result.put("businessClaims", claimRepository.countByBusiness(claim.getBusinessUserId()));
            result.put("businessRejected", claimRepository.countRejectedByBusiness(claim.getBusinessUserId()));
        }
        claim.getUnits().stream().map(ParcelClaimUnit::getDriverId).filter(Objects::nonNull).findFirst()
                .ifPresent(driverId -> result.put("driverFaults90d",
                        claimRepository.countDriverFaultsSince(driverId, LocalDateTime.now().minusDays(90))));
        return result;
    }

    @Transactional(readOnly = true)
    public Optional<Order> order(UUID orderId) {
        // open-in-view=false: controller dem so kien sau khi transaction dong.
        return orderRepository.findById(orderId).map(order -> {
            Hibernate.initialize(order.getShipmentUnits());
            return order;
        });
    }

    public List<String> evidenceUrls(ParcelClaim claim) {
        if (claim.getEvidenceUrls() == null || claim.getEvidenceUrls().isBlank()) {
            return List.of();
        }
        try {
            return objectMapper.readValue(claim.getEvidenceUrls(), new TypeReference<List<String>>() {});
        } catch (Exception e) {
            return List.of();
        }
    }

    // ---------------------------------------------------------------- nội bộ

    private void markUnitsLost(ParcelClaim claim) {
        Set<UUID> ids = claim.getUnits().stream().map(ParcelClaimUnit::getShipmentUnitId).collect(Collectors.toSet());
        List<ShipmentUnit> all = shipmentUnitRepository.findByOrderId(claim.getOrderId());
        for (ShipmentUnit unit : all) {
            if (ids.contains(unit.getId()) && unit.getStatus() != ShipmentUnitStatus.LOST) {
                unit.setStatus(ShipmentUnitStatus.LOST);
                unit.setMissingReason("CLAIM_APPROVED");
                orderHistoryRepository.save(OrderHistory.builder()
                        .orderId(claim.getOrderId())
                        .status(OrderStatus.LOST)
                        .shipmentUnitId(unit.getId())
                        .eventType("PARCEL_CLAIM_APPROVED")
                        .description("Kiện " + unit.getUnitCode() + " xác nhận thất lạc (" + claim.getClaimCode() + ").")
                        .build());
            }
        }
        shipmentUnitRepository.saveAll(all);
        boolean noneDelivered = all.stream().allMatch(unit -> unit.getStatus() == ShipmentUnitStatus.LOST
                || unit.getStatus() == ShipmentUnitStatus.CANCELED);
        if (noneDelivered) {
            orderRepository.findById(claim.getOrderId()).ifPresent(order -> {
                order.setStatus(OrderStatus.LOST);
                orderRepository.save(order);
            });
        }
    }

    private void publishDecision(ParcelClaim claim, BigDecimal requested, BigDecimal approved) {
        boolean anyHeld = claim.getUnits().stream().anyMatch(ParcelClaimUnit::isEscrowStillHeld);
        if ("NONE".equals(claim.getLiability()) && !anyHeld) {
            return;
        }
        // Admin giảm số đền: chia đều tỉ lệ cho từng tài xế.
        BigDecimal ratio = requested.signum() == 0 ? BigDecimal.ZERO
                : approved.divide(requested, 6, RoundingMode.HALF_UP);
        Map<UUID, List<ParcelClaimUnit>> byDriver = claim.getUnits().stream()
                .filter(u -> u.getDriverId() != null)
                .collect(Collectors.groupingBy(ParcelClaimUnit::getDriverId, LinkedHashMap::new, Collectors.toList()));
        List<ParcelClaimDecidedEvent.DriverPart> parts = new ArrayList<>();
        byDriver.forEach((driverId, units) -> {
            BigDecimal declared = units.stream().map(u -> nz(u.getDeclaredValue())).reduce(BigDecimal.ZERO, BigDecimal::add);
            BigDecimal fare = units.stream().map(u -> nz(u.getFareShare())).reduce(BigDecimal.ZERO, BigDecimal::add);
            boolean rejected = "NONE".equals(claim.getLiability());
            parts.add(ParcelClaimDecidedEvent.DriverPart.builder()
                    .driverId(driverId.toString())
                    .declaredValue(rejected ? declared : declared.multiply(ratio).setScale(2, RoundingMode.HALF_UP))
                    .fareShare(rejected ? BigDecimal.ZERO : fare)
                    .escrowStillHeld(units.stream().anyMatch(ParcelClaimUnit::isEscrowStillHeld))
                    .build());
        });
        orderEventPublisher.publishParcelClaimDecided(ParcelClaimDecidedEvent.builder()
                .claimId(claim.getId().toString())
                .claimCode(claim.getClaimCode())
                .orderId(claim.getOrderId().toString())
                .orderCode(claim.getOrderCode())
                .businessUserId(claim.getBusinessUserId() != null ? claim.getBusinessUserId().toString() : null)
                .liability(claim.getLiability())
                .drivers(parts)
                .build());
    }

    private void addUnits(ParcelClaim claim, Order order, List<ShipmentUnit> units, List<ShipmentUnit> all,
                          boolean escrowStillHeld) {
        Set<UUID> existing = claim.getUnits().stream().map(ParcelClaimUnit::getShipmentUnitId).collect(Collectors.toSet());
        BigDecimal totalDeclared = all.stream().map(ParcelClaimService::declared).reduce(BigDecimal.ZERO, BigDecimal::add);
        BigDecimal shippingFee = nz(order.getShippingFee());
        for (ShipmentUnit unit : units) {
            if (existing.contains(unit.getId())) {
                continue;
            }
            BigDecimal fare = all.size() <= 1 ? shippingFee
                    : totalDeclared.signum() > 0
                    ? shippingFee.multiply(declared(unit)).divide(totalDeclared, 2, RoundingMode.HALF_UP)
                    : shippingFee.divide(BigDecimal.valueOf(all.size()), 2, RoundingMode.HALF_UP);
            claim.getUnits().add(ParcelClaimUnit.builder()
                    .id(UUID.randomUUID())
                    .claim(claim)
                    .shipmentUnitId(unit.getId())
                    .unitCode(unit.getUnitCode())
                    .itemName(unit.getOrderItem() != null ? unit.getOrderItem().getItemName() : null)
                    .driverId(unit.getDriverId() != null ? unit.getDriverId() : order.getDriverId())
                    .declaredValue(declared(unit))
                    .goodsPaid(unit.getOrderItem() != null && GoodsCollection.goodsPaid(unit.getOrderItem()))
                    .fareShare(fare)
                    .escrowStillHeld(escrowStillHeld)
                    .build());
        }
        claim.setRequestedAmount(claim.getUnits().stream().map(u -> nz(u.getDeclaredValue()))
                .reduce(BigDecimal.ZERO, BigDecimal::add));
    }

    private ParcelClaim openClaimFor(Order order) {
        return claimRepository.findByOrderIdOrderByCreatedAtDesc(order.getId()).stream()
                .filter(c -> c.getStatus().isOpen())
                .findFirst()
                .orElseGet(() -> newClaim(order));
    }

    private ParcelClaim newClaim(Order order) {
        return ParcelClaim.builder()
                .claimCode("KN-" + String.format("%06d", random.nextInt(1_000_000)))
                .orderId(order.getId())
                .orderCode(order.getOrderCode())
                .businessUserId(order.getCustomerId())
                .createdAt(LocalDateTime.now())
                .build();
    }

    private void transition(ParcelClaim claim, ClaimStatus target, UUID actorId, String actorType, String note) {
        String from = claim.getStatus().name();
        claim.setStatus(target);
        save(claim, actorId, actorType, from, target.name(), note);
    }

    private void save(ParcelClaim claim, UUID actorId, String actorType, String from, String to, String note) {
        claim.setUpdatedAt(LocalDateTime.now());
        claimRepository.save(claim);
        eventRepository.save(ParcelClaimEvent.builder()
                .id(UUID.randomUUID())
                .claimId(claim.getId())
                .actorId(actorId)
                .actorType(actorType)
                .fromStatus(from)
                .toStatus(to)
                .note(note)
                .createdAt(LocalDateTime.now())
                .build());
    }

    private ParcelClaim requireClaim(UUID claimId) {
        return claimRepository.findById(claimId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy hồ sơ."));
    }

    private Order requireOwnedOrder(UUID orderId, UUID callerId) {
        Order order = orderRepository.findById(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy đơn."));
        if (callerId == null || !callerId.equals(order.getCustomerId())) {
            // Không lộ đơn của DN khác (cùng thông báo như không tồn tại).
            throw new ResourceNotFoundException("Không tìm thấy đơn.");
        }
        return order;
    }

    private static boolean notHandedOver(ShipmentUnit unit) {
        return unit.getStatus() == ShipmentUnitStatus.CANCELED && "NOT_HANDED_OVER".equals(unit.getMissingReason());
    }

    private static BigDecimal declared(ShipmentUnit unit) {
        return unit.getOrderItem() != null ? nz(unit.getOrderItem().getDeclaredValue()) : BigDecimal.ZERO;
    }

    private static BigDecimal nz(BigDecimal value) {
        return value == null ? BigDecimal.ZERO : value;
    }

    private static String joinText(String current, String extra) {
        if (extra == null || extra.isBlank()) return current;
        if (current == null || current.isBlank()) return extra.trim();
        return current + "\n" + extra.trim();
    }

    private String mergeUrls(String currentJson, List<String> extra) {
        List<String> urls = new ArrayList<>();
        if (currentJson != null && !currentJson.isBlank()) {
            try {
                urls.addAll(objectMapper.readValue(currentJson, new TypeReference<List<String>>() {}));
            } catch (Exception ignored) {
                // dữ liệu hỏng: ghi đè bằng danh sách mới
            }
        }
        if (extra != null) {
            extra.stream().filter(u -> u != null && u.startsWith("https://")).forEach(urls::add);
        }
        if (urls.size() > 10) {
            throw new BadRequestException("Tối đa 10 ảnh cho một hồ sơ.");
        }
        try {
            return urls.isEmpty() ? null : objectMapper.writeValueAsString(urls);
        } catch (Exception e) {
            return null;
        }
    }
}
