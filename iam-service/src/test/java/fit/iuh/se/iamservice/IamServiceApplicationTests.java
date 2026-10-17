package fit.iuh.se.iamservice;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIf;
import org.springframework.boot.test.context.SpringBootTest;

import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Khởi động toàn bộ iam-service: cần Postgres, Redis và các biến DB_HOST, JWT_SECRET…
 * (ở máy dev nạp từ iam-service/.env). Job CI không có các thứ đó nên bỏ qua test này;
 * các test còn lại là unit test, không cần hạ tầng.
 */
@SpringBootTest
@EnabledIf("hasDatabaseConfig")
class IamServiceApplicationTests {

    static boolean hasDatabaseConfig() {
        return System.getenv("DB_HOST") != null || Files.exists(Path.of(".env"));
    }

    @Test
    void contextLoads() {
    }

}
