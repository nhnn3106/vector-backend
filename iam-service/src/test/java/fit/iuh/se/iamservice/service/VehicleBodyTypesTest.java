package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.util.VehicleBodyTypes;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class VehicleBodyTypesTest {

    @Test
    void motorbikeTextIsRecognised() {
        assertTrue(VehicleBodyTypes.isMotorbike("Mô tô hai bánh"));
        assertTrue(VehicleBodyTypes.isMotorbike("Xe máy"));
        assertTrue(VehicleBodyTypes.isMotorbike("Xe gắn máy"));
        assertTrue(VehicleBodyTypes.isMotorbike("motorbike"));
    }

    @Test
    void trucksAndBlankAreNotMotorbikes() {
        assertFalse(VehicleBodyTypes.isMotorbike("Ô tô tải (thùng kín)"));
        assertFalse(VehicleBodyTypes.isMotorbike("Ô tô tải (đông lạnh)"));
        assertFalse(VehicleBodyTypes.isMotorbike(null));
        assertFalse(VehicleBodyTypes.isMotorbike(""));
    }

    @Test
    void refrigerationMapping() {
        assertEquals("FROZEN", VehicleBodyTypes.refrigerationOf(VehicleBodyTypes.fromText("Ô tô tải (đông lạnh)")));
        assertEquals("CHILLED", VehicleBodyTypes.refrigerationOf(VehicleBodyTypes.fromText("Ô tô tải (bảo ôn)")));
        assertNull(VehicleBodyTypes.fromText("Ô tô tải (thùng kín)"));
        assertNull(VehicleBodyTypes.refrigerationOf(VehicleBodyTypes.XE_MAY));
    }
}
