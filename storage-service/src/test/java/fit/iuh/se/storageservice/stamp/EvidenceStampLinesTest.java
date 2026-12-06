package fit.iuh.se.storageservice.stamp;

import fit.iuh.se.storageservice.service.S3Service;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import java.time.Instant;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EvidenceStampLinesTest {

    private static final Instant AT = Instant.parse("2026-12-06T07:32:05Z");

    @Test
    void dungThuTuVaGioVietNam() {
        List<String> lines = EvidenceStampLines.build(new EvidenceStampLines.Info(
                "PICKUP", false, AT, 10.77689, 106.70081, "12 Nguyễn Huệ, Quận 1",
                List.of("ORD-12-P001", "ORD-12-P002"), "ORD-12", "Nguyễn Văn A", "51C-123.45"));

        assertEquals(List.of(
                "Lấy hàng lúc 14:32:05 06/12/2026",
                "Toạ độ: 10.776890, 106.700810",
                "Địa chỉ: 12 Nguyễn Huệ, Quận 1",
                "Mã đơn-kiện: ORD-12-P001, ORD-12-P002",
                "Tài xế: Nguyễn Văn A",
                "Biển số: 51C-123.45"), lines);
    }

    @Test
    void thieuDuLieuThiGhiKhongXacDinhVaDungMaDon() {
        List<String> lines = EvidenceStampLines.build(new EvidenceStampLines.Info(
                "DELIVERY", true, AT, null, null, null, List.of(), "ORD-9", null, " "));

        assertEquals("Giao không thành công lúc 14:32:05 06/12/2026", lines.get(0));
        assertEquals("Toạ độ: không xác định", lines.get(1));
        assertEquals("Địa chỉ: —", lines.get(2));
        assertEquals("Mã đơn: ORD-9", lines.get(3));
        assertEquals("Biển số: —", lines.get(5));
    }

    @Test
    void nhieuKienThiRutGon() {
        assertEquals("Mã đơn-kiện: A, B, C (+2 kiện)",
                EvidenceStampLines.codesLine(List.of("A", "B", "C", "D", "E"), "X"));
        assertEquals("Hoàn hàng", EvidenceStampLines.title("RETURN", false));
    }

    @Test
    void gioChupLechQuaXaThiDungGioServer() {
        Instant now = AT;
        assertEquals(now.minusSeconds(60), EvidenceStampService.trustedCaptureTime(now.minusSeconds(60).toString(), now));
        assertEquals(now, EvidenceStampService.trustedCaptureTime(now.plusSeconds(3600).toString(), now));
        assertEquals(now, EvidenceStampService.trustedCaptureTime(now.minusSeconds(30L * 86400).toString(), now));
        assertEquals(now, EvidenceStampService.trustedCaptureTime("rác", now));
        assertEquals(now, EvidenceStampService.trustedCaptureTime(null, now));
    }

    @Test
    void toaDoAppGuiPhaiHopLe() {
        assertTrue(EvidenceStampService.validCoordinates(10.7, 106.6));
        assertFalse(EvidenceStampService.validCoordinates(0.0, 0.0));
        assertFalse(EvidenceStampService.validCoordinates(91.0, 106.6));
        assertFalse(EvidenceStampService.validCoordinates(null, 106.6));
    }

    @Test
    void chiNhanAnhGocCuaChinhTaiXe() {
        try (S3Presigner presigner = S3Presigner.builder().region(Region.AP_SOUTHEAST_1)
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("k", "s"))).build()) {
            S3Service s3 = new S3Service(presigner);
            ReflectionTestUtils.setField(s3, "bucketName", "b");
            ReflectionTestUtils.setField(s3, "region", "ap-southeast-1");
            String user = "00000000-0000-4000-8000-000000000001";
            String op = "00000000-0000-4000-8000-000000000002";
            String base = "https://b.s3.ap-southeast-1.amazonaws.com/";

            String key = s3.ownedOriginalEvidenceKey(base + "evidences/delivery/" + user + "/" + op + ".jpg", user);
            assertEquals("evidences/delivery/" + user + "/" + op + "-stamped.jpg", S3Service.stampedKeyOf(key));

            String other = "00000000-0000-4000-8000-000000000009";
            assertThrows(IllegalArgumentException.class, () -> s3.ownedOriginalEvidenceKey(
                    base + "evidences/delivery/" + other + "/" + op + ".jpg", user));
            assertThrows(IllegalArgumentException.class, () -> s3.ownedOriginalEvidenceKey(
                    base + "evidences/delivery/" + user + "/" + op + "-stamped.jpg", user));
            assertThrows(IllegalArgumentException.class, () -> s3.ownedOriginalEvidenceKey(
                    base + "driver-licenses/" + user + "/" + op + ".jpg", user));
        }
    }
}
