package fit.iuh.se.iamservice.config;

import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.repository.RoleRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.CommandLineRunner;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
@Slf4j
public class DataSeeder implements CommandLineRunner {

    private final RoleRepository roleRepository;

    public DataSeeder(RoleRepository roleRepository) {
        this.roleRepository = roleRepository;
    }

    @Override
    @Transactional
    public void run(String... args) {
        RoleType[] roles = {
                RoleType.BUSINESS,
                RoleType.DRIVER,
                RoleType.SUPER_ADMIN,
                RoleType.DISPATCHER
        };

        for (RoleType roleType : roles) {
            roleRepository.findByName(roleType)
                    .orElseGet(() -> roleRepository.save(Role.builder().name(roleType).build()));
        }
        log.info("Ensured {} IAM roles", roles.length);
    }
}
