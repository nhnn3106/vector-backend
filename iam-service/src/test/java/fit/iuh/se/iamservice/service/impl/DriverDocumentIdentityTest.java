package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DriverDocumentIdentityTest {

    private static DriverVehicleDocumentRequest request(String idName, String idBirth, String licName, String licBirth) {
        DriverVehicleDocumentRequest r = new DriverVehicleDocumentRequest();
        r.setNationalIdFullName(idName);
        r.setNationalIdDateOfBirth(idBirth);
        r.setLicenseFullName(licName);
        r.setLicenseDateOfBirth(licBirth);
        return r;
    }

    @Test
    void oldClientSendingNothingIsNotBlocked() {
        assertNull(DriverDocumentServiceImpl.identityProblem(request(null, null, null, null)));
        assertNull(DriverDocumentServiceImpl.identityProblem(request(" ", "", null, " ")));
    }

    @Test
    void matchingPairPasses() {
        assertNull(DriverDocumentServiceImpl.identityProblem(
                request("HUỲNH THỊ MỸ LINH", "27/08/1994", "Huỳnh Thị Mỹ Linh", "27/08/1994")));
    }

    @Test
    void partialDataIsRejected() {
        String msg = DriverDocumentServiceImpl.identityProblem(request("HUỲNH THỊ MỸ LINH", "27/08/1994", "HUỲNH THỊ MỸ LINH", null));
        assertNotNull(msg);
        assertTrue(msg.contains("Chưa đọc đủ"));
    }

    @Test
    void differentPeopleAreRejected() {
        assertNotNull(DriverDocumentServiceImpl.identityProblem(
                request("PHẠM QUANG VINH", "14/03/1991", "BÙI ĐỨC THẮNG", "05/09/1988")));
    }
}
