package fit.iuh.se.iamservice.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.DriverLicenseFields;
import fit.iuh.se.iamservice.dto.response.VehicleRegistrationFields;
import fit.iuh.se.iamservice.enums.DocumentType;
import fit.iuh.se.iamservice.util.VehicleBodyTypes;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Map;

/**
 * Reads Vietnamese driver's license / vehicle inspection certificate photos
 * via Google AI Studio (Gemini) and returns structured fields for the
 * driver-app registration form to pre-fill. Read-only: never persists
 * anything itself.
 */
@Slf4j
@Service
public class GeminiDocumentVisionService {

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

            Loại phương tiện và loại thùng:
            - vehicleType: chép NGUYÊN VĂN dòng "Loại phương tiện" (Type) in trên giấy, kể cả phần
              trong ngoặc, ví dụ "Ô tô tải (đông lạnh)", "Ô tô tải (thùng kín)", "Ô tô tải (bảo ôn)".
              Không viết lại, không rút gọn, không dịch.
            - bodyType: phân loại CHỈ dựa trên chữ ở dòng "Loại phương tiện" vừa đọc — KHÔNG suy
              đoán từ hình dáng, màu sắc hay ảnh chụp thùng xe:
              * DONG_LANH: có chữ "đông lạnh".
              * BAO_ON: có chữ "bảo ôn" (thùng cách nhiệt / làm mát) và KHÔNG có "đông lạnh".
              * THUONG: ô tô tải/van chở hàng không thuộc hai loại trên (thùng kín, có mui,
                mui bạt, thùng lửng, tải van...).
              * XE_MAY: mô tô, xe máy, xe gắn máy.
              * KHAC: không đọc được dòng "Loại phương tiện", hoặc là loại xe khác (ô tô con,
                xe khách, xe chuyên dùng không chở hàng, đầu kéo...).

            Định dạng ngày tháng dd/MM/yyyy.
            """;

    private final RestClient restClient;
    private final ObjectMapper objectMapper;
    private final String apiKey;
    private final String model;

    public GeminiDocumentVisionService(
            @Value("${app.google.gemini.api-key:}") String apiKey,
            @Value("${app.google.gemini.model:gemini-3.1-flash-lite}") String model) {
        this.apiKey = apiKey;
        this.model = model;
        // RestClient.create() mặc định không đặt timeout — nếu kết nối tới Gemini
        // bị treo (rớt gói tin, half-open connection) thì request-thread đợi vô
        // thời hạn, không bao giờ vào catch (RestClientException) bên dưới để trả
        // lỗi cho client, và cũng không bao giờ được giải phóng lại vào pool.
        HttpClient httpClient = HttpClient.newBuilder()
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
            String uri = "https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent?key=%s"
                    .formatted(model, apiKey);

            String rawResponse = restClient.post()
                    .uri(uri)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(requestBody)
                    .retrieve()
                    .body(String.class);

            String extractedJson = extractModelJson(rawResponse);
            Object fields = switch (documentType) {
                case DRIVER_LICENSE -> objectMapper.readValue(extractedJson, DriverLicenseFields.class);
                case VEHICLE_REGISTRATION -> toVehicleRegistrationFields(
                        objectMapper.readValue(extractedJson, VehicleRegistrationRawFields.class));
            };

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

    private String extractModelJson(String rawResponse) throws IOException {
        JsonNode root = objectMapper.readTree(rawResponse);
        String text = root.path("candidates").path(0).path("content").path("parts").path(0).path("text").asText();
        if (text == null || text.isBlank()) {
            throw new IOException("Gemini did not return any content to parse: " + rawResponse);
        }
        return text;
    }

    private Map<String, Object> buildGeminiRequest(DocumentType documentType, String base64Image, String mimeType) {
        String prompt = documentType == DocumentType.DRIVER_LICENSE
                ? DRIVER_LICENSE_PROMPT : VEHICLE_REGISTRATION_PROMPT;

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

    private Map<String, Object> buildResponseSchema(DocumentType documentType) {
        if (documentType == DocumentType.DRIVER_LICENSE) {
            return Map.of(
                    "type", "OBJECT",
                    "properties", Map.of(
                            "fullName", Map.of("type", "STRING"),
                            "dateOfBirth", Map.of("type", "STRING"),
                            "licenseNumber", Map.of("type", "STRING"),
                            "licenseClass", Map.of("type", "STRING"),
                            "issueDate", Map.of("type", "STRING"),
                            "expiryDate", Map.of("type", "STRING")
                    )
            );
        }
        return Map.of(
                "type", "OBJECT",
                "properties", Map.ofEntries(
                        Map.entry("plateNumber", Map.of("type", "STRING")),
                        Map.entry("vehicleType", Map.of("type", "STRING")),
                        Map.entry("bodyType", Map.of(
                                "type", "STRING",
                                "format", "enum",
                                "enum", List.of("THUONG", "BAO_ON", "DONG_LANH", "XE_MAY", "KHAC"))),
                        Map.entry("brand", Map.of("type", "STRING")),
                        Map.entry("maxWeightKg", Map.of("type", "NUMBER")),
                        Map.entry("boxLengthMm", Map.of("type", "NUMBER")),
                        Map.entry("boxWidthMm", Map.of("type", "NUMBER")),
                        Map.entry("boxHeightMm", Map.of("type", "NUMBER")),
                        Map.entry("inspectionExpiryDate", Map.of("type", "STRING")),
                        Map.entry("ownerName", Map.of("type", "STRING"))
                )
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

    /**
     * The model's bodyType is only a fallback: when the transcribed "Loại
     * phương tiện" line itself names the box type, that printed text wins, so
     * a misclassification can never turn an ordinary truck into a cold-chain
     * one (or the reverse) while the certificate says otherwise.
     */
    private String resolveBodyType(String vehicleType, String modelBodyType) {
        String fromText = VehicleBodyTypes.fromText(vehicleType);
        if (fromText != null) {
            if (modelBodyType != null && !modelBodyType.equals(fromText)) {
                log.warn("Document scan bodyType mismatch: model said {} but vehicleType text \"{}\" means {}.",
                        modelBodyType, vehicleType, fromText);
            }
            return fromText;
        }
        return modelBodyType == null || modelBodyType.isBlank() ? VehicleBodyTypes.KHAC : modelBodyType;
    }

    private VehicleRegistrationFields toVehicleRegistrationFields(VehicleRegistrationRawFields raw) {
        String bodyType = resolveBodyType(raw.getVehicleType(), raw.getBodyType());
        return VehicleRegistrationFields.builder()
                .plateNumber(raw.getPlateNumber())
                .vehicleType(raw.getVehicleType())
                .bodyType(bodyType)
                .refrigeration(VehicleBodyTypes.refrigerationOf(bodyType))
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
        private String bodyType;
        private String brand;
        private Double maxWeightKg;
        private Double boxLengthMm;
        private Double boxWidthMm;
        private Double boxHeightMm;
        private String inspectionExpiryDate;
        private String ownerName;
    }
}
