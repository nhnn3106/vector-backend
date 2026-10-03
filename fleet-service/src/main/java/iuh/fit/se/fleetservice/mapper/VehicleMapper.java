package iuh.fit.se.fleetservice.mapper;

import iuh.fit.se.fleetservice.dto.vehicles.VehicleCreateRequest;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleResponse;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleUpdateRequest;
import iuh.fit.se.fleetservice.entity.Vehicles;
import org.mapstruct.*;

import java.util.List;

@Mapper(componentModel = "spring", nullValuePropertyMappingStrategy = NullValuePropertyMappingStrategy.IGNORE)
public interface VehicleMapper {

    @Mapping(target = "vehicleType", source = "vehicleCategories.vehicleType")
    @Mapping(target = "maxWeight", source = "vehicleCategories.maxWeight")
    @Mapping(target = "boxLength", source = "vehicleCategories.boxLength")
    @Mapping(target = "boxWidth", source = "vehicleCategories.boxWidth")
    @Mapping(target = "boxHeight", source = "vehicleCategories.boxHeight")
    @Mapping(target = "refrigeration", source = "vehicleCategories.refrigeration")
    @Mapping(target = "refrigerationVerified", source = "vehicleCategories.refrigerationVerified")
    VehicleResponse toResponse(Vehicles vehicle);

    List<VehicleResponse> toResponseList(List<Vehicles> vehicles);

    @Mapping(target = "id", ignore = true)
    @Mapping(target = "currentDriverId", ignore = true)
    @Mapping(target = "vehicleCategories", ignore = true)
    @Mapping(target = "status", ignore = true)
    Vehicles toEntity(VehicleCreateRequest request);

    @Mapping(target = "id", ignore = true)
    @Mapping(target = "currentDriverId", ignore = true)
    @Mapping(target = "vehicleCategories", ignore = true)
    @Mapping(target = "status", ignore = true)
    void updateEntityFromRequest(VehicleUpdateRequest request, @MappingTarget Vehicles vehicle);
}
