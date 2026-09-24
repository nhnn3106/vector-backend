package fit.iuh.se.orderservice.geo;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.entities.OrderContact;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.api.Test;

import java.util.HashSet;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class DistrictLocatorTest {

    private static DistrictLocator locator;

    @BeforeAll
    static void load() throws Exception {
        locator = new DistrictLocator();
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', value = {
            "Chợ Bến Thành         | 10.7725 | 106.6980 | Quận 1              | Thành phố Hồ Chí Minh",
            "Landmark 81           | 10.7950 | 106.7218 | Quận Bình Thạnh     | Thành phố Hồ Chí Minh",
            "Sân bay Tân Sơn Nhất  | 10.8185 | 106.6588 | Quận Tân Bình       | Thành phố Hồ Chí Minh",
            // Quận 2 cũ — phải ra tên sau sáp nhập, không còn "Quận 2".
            "Thảo Điền             | 10.8030 | 106.7340 | Thành phố Thủ Đức   | Thành phố Hồ Chí Minh",
            "Phú Mỹ Hưng           | 10.7290 | 106.7190 | Quận 7              | Thành phố Hồ Chí Minh",
            "Hồ Gươm               | 21.0288 | 105.8525 | Quận Hoàn Kiếm      | Thành phố Hà Nội",
            "Chợ Hàn               | 16.0680 | 108.2240 | Quận Hải Châu       | Thành phố Đà Nẵng",
    })
    void locatesKnownLandmarks(String name, double lat, double lng, String district, String province) {
        DistrictLocator.AdminArea area = locator.locate(lat, lng).orElseThrow(() -> new AssertionError(name + " not found"));
        assertEquals(district, area.district(), name);
        assertEquals(province, area.province(), name);
    }

    @Test
    void outsideVietnamOrMissingCoordinatesYieldNothing() {
        assertTrue(locator.locate(1.3521, 103.8198).isEmpty()); // Singapore
        assertTrue(locator.locate(null, 106.7).isEmpty());
    }

    @Test
    void mapGeoJsonCarriesTheSameNamesTheLookupReturns() throws Exception {
        JsonNode collection = new ObjectMapper().readTree(locator.geoJson());
        assertEquals("FeatureCollection", collection.path("type").asText());
        Set<String> names = new HashSet<>();
        for (JsonNode feature : collection.path("features")) {
            names.add(feature.path("properties").path("district").asText() + "|"
                    + feature.path("properties").path("province").asText());
        }
        DistrictLocator.AdminArea area = locator.locate(10.7725, 106.6980).orElseThrow();
        assertTrue(names.contains(area.district() + "|" + area.province()));
        assertFalse(names.contains("Quận 2|Thành phố Hồ Chí Minh"));
        assertNotNull(locator.geoJsonEtag());
    }

    @Test
    void taggerOverwritesClientValuesWithCoordinateLookup() {
        OrderContact contact = OrderContact.builder()
                .senderLat(10.7290).senderLng(106.7190)
                .receiverLat(10.7725).receiverLng(106.6980)
                .receiverDistrict("Sai Gon").build();

        assertTrue(new OrderAreaTagger(locator).tag(contact));
        assertEquals("Quận 1", contact.getReceiverDistrict());
        assertEquals("Thành phố Hồ Chí Minh", contact.getReceiverProvince());
        assertEquals("Quận 7", contact.getSenderDistrict());
        assertFalse(new OrderAreaTagger(locator).tag(contact), "second pass must be a no-op");
    }
}
