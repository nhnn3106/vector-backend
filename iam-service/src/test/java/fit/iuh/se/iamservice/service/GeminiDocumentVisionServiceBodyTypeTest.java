package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.response.VehicleRegistrationFields;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.text.Normalizer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class GeminiDocumentVisionServiceBodyTypeTest {

    private final GeminiDocumentVisionService service = new GeminiDocumentVisionService("", "test-model");

    private VehicleRegistrationFields map(String vehicleType, String modelBodyType) throws Exception {
        Class<?> rawClass = Class.forName(
                "fit.iuh.se.iamservice.service.GeminiDocumentVisionService$VehicleRegistrationRawFields");
        Constructor<?> ctor = rawClass.getDeclaredConstructor();
        ctor.setAccessible(true);
        Object raw = ctor.newInstance();
        rawClass.getMethod("setVehicleType", String.class).invoke(raw, vehicleType);
        rawClass.getMethod("setBodyType", String.class).invoke(raw, modelBodyType);
        Method toFields = GeminiDocumentVisionService.class
                .getDeclaredMethod("toVehicleRegistrationFields", rawClass);
        toFields.setAccessible(true);
        return (VehicleRegistrationFields) toFields.invoke(service, raw);
    }

    @Test
    void frozenTruckFromCertificateText() throws Exception {
        VehicleRegistrationFields f = map("Ô tô tải (đông lạnh)", "DONG_LANH");
        assertEquals("DONG_LANH", f.getBodyType());
        assertEquals("FROZEN", f.getRefrigeration());
    }

    @Test
    void insulatedTruckIsChilled() throws Exception {
        VehicleRegistrationFields f = map("Ô tô tải (Bảo ôn)", "BAO_ON");
        assertEquals("BAO_ON", f.getBodyType());
        assertEquals("CHILLED", f.getRefrigeration());
    }

    @Test
    void printedTextOverridesModelLabel() throws Exception {
        // Model mislabels a frozen truck as ordinary — the printed line wins.
        assertEquals("FROZEN", map("Ô tô tải (đông lạnh)", "THUONG").getRefrigeration());
        // Model claims cold-chain for a closed-box truck — no keyword in the text, model label kept.
        assertEquals("NONE", map("Ô tô tải (thùng kín)", "THUONG").getRefrigeration());
    }

    @Test
    void decomposedUnicodeStillMatches() throws Exception {
        String nfd = Normalizer.normalize("Ô tô tải (đông lạnh)", Normalizer.Form.NFD);
        assertEquals("FROZEN", map(nfd, null).getRefrigeration());
    }

    @Test
    void motorbikeAndUnknownHaveNoRefrigeration() throws Exception {
        VehicleRegistrationFields bike = map("Mô tô hai bánh", "THUONG");
        assertEquals("XE_MAY", bike.getBodyType());
        assertNull(bike.getRefrigeration());

        VehicleRegistrationFields unknown = map("", null);
        assertEquals("KHAC", unknown.getBodyType());
        assertNull(unknown.getRefrigeration());
    }
}
