package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.DriverVehicleDocumentRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;

import java.util.UUID;

public interface DriverDocumentService {
    AuthResponse submitDocuments(UUID userId, DriverVehicleDocumentRequest request);
}
