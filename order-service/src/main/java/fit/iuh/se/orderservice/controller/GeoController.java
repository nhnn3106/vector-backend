package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.geo.DistrictLocator;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.concurrent.TimeUnit;

@Tag(name = "Geo", description = "Administrative boundaries shared by the map and the reports")
@RestController
@RequestMapping("/api/v1/geo")
@RequiredArgsConstructor
public class GeoController {

    private static final MediaType GEO_JSON = MediaType.parseMediaType("application/geo+json");

    private final DistrictLocator districtLocator;

    @Operation(summary = "District boundaries", description = "GeoJSON of every district — the exact polygons order-service uses to tag orders, so the map and the reports always agree")
    @GetMapping("/districts")
    public ResponseEntity<byte[]> districts(@RequestHeader(value = HttpHeaders.IF_NONE_MATCH, required = false) String ifNoneMatch) {
        CacheControl cache = CacheControl.maxAge(1, TimeUnit.DAYS).cachePrivate();
        if (districtLocator.geoJsonEtag().equals(ifNoneMatch)) {
            return ResponseEntity.status(304).eTag(districtLocator.geoJsonEtag()).cacheControl(cache).build();
        }
        return ResponseEntity.ok()
                .contentType(GEO_JSON)
                .eTag(districtLocator.geoJsonEtag())
                .cacheControl(cache)
                .body(districtLocator.geoJson());
    }
}
