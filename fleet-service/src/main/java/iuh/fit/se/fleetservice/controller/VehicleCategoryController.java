package iuh.fit.se.fleetservice.controller;

import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryCreateRequest;
import iuh.fit.se.fleetservice.dto.categories.VehicleCategoryUpdateRequest;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.service.VehicleCategoryService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping
@RequiredArgsConstructor
public class VehicleCategoryController {
    private final VehicleCategoryService categoryService;

    @GetMapping
    public ResponseEntity<List<VehicleCategories>> getAllCategories(){
        return ResponseEntity.ok(categoryService.getAllCategories());
    }

    @GetMapping("/{id}")
        public ResponseEntity<VehicleCategories> getCategoryById(@PathVariable UUID id){
        return ResponseEntity.ok(categoryService.getCategoryById(id));
    }

    @PostMapping
    public ResponseEntity<VehicleCategories> createCategory(@Valid @RequestBody VehicleCategoryCreateRequest request){
        VehicleCategories createdCategory = categoryService.createCategory(request);
        return ResponseEntity.status(HttpStatus.CREATED).body(createdCategory);
    }

    @PostMapping("/{id}")
    public ResponseEntity<VehicleCategories> updateCategory(@PathVariable UUID id, @RequestBody VehicleCategoryUpdateRequest request){
        return ResponseEntity.ok(categoryService.updateCategory(request, id));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<String> deleteCategory(@PathVariable UUID id) {
        categoryService.deleteCategory(id);
        return ResponseEntity.ok("Xóa danh mục xe thành công");
    }
}
