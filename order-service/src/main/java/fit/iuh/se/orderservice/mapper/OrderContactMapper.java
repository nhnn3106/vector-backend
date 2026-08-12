package fit.iuh.se.orderservice.mapper;

import fit.iuh.se.orderservice.dto.request.CreateOrderContactRequest;
import fit.iuh.se.orderservice.dto.response.OrderContactResponse;
import fit.iuh.se.orderservice.entities.OrderContact;
import org.mapstruct.Mapper;
import org.mapstruct.MappingTarget;
import org.mapstruct.NullValuePropertyMappingStrategy;
import org.mapstruct.ReportingPolicy;

@Mapper(
        componentModel = "spring",
        nullValuePropertyMappingStrategy = NullValuePropertyMappingStrategy.IGNORE,
        unmappedTargetPolicy = ReportingPolicy.IGNORE
)
public interface OrderContactMapper {

    OrderContactResponse toResponse(OrderContact entity);

    OrderContact toEntity(CreateOrderContactRequest request);

    void updateEntityFromRequest(CreateOrderContactRequest request, @MappingTarget OrderContact entity);
}
