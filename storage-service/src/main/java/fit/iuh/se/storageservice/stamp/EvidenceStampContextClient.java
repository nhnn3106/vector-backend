package fit.iuh.se.storageservice.stamp;

import fit.iuh.se.storageservice.config.HttpClients;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.MissingNode;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * Lấy dữ liệu đóng dấu từ chính các service nguồn, không tin chữ do app gửi lên:
 * tài xế + biển số (fleet), điểm dừng (dispatcher), toạ độ (location-service —
 * nơi cả GPS thật lẫn driver-simulator đều ghi vào, nên bản sim cũng đúng).
 */
@Component
public class EvidenceStampContextClient {

    private final RestClient restClient = RestClient.builder()
            .requestFactory(HttpClients.requestFactory(Duration.ofSeconds(2), Duration.ofSeconds(5)))
            .build();
    private final String fleetServiceUrl;
    private final String dispatcherServiceUrl;
    private final String locationServiceUrl;

    public EvidenceStampContextClient(
            @Value("${app.services.fleet-url:http://fleet-service:8082}") String fleetServiceUrl,
            @Value("${app.services.dispatcher-url:http://dispatcher-service:8086}") String dispatcherServiceUrl,
            @Value("${app.services.location-url:http://location-service:8085}") String locationServiceUrl) {
        this.fleetServiceUrl = fleetServiceUrl;
        this.dispatcherServiceUrl = dispatcherServiceUrl;
        this.locationServiceUrl = locationServiceUrl;
    }

    public record Driver(String id, String fullName, String currentVehicleId) {
    }

    public record Stop(String driverId, String vehicleId, String stopType, String status, String address,
                       String orderCode, List<String> packageCodes) {
    }

    public record Coordinates(double latitude, double longitude) {
    }

    /** Hồ sơ fleet của chính người gọi (token tài xế được chuyển tiếp nguyên vẹn). */
    public Driver driverOfUser(String userId, String authorizationHeader) {
        JsonNode body = get(fleetServiceUrl + "/api/v1/drivers/user/" + userId, authorizationHeader, true);
        JsonNode driver = body.has("data") ? body.path("data") : body;
        String id = text(driver, "id");
        if (id == null) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Không tìm thấy hồ sơ tài xế");
        }
        return new Driver(id, text(driver, "fullName"), text(driver, "currentVehicleId"));
    }

    /** Biển số xe; lỗi thì trả null (chữ "—" trên ảnh) chứ không chặn việc đóng dấu. */
    public String plateNumber(String vehicleId, String authorizationHeader) {
        if (vehicleId == null) {
            return null;
        }
        try {
            JsonNode body = get(fleetServiceUrl + "/api/v1/vehicles/" + vehicleId, authorizationHeader, false);
            JsonNode vehicle = body.has("data") ? body.path("data") : body;
            return text(vehicle, "plateNumber");
        } catch (RuntimeException e) {
            return null;
        }
    }

    public Stop stop(String manifestId, String stopId, String authorizationHeader) {
        JsonNode manifest = get(dispatcherServiceUrl + "/api/v1/manifests/" + manifestId, authorizationHeader, true)
                .path("data");
        for (JsonNode stop : manifest.path("stops")) {
            if (stopId.equals(text(stop, "id"))) {
                List<String> codes = new ArrayList<>();
                for (JsonNode code : stop.path("packageCodes")) {
                    if (code.isString()) {
                        codes.add(code.asString());
                    }
                }
                return new Stop(text(manifest, "driverId"), text(manifest, "vehicleId"), text(stop, "stopType"),
                        text(stop, "status"), text(stop, "address"), text(stop, "orderCode"), codes);
            }
        }
        throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Không tìm thấy điểm dừng trong chuyến");
    }

    /** Vị trí hiện tại location-service đang giữ; null nếu không có hoặc lỗi. */
    public Coordinates currentLocation(String driverId) {
        try {
            JsonNode data = get(locationServiceUrl + "/api/v1/locations/drivers/" + driverId, null, false)
                    .path("data");
            if (!data.path("latitude").isNumber() || !data.path("longitude").isNumber()) {
                return null;
            }
            return new Coordinates(data.path("latitude").asDouble(), data.path("longitude").asDouble());
        } catch (RuntimeException e) {
            return null;
        }
    }

    private JsonNode get(String url, String authorizationHeader, boolean clientErrorIsForbidden) {
        try {
            RestClient.RequestHeadersSpec<?> request = restClient.get().uri(url);
            if (authorizationHeader != null) {
                request = request.header(HttpHeaders.AUTHORIZATION, authorizationHeader);
            }
            JsonNode body = request.retrieve().body(JsonNode.class);
            return body == null ? MissingNode.getInstance() : body;
        } catch (RestClientResponseException e) {
            if (e.getStatusCode().value() == 404) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Không tìm thấy dữ liệu để đóng dấu ảnh");
            }
            if (clientErrorIsForbidden && e.getStatusCode().is4xxClientError()) {
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Không có quyền đóng dấu ảnh này");
            }
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Dịch vụ phụ thuộc đang lỗi");
        } catch (ResponseStatusException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Dịch vụ phụ thuộc không phản hồi");
        }
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.path(field);
        if (value.isMissingNode() || value.isNull()) {
            return null;
        }
        String text = value.asString();
        return text.isBlank() ? null : text;
    }
}
