package iuh.fit.se.fleetservice.controller;

import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryCreateRequest;
import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryUpdateRequest;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.service.VehicleCategoryService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/vehicle-categories")
@RequiredArgsConstructor
@Tag(name = "Vehicle Categories", description = "APIs for managing vehicle specifications, dimensions, types, and weight limits.")
public class VehicleCategoryController {
    private final VehicleCategoryService categoryService;

    @GetMapping
    @Operation(summary = "Get all vehicle categories", description = "Retrieve a list of all registered vehicle categories.")
    public ResponseEntity<List<VehicleCategories>> getAllCategories(){
        return ResponseEntity.ok(categoryService.getAllCategories());
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get a vehicle category by ID", description = "Retrieve detailed information of a vehicle category using its unique UUID.")
    public ResponseEntity<VehicleCategories> getCategoryById(@PathVariable UUID id){
        return ResponseEntity.ok(categoryService.getCategoryById(id));
    }

    @PostMapping
    @Operation(summary = "Create a vehicle category", description = "Create a new vehicle category with specified weight limits, box dimensions, and vehicle type.")
    public ResponseEntity<VehicleCategories> createCategory(@Valid @RequestBody VehicleCategoryCreateRequest request){
        VehicleCategories createdCategory = categoryService.createCategory(request);
        return ResponseEntity.status(HttpStatus.CREATED).body(createdCategory);
    }

    @PostMapping("/{id}")
    @Operation(summary = "Update a vehicle category", description = "Update the details (name, dimensions, weight capacity, type) of an existing vehicle category by ID.")
    public ResponseEntity<VehicleCategories> updateCategory(@PathVariable UUID id, @RequestBody VehicleCategoryUpdateRequest request){
        return ResponseEntity.ok(categoryService.updateCategory(request, id));
    }

    @DeleteMapping("/{id}")
    @Operation(summary = "Delete a vehicle category", description = "Remove a vehicle category from the system by ID.")
    public ResponseEntity<String> deleteCategory(@PathVariable UUID id) {
        categoryService.deleteCategory(id);
        return ResponseEntity.ok("Xóa danh mục xe thành công");
    }
}
