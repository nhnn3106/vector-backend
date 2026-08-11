package fit.iuh.se.orderservice.mapper;

import fit.iuh.se.orderservice.dto.request.CreateOrderItemRequest;
import fit.iuh.se.orderservice.dto.response.OrderItemResponse;
import fit.iuh.se.orderservice.entities.OrderItem;
import org.mapstruct.Mapper;
import org.mapstruct.NullValuePropertyMappingStrategy;
import org.mapstruct.ReportingPolicy;

import java.util.List;

@Mapper(
        componentModel = "spring",
        nullValuePropertyMappingStrategy = NullValuePropertyMappingStrategy.IGNORE,
        unmappedTargetPolicy = ReportingPolicy.IGNORE
)
public interface OrderItemMapper {

    OrderItemResponse toResponse(OrderItem entity);

    OrderItem toEntity(CreateOrderItemRequest request);

    List<OrderItemResponse> toResponseList(List<OrderItem> entities);

    List<OrderItem> toEntityList(List<CreateOrderItemRequest> requests);
}
