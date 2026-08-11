package fit.iuh.se.iamservice.config;

import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.enums.LoginType;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.repository.RoleRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.CommandLineRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
@Slf4j
public class DataSeeder implements CommandLineRunner {

    private final UserRepository userRepository;
    private final RoleRepository roleRepository;
    private final PasswordEncoder passwordEncoder;

    public DataSeeder(UserRepository userRepository, RoleRepository roleRepository, PasswordEncoder passwordEncoder) {
        this.userRepository = userRepository;
        this.roleRepository = roleRepository;
        this.passwordEncoder = passwordEncoder;
    }

    @Override
    @Transactional
    public void run(String... args) throws Exception {
        log.info("Bắt đầu quá trình seed dữ liệu...");

        RoleType[] roles = {RoleType.BUSINESS, RoleType.DRIVER,
                RoleType.SUPER_ADMIN, RoleType.DISPATCHER};

        for (RoleType roleType : roles) {
            if (roleRepository.findByName(roleType).isEmpty()) {
                roleRepository.save(Role.builder().name(roleType).build());
                log.info("Đã tạo Role: {}", roleType);
            }
        }

        for (int i = 0; i < 10; i++) {
            String num = String.format("%02d", i);
            String phoneNumber = "08980000" + num;
            String password = "user" + num;
            String displayName = "Test User " + num;
            RoleType assignedRole = i < 5 ? RoleType.BUSINESS : RoleType.DRIVER;

            if (userRepository.findByUsername(phoneNumber).isEmpty()) {
                Role role = roleRepository.findByName(assignedRole).get();
                
                User user = User.builder()
                        .phoneNumber(phoneNumber)
                        .passwordHash(passwordEncoder.encode(password))
                        .displayName(displayName)
                        .status(UserStatus.ACTIVE)
                        .isPhoneVerified(true)
                        .isRoleSelected(true)
                        .loginType(LoginType.LOCAL)
                        .build();

                user.getRoles().add(role);
                userRepository.save(user);

                log.info("Đã seed tài khoản: {} với mật khẩu: {} và vai trò: {}", phoneNumber, password, assignedRole);
            }
        }

        log.info("Hoàn tất seed dữ liệu!");
    }
}
