import logging
from itertools import permutations
from typing import List, Dict, Any, Optional, Tuple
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
        """Returns (L, W, H) in meters.

        When a side is missing the item is treated as a cube of its declared volume
        (never as a 10 cm cube, which would let anything through); with no volume
        either it falls back to 0.1 m.
        """
        if order.lengthCm and order.widthCm and order.heightCm:
            return order.lengthCm / 100.0, order.widthCm / 100.0, order.heightCm / 100.0
        volume = order.volumeCbm or 0.0
        if volume > 0:
            side = volume ** (1.0 / 3.0)
            return (
                (order.lengthCm / 100.0) if order.lengthCm else side,
                (order.widthCm / 100.0) if order.widthCm else side,
                (order.heightCm / 100.0) if order.heightCm else side,
            )
        return 0.1, 0.1, 0.1

    # ------------------------------------------------------------------
    # Geometric packing (axis-aligned boxes, any of the 6 orientations)
    # ------------------------------------------------------------------
    EPS = 1e-6
    MIN_SUPPORT = 0.5  # share of an item's base that must rest on the floor / other items

    @classmethod
    def _overlaps(cls, a: Tuple[float, ...], b: Tuple[float, ...]) -> bool:
        """a, b = (x, y, z, dx, dy, dz)."""
        return (
            a[0] < b[0] + b[3] - cls.EPS and b[0] < a[0] + a[3] - cls.EPS
            and a[1] < b[1] + b[4] - cls.EPS and b[1] < a[1] + a[4] - cls.EPS
            and a[2] < b[2] + b[5] - cls.EPS and b[2] < a[2] + a[5] - cls.EPS
        )

    @classmethod
    def _supported(
        cls,
        box: Tuple[float, ...],
        placed: List[Tuple[float, ...]],
        placed_stackable: Optional[List[bool]] = None,
    ) -> bool:
        """Enough of the base rests on the floor / other boxes, and none of those is fragile.

        A fragile (non-stackable) box may sit on top of others, but nothing may rest on it.
        """
        if box[2] <= cls.EPS:
            return True
        base = box[3] * box[4]
        carried = 0.0
        for index, other in enumerate(placed):
            if abs(other[2] + other[5] - box[2]) > cls.EPS:
                continue
            ox = min(box[0] + box[3], other[0] + other[3]) - max(box[0], other[0])
            oy = min(box[1] + box[4], other[1] + other[4]) - max(box[1], other[1])
            if ox > cls.EPS and oy > cls.EPS:
                if placed_stackable is not None and not placed_stackable[index]:
                    return False
                carried += ox * oy
        return carried >= cls.MIN_SUPPORT * base - cls.EPS

    @staticmethod
    def _orientations(item: Tuple[float, float, float], upright: bool) -> List[Tuple[float, float, float]]:
        """6 rotations, or only the 2 that keep the declared height vertical for an upright item."""
        if upright:
            length, width, height = item
            options = {(length, width, height), (width, length, height)}
        else:
            options = set(permutations(item))
        return sorted(options, key=lambda o: (o[2], -o[0] * o[1]))

    @classmethod
    def _pack_in_order(
        cls,
        items: List[Tuple[float, float, float]],
        bin_dims: Tuple[float, float, float],
        order: List[int],
        upright: Optional[List[bool]] = None,
        stackable: Optional[List[bool]] = None,
    ) -> Tuple[List[Optional[Tuple[float, ...]]], List[int]]:
        placements: List[Optional[Tuple[float, ...]]] = [None] * len(items)
        placed: List[Tuple[float, ...]] = []
        placed_stackable: List[bool] = []
        points: List[Tuple[float, float, float]] = [(0.0, 0.0, 0.0)]
        unplaced: List[int] = []

        for index in order:
            orientations = cls._orientations(items[index], bool(upright and upright[index]))
            chosen: Optional[Tuple[float, ...]] = None
            for point in sorted(points, key=lambda p: (p[2], p[1], p[0])):
                for dx, dy, dz in orientations:
                    box = (point[0], point[1], point[2], dx, dy, dz)
                    if (
                        box[0] + dx > bin_dims[0] + cls.EPS
                        or box[1] + dy > bin_dims[1] + cls.EPS
                        or box[2] + dz > bin_dims[2] + cls.EPS
                    ):
                        continue
                    if any(cls._overlaps(box, other) for other in placed):
                        continue
                    if not cls._supported(box, placed, placed_stackable):
                        continue
                    chosen = box
                    break
                if chosen:
                    break
            if chosen is None:
                unplaced.append(index)
                continue
            placements[index] = chosen
            placed.append(chosen)
            placed_stackable.append(True if stackable is None else stackable[index])
            x, y, z, dx, dy, dz = chosen
            points = [p for p in points if not (abs(p[0] - x) < cls.EPS and abs(p[1] - y) < cls.EPS and abs(p[2] - z) < cls.EPS)]
            points += [(x + dx, y, z), (x, y + dy, z), (x, y, z + dz)]
        return placements, sorted(unplaced)

    @classmethod
    def pack_items(
        cls,
        items: List[Tuple[float, float, float]],
        bin_dims: Tuple[float, float, float],
        upright: Optional[List[bool]] = None,
        stackable: Optional[List[bool]] = None,
        fixed_prefix: int = 0,
    ) -> Tuple[List[Optional[Tuple[float, ...]]], List[int]]:
        """Greedy extreme-point packing of boxes into one cargo box.

        Every item may be turned to any of its 6 orientations and goes to the
        lowest/left-most extreme point where it fits without overlap and with enough
        support underneath. Several insertion orders are tried (longest side, volume,
        base area, height first) and the arrangement that places the most volume wins.
        Returns (placements aligned with `items`, indexes of the items that did not
        fit). It is a heuristic: "fits" is always a real arrangement, "does not fit"
        is conservative.

        ``upright[i]``: item i may only turn around its vertical axis (keeps its height).
        ``stackable[i]`` False: nothing may rest on item i (fragile). Both default to the
        old behaviour (any rotation, everything stackable).
        ``fixed_prefix``: the first N items are already loaded — always placed first and in the
        given order (a load on board is not unloaded to slide a new box under it).
        """
        def volume(i: int) -> float:
            return items[i][0] * items[i][1] * items[i][2]

        indexes = list(range(len(items)))
        strategies = [
            sorted(indexes, key=lambda i: (-max(items[i]), -volume(i), i)),
            sorted(indexes, key=lambda i: (-volume(i), i)),
            sorted(indexes, key=lambda i: (-sorted(items[i])[-1] * sorted(items[i])[-2], -volume(i), i)),
            sorted(indexes, key=lambda i: (-min(items[i]), -volume(i), i)),
        ]
        if stackable is not None and not all(stackable):
            # Kiện dễ vỡ xếp SAU CÙNG (nằm trên): đặt nó xuống sàn trước thì kiện thường
            # không còn chỗ, dù đảo thứ tự là vừa. Sắp ổn định nên giữ nguyên thứ tự còn lại.
            strategies = [sorted(order, key=lambda i: not stackable[i]) for order in strategies]
        if fixed_prefix > 0:
            # Hàng đang trên xe nằm yên: xếp trước, đúng thứ tự; chỉ kiện mới được đổi thứ tự.
            prefix = list(range(min(fixed_prefix, len(items))))
            strategies = [prefix + [i for i in order if i >= fixed_prefix] for order in strategies]
        best: Optional[Tuple[List[Optional[Tuple[float, ...]]], List[int]]] = None
        best_key: Optional[Tuple[int, float]] = None
        for order in strategies:
            placements, unplaced = cls._pack_in_order(items, bin_dims, order, upright, stackable)
            key = (len(unplaced), sum(volume(i) for i in unplaced))
            if best_key is None or key < best_key:
                best, best_key = (placements, unplaced), key
            if not unplaced:
                break
        assert best is not None
        return best

    def unpackable_orders(
        self, orders: List[OrderDispatchInput], vehicle: VehicleDispatchInput, fixed_prefix: int = 0
    ) -> List[str]:
        """orderIds that cannot be arranged inside the vehicle's cargo box together with the others."""
        bin_dims = self._get_bin_dimensions(vehicle)
        _, unplaced = self.pack_items(
            [self._get_item_dimensions(o) for o in orders],
            bin_dims,
            upright=[bool(getattr(o, "keepUpright", False)) for o in orders],
            stackable=[not bool(getattr(o, "fragile", False)) for o in orders],
            fixed_prefix=fixed_prefix,
        )
        return [orders[i].orderId for i in unplaced]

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
            if getattr(order, "keepUpright", False):
                # Hàng giữ thẳng đứng: chiều cao không được nằm ngang để "lách" vừa thùng.
                footprint = sorted([item_l, item_w], reverse=True)
                bin_footprint = sorted([bin_l, bin_w], reverse=True)
                can_fit = (
                    item_h <= bin_h
                    and footprint[0] <= bin_footprint[0]
                    and footprint[1] <= bin_footprint[1]
                )
            else:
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

        # Volume alone is necessary but not sufficient: arrange the items that pass the
        # single-item test (with rotation) and see whether they really fit together.
        fitting = [o for o in orders if o.orderId in packed_orders]
        if len(fitting) > 1 and total_item_volume <= bin_volume:
            unfit = self.unpackable_orders(fitting, vehicle)
            if unfit:
                failed_orders.extend(unfit)
                packed_orders = [oid for oid in packed_orders if oid not in unfit]
                warnings.append(
                    f"Items {', '.join(unfit)} cannot be arranged together in vehicle {vehicle.vehicleId} "
                    f"box ({bin_l}x{bin_w}x{bin_h}m) even though their total volume fits."
                )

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

