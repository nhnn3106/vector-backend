package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.User;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Optional;
import java.util.UUID;

@Repository
public interface UserRepository extends JpaRepository<User, UUID> {

    Optional<User> findByPhoneNumber(String phoneNumber);

    Optional<User> findByEmail(String email);

    /** (userId, enterpriseId) của người dùng có vai trò này, đang ở trạng thái này và chưa xoá. */
    @Query("SELECT u.id, e.id FROM User u JOIN u.roles r LEFT JOIN u.enterpriseProfile e "
            + "WHERE r.name = :role AND u.status = :status AND u.deletedAt IS NULL")
    java.util.List<Object[]> findNotificationRecipients(
            @Param("role") fit.iuh.se.iamservice.enums.RoleType role,
            @Param("status") fit.iuh.se.iamservice.enums.UserStatus status);

    @Query("SELECT u FROM User u WHERE u.phoneNumber = :username OR LOWER(u.email) = LOWER(:username)")
    Optional<User> findByUsername(@Param("username") String username);
}
