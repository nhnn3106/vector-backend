package iuh.fit.se.fleetservice.config;

import iuh.fit.se.fleetservice.dto.event.DriverUserCreatedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.VehicleStatus;
import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Development-only Fleet data created from IAM's normal driver projection event.
 * It never creates IAM identities and is disabled unless SEED_DEMO_DATA is true.
 */
@Slf4j
@Component
@RequiredArgsConstructor
@ConditionalOnProperty(name = "app.seed.demo-data", havingValue = "true")
public class DemoFleetFixture {

    private static final Pattern DEMO_DRIVER_EMAIL = Pattern.compile("^driver(0[1-5])@vector\\.test$");
    private static final String VAN_CATEGORY_NAME = "Demo Van 1,000 kg";
    private static final String TRUCK_CATEGORY_NAME = "Demo Truck 3,000 kg";
    /** Xe đông lạnh đã duyệt cho driver05 — để luồng hàng lạnh có xe thử ngay sau khi seed. */
    private static final String REEFER_CATEGORY_NAME = "Demo Reefer 3,000 kg";
    private static final int REEFER_DRIVER_NUMBER = 5;

    private final DriversRepository driversRepository;
    private final VehiclesRepository vehiclesRepository;
    private final VehicleCategoryRepository vehicleCategoryRepository;

    public void ensureVehicleForDemoDriver(DriverUserCreatedEvent event, Drivers driver) {
        Matcher matcher = DEMO_DRIVER_EMAIL.matcher(event.getEmail());
        if (!matcher.matches()) {
            return;
        }

        int driverNumber = Integer.parseInt(matcher.group(1));
        boolean useTruck = driverNumber >= 4;
        VehicleCategories category = driverNumber == REEFER_DRIVER_NUMBER ? ensureReeferCategory() : ensureCategory(useTruck);
        String plateNumber = "51D-DEMO-%02d".formatted(driverNumber);

        Vehicles vehicle = vehiclesRepository.findByPlateNumber(plateNumber)
                .orElseGet(() -> Vehicles.builder().plateNumber(plateNumber).build());
        vehicle.setBrand(useTruck ? "Hino" : "Toyota");
        vehicle.setColor(useTruck ? "WHITE" : "SILVER");
        vehicle.setVehicleCategories(category);
        vehicle.setInspectionExpiryDate(LocalDate.of(2030, 12, 31));
        vehicle.setStatus(VehicleStatus.ACTIVE);
        vehicle.setCurrentDriverId(driver.getId());
        Vehicles savedVehicle = vehiclesRepository.save(vehicle);

        driver.setCurrentVehicleId(savedVehicle.getId());
        driver.setStatus(DriverStatus.AVAILABLE);
        driversRepository.save(driver);
        log.info("Prepared demo vehicle {} for Fleet driver {}", savedVehicle.getPlateNumber(), driver.getId());
    }

    private VehicleCategories ensureReeferCategory() {
        return vehicleCategoryRepository.findByName(REEFER_CATEGORY_NAME).orElseGet(() ->
                vehicleCategoryRepository.save(VehicleCategories.builder()
                        .name(REEFER_CATEGORY_NAME)
                        .vehicleType(VehicleType.TRUCK)
                        .maxWeight(3_000D)
                        .boxLength(500D)
                        .boxWidth(220D)
                        .boxHeight(220D)
                        .refrigeration(Refrigeration.FROZEN)
                        .refrigerationVerified(true)
                        .build())
        );
    }

    private VehicleCategories ensureCategory(boolean useTruck) {
        String categoryName = useTruck ? TRUCK_CATEGORY_NAME : VAN_CATEGORY_NAME;
        return vehicleCategoryRepository.findByName(categoryName).orElseGet(() ->
                vehicleCategoryRepository.save(VehicleCategories.builder()
                        .name(categoryName)
                        .vehicleType(useTruck ? VehicleType.TRUCK : VehicleType.VAN)
                        .maxWeight(useTruck ? 3_000D : 1_000D)
                        .boxLength(useTruck ? 500D : 300D)
                        .boxWidth(useTruck ? 220D : 160D)
                        .boxHeight(useTruck ? 220D : 160D)
                        .build())
        );
    }
}
