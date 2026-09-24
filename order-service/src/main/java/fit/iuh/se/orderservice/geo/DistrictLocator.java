package fit.iuh.se.orderservice.geo;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;

/**
 * Nguồn ranh giới quận/huyện DUY NHẤT của hệ thống: vừa tra quận cho đơn hàng
 * (báo cáo), vừa phục vụ GeoJSON qua /api/v1/geo/districts cho bất kỳ màn hình
 * nào cần vẽ đúng ranh giới đó (hiện chưa trang nào vẽ). Không dùng tên khu vực
 * của Mapbox ("Sai Gon"...) vì đó không phải quận hành chính.
 *
 * Dữ liệu: geoBoundaries VNM ADM2 (2020, CC BY 3.0 IGO) gắn tên có dấu theo
 * danh mục trước sáp nhập 07/2025 — xem scripts/geo/build_districts.py.
 */
@Slf4j
@Component
public class DistrictLocator {

    static final String RESOURCE = "geo/vn-districts.json";

    public record AdminArea(String district, String province) {
    }

    /** Một vùng quận; polygons[i] = {vòng ngoài, lỗ...}, mỗi vòng là mảng phẳng [lng0, lat0, lng1, lat1, ...]. */
    record Region(String district, String province, double minLng, double minLat, double maxLng, double maxLat,
                  List<double[][]> polygons) {
        boolean contains(double lng, double lat) {
            if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) return false;
            for (double[][] polygon : polygons) {
                if (inRing(polygon[0], lng, lat)) {
                    boolean inHole = false;
                    for (int h = 1; h < polygon.length && !inHole; h++) {
                        inHole = inRing(polygon[h], lng, lat);
                    }
                    if (!inHole) return true;
                }
            }
            return false;
        }
    }

    private final List<Region> regions;
    private final byte[] geoJson;
    private final String geoJsonEtag;
    private final String source;

    public DistrictLocator() throws IOException {
        // Boot 4 tự cấu hình Jackson 3; module này dùng Jackson 2 nên tự tạo mapper
        // (giống RabbitMQConfig) thay vì đòi một bean không tồn tại.
        this(new ObjectMapper());
    }

    DistrictLocator(ObjectMapper objectMapper) throws IOException {
        JsonNode root;
        try (InputStream in = new ClassPathResource(RESOURCE).getInputStream()) {
            root = objectMapper.readTree(in);
        }
        this.source = root.path("source").asText();
        this.regions = parseRegions(root.path("districts"));
        this.geoJson = objectMapper.writeValueAsBytes(toFeatureCollection(objectMapper, root.path("districts")));
        this.geoJsonEtag = "\"" + sha256(geoJson).substring(0, 16) + "\"";
        log.info("Loaded {} district regions for geo lookup ({} KB GeoJSON)", regions.size(), geoJson.length / 1024);
    }

    /** Quận/huyện chứa điểm; rỗng khi toạ độ thiếu hoặc nằm ngoài lãnh thổ có dữ liệu. */
    public Optional<AdminArea> locate(Double lat, Double lng) {
        if (lat == null || lng == null || lat.isNaN() || lng.isNaN()) return Optional.empty();
        for (Region region : regions) {
            if (region.contains(lng, lat)) {
                return Optional.of(new AdminArea(region.district(), region.province()));
            }
        }
        return Optional.empty();
    }

    public byte[] geoJson() {
        return geoJson;
    }

    public String geoJsonEtag() {
        return geoJsonEtag;
    }

    public String source() {
        return source;
    }

    private static List<Region> parseRegions(JsonNode districts) {
        List<Region> result = new ArrayList<>(districts.size());
        for (JsonNode district : districts) {
            JsonNode box = district.path("b");
            List<double[][]> polygons = new ArrayList<>();
            for (JsonNode polygon : district.path("g")) {
                double[][] rings = new double[polygon.size()][];
                for (int r = 0; r < polygon.size(); r++) {
                    JsonNode ring = polygon.get(r);
                    double[] flat = new double[ring.size() * 2];
                    for (int i = 0; i < ring.size(); i++) {
                        flat[i * 2] = ring.get(i).get(0).asDouble();
                        flat[i * 2 + 1] = ring.get(i).get(1).asDouble();
                    }
                    rings[r] = flat;
                }
                polygons.add(rings);
            }
            result.add(new Region(district.path("d").asText(), district.path("p").asText(),
                    box.get(0).asDouble(), box.get(1).asDouble(), box.get(2).asDouble(), box.get(3).asDouble(),
                    polygons));
        }
        return List.copyOf(result);
    }

    private static ObjectNode toFeatureCollection(ObjectMapper mapper, JsonNode districts) {
        ObjectNode collection = mapper.createObjectNode();
        collection.put("type", "FeatureCollection");
        ArrayNode features = collection.putArray("features");
        int id = 0;
        for (JsonNode district : districts) {
            ObjectNode feature = features.addObject();
            feature.put("type", "Feature");
            feature.put("id", id++);
            ObjectNode properties = feature.putObject("properties");
            properties.put("district", district.path("d").asText());
            properties.put("province", district.path("p").asText());
            ObjectNode geometry = feature.putObject("geometry");
            geometry.put("type", "MultiPolygon");
            geometry.set("coordinates", district.path("g"));
        }
        return collection;
    }

    /** Ray casting trên vòng phẳng [lng, lat, ...]. */
    static boolean inRing(double[] ring, double x, double y) {
        boolean inside = false;
        int n = ring.length / 2;
        for (int i = 0, j = n - 1; i < n; j = i++) {
            double xi = ring[i * 2], yi = ring[i * 2 + 1];
            double xj = ring[j * 2], yj = ring[j * 2 + 1];
            if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
                inside = !inside;
            }
        }
        return inside;
    }

    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
