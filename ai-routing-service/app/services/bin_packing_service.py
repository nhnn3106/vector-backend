import logging
from typing import List, Dict, Any, Tuple
from app.models.vrp_schemas import OrderDispatchInput, VehicleDispatchInput

logger = logging.getLogger(__name__)

class BinPackingService:
    """
    3D Bin Packing Heuristic Module for Logistics.
    Evaluates whether a list of orders (items) can physically fit into a vehicle's cargo box (bin).
    Returns utilization metrics and capacity warnings.
    """

    @staticmethod
    def _get_item_dimensions(order: OrderDispatchInput) -> Tuple[float, float, float]:
        """Returns (L, W, H) in meters. Defaults to 0.1m if missing."""
        l = (order.lengthCm / 100.0) if order.lengthCm else 0.1
        w = (order.widthCm / 100.0) if order.widthCm else 0.1
        h = (order.heightCm / 100.0) if order.heightCm else 0.1
        return l, w, h

    @staticmethod
    def _get_bin_dimensions(vehicle: VehicleDispatchInput) -> Tuple[float, float, float]:
        """Returns (L, W, H) of the vehicle box in meters. Defaults to 2.0x1.5x1.5 if missing."""
        l = vehicle.boxLengthM if vehicle.boxLengthM else 2.0
        w = vehicle.boxWidthM if vehicle.boxWidthM else 1.5
        h = vehicle.boxHeightM if vehicle.boxHeightM else 1.5
        return l, w, h

    def evaluate_packing(self, orders: List[OrderDispatchInput], vehicle: VehicleDispatchInput) -> Dict[str, Any]:
        """
        Evaluate packing of given orders into the vehicle.
        Checks for absolute dimension violations (item too long for box).
        Calculates volumetric fill rate.
        """
        bin_l, bin_w, bin_h = self._get_bin_dimensions(vehicle)
        bin_volume = bin_l * bin_w * bin_h
        
        # Max dimension of the bin
        bin_dims_sorted = sorted([bin_l, bin_w, bin_h], reverse=True)

        total_item_volume = 0.0
        warnings = []
        packed_orders = []
        failed_orders = []

        for order in orders:
            item_l, item_w, item_h = self._get_item_dimensions(order)
            item_volume = item_l * item_w * item_h
            total_item_volume += item_volume

            # Basic Dimension Constraint: Can the item physically fit through the door/length?
            item_dims_sorted = sorted([item_l, item_w, item_h], reverse=True)
            
            can_fit = True
            # Check if any dimension of the item exceeds the corresponding largest dimension of the bin
            for i in range(3):
                if item_dims_sorted[i] > bin_dims_sorted[i]:
                    can_fit = False
                    break
            
            if not can_fit:
                warnings.append(f"Order {order.orderId} ({item_l}x{item_w}x{item_h}m) exceeds vehicle {vehicle.vehicleId} box limits.")
                failed_orders.append(order.orderId)
            else:
                packed_orders.append(order.orderId)

        fill_rate_percent = (total_item_volume / bin_volume) * 100 if bin_volume > 0 else 0

        if total_item_volume > bin_volume:
            warnings.append(f"Total volume ({total_item_volume:.2f} m3) exceeds vehicle capacity ({bin_volume:.2f} m3).")

        return {
            "vehicleId": vehicle.vehicleId,
            "bin_dimensions_m": (bin_l, bin_w, bin_h),
            "total_item_volume_m3": round(total_item_volume, 3),
            "bin_volume_m3": round(bin_volume, 3),
            "fill_rate_percent": round(fill_rate_percent, 2),
            "warnings": warnings,
            "packed_orders": packed_orders,
            "failed_orders": failed_orders,
            "is_feasible": len(failed_orders) == 0 and total_item_volume <= bin_volume
        }

