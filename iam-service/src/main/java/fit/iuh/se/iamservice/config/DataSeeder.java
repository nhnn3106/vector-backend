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
    private final fit.iuh.se.iamservice.repository.UserRepository userRepository;
    private final org.springframework.security.crypto.password.PasswordEncoder passwordEncoder;

    public DataSeeder(RoleRepository roleRepository, fit.iuh.se.iamservice.repository.UserRepository userRepository, org.springframework.security.crypto.password.PasswordEncoder passwordEncoder) {
        this.roleRepository = roleRepository;
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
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

        // Seed a SUPER_ADMIN user
        if (userRepository.findByEmail("admin@vector.com").isEmpty()) {
            Role adminRole = roleRepository.findByName(RoleType.SUPER_ADMIN)
                    .orElseThrow(() -> new RuntimeException("SUPER_ADMIN role not found"));
            
            fit.iuh.se.iamservice.model.User adminUser = fit.iuh.se.iamservice.model.User.builder()
                    .email("admin@vector.com")
                    // Default password: admin
                    .passwordHash(passwordEncoder.encode("admin"))
                    .displayName("Super Admin")
                    .roles(java.util.Set.of(adminRole))
                    .status(fit.iuh.se.iamservice.enums.UserStatus.ACTIVE)
                    .isRoleSelected(true)
                    .isEmailVerified(true)
                    .isPhoneVerified(true)
                    .loginType(fit.iuh.se.iamservice.enums.LoginType.LOCAL)
                    .build();
            
            userRepository.save(adminUser);
            log.info("Seeded default SUPER_ADMIN user: admin@vector.com / admin");
        }
    }
}
