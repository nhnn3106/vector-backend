package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Tải trọng, kích thước thùng và năng lực lạnh nằm trên loại xe (vehicle_categories),
 * nhưng nhiều xe có thể dùng chung một loại (vd "Demo Van 1,000 kg"). Trước khi ghi
 * thông số của RIÊNG một xe (tài xế khai lại, admin sửa một xe), tách cho xe đó một
 * loại riêng — nếu không, sửa một xe sẽ đổi luôn mọi xe cùng loại.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class VehicleCategoryOwnership {

    private final VehiclesRepository vehiclesRepository;
    private final VehicleCategoryRepository vehicleCategoryRepository;

    /** Loại xe chỉ của {@code vehicle}; tạo bản sao tên {@code namePrefix + biển số} nếu đang dùng chung. */
    public VehicleCategories ownedCategory(Vehicles vehicle, String namePrefix) {
        VehicleCategories current = vehicle.getVehicleCategories();
        if (current == null || current.getId() == null || vehicle.getId() == null
                || vehiclesRepository.countByVehicleCategories_Id(current.getId()) <= 1) {
            return current;
        }
        String name = namePrefix + vehicle.getPlateNumber();
        VehicleCategories copy = vehicleCategoryRepository.findByName(name)
                .orElseGet(() -> VehicleCategories.builder().name(name).build());
        copy.setVehicleType(current.getVehicleType());
        copy.setMaxWeight(current.getMaxWeight());
        copy.setBoxLength(current.getBoxLength());
        copy.setBoxWidth(current.getBoxWidth());
        copy.setBoxHeight(current.getBoxHeight());
        copy.setRefrigeration(current.getRefrigeration());
        copy.setRefrigerationVerified(current.getRefrigerationVerified());
        VehicleCategories saved = vehicleCategoryRepository.save(copy);
        vehicle.setVehicleCategories(saved);
        log.info("Vehicle {} split off shared category \"{}\" into its own \"{}\".",
                vehicle.getPlateNumber(), current.getName(), saved.getName());
        return saved;
    }
}
