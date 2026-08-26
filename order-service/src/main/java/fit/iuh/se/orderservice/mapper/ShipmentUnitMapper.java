package fit.iuh.se.orderservice.mapper;

import fit.iuh.se.orderservice.dto.response.ShipmentUnitResponse;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import org.mapstruct.Mapper;
import org.mapstruct.Mapping;

@Mapper(componentModel = "spring")
public interface ShipmentUnitMapper {
    @Mapping(target = "orderItemId", source = "orderItem.id")
    ShipmentUnitResponse toResponse(ShipmentUnit entity);
}
