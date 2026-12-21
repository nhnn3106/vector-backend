package fit.iuh.se.iamservice.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.DriverLicenseFields;
import fit.iuh.se.iamservice.dto.response.NationalIdFields;
import fit.iuh.se.iamservice.dto.response.VehicleRegistrationFields;
import fit.iuh.se.iamservice.enums.DocumentKind;
import fit.iuh.se.iamservice.enums.DocumentType;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Map;

/**
 * Reads Vietnamese citizen ID (CCCD) / driver's license / vehicle inspection
 * certificate photos via Google AI Studio (Gemini) and returns structured
 * fields for the driver-app registration form to pre-fill. Read-only: never
 * persists anything itself. A license or inspection certificate whose printed
 * expiry date has already passed is refused here, so the driver learns about
 * it while still holding the paper rather than after admin review.
 */
@Slf4j
@Service
public class GeminiDocumentVisionService {

    private static final String NATIONAL_ID_PROMPT = """
            Bạn là hệ thống trích xuất dữ liệu từ ảnh MẶT TRƯỚC Căn cước công dân (CCCD) / thẻ Căn cước
            Việt Nam. Đọc ảnh được cung cấp và trả về CHÍNH XÁC các trường theo schema đã cho,
            để chuỗi rỗng ("") cho trường nào không đọc được hoặc không có trên ảnh.
            Không suy đoán, không bịa thêm thông tin không xuất hiện trên ảnh.

            - nationalId: "Số/No." hoặc "Số định danh cá nhân" — chỉ gồm chữ số, bỏ mọi khoảng trắng/dấu chấm.
            - fullName: "Họ và tên/Full name", giữ nguyên dấu tiếng Việt.
            - dateOfBirth: "Ngày sinh/Date of birth", định dạng dd/MM/yyyy.
            """;

    private static final String NATIONAL_ID_BACK_PROMPT = """
            Bạn là hệ thống kiểm tra ảnh giấy tờ. Ảnh được cung cấp phải là MẶT SAU của Căn cước công dân
            (CCCD) / thẻ Căn cước Việt Nam: có mục "Đặc điểm nhân dạng", ngày cấp, chip, hai ô vân tay
            "Ngón trỏ trái / Ngón trỏ phải" và các dòng mã máy đọc ở cuối thẻ. Không có trường nào cần đọc;
            chỉ xác định đúng loại giấy tờ trong ảnh (documentKind).
            """;

    /**
     * Gắn sau prompt từng loại: bắt Gemini luôn khai báo loại giấy tờ THỰC SỰ trong ảnh, để chặn
     * ảnh bỏ nhầm ô (vd. ảnh GPLX tải vào ô CCCD) trước khi điền dữ liệu vào form.
     */
    private static final String DOCUMENT_KIND_INSTRUCTION = """

            Trước hết xác định loại giấy tờ THỰC SỰ có trong ảnh và trả về ở trường documentKind
            (bất kể loại nào được yêu cầu ở trên):
            - NATIONAL_ID_FRONT: mặt trước CCCD / thẻ Căn cước (có số, họ tên, ngày sinh, ảnh chân dung)
            - NATIONAL_ID_BACK: mặt sau CCCD / thẻ Căn cước (đặc điểm nhân dạng, vân tay, chip, mã máy đọc)
            - DRIVER_LICENSE: giấy phép lái xe (GPLX)
            - VEHICLE_REGISTRATION: giấy chứng nhận kiểm định an toàn kỹ thuật và bảo vệ môi trường (đăng kiểm) xe cơ giới
            - OTHER: bất kỳ thứ gì khác, hoặc ảnh không phải giấy tờ, hoặc không nhận ra được
            Nếu loại thực tế KHÔNG phải loại được yêu cầu ở trên, vẫn trả documentKind đúng loại thực tế
            và để trống các trường còn lại. Không đoán documentKind theo loại được yêu cầu.
            """;

    private static final String DRIVER_LICENSE_PROMPT = """
            Bạn là hệ thống trích xuất dữ liệu từ ảnh Giấy phép lái xe (GPLX) Việt Nam.
            Đọc ảnh được cung cấp và trả về CHÍNH XÁC các trường theo schema đã cho,
            để chuỗi rỗng ("") cho trường nào không đọc được hoặc không có trên ảnh.
            Không suy đoán, không bịa thêm thông tin không xuất hiện trên ảnh.
            Định dạng ngày tháng dd/MM/yyyy. Nếu hạn sử dụng ghi "Không thời hạn" thì giữ nguyên chuỗi đó.

            Lưu ý về licenseClass: một GPLX có thể liệt kê NHIỀU hạng (ví dụ thẻ ghi
            cả "B2" và "C", hoặc "A1, A2"). Đọc kỹ toàn bộ mục "Hạng"/"Class" trên
            thẻ — nếu có nhiều hơn một hạng, trả về TẤT CẢ, nối bằng dấu phẩy và
            khoảng trắng theo đúng thứ tự in trên thẻ (ví dụ "B2, C"). Không chỉ lấy
            hạng đầu tiên hoặc hạng in đậm/lớn nhất.
            """;

    private static final String VEHICLE_REGISTRATION_PROMPT = """
            Bạn là hệ thống trích xuất dữ liệu từ ảnh Giấy chứng nhận kiểm định an toàn kỹ thuật
            và bảo vệ môi trường (giấy đăng kiểm) xe cơ giới Việt Nam.
            Đọc ảnh được cung cấp và trả về CHÍNH XÁC các trường theo schema đã cho,
            để trống hoặc null cho trường nào không đọc được hoặc không có trên ảnh.
            Không suy đoán, không bịa thêm thông tin không xuất hiện trên ảnh.

            Lưu ý phân biệt các chỉ số dễ nhầm trên giấy đăng kiểm:
            - maxWeightKg PHẢI lấy đúng "Tải trọng hàng hóa cho phép" (Payload) — KHÔNG lấy
              "Khối lượng bản thân" (tare weight) và KHÔNG lấy "Khối lượng toàn bộ cho phép" (GVW).
              Chỉ lấy phần số, đơn vị kg.
            - boxLengthMm/boxWidthMm/boxHeightMm PHẢI lấy đúng "Kích thước thùng hàng" (lòng thùng
              xe chở hàng) — KHÔNG lấy "Kích thước bao ngoài" (kích thước toàn bộ xe). Giấy đăng
              kiểm in kích thước thùng hàng theo đơn vị mm (Dài x Rộng x Cao) — giữ NGUYÊN đơn vị
              mm như in trên giấy, chỉ chép lại đúng con số, KHÔNG tự quy đổi hay làm tròn sang
              đơn vị khác. Nếu giấy không ghi kích thước thùng hàng riêng (ví dụ xe không phải xe
              tải thùng), để trống.

            Định dạng ngày tháng dd/MM/yyyy. inspectionExpiryDate là "Có hiệu lực đến hết ngày" / "Valid until".
            """;

    private final RestClient restClient;
    private final ObjectMapper objectMapper;
    private final String apiKey;
    /** Model chính đứng đầu, sau đó là các model dự phòng theo thứ tự. */
    private final List<String> models;

    /** Chờ trước khi thử lại cùng model khi Gemini báo quá tải (503/500/429). */
    static final long RETRY_DELAY_MS = 1500;

    public GeminiDocumentVisionService(
            @Value("${app.google.gemini.api-key:}") String apiKey,
            @Value("${app.google.gemini.model:gemini-3.5-flash-lite}") String model,
            @Value("${app.google.gemini.fallback-models:}") String fallbackModels) {
        this.apiKey = apiKey;
        this.models = modelChain(model, fallbackModels);
        // RestClient.create() mặc định không đặt timeout — nếu kết nối tới Gemini
        // bị treo (rớt gói tin, half-open connection) thì request-thread đợi vô
        // thời hạn, không bao giờ vào catch (RestClientException) bên dưới để trả
        // lỗi cho client, và cũng không bao giờ được giải phóng lại vào pool.
        // Ép HTTP/1.1: trên EC2 (trong Docker) yêu cầu kèm ảnh ~100 KB qua HTTP/2 của
        // JDK bị treo tới hết read-timeout, trong khi curl (HTTP/1.1) cùng máy trả lời
        // trong dưới 1 giây.
        HttpClient httpClient = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(15))
                .build();
        JdkClientHttpRequestFactory requestFactory = new JdkClientHttpRequestFactory(httpClient);
        requestFactory.setReadTimeout(Duration.ofSeconds(45));
        this.restClient = RestClient.builder().requestFactory(requestFactory).build();
        this.objectMapper = new ObjectMapper();
    }

    public AuthResponse scan(DocumentType documentType, MultipartFile file) {
        if (apiKey == null || apiKey.isBlank()) {
            log.warn("Document scan requested but app.google.gemini.api-key is not configured.");
            return AuthResponse.builder()
                    .status(503)
                    .message("Tính năng quét giấy tờ bằng AI hiện chưa được cấu hình.")
                    .build();
        }
        if (file == null || file.isEmpty()) {
            return AuthResponse.builder().status(400).message("Vui lòng chọn ảnh để quét.").build();
        }

        try {
            String base64Image = Base64.getEncoder().encodeToString(file.getBytes());
            String mimeType = file.getContentType() != null && !file.getContentType().isBlank()
                    ? file.getContentType() : "image/jpeg";

            Map<String, Object> requestBody = buildGeminiRequest(documentType, base64Image, mimeType);
            String rawResponse = callWithFallback(requestBody);

            JsonNode extracted = objectMapper.readTree(extractModelJson(rawResponse));
            String detectedKind = extracted.path("documentKind").asText("");
            AuthResponse wrongDocument = wrongDocumentResponse(documentType, detectedKind);
            if (wrongDocument != null) {
                log.info("Document scan rejected: expected {} but image looks like {}", documentType, detectedKind);
                return wrongDocument;
            }
            if (extracted instanceof com.fasterxml.jackson.databind.node.ObjectNode object) {
                object.remove("documentKind");
            }
            String extractedJson = objectMapper.writeValueAsString(extracted);
            Object fields = switch (documentType) {
                case NATIONAL_ID -> normalizeNationalId(objectMapper.readValue(extractedJson, NationalIdFields.class));
                case NATIONAL_ID_BACK -> Map.of();
                case DRIVER_LICENSE -> objectMapper.readValue(extractedJson, DriverLicenseFields.class);
                case VEHICLE_REGISTRATION -> toVehicleRegistrationFields(
                        objectMapper.readValue(extractedJson, VehicleRegistrationRawFields.class));
            };

            String expiredMessage = expiredDocumentMessage(fields);
            if (expiredMessage != null) {
                return AuthResponse.builder()
                        .status(422)
                        .message(expiredMessage)
                        .data(fields)
                        .build();
            }

            return AuthResponse.builder()
                    .status(200)
                    .message("Đọc giấy tờ thành công")
                    .data(fields)
                    .build();
        } catch (IOException e) {
            log.error("Failed to read uploaded document image: {}", e.getMessage(), e);
            return AuthResponse.builder().status(400).message("Không đọc được file ảnh đã tải lên.").build();
        } catch (RestClientException e) {
            log.error("Gemini API call failed: {}", e.getMessage(), e);
            return AuthResponse.builder()
                    .status(502)
                    .message("Không gọi được dịch vụ AI đọc giấy tờ, vui lòng thử lại sau.")
                    .build();
        } catch (Exception e) {
            log.error("Failed to parse Gemini response for document scan: {}", e.getMessage(), e);
            return AuthResponse.builder()
                    .status(422)
                    .message("Không đọc rõ được thông tin từ ảnh, vui lòng chụp lại ảnh rõ nét hơn.")
                    .build();
        }
    }

    /**
     * Gemini bản free hay trả 503 "high demand" khi model quá tải phía Google
     * (không phải hết quota của mình). Mỗi model: lỗi quá tải (503/500/429) thì
     * thử lại một lần; vẫn lỗi, hết thời gian chờ, hoặc model không tồn tại (404)
     * thì chuyển sang model dự phòng kế tiếp. Lỗi 4xx khác (ảnh/yêu cầu sai) thì
     * dừng luôn vì đổi model cũng không khác.
     */
    String callWithFallback(Map<String, Object> requestBody) {
        RestClientException last = null;
        for (int i = 0; i < models.size(); i++) {
            String model = models.get(i);
            for (int attempt = 1; attempt <= 2; attempt++) {
                try {
                    String response = postToModel(model, requestBody);
                    if (i > 0 || attempt > 1) {
                        log.info("Gemini scan succeeded with model {} (attempt {})", model, attempt);
                    }
                    return response;
                } catch (RestClientException e) {
                    last = e;
                    if (!isOverloaded(e) && !isTimeout(e) && !isModelMissing(e)) throw e;
                    log.warn("Gemini model {} failed (attempt {}): {}", model, attempt, shortReason(e));
                    // Hết giờ chờ / model không có: thử lại cùng model vô ích, sang model sau.
                    if (attempt == 1 && isOverloaded(e)) {
                        sleep(RETRY_DELAY_MS);
                        continue;
                    }
                    break;
                }
            }
        }
        throw last;
    }

    /** Gửi một yêu cầu tới một model; tách riêng để test thay thế được. */
    String postToModel(String model, Map<String, Object> requestBody) {
        String uri = "https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent?key=%s"
                .formatted(model, apiKey);
        return restClient.post()
                .uri(uri)
                .contentType(MediaType.APPLICATION_JSON)
                .body(requestBody)
                .retrieve()
                .body(String.class);
    }

    void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    List<String> models() {
        return models;
    }

    static List<String> modelChain(String primary, String fallbacks) {
        List<String> chain = new ArrayList<>();
        if (primary != null && !primary.isBlank()) chain.add(primary.trim());
        if (fallbacks != null) {
            Arrays.stream(fallbacks.split(","))
                    .map(String::trim)
                    .filter(m -> !m.isEmpty() && !chain.contains(m))
                    .forEach(chain::add);
        }
        if (chain.isEmpty()) chain.add("gemini-3.5-flash-lite");
        return List.copyOf(chain);
    }

    private static boolean isOverloaded(RestClientException e) {
        return e instanceof HttpServerErrorException
                || e instanceof HttpClientErrorException.TooManyRequests;
    }

    private static boolean isTimeout(RestClientException e) {
        return e instanceof ResourceAccessException;
    }

    private static boolean isModelMissing(RestClientException e) {
        return e instanceof HttpClientErrorException.NotFound;
    }

    private static String shortReason(RestClientException e) {
        String msg = String.valueOf(e.getMessage());
        return msg.length() > 120 ? msg.substring(0, 120) + "…" : msg;
    }

    /**
     * Ảnh tải vào ô này phải đúng loại giấy tờ của ô. Trả 422 kèm data.code = WRONG_DOCUMENT_TYPE
     * (app dùng code để phân biệt với 422 "giấy đã hết hạn"); null nếu đúng loại hoặc Gemini không
     * khai báo loại (không đủ cơ sở để chặn).
     */
    static AuthResponse wrongDocumentResponse(DocumentType documentType, String detectedKindRaw) {
        DocumentKind expected = documentType.expectedKind();
        DocumentKind detected = DocumentKind.parse(detectedKindRaw).orElse(null);
        if (detected == null || detected == expected) {
            return null;
        }
        String message = detected == DocumentKind.OTHER
                ? "Ảnh này không phải " + expected.label() + ". Vui lòng chụp hoặc chọn đúng ảnh " + expected.label() + "."
                : "Ảnh này là " + detected.label() + ", không phải " + expected.label()
                        + ". Vui lòng chọn đúng ảnh " + expected.label() + ".";
        return AuthResponse.builder()
                .status(422)
                .message(message)
                .data(Map.of("code", "WRONG_DOCUMENT_TYPE", "expected", expected.name(), "detected", detected.name()))
                .build();
    }

    /**
     * Thông báo chặn khi hạn GPLX in trên giấy đã qua (theo ngày giờ Việt Nam).
     * Không đọc được hạn thì không chặn ở đây — bước nộp hồ sơ bắt tài xế
     * nhập hạn và kiểm lại.
     */
    static String expiredDocumentMessage(Object fields) {
        LocalDate today = DocumentExpiry.today();
        if (fields instanceof DriverLicenseFields license) {
            return DocumentExpiry.dateOf(license.getExpiryDate())
                    .filter(expiry -> DocumentExpiry.isExpired(expiry, today))
                    .map(expiry -> "Giấy phép lái xe đã hết hạn (hạn đến ngày " + DocumentExpiry.format(expiry) + ")"
                            + ". Vui lòng dùng GPLX còn hạn.")
                    .orElse(null);
        }
        // Giấy đăng kiểm hết hạn không bị chặn: vẫn trả các trường đã đọc để tự điền,
        // app tự cảnh báo từ inspectionExpiryDate.
        return null;
    }

    private static NationalIdFields normalizeNationalId(NationalIdFields fields) {
        if (fields.getNationalId() != null) {
            fields.setNationalId(fields.getNationalId().replaceAll("\\D", ""));
        }
        return fields;
    }

    private String extractModelJson(String rawResponse) throws IOException {
        JsonNode root = objectMapper.readTree(rawResponse);
        String text = root.path("candidates").path(0).path("content").path("parts").path(0).path("text").asText();
        if (text == null || text.isBlank()) {
            throw new IOException("Gemini did not return any content to parse: " + rawResponse);
        }
        return text;
    }

    private Map<String, Object> buildGeminiRequest(DocumentType documentType, String base64Image, String mimeType) {
        String prompt = switch (documentType) {
            case NATIONAL_ID -> NATIONAL_ID_PROMPT;
            case NATIONAL_ID_BACK -> NATIONAL_ID_BACK_PROMPT;
            case DRIVER_LICENSE -> DRIVER_LICENSE_PROMPT;
            case VEHICLE_REGISTRATION -> VEHICLE_REGISTRATION_PROMPT;
        } + DOCUMENT_KIND_INSTRUCTION;

        return Map.of(
                "contents", List.of(Map.of(
                        "parts", List.of(
                                Map.of("text", prompt),
                                Map.of("inline_data", Map.of(
                                        "mime_type", mimeType,
                                        "data", base64Image
                                ))
                        )
                )),
                "generationConfig", Map.of(
                        "responseMimeType", "application/json",
                        "responseSchema", buildResponseSchema(documentType),
                        // Model này mặc định "thinking" không giới hạn trước khi trả lời —
                        // với input chỉ là "say hi" đã mất ~41s. 128 là budget dương nhỏ nhất
                        // chấp nhận được (0 bị Gemini từ chối 400); giảm xuống còn ~9s mà vẫn
                        // đọc đúng nội dung ảnh giấy tờ.
                        "thinkingConfig", Map.of("thinkingBudget", 128)
                )
        );
    }

    private static final Map<String, Object> DOCUMENT_KIND_SCHEMA = Map.of(
            "type", "STRING",
            "enum", List.of("NATIONAL_ID_FRONT", "NATIONAL_ID_BACK", "DRIVER_LICENSE", "VEHICLE_REGISTRATION", "OTHER"));

    private Map<String, Object> buildResponseSchema(DocumentType documentType) {
        Map<String, Object> properties = new java.util.LinkedHashMap<>();
        properties.put("documentKind", DOCUMENT_KIND_SCHEMA);
        switch (documentType) {
            case NATIONAL_ID -> {
                properties.put("nationalId", Map.of("type", "STRING"));
                properties.put("fullName", Map.of("type", "STRING"));
                properties.put("dateOfBirth", Map.of("type", "STRING"));
            }
            case NATIONAL_ID_BACK -> {
                // chỉ cần documentKind
            }
            case DRIVER_LICENSE -> {
                properties.put("fullName", Map.of("type", "STRING"));
                properties.put("dateOfBirth", Map.of("type", "STRING"));
                properties.put("licenseNumber", Map.of("type", "STRING"));
                properties.put("licenseClass", Map.of("type", "STRING"));
                properties.put("issueDate", Map.of("type", "STRING"));
                properties.put("expiryDate", Map.of("type", "STRING"));
            }
            case VEHICLE_REGISTRATION -> {
                properties.put("plateNumber", Map.of("type", "STRING"));
                properties.put("vehicleType", Map.of("type", "STRING"));
                properties.put("brand", Map.of("type", "STRING"));
                properties.put("maxWeightKg", Map.of("type", "NUMBER"));
                properties.put("boxLengthMm", Map.of("type", "NUMBER"));
                properties.put("boxWidthMm", Map.of("type", "NUMBER"));
                properties.put("boxHeightMm", Map.of("type", "NUMBER"));
                properties.put("inspectionExpiryDate", Map.of("type", "STRING"));
                properties.put("ownerName", Map.of("type", "STRING"));
            }
        }
        return Map.of(
                "type", "OBJECT",
                "properties", properties,
                "required", List.of("documentKind")
        );
    }

    /**
     * A cargo box dimension below 20cm or above 1500cm (15m — already longer
     * than the largest container trailers on the road) means either the
     * model misread the mm figure or grabbed the wrong field (e.g. overall
     * vehicle length instead of cargo box length) despite the prompt.
     * Dropping it back to null is safer than silently pre-filling the
     * registration form with a value nobody asked for and few drivers would
     * think to double-check.
     */
    private static final double MIN_PLAUSIBLE_BOX_DIMENSION_CM = 20.0;
    private static final double MAX_PLAUSIBLE_BOX_DIMENSION_CM = 1500.0;

    /**
     * Gemini is asked to only transcribe the mm figure printed on the
     * inspection certificate, never to convert it — dividing by 10 is one
     * deterministic line of Java instead of an LLM arithmetic step that has
     * no way to be verified before it silently corrupts a stored capacity.
     */
    private Double mmToPlausibleCm(Double valueMm) {
        if (valueMm == null) {
            return null;
        }
        double valueCm = valueMm / 10.0;
        if (valueCm < MIN_PLAUSIBLE_BOX_DIMENSION_CM || valueCm > MAX_PLAUSIBLE_BOX_DIMENSION_CM) {
            log.warn("Discarding implausible vehicle box dimension from document scan: {} mm ({} cm).", valueMm, valueCm);
            return null;
        }
        return valueCm;
    }

    private VehicleRegistrationFields toVehicleRegistrationFields(VehicleRegistrationRawFields raw) {
        return VehicleRegistrationFields.builder()
                .plateNumber(raw.getPlateNumber())
                .vehicleType(raw.getVehicleType())
                .brand(raw.getBrand())
                .maxWeightKg(raw.getMaxWeightKg())
                .boxLengthCm(mmToPlausibleCm(raw.getBoxLengthMm()))
                .boxWidthCm(mmToPlausibleCm(raw.getBoxWidthMm()))
                .boxHeightCm(mmToPlausibleCm(raw.getBoxHeightMm()))
                .inspectionExpiryDate(raw.getInspectionExpiryDate())
                .ownerName(raw.getOwnerName())
                .build();
    }

    /**
     * Internal-only mirror of {@link VehicleRegistrationFields} used solely
     * to deserialize Gemini's response, where box dimensions stay in the mm
     * unit actually printed on the certificate. Never returned to a client —
     * {@link #toVehicleRegistrationFields} converts it to the cm-based public
     * contract the driver-app expects.
     */
    @lombok.Getter
    @lombok.Setter
    @lombok.NoArgsConstructor
    private static class VehicleRegistrationRawFields {
        private String plateNumber;
        private String vehicleType;
        private String brand;
        private Double maxWeightKg;
        private Double boxLengthMm;
        private Double boxWidthMm;
        private Double boxHeightMm;
        private String inspectionExpiryDate;
        private String ownerName;
    }
}
