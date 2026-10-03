package iuh.fit.se.fleetservice.entity;

import iuh.fit.se.fleetservice.enums.Refrigeration;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

class VehicleCategoriesRefrigerationTest {

    @Test
    void newCategoryIsOrdinaryAndUnverified() {
        VehicleCategories category = VehicleCategories.builder().name("c").build();
        assertEquals(Refrigeration.NONE, category.getRefrigeration());
        assertFalse(category.getRefrigerationVerified());
    }

    @Test
    void legacyRowWithNullColumnsReadsAsOrdinary() {
        // ddl-auto=update thêm cột null cho dòng có sẵn.
        VehicleCategories category = new VehicleCategories();
        category.setRefrigeration(null);
        category.setRefrigerationVerified(null);
        assertEquals(Refrigeration.NONE, category.getRefrigeration());
        assertFalse(category.getRefrigerationVerified());
    }
}
