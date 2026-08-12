package iuh.fit.se.fleetservice.controller;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import iuh.fit.se.fleetservice.dto.analytics.FleetAnalyticsResponse;
import iuh.fit.se.fleetservice.service.FleetAnalyticsService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/fleet/analytics")
@RequiredArgsConstructor
@Tag(name = "Fleet Analytics", description = "Operational metrics, task progress breakdown, incident statistics, and vehicle/driver utilization analytics.")
public class FleetAnalyticsController {

    private final FleetAnalyticsService fleetAnalyticsService;

    @GetMapping
    @Operation(summary = "Get fleet operational analytics", description = "Retrieve real-time metrics including task status breakdown, active driver/vehicle counts, and incident severity stats.")
    public ResponseEntity<FleetAnalyticsResponse> getAnalytics() {
        return ResponseEntity.ok(fleetAnalyticsService.getAnalytics());
    }
}
