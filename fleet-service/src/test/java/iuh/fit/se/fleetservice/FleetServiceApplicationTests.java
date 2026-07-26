package iuh.fit.se.fleetservice;

import iuh.fit.se.fleetservice.dto.drivers.DriverCreateRequest;
import iuh.fit.se.fleetservice.dto.vehicles.VehicleCreateRequest;
import iuh.fit.se.fleetservice.enums.VehicleType;
import iuh.fit.se.fleetservice.service.DriversService;
import iuh.fit.se.fleetservice.service.VehiclesService;
import org.springframework.beans.factory.annotation.Autowired;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
class FleetServiceApplicationTests {

    @Autowired
    private DriversService driversService;

    @Autowired
    private VehiclesService vehiclesService;

    @Test
    void contextLoads() {
    }

    @Test
    @Transactional
    void assignAndRevokeVehicleKeepsOneToOneConstraint() {
        UUID userId = UUID.randomUUID();

        DriverCreateRequest driverRequest = new DriverCreateRequest();
        driverRequest.setUserId(userId);
        driverRequest.setLicenseNumber("B2-123456");

        var driver = driversService.create(driverRequest);

        VehicleCreateRequest vehicleRequest = new VehicleCreateRequest();
        vehicleRequest.setPlateNumber("51A-12345");
        vehicleRequest.setVehicleType(VehicleType.TRUCK);
        vehicleRequest.setMaxWeight(1500.0);

        var vehicle = vehiclesService.create(vehicleRequest);

        var assignedVehicle = vehiclesService.assignDriver(vehicle.getId(), driver.getId());

        assertThat(assignedVehicle.getCurrentDriverId()).isEqualTo(driver.getId());
        assertThat(driversService.findById(driver.getId()).getCurrentVehicleId()).isEqualTo(vehicle.getId());

        var revokedVehicle = vehiclesService.revokeDriver(vehicle.getId());

        assertThat(revokedVehicle.getCurrentDriverId()).isNull();
        assertThat(driversService.findById(driver.getId()).getCurrentVehicleId()).isNull();
    }

}
