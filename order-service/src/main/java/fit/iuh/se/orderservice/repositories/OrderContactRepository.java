package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.OrderContact;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Slice;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.UUID;

@Repository
public interface OrderContactRepository extends JpaRepository<OrderContact, UUID> {

    /** Liên hệ có toạ độ nhưng chưa được gắn quận — đơn tạo trước khi có DistrictLocator. */
    @Query("""
            select c from OrderContact c
            where c.id > :after
              and ((c.receiverDistrict is null and c.receiverLat is not null)
                or (c.senderDistrict is null and c.senderLat is not null))
            order by c.id
            """)
    Slice<OrderContact> findUntaggedAfter(@Param("after") UUID after, Pageable pageable);
}
