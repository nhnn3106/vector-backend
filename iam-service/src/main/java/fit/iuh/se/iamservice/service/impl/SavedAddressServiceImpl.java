package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.request.SavedAddressRequest;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.SavedAddressResponse;
import fit.iuh.se.iamservice.model.SavedAddress;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.repository.SavedAddressRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.SavedAddressService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;

@Slf4j
@Service
public class SavedAddressServiceImpl implements SavedAddressService {

    private final SavedAddressRepository savedAddressRepository;
    private final UserRepository userRepository;

    public SavedAddressServiceImpl(SavedAddressRepository savedAddressRepository, UserRepository userRepository) {
        this.savedAddressRepository = savedAddressRepository;
        this.userRepository = userRepository;
    }

    @Override
    public AuthResponse list(UUID userId) {
        List<SavedAddressResponse> addresses = savedAddressRepository.findByUser_IdOrderByCreatedAtDesc(userId).stream()
                .sorted((a, b) -> Boolean.compare(b.isDefault(), a.isDefault()))
                .map(this::toResponse)
                .collect(Collectors.toList());
        return AuthResponse.builder().status(200).message("Success").data(addresses).build();
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse create(UUID userId, SavedAddressRequest request) {
        Optional<User> userOpt = userRepository.findById(userId);
        if (userOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("User not found").build();
        }

        SavedAddress savedAddress = SavedAddress.builder()
                .user(userOpt.get())
                .label(trimToNull(request.getLabel()))
                .recipientName(request.getRecipientName().trim())
                .recipientPhone(request.getRecipientPhone().trim())
                .address(request.getAddress().trim())
                .latitude(request.getLatitude())
                .longitude(request.getLongitude())
                .build();
        savedAddressRepository.save(savedAddress);

        log.info("Saved address created for user {}", userId);
        return AuthResponse.builder().status(201).message("Đã lưu địa chỉ").data(toResponse(savedAddress)).build();
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse update(UUID userId, UUID addressId, SavedAddressRequest request) {
        Optional<SavedAddress> addressOpt = savedAddressRepository.findByIdAndUser_Id(addressId, userId);
        if (addressOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("Không tìm thấy địa chỉ đã lưu").build();
        }

        SavedAddress savedAddress = addressOpt.get();
        savedAddress.setLabel(trimToNull(request.getLabel()));
        savedAddress.setRecipientName(request.getRecipientName().trim());
        savedAddress.setRecipientPhone(request.getRecipientPhone().trim());
        savedAddress.setAddress(request.getAddress().trim());
        savedAddress.setLatitude(request.getLatitude());
        savedAddress.setLongitude(request.getLongitude());
        savedAddressRepository.save(savedAddress);

        log.info("Saved address {} updated for user {}", addressId, userId);
        return AuthResponse.builder().status(200).message("Đã cập nhật địa chỉ").data(toResponse(savedAddress)).build();
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse delete(UUID userId, UUID addressId) {
        Optional<SavedAddress> addressOpt = savedAddressRepository.findByIdAndUser_Id(addressId, userId);
        if (addressOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("Không tìm thấy địa chỉ đã lưu").build();
        }

        savedAddressRepository.delete(addressOpt.get());
        log.info("Saved address {} deleted for user {}", addressId, userId);
        return AuthResponse.builder().status(200).message("Đã xoá địa chỉ").build();
    }

    @Override
    @org.springframework.transaction.annotation.Transactional
    public AuthResponse setDefault(UUID userId, UUID addressId) {
        Optional<SavedAddress> addressOpt = savedAddressRepository.findByIdAndUser_Id(addressId, userId);
        if (addressOpt.isEmpty()) {
            return AuthResponse.builder().status(404).message("Không tìm thấy địa chỉ đã lưu").build();
        }

        savedAddressRepository.findByUser_IdAndIsDefaultTrue(userId).ifPresent(current -> {
            if (!current.getId().equals(addressId)) {
                current.setDefault(false);
                savedAddressRepository.save(current);
            }
        });

        SavedAddress savedAddress = addressOpt.get();
        savedAddress.setDefault(true);
        savedAddressRepository.save(savedAddress);

        log.info("Saved address {} set as default for user {}", addressId, userId);
        return AuthResponse.builder().status(200).message("Đã đặt làm địa chỉ mặc định").data(toResponse(savedAddress)).build();
    }

    private String trimToNull(String value) {
        if (value == null) return null;
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private SavedAddressResponse toResponse(SavedAddress savedAddress) {
        return SavedAddressResponse.builder()
                .id(savedAddress.getId())
                .label(savedAddress.getLabel())
                .recipientName(savedAddress.getRecipientName())
                .recipientPhone(savedAddress.getRecipientPhone())
                .address(savedAddress.getAddress())
                .latitude(savedAddress.getLatitude())
                .longitude(savedAddress.getLongitude())
                .isDefault(savedAddress.isDefault())
                .createdAt(savedAddress.getCreatedAt())
                .build();
    }
}
