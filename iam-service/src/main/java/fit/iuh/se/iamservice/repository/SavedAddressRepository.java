package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.SavedAddress;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface SavedAddressRepository extends JpaRepository<SavedAddress, UUID> {
    List<SavedAddress> findByUser_IdOrderByCreatedAtDesc(UUID userId);
    Optional<SavedAddress> findByIdAndUser_Id(UUID id, UUID userId);
    Optional<SavedAddress> findByUser_IdAndIsDefaultTrue(UUID userId);
}
