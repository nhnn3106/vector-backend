package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.NationalIdFields;
import fit.iuh.se.iamservice.enums.DocumentType;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** Mỗi ô ảnh giấy tờ phải nhận đúng loại giấy tờ; ảnh sai loại bị chặn và không điền dữ liệu. */
class GeminiDocumentKindTest {

    /** Trả về đúng một JSON do Gemini "đọc" và ghi lại yêu cầu đã gửi. */
    static class FakeGemini extends GeminiDocumentVisionService {
        final String modelJson;
        final List<Map<String, Object>> requests = new ArrayList<>();

        FakeGemini(String modelJson) {
            super("test-key", "m", "");
            this.modelJson = modelJson;
        }

        @Override
        String postToModel(String model, Map<String, Object> requestBody) {
            requests.add(requestBody);
            String escaped = modelJson.replace("\\", "\\\\").replace("\"", "\\\"");
            return "{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"" + escaped + "\"}]}}]}";
        }
    }

    private static MockMultipartFile image() {
        return new MockMultipartFile("file", "a.jpg", "image/jpeg", new byte[]{1, 2, 3});
    }

    @Test
    void licenseImageInNationalIdSlotIsRejectedWithoutFields() {
        FakeGemini svc = new FakeGemini("{\"documentKind\":\"DRIVER_LICENSE\",\"fullName\":\"PHẠM QUANG VINH\"}");
        AuthResponse r = svc.scan(DocumentType.NATIONAL_ID, image());
        assertThat(r.getStatus()).isEqualTo(422);
        assertThat(r.getMessage()).contains("giấy phép lái xe").contains("mặt trước CCCD");
        @SuppressWarnings("unchecked")
        Map<String, Object> data = (Map<String, Object>) r.getData();
        assertThat(data).containsEntry("code", "WRONG_DOCUMENT_TYPE")
                .containsEntry("expected", "NATIONAL_ID_FRONT").containsEntry("detected", "DRIVER_LICENSE");
        assertThat(r.getData()).isNotInstanceOf(NationalIdFields.class);
    }

    @Test
    void nationalIdFrontInRightSlotIsReadNormally() {
        FakeGemini svc = new FakeGemini(
                "{\"documentKind\":\"NATIONAL_ID_FRONT\",\"nationalId\":\"048 091 573 204\",\"fullName\":\"PHẠM QUANG VINH\",\"dateOfBirth\":\"14/03/1991\"}");
        AuthResponse r = svc.scan(DocumentType.NATIONAL_ID, image());
        assertThat(r.getStatus()).isEqualTo(200);
        NationalIdFields f = (NationalIdFields) r.getData();
        assertThat(f.getNationalId()).isEqualTo("048091573204");
        assertThat(f.getFullName()).isEqualTo("PHẠM QUANG VINH");
    }

    @Test
    void frontOfCardInBackSlotIsRejectedAndBackInBackSlotPasses() {
        AuthResponse wrong = new FakeGemini("{\"documentKind\":\"NATIONAL_ID_FRONT\"}").scan(DocumentType.NATIONAL_ID_BACK, image());
        assertThat(wrong.getStatus()).isEqualTo(422);
        assertThat(wrong.getMessage()).contains("mặt trước CCCD").contains("mặt sau CCCD");

        AuthResponse ok = new FakeGemini("{\"documentKind\":\"NATIONAL_ID_BACK\"}").scan(DocumentType.NATIONAL_ID_BACK, image());
        assertThat(ok.getStatus()).isEqualTo(200);
        assertThat(((Map<?, ?>) ok.getData()).size()).isZero();
    }

    @Test
    void notADocumentIsRejected() {
        AuthResponse r = new FakeGemini("{\"documentKind\":\"OTHER\"}").scan(DocumentType.VEHICLE_REGISTRATION, image());
        assertThat(r.getStatus()).isEqualTo(422);
        assertThat(r.getMessage()).startsWith("Ảnh này không phải giấy chứng nhận kiểm định");
    }

    @Test
    void vehicleCertificateInLicenseSlotIsRejected() {
        AuthResponse r = new FakeGemini("{\"documentKind\":\"VEHICLE_REGISTRATION\",\"plateNumber\":\"43C-318.52\"}")
                .scan(DocumentType.DRIVER_LICENSE, image());
        assertThat(r.getStatus()).isEqualTo(422);
        assertThat(r.getMessage()).contains("đăng kiểm").contains("giấy phép lái xe");
    }

    @Test
    void missingKindDoesNotBlockSoAModelGlitchDoesNotRejectGoodPhotos() {
        AuthResponse r = new FakeGemini("{\"fullName\":\"A\",\"dateOfBirth\":\"01/01/1990\",\"licenseNumber\":\"123\",\"licenseClass\":\"B2\",\"issueDate\":\"01/01/2024\",\"expiryDate\":\"01/01/2034\"}")
                .scan(DocumentType.DRIVER_LICENSE, image());
        assertThat(r.getStatus()).isEqualTo(200);
    }

    @Test
    void requestAsksGeminiForDocumentKind() {
        FakeGemini svc = new FakeGemini("{\"documentKind\":\"NATIONAL_ID_BACK\"}");
        svc.scan(DocumentType.NATIONAL_ID_BACK, image());
        String body = svc.requests.get(0).toString();
        assertThat(body).contains("documentKind").contains("required").contains("NATIONAL_ID_BACK");
    }
}
