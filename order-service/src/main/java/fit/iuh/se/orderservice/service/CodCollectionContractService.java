package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.client.FleetGateway;
import fit.iuh.se.orderservice.dto.response.CodCollectionContractResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.entities.ShipmentUnitHandoff;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitHandoffRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;


import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class CodCollectionContractService {
    private static final Set<ShipmentUnitStatus> COLLECTION_ELIGIBLE_UNIT_STATUSES =
            Set.of(ShipmentUnitStatus.PICKED_UP, ShipmentUnitStatus.IN_TRANSIT);

    private final OrderRepository orderRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final ShipmentUnitHandoffRepository shipmentUnitHandoffRepository;
    private final FleetGateway fleetGateway;

    @Transactional(readOnly = true)
    public CodCollectionContractResponse resolve(UUID orderId, UUID fleetDriverId) {
        return resolve(orderId, fleetDriverId, null);
    }

    /**
     * {@code shipmentUnitIds} khác rỗng = hợp đồng chỉ để nhả ký quỹ của đúng
     * các kiện đó (huỷ một phần đơn): không tính kiện tài xế đã giao hay còn
     * đang chở. Trước đây hợp đồng luôn gồm mọi kiện đứng tên tài xế, nên huỷ
     * kiện chưa lấy của chuyến sau nhả luôn ký quỹ kiện đã giao ở chuyến trước
     * và payment huỷ cả phần thu hộ COD của kiện đó (FINDINGS F-01).
     */
    @Transactional(readOnly = true)
    public CodCollectionContractResponse resolve(UUID orderId, UUID fleetDriverId, List<UUID> shipmentUnitIds) {
        Order order = orderRepository.findById(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with ID: " + orderId));

        List<ShipmentUnit> orderUnits = shipmentUnitRepository.findByOrderId(orderId);
        List<ShipmentUnit> driverUnits = orderUnits.stream()
                .filter(unit -> fleetDriverId.equals(unit.getDriverId()))
                .toList();
        // Tài xế gặp tai nạn / hỏng xe đã bàn giao kiện cho tài xế thay (kiện giờ
        // đứng tên người thay) nhưng ký quỹ vẫn giữ tới khi người thay lấy được
        // hàng: hợp đồng lúc nhả tính theo các kiện họ đã bàn giao mà chưa nhả.
        boolean handoffRelease = false;
        boolean partialRelease = shipmentUnitIds != null && !shipmentUnitIds.isEmpty();
        if (partialRelease) {
            Set<UUID> wanted = Set.copyOf(shipmentUnitIds);
            Set<UUID> handedOver = shipmentUnitHandoffRepository
                    .findByOrderIdAndFromDriverIdAndEscrowReleasedAtIsNull(orderId, fleetDriverId).stream()
                    .map(ShipmentUnitHandoff::getShipmentUnitId)
                    .collect(Collectors.toSet());
            driverUnits = orderUnits.stream()
                    .filter(unit -> wanted.contains(unit.getId()))
                    .filter(unit -> fleetDriverId.equals(unit.getDriverId()) || handedOver.contains(unit.getId()))
                    .toList();
        } else if (driverUnits.isEmpty()) {
            Set<UUID> handedOver = shipmentUnitHandoffRepository
                    .findByOrderIdAndFromDriverIdAndEscrowReleasedAtIsNull(orderId, fleetDriverId).stream()
                    .map(ShipmentUnitHandoff::getShipmentUnitId)
                    .collect(Collectors.toSet());
            driverUnits = orderUnits.stream().filter(unit -> handedOver.contains(unit.getId())).toList();
            handoffRelease = !driverUnits.isEmpty();
        }
        if (driverUnits.isEmpty()) {
            throw new ResourceNotFoundException(
                    "Fleet driver does not own shipment units for order " + orderId);
        }

        UUID driverUserId = resolveDriverUserId(fleetDriverId);
        BigDecimal declaredValue = driverUnits.stream()
                .map(this::declaredValue)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        // Tiền hàng tài xế phải thu = giá khai các kiện chưa "Đã thanh toán", cho
        // MỌI đơn: COD/PREPAID chỉ còn quyết định ai trả phí ship.
        BigDecimal collectibleValue = GoodsCollection.sumCodValue(driverUnits);
        boolean cod = "COD".equalsIgnoreCase(order.getPaymentMethod());
        // Đơn COD không có tiền hàng phải thu (mọi kiện đã thanh toán, hoặc đơn
        // cũ khai giá 0) nhưng người nhận vẫn trả phí ship — cho phép trả phí
        // ship đó qua QR thay cho tiền mặt. Đơn PREPAID không thu phí ship.
        boolean shippingFeeOnly = cod && collectibleValue.signum() == 0;
        BigDecimal shippingFee = shippingFeeOnly ? driverShippingFee(order, driverUnits.size(), orderUnits.size()) : BigDecimal.ZERO;
        BigDecimal collectionAmount = shippingFeeOnly ? shippingFee : collectibleValue;
        boolean eligible = !handoffRelease && !partialRelease
                && order.getCustomerId() != null
                && collectionAmount.compareTo(BigDecimal.ZERO) > 0
                && driverUnits.stream().anyMatch(unit -> COLLECTION_ELIGIBLE_UNIT_STATUSES.contains(unit.getStatus()))
                && driverUnits.stream().noneMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNING
                        || unit.getStatus() == ShipmentUnitStatus.RETURNED
                        || unit.getStatus() == ShipmentUnitStatus.CANCELED);

        return CodCollectionContractResponse.builder()
                .orderId(order.getId())
                .orderCode(order.getOrderCode())
                .fleetDriverId(fleetDriverId)
                .driverUserId(driverUserId)
                .businessUserId(order.getCustomerId())
                .paymentMethod(order.getPaymentMethod())
                .orderStatus(order.getStatus())
                .declaredValue(declaredValue)
                .collectibleValue(collectibleValue)
                .collectionKind(shippingFeeOnly ? "SHIPPING_FEE" : "GOODS")
                .shippingFee(shippingFee)
                .collectionEligible(eligible)
                .handoffRelease(handoffRelease)
                .partialRelease(partialRelease)
                .build();
    }

    /**
     * Phần phí ship tài xế này thu ở điểm giao. Đơn khai giá 0 nên chia theo số
     * kiện như FleetEventListener#driverShare; làm tròn tới đồng vì VietQR chỉ
     * nhận số tiền nguyên.
     */
    private static BigDecimal driverShippingFee(Order order, int driverUnitCount, int totalUnitCount) {
        BigDecimal fee = order.getShippingFee() != null ? order.getShippingFee() : BigDecimal.ZERO;
        if (driverUnitCount < totalUnitCount) {
            fee = fee.multiply(BigDecimal.valueOf(driverUnitCount))
                    .divide(BigDecimal.valueOf(totalUnitCount), 2, RoundingMode.HALF_UP);
        }
        return fee.setScale(0, RoundingMode.HALF_UP);
    }

    private BigDecimal declaredValue(ShipmentUnit unit) {
        return unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                ? unit.getOrderItem().getDeclaredValue()
                : BigDecimal.ZERO;
    }

    private UUID resolveDriverUserId(UUID fleetDriverId) {
        ResponseEntity<Map> response = fleetGateway.driverById(fleetDriverId);
        Object userId = response.getBody() != null ? response.getBody().get("userId") : null;
        if (userId == null) {
            throw new IllegalStateException("Fleet driver has no IAM user mapping: " + fleetDriverId);
        }
        return UUID.fromString(userId.toString());
    }
}
