package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.request.DriverRatingRequest;
import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.DriverRatingResponse;
import fit.iuh.se.orderservice.service.DriverRatingService;
import fit.iuh.se.orderservice.service.FleetDriverResolver;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@Tag(name = "Driver ratings", description = "Doanh nghiệp chấm sao tài xế theo từng đơn đã giao")
@RestController
@RequestMapping("/api/v1/ratings")
@RequiredArgsConstructor
public class DriverRatingController {
    private final DriverRatingService ratingService;
    private final FleetDriverResolver fleetDriverResolver;

    @Operation(summary = "Chấm hoặc sửa sao cho một tài xế của đơn đã giao")
    @PutMapping("/orders/{orderId}/drivers/{driverId}")
    public ResponseEntity<ApiResponse<DriverRatingResponse>> rate(
            @PathVariable UUID orderId,
            @PathVariable UUID driverId,
            @Valid @RequestBody DriverRatingRequest request,
            Authentication authentication) {
        DriverRatingResponse response = ratingService.rate(
                orderId, driverId, CallerIdentity.userId(authentication), request);
        return ResponseEntity.ok(ApiResponse.success("Đã lưu đánh giá", response));
    }

    @Operation(summary = "Đánh giá trên các đơn của doanh nghiệp đang đăng nhập")
    @GetMapping
    public ResponseEntity<ApiResponse<List<DriverRatingResponse>>> listForBusiness(
            @RequestParam(required = false) List<UUID> orderIds,
            Authentication authentication) {
        return ResponseEntity.ok(ApiResponse.success(
                ratingService.listForBusiness(orderIds, CallerIdentity.userId(authentication))));
    }

    @Operation(summary = "Đánh giá tài xế đang đăng nhập nhận được")
    @GetMapping("/drivers/me")
    public ResponseEntity<ApiResponse<List<DriverRatingResponse>>> listForDriver(
            @RequestParam(required = false) List<UUID> orderIds,
            Authentication authentication) {
        UUID fleetDriverId = fleetDriverResolver.resolveFleetDriverId(CallerIdentity.userId(authentication));
        return ResponseEntity.ok(ApiResponse.success(ratingService.listForDriver(fleetDriverId, orderIds)));
    }
}
