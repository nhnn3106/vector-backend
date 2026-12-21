package fit.iuh.se.iamservice.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** CCCD và GPLX phải của cùng một người. Dữ liệu lấy từ bộ giấy tờ demo (demo-giay-to-mau). */
class IdentityMatchTest {

    @Test
    void sameNameIgnoresCaseAndSpacesButNotDiacritics() {
        assertTrue(IdentityMatch.sameName("PHẠM QUANG VINH", "Phạm Quang Vinh"));
        assertTrue(IdentityMatch.sameName("  PHẠM   QUANG VINH ", "PHẠM QUANG VINH"));
        assertTrue(IdentityMatch.sameName("PHA\u0323M QUANG VINH", "PHẠM QUANG VINH")); // NFD
        assertFalse(IdentityMatch.sameName("LÊ THỊ THU HÀ", "LÊ THỊ THU HẠ"));
        assertFalse(IdentityMatch.sameName("PHẠM QUANG VINH", "PHẠM QUANG VINH B"));
        assertFalse(IdentityMatch.sameName("", ""));
        assertFalse(IdentityMatch.sameName(null, "PHẠM QUANG VINH"));
    }

    @Test
    void sameBirthDateComparesRealDates() {
        assertTrue(IdentityMatch.sameBirthDate("14/03/1991", "14/03/1991"));
        assertTrue(IdentityMatch.sameBirthDate("5/1/1990", "05/01/1990"));
        assertFalse(IdentityMatch.sameBirthDate("14/03/1991", "13/03/1991"));
        assertFalse(IdentityMatch.sameBirthDate("31/02/1990", "31/02/1990")); // ngày không có thật
        assertFalse(IdentityMatch.sameBirthDate(null, "14/03/1991"));
    }

    @Test
    void sameSetOfDemoPaperworkMatches() {
        assertNull(IdentityMatch.mismatchMessage("PHẠM QUANG VINH", "14/03/1991", "PHẠM QUANG VINH", "14/03/1991"));
        assertNull(IdentityMatch.mismatchMessage("TRỊNH VĂN LỘC", "02/02/1984", "TRỊNH VĂN LỘC", "02/02/1984"));
    }

    @Test
    void differentPersonIsRejectedWithClearMessage() {
        String byName = IdentityMatch.mismatchMessage("PHẠM QUANG VINH", "14/03/1991", "BÙI ĐỨC THẮNG", "14/03/1991");
        assertNotNull(byName);
        assertTrue(byName.contains("Họ tên") && byName.contains("PHẠM QUANG VINH") && byName.contains("BÙI ĐỨC THẮNG"));

        String byBirth = IdentityMatch.mismatchMessage("PHẠM QUANG VINH", "14/03/1991", "PHẠM QUANG VINH", "14/03/1992");
        assertNotNull(byBirth);
        assertTrue(byBirth.contains("Ngày sinh"));
    }
}
