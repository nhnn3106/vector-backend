package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.Session;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface SessionRepository extends JpaRepository<Session, UUID> {
    Optional<Session> findByRefreshToken(String refreshToken);

    List<Session> findByUser_Id(UUID userId);

    void deleteByUser_Id(UUID userId);
}
