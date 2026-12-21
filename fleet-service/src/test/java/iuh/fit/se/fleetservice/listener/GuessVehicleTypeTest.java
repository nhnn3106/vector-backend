package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.enums.VehicleType;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

/** Ánh xạ chữ loại xe (Gemini đọc từ giấy đăng kiểm / tài xế tự khai) sang TRUCK/VAN. */
class GuessVehicleTypeTest {

    @Test
    void truckTexts() {
        assertEquals(VehicleType.TRUCK, UserEventListener.guessVehicleType("Ô tô tải (có mui)"));
        assertEquals(VehicleType.TRUCK, UserEventListener.guessVehicleType("Ô tô tải (thùng kín)"));
        assertEquals(VehicleType.TRUCK, UserEventListener.guessVehicleType("Ô tô tải (thùng mui bạt)"));
        assertEquals(VehicleType.TRUCK, UserEventListener.guessVehicleType("Ô tô tải đông lạnh"));
        assertEquals(VehicleType.TRUCK, UserEventListener.guessVehicleType("Xe vận tải"));
        assertEquals(VehicleType.TRUCK, UserEventListener.guessVehicleType("Truck"));
    }

    @Test
    void vanTexts() {
        assertEquals(VehicleType.VAN, UserEventListener.guessVehicleType("Ô tô van"));
        assertEquals(VehicleType.VAN, UserEventListener.guessVehicleType("Xe tải van 1.000 kg"));
        assertEquals(VehicleType.VAN, UserEventListener.guessVehicleType("Ô tô bán tải"));
        assertEquals(VehicleType.VAN, UserEventListener.guessVehicleType("Xe bán tải (pick-up)"));
    }

    @Test
    void decomposedUnicodeIsNormalised() {
        assertEquals(VehicleType.TRUCK, UserEventListener.guessVehicleType("O\u0302 to\u0302 ta\u0309i"));
        assertEquals(VehicleType.VAN, UserEventListener.guessVehicleType("O\u0302 to\u0302 ba\u0301n ta\u0309i"));
    }

    @Test
    void unknownOrBlankReturnsNull() {
        assertNull(UserEventListener.guessVehicleType("Ô tô chuyên dùng"));
        assertNull(UserEventListener.guessVehicleType("Advance"));
        assertNull(UserEventListener.guessVehicleType("  "));
        assertNull(UserEventListener.guessVehicleType(null));
    }
}
