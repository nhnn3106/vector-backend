package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.BankAccount;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface BankAccountRepository extends JpaRepository<BankAccount, Long> {
    List<BankAccount> findByUserIdOrderByIsDefaultDescIdAsc(String userId);

    Optional<BankAccount> findByIdAndUserId(Long id, String userId);

    Optional<BankAccount> findFirstByUserIdAndIsDefaultTrue(String userId);

    boolean existsByUserId(String userId);
}
