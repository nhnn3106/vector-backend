import math
from typing import List, Dict, Tuple
from app.models.vrp_schemas import (
    OptimizeVrpRequest,
    OptimizeVrpResponse,
    ManifestPlanResponse,
    ManifestStopResponse,
    OrderDispatchInput,
    VehicleDispatchInput,
)


class VrpOptimizationService:

    @staticmethod
    def haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
        """Calculate great-circle distance between two points on earth in kilometers."""
        radius = 6371.0  # Earth's radius in km

        dlat = math.radians(lat2 - lat1)
        dlon = math.radians(lon2 - lon1)
        a = (
            math.sin(dlat / 2.0) ** 2
            + math.cos(math.radians(lat1))
            * math.cos(math.radians(lat2))
            * math.sin(dlon / 2.0) ** 2
        )
        c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
        return round(radius * c, 2)

    @classmethod
    def estimate_travel_minutes(cls, distance_km: float, num_stops: int) -> float:
        """Estimate travel duration in minutes assuming 30 km/h average speed + 5 min per stop."""
        urban_speed_kmh = 30.0
        driving_minutes = (distance_km / urban_speed_kmh) * 60.0
        handling_minutes = num_stops * 5.0  # 5 mins per pickup / dropoff
        return round(driving_minutes + handling_minutes, 1)

    @staticmethod
    def get_order_volume(order: OrderDispatchInput) -> float:
        """Calculate order volume in m³ from dimensions (cm) or explicit volumeCbm."""
        if order.lengthCm and order.widthCm and order.heightCm:
            calculated = (order.lengthCm * order.widthCm * order.heightCm) / 1_000_000.0
            return max(calculated, order.volumeCbm)
        return order.volumeCbm

    @staticmethod
    def get_vehicle_max_volume(vehicle: VehicleDispatchInput) -> float:
        """Calculate vehicle box volume capacity in m³ from dimensions (m) or explicit maxVolumeCbm."""
        if vehicle.boxLengthM and vehicle.boxWidthM and vehicle.boxHeightM:
            calculated = vehicle.boxLengthM * vehicle.boxWidthM * vehicle.boxHeightM
            return max(calculated, vehicle.maxVolumeCbm)
        return vehicle.maxVolumeCbm

    def optimize_routes(self, request: OptimizeVrpRequest) -> OptimizeVrpResponse:
        orders = list(request.orders)
        vehicles = list(request.vehicles)

        if not orders or not vehicles:
            return OptimizeVrpResponse(
                success=True,
                totalManifests=0,
                unassignedOrders=[o.orderId for o in orders],
                manifests=[]
            )

        manifests: List[ManifestPlanResponse] = []
        unassigned_order_ids: List[str] = []

        for vehicle in vehicles:
            if not orders:
                break

            max_weight = vehicle.maxWeightKg
            max_volume = self.get_vehicle_max_volume(vehicle)

            vehicle_orders: List[OrderDispatchInput] = []
            current_weight = 0.0
            current_volume = 0.0

            # Sort remaining orders by proximity to vehicle's current location or first available order
            ref_lat = vehicle.currentLocation.lat if vehicle.currentLocation else orders[0].pickup.lat
            ref_lng = vehicle.currentLocation.lng if vehicle.currentLocation else orders[0].pickup.lng

            orders.sort(
                key=lambda o: self.haversine_distance(ref_lat, ref_lng, o.pickup.lat, o.pickup.lng)
            )

            remaining_orders: List[OrderDispatchInput] = []
            for order in orders:
                order_volume = self.get_order_volume(order)

                # DUAL-CAPACITY CONSTRAINT (Weight AND Volume)
                fits_weight = (current_weight + order.weightKg) <= max_weight
                fits_volume = (current_volume + order_volume) <= max_volume

                if fits_weight and fits_volume:
                    vehicle_orders.append(order)
                    current_weight += order.weightKg
                    current_volume += order_volume
                else:
                    remaining_orders.append(order)

            orders = remaining_orders

            if not vehicle_orders:
                continue

            # Sequence the stops for vehicle_orders using Nearest Neighbor with Precedence Constraints
            stops, total_dist = self._sequence_stops_for_vehicle(vehicle, vehicle_orders)
            est_minutes = self.estimate_travel_minutes(total_dist, len(stops))

            weight_util = round((current_weight / max_weight) * 100.0, 1) if max_weight > 0 else 0.0
            volume_util = round((current_volume / max_volume) * 100.0, 1) if max_volume > 0 else 0.0

            manifest = ManifestPlanResponse(
                vehicleId=vehicle.vehicleId,
                driverId=vehicle.driverId,
                plateNumber=vehicle.plateNumber,
                totalWeightKg=round(current_weight, 2),
                totalVolumeCbm=round(current_volume, 3),
                weightUtilizationPercent=weight_util,
                volumeUtilizationPercent=volume_util,
                totalDistanceKm=round(total_dist, 2),
                estimatedMinutes=est_minutes,
                orderIds=[o.orderId for o in vehicle_orders],
                stops=stops
            )
            manifests.append(manifest)

        # Any orders that could not be assigned due to lack of vehicle capacity (weight or volume)
        for o in orders:
            unassigned_order_ids.append(o.orderId)

        return OptimizeVrpResponse(
            success=True,
            totalManifests=len(manifests),
            unassignedOrders=unassigned_order_ids,
            manifests=manifests
        )

    def _sequence_stops_for_vehicle(
        self,
        vehicle: VehicleDispatchInput,
        orders: List[OrderDispatchInput]
    ) -> Tuple[List[ManifestStopResponse], float]:
        """
        Sequences stops for assigned orders ensuring:
        1. Pickup is visited before Delivery for every order.
        2. Greedy Nearest-Neighbor step selection to minimize total route distance.
        """
        stops: List[ManifestStopResponse] = []
        total_distance = 0.0

        # Current location starts at vehicle GPS or the first order's pickup
        curr_lat = vehicle.currentLocation.lat if vehicle.currentLocation else orders[0].pickup.lat
        curr_lng = vehicle.currentLocation.lng if vehicle.currentLocation else orders[0].pickup.lng

        # Track order status within this route
        pending_pickups: Dict[str, OrderDispatchInput] = {o.orderId: o for o in orders}
        pending_deliveries: Dict[str, OrderDispatchInput] = {}

        seq = 1

        while pending_pickups or pending_deliveries:
            best_candidate = None
            best_distance = float('inf')
            best_type = None  # "PICKUP" or "DELIVERY"
            best_order = None

            # 1. Evaluate candidate PICKUPS
            for order_id, order in pending_pickups.items():
                dist = self.haversine_distance(curr_lat, curr_lng, order.pickup.lat, order.pickup.lng)
                if dist < best_distance:
                    best_distance = dist
                    best_candidate = order.pickup
                    best_type = "PICKUP"
                    best_order = order

            # 2. Evaluate candidate DELIVERIES (only for orders that have already been picked up)
            for order_id, order in pending_deliveries.items():
                dist = self.haversine_distance(curr_lat, curr_lng, order.delivery.lat, order.delivery.lng)
                if dist < best_distance:
                    best_distance = dist
                    best_candidate = order.delivery
                    best_type = "DELIVERY"
                    best_order = order

            if not best_order or not best_candidate:
                break

            # Add to stops
            stop = ManifestStopResponse(
                sequence=seq,
                orderId=best_order.orderId,
                orderCode=best_order.orderCode,
                type=best_type,
                address=best_candidate.address,
                lat=best_candidate.lat,
                lng=best_candidate.lng
            )
            stops.append(stop)
            seq += 1
            total_distance += best_distance
            curr_lat = best_candidate.lat
            curr_lng = best_candidate.lng

            # Update state
            if best_type == "PICKUP":
                del pending_pickups[best_order.orderId]
                pending_deliveries[best_order.orderId] = best_order
            else:
                del pending_deliveries[best_order.orderId]

        return stops, total_distance
