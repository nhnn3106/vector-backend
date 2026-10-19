package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.CodCollectionContractResponse;
import fit.iuh.se.orderservice.service.CodCollectionContractService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/orders/internal")
@RequiredArgsConstructor
public class InternalCodCollectionController {
    private final CodCollectionContractService codCollectionContractService;

    @GetMapping("/{orderId}/cod-collection")
    public ResponseEntity<CodCollectionContractResponse> getCodCollectionContract(
            @PathVariable UUID orderId,
            @RequestParam UUID fleetDriverId,
            @RequestParam(required = false) List<UUID> shipmentUnitIds,
            Authentication authentication) {
        boolean internal = authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_INTERNAL".equals(authority.getAuthority()));
        if (!internal) {
            throw new AccessDeniedException("Internal service authentication is required.");
        }
        return ResponseEntity.ok(codCollectionContractService.resolve(orderId, fleetDriverId, shipmentUnitIds));
    }
}
