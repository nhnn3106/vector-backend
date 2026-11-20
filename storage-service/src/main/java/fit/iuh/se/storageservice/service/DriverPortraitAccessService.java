package fit.iuh.se.storageservice.service;

import fit.iuh.se.storageservice.config.HttpClients;
import tools.jackson.databind.JsonNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.server.ResponseStatusException;

import java.time.Duration;
import java.util.Collection;

/**
 * Cấp link xem ảnh chân dung tài xế. Bucket private nên không thể gắn thẳng URL S3;
 * và ảnh chỉ được lộ cho đúng người cần thấy:
 * - Admin/điều phối viên: mọi tài xế.
 * - Tài khoản khác (doanh nghiệp): chỉ tài xế đang được gán cho một đơn của chính họ.
 *
 * Quyền sở hữu đơn do order-service tự kiểm (gọi bằng chính token của người dùng),
 * nên storage không phải biết luật chủ đơn.
 */
@Service
public class DriverPortraitAccessService {

    private static final String PORTRAIT_KEY_PREFIX = "driver-portraits/";

    private final RestClient restClient = RestClient.builder()
            .requestFactory(HttpClients.requestFactory(Duration.ofSeconds(2), Duration.ofSeconds(5)))
            .build();
    private final S3Service s3Service;
    private final String orderServiceUrl;
    private final String fleetServiceUrl;

    public DriverPortraitAccessService(
            S3Service s3Service,
            @Value("${app.services.order-url:http://order-service:8083}") String orderServiceUrl,
            @Value("${app.services.fleet-url:http://fleet-service:8082}") String fleetServiceUrl) {
        this.s3Service = s3Service;
        this.orderServiceUrl = orderServiceUrl;
        this.fleetServiceUrl = fleetServiceUrl;
    }

    public String viewUrl(String driverId, String orderId, String authorizationHeader, Collection<String> roles) {
        boolean staff = roles.contains("ROLE_SUPER_ADMIN");
        if (!staff) {
            if (orderId == null || orderId.isBlank()) {
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Cần mã đơn hàng để xem ảnh tài xế");
            }
            JsonNode order = get(orderServiceUrl + "/api/v1/orders/" + orderId, authorizationHeader).path("data");
            if (!isDriverAssigned(order, driverId)) {
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Tài xế không thuộc đơn hàng này");
            }
        }

        String avatarUrl = get(fleetServiceUrl + "/api/v1/drivers/" + driverId, authorizationHeader)
                .path("avatarUrl").asText("");
        if (avatarUrl.isBlank()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Tài xế chưa có ảnh chân dung");
        }
        try {
            return s3Service.generateViewUrl(avatarUrl, PORTRAIT_KEY_PREFIX);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Ảnh chân dung không hợp lệ");
        }
    }

    /** Tài xế được gán cho đơn: order.driverId, shipmentUnits[].driverId hoặc histories[].driverId. */
    private static boolean isDriverAssigned(JsonNode order, String driverId) {
        if (driverId.equals(order.path("driverId").asText())) {
            return true;
        }
        for (String field : new String[]{"shipmentUnits", "histories"}) {
            for (JsonNode item : order.path(field)) {
                if (driverId.equals(item.path("driverId").asText())) {
                    return true;
                }
            }
        }
        return false;
    }

    private JsonNode get(String url, String authorizationHeader) {
        try {
            JsonNode body = restClient.get()
                    .uri(url)
                    .header(HttpHeaders.AUTHORIZATION, authorizationHeader)
                    .retrieve()
                    .body(JsonNode.class);
            return body == null ? tools.jackson.databind.node.MissingNode.getInstance() : body;
        } catch (RestClientResponseException e) {
            // 403/404 từ order-service = không phải đơn của người gọi.
            throw new ResponseStatusException(
                    e.getStatusCode().is4xxClientError() ? HttpStatus.FORBIDDEN : HttpStatus.BAD_GATEWAY,
                    "Không kiểm tra được quyền xem ảnh tài xế");
        }
    }
}
