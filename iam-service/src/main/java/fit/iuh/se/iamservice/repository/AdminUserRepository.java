package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.User;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.stereotype.Repository;

import java.util.UUID;

/**
 * Truy vấn danh sách tài khoản cho trang quản trị /admin/users (lọc vai trò,
 * trạng thái, KYC + tìm kiếm tự do). Tách khỏi UserRepository để các bộ lọc động
 * (Specification) không làm phình repository dùng chung của luồng đăng nhập.
 */
@Repository
public interface AdminUserRepository extends JpaRepository<User, UUID>, JpaSpecificationExecutor<User> {
}
