package fit.iuh.se.iamservice.config;

import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@Slf4j
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RoleNameMigration implements ApplicationRunner {

    private final JdbcTemplate jdbcTemplate;

    public RoleNameMigration(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        List<Map<String, Object>> legacyRoles = jdbcTemplate.queryForList(
                "SELECT id, name FROM roles "
                        + "WHERE name LIKE 'ROLE\\_%' ESCAPE '\\' OR name IN ('ENTERPRISE', 'DISPATCHER')");

        for (Map<String, Object> legacyRole : legacyRoles) {
            UUID legacyRoleId = (UUID) legacyRole.get("id");
            String legacyName = (String) legacyRole.get("name");
            String normalizedName = legacyName.startsWith("ROLE_")
                    ? legacyName.substring("ROLE_".length())
                    : legacyName;
            if ("ENTERPRISE".equals(normalizedName)) {
                normalizedName = "BUSINESS";
            }
            // Vai trò điều phối viên đã gỡ: SUPER_ADMIN kiêm luôn việc điều phối.
            if ("DISPATCHER".equals(normalizedName)) {
                normalizedName = "SUPER_ADMIN";
            }

            List<UUID> normalizedRoleIds = jdbcTemplate.query(
                    "SELECT id FROM roles WHERE name = ?",
                    (resultSet, rowNum) -> resultSet.getObject("id", UUID.class),
                    normalizedName);

            if (normalizedRoleIds.isEmpty()) {
                jdbcTemplate.update("UPDATE roles SET name = ? WHERE id = ?", normalizedName, legacyRoleId);
                log.info("Migrated role {} to {}", legacyName, normalizedName);
                continue;
            }

            UUID normalizedRoleId = normalizedRoleIds.get(0);
            mergeRoleLinks("user_roles", "user_id", legacyRoleId, normalizedRoleId);
            mergeRoleLinks("role_permissions", "permission_id", legacyRoleId, normalizedRoleId);
            jdbcTemplate.update("DELETE FROM roles WHERE id = ?", legacyRoleId);
            log.info("Merged legacy role {} into {}", legacyName, normalizedName);
        }
    }

    private void mergeRoleLinks(String tableName, String relatedIdColumn,
                                UUID legacyRoleId, UUID normalizedRoleId) {
        jdbcTemplate.update(
                "INSERT INTO " + tableName + " (" + relatedIdColumn + ", role_id) "
                        + "SELECT " + relatedIdColumn + ", ? FROM " + tableName + " WHERE role_id = ? "
                        + "ON CONFLICT DO NOTHING",
                normalizedRoleId, legacyRoleId);
        jdbcTemplate.update("DELETE FROM " + tableName + " WHERE role_id = ?", legacyRoleId);
    }
}
