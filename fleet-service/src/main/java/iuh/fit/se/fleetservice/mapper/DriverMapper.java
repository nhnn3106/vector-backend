package iuh.fit.se.fleetservice.mapper;

import iuh.fit.se.fleetservice.dto.drivers.DriverCreateRequest;
import iuh.fit.se.fleetservice.dto.drivers.DriverResponse;
import iuh.fit.se.fleetservice.dto.drivers.DriverUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import org.mapstruct.*;

import java.util.List;

@Mapper(componentModel = "spring", nullValuePropertyMappingStrategy = NullValuePropertyMappingStrategy.IGNORE)
public interface DriverMapper {

    DriverResponse toResponse(Drivers driver);

    List<DriverResponse> toResponseList(List<Drivers> drivers);

    @Mapping(target = "id", ignore = true)
    @Mapping(target = "currentVehicleId", ignore = true)
    @Mapping(target = "status", ignore = true)
    Drivers toEntity(DriverCreateRequest request);

    @Mapping(target = "id", ignore = true)
    @Mapping(target = "userId", ignore = true)
    @Mapping(target = "currentVehicleId", ignore = true)
    @Mapping(target = "status", ignore = true)
    void updateEntityFromRequest(DriverUpdateRequest request, @MappingTarget Drivers driver);
}
