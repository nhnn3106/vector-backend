package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.entities.PrepaidHoldIntent;
import fit.iuh.se.orderservice.repositories.PrepaidHoldIntentRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import java.util.Set;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/orders/internal/prepaid-hold-intents")
public class PrepaidHoldIntentController {
    private final PrepaidHoldIntentRepository intents;

    @GetMapping
    public Page<PrepaidHoldIntent> list(@RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size, Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, Set.of("ROLE_SUPER_ADMIN", "ROLE_DISPATCHER", "ROLE_INTERNAL"));
        return intents.findAll(PageRequest.of(Math.max(page, 0), Math.max(1, Math.min(size, 100)),
                Sort.by(Sort.Direction.DESC, "updatedAt")));
    }
}
