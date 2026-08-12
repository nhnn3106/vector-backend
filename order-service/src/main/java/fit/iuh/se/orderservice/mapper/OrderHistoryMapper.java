package fit.iuh.se.orderservice.mapper;

import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.entities.OrderHistory;
import org.mapstruct.Mapper;
import org.mapstruct.ReportingPolicy;

import java.util.List;

@Mapper(componentModel = "spring", unmappedTargetPolicy = ReportingPolicy.IGNORE)
public interface OrderHistoryMapper {

    OrderHistoryResponse toResponse(OrderHistory entity);

    List<OrderHistoryResponse> toResponseList(List<OrderHistory> entities);
}
