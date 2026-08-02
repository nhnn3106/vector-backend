package iuh.fit.se.fleetservice.service.impl;

import java.util.List;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryCreateRequest;
import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryUpdateRequest;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.service.VehicleCategoryService;
import lombok.RequiredArgsConstructor;


@Service
@RequiredArgsConstructor
public class VehicleCategoryImpl implements VehicleCategoryService {
    private final VehicleCategoryRepository  repository;
    @Override
    public List<VehicleCategories> getAllCategories() {
        return repository.findAll();
    }

    @Override
    public VehicleCategories getCategoryById(UUID id) {
        return repository.findById(id).orElseThrow(() -> new RuntimeException("Cant find vehicle category by id: " + id));
    }

    @Override
    @Transactional
    public VehicleCategories createCategory(VehicleCategoryCreateRequest request) {
        if(repository.existsByName(request.getName())){
            throw new RuntimeException("Category name existed!");
        }

        VehicleCategories vehicleCategories = VehicleCategories.builder()
                .name(request.getName())
                .vehicleType(request.getVehicleType())
                .maxWeight(request.getMaxWeight())
                .boxHeight(request.getBoxHeight())
                .boxWidth(request.getBoxWidth())
                .boxLength(request.getBoxLength())
                .build();

        return repository.save(vehicleCategories);
    }

    @Override
    @Transactional
    public VehicleCategories updateCategory(VehicleCategoryUpdateRequest request, UUID id) {
        VehicleCategories categories = getCategoryById(id);
        if(request.getName() != null && !request.getName().equals(categories.getName())){
            if(repository.existsByName(request.getName())){
                throw new RuntimeException("Category name existed!");
            }
            categories.setName(request.getName());
        }
        if(request.getVehicleType() != null)  categories.setVehicleType(request.getVehicleType());
        if(request.getBoxHeight() != null)  categories.setBoxHeight(request.getBoxHeight());
        if(request.getMaxWeight() != null)  categories.setMaxWeight(request.getMaxWeight());
        if(request.getBoxLength() != null)  categories.setBoxLength(request.getBoxLength());
        if(request.getBoxWidth() != null)  categories.setBoxWidth(request.getBoxWidth());

        return repository.save(categories);
    }

    @Override
    @Transactional
    public void deleteCategory(UUID id) {
        VehicleCategories category = getCategoryById(id);
        // Lưu ý: Trong thực tế, bạn cần check xem có xe (Vehicles) nào đang dùng category này không
        // trước khi cho phép xóa để tránh lỗi khóa ngoại (Foreign Key Constraint).
        repository.delete(category);
    }
}
