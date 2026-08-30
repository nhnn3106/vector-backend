package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.SavedAddressRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;

import java.util.UUID;

public interface SavedAddressService {
    AuthResponse list(UUID userId);
    AuthResponse create(UUID userId, SavedAddressRequest request);
    AuthResponse update(UUID userId, UUID addressId, SavedAddressRequest request);
    AuthResponse delete(UUID userId, UUID addressId);
    AuthResponse setDefault(UUID userId, UUID addressId);
}
