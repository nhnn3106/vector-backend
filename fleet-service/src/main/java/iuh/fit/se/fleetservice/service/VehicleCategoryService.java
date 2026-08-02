package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryCreateRequest;
import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryUpdateRequest;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.UUID;

@Service
public interface VehicleCategoryService{
    List<VehicleCategories> getAllCategories();
    VehicleCategories getCategoryById(UUID id);
    VehicleCategories createCategory(VehicleCategoryCreateRequest request);
    VehicleCategories updateCategory(VehicleCategoryUpdateRequest request, UUID id);
    void deleteCategory(UUID id);

}
