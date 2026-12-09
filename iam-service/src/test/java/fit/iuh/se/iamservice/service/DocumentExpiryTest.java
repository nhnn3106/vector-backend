package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.response.DriverLicenseFields;
import fit.iuh.se.iamservice.dto.response.NationalIdFields;
import fit.iuh.se.iamservice.dto.response.VehicleRegistrationFields;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DocumentExpiryTest {

    @Test
    void readsTheDateFormatsPrintedOnVietnameseDocuments() {
        assertEquals(Optional.of(LocalDate.of(2030, 1, 5)), DocumentExpiry.dateOf("05/01/2030"));
        assertEquals(Optional.of(LocalDate.of(2030, 1, 5)), DocumentExpiry.dateOf("5/1/2030"));
        assertEquals(Optional.of(LocalDate.of(2030, 1, 5)), DocumentExpiry.dateOf(" 05-01-2030 "));
        assertEquals(Optional.of(LocalDate.of(2030, 1, 5)), DocumentExpiry.dateOf("2030-01-05"));
    }

    @Test
    void recognisesNoExpiryAndRejectsGarbage() {
        assertInstanceOf(DocumentExpiry.NoExpiry.class, DocumentExpiry.parse("Không thời hạn"));
        assertInstanceOf(DocumentExpiry.NoExpiry.class, DocumentExpiry.parse("KHÔNG THỜI HẠN"));
        assertInstanceOf(DocumentExpiry.Invalid.class, DocumentExpiry.parse("31/02/2030"));
        assertInstanceOf(DocumentExpiry.Invalid.class, DocumentExpiry.parse(""));
        assertInstanceOf(DocumentExpiry.Invalid.class, DocumentExpiry.parse(null));
    }

    @Test
    void aDocumentIsValidThroughTheLastDayPrintedOnIt() {
        LocalDate today = LocalDate.of(2026, 10, 23);
        assertEquals(false, DocumentExpiry.isExpired(today, today));
        assertEquals(true, DocumentExpiry.isExpired(today.minusDays(1), today));
        assertEquals(0, DocumentExpiry.daysLeft(today, today));
    }

    @Test
    void scanRefusesExpiredLicensesButOnlyWarnsOnInspectionCertificates() {
        String yesterday = DocumentExpiry.format(DocumentExpiry.today().minusDays(1));
        String nextYear = DocumentExpiry.format(DocumentExpiry.today().plusYears(1));

        DriverLicenseFields expiredLicense = DriverLicenseFields.builder().expiryDate(yesterday).build();
        String licenseMessage = GeminiDocumentVisionService.expiredDocumentMessage(expiredLicense);
        assertTrue(licenseMessage.startsWith("Giấy phép lái xe đã hết hạn"));
        assertNull(GeminiDocumentVisionService.expiredDocumentMessage(
                DriverLicenseFields.builder().expiryDate("Không thời hạn").build()));
        assertNull(GeminiDocumentVisionService.expiredDocumentMessage(
                DriverLicenseFields.builder().expiryDate("").build()));

        String inspectionMessage = GeminiDocumentVisionService.expiredDocumentMessage(
                VehicleRegistrationFields.builder().inspectionExpiryDate(yesterday).build());
        // Đăng kiểm hết hạn không bị chặn: vẫn tự điền, app tự cảnh báo.
        assertNull(inspectionMessage);
        assertNull(GeminiDocumentVisionService.expiredDocumentMessage(
                VehicleRegistrationFields.builder().inspectionExpiryDate(nextYear).build()));

        assertNull(GeminiDocumentVisionService.expiredDocumentMessage(
                NationalIdFields.builder().nationalId("079000000001").build()));
    }
}
