package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.PricingQuote;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.UUID;

public interface PricingQuoteRepository extends JpaRepository<PricingQuote, UUID> {
}
