-- Đơn PREPAID bị từ chối giữ cước (ví không đủ) được doanh nghiệp thanh toán
-- lại bằng một operation_id mới. Mỗi đơn chỉ được có một lần giữ cước còn hiệu
-- lực (PENDING/SUCCEEDED); các lần FAILED_TERMINAL cũ được giữ lại để đối soát.
ALTER TABLE prepaid_hold_operations
    DROP CONSTRAINT IF EXISTS prepaid_hold_operations_order_id_operation_type_key;
DROP INDEX IF EXISTS prepaid_hold_operations_order_id_operation_type_key;

CREATE UNIQUE INDEX IF NOT EXISTS ux_prepaid_hold_operations_active_order
    ON prepaid_hold_operations (order_id, operation_type)
    WHERE status <> 'FAILED_TERMINAL';
