package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.enums.OrderStatus;

/** Ánh xạ trạng thái điểm dừng (taskType + status từ fleet) sang OrderStatus. Thuần, không phụ thuộc Spring. */
final class TaskStatusMapping {

    private TaskStatusMapping() {
    }

    static OrderStatus toOrderStatus(String taskType, String taskStatus) {
        if (taskStatus == null) return null;

        if ("RETURN".equalsIgnoreCase(taskType)) {
            return switch (taskStatus.toUpperCase()) {
                case "EN_ROUTE", "IN_PROGRESS", "ARRIVED" -> OrderStatus.RETURNING;
                case "SUCCESS", "COMPLETED" -> OrderStatus.RETURNED;
                case "CANCELLED", "CANCELED" -> OrderStatus.CANCELED;
                case "FAILED" -> OrderStatus.DELAYED;
                default -> null;
            };
        }

        return switch (taskStatus.toUpperCase()) {
            case "EN_ROUTE", "IN_PROGRESS" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKING_UP : OrderStatus.IN_TRANSIT;
            case "ARRIVED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKING_UP : OrderStatus.IN_TRANSIT;
            case "SUCCESS", "COMPLETED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.PICKED_UP : OrderStatus.DELIVERED;
            // Lấy hàng thất bại chưa có luồng riêng — điều phối viên xử lý tay.
            // Giao thất bại: dispatcher đã chèn điểm RETURN, hàng đang quay về.
            case "FAILED" -> "PICKUP".equalsIgnoreCase(taskType) ? OrderStatus.DELAYED : OrderStatus.RETURNING;
            case "CANCELLED", "CANCELED" -> OrderStatus.CANCELED;
            default -> null;
        };
    }
}
