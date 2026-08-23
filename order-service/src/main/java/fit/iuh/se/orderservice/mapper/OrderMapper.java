package fit.iuh.se.orderservice.mapper;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.request.UpdateOrderRequest;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.entities.Order;
import org.mapstruct.AfterMapping;
import org.mapstruct.Mapper;
import org.mapstruct.MappingTarget;
import org.mapstruct.NullValuePropertyMappingStrategy;
import org.mapstruct.ReportingPolicy;

@Mapper(
        componentModel = "spring",
        uses = {OrderContactMapper.class, OrderItemMapper.class, OrderHistoryMapper.class, ShipmentUnitMapper.class},
        nullValuePropertyMappingStrategy = NullValuePropertyMappingStrategy.IGNORE,
        unmappedTargetPolicy = ReportingPolicy.IGNORE
)
public interface OrderMapper {

    OrderResponse toResponse(Order entity);

    Order toEntity(CreateOrderRequest request);

    void updateEntityFromRequest(UpdateOrderRequest request, @MappingTarget Order entity);

    @AfterMapping
    default void linkRelationships(@MappingTarget Order order) {
        if (order.getItems() != null) {
            order.getItems().forEach(item -> item.setOrder(order));
        }
        if (order.getContact() != null) {
            order.getContact().setOrder(order);
        }
        if (order.getHistories() != null) {
            order.getHistories().forEach(history -> history.setOrder(order));
        }
        if (order.getShipmentUnits() != null) {
            order.getShipmentUnits().forEach(shipmentUnit -> shipmentUnit.setOrder(order));
        }
    }
}
