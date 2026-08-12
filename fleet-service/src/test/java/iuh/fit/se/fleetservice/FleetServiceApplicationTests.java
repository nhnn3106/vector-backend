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



}
