import math
import logging
from typing import List, Dict, Any, Tuple, Optional
from app.models.vrp_schemas import (
    OptimizeVrpRequest,
    OptimizeVrpResponse,
    ManifestPlanResponse,
    ManifestStopResponse,
    OrderDispatchInput,
    VehicleDispatchInput,
)

logger = logging.getLogger("vrp_service")

# Try to import Google OR-Tools
try:
    from ortools.constraint_solver import routing_enums_pb2
    from ortools.constraint_solver import pywrapcp
    ORTOOLS_AVAILABLE = True
except ImportError:
    ORTOOLS_AVAILABLE = False
    logger.warning("Google OR-Tools is not installed. Falling back to heuristic VRP solver.")


class VrpService:
    """
    Capacitated Vehicle Routing Problem with Pickup and Delivery (VRP-PDP)
    Supports:
    - Dual Capacity constraints: Weight (kg) AND Volume (cbm)
    - Precedence Constraints: Pickup must precede Delivery on the same vehicle
    - Google OR-Tools Guided Local Search + Fallback Greedy Heuristic
    """

    @staticmethod
    def haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
        """Calculate great-circle distance between two points on Earth in kilometers."""
        radius = 6371.0  # km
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
        handling_minutes = num_stops * 5.0  # 5 mins per stop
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
        """Calculate vehicle box volume capacity in m³."""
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

        # 1. Prefer Google OR-Tools if available
        if ORTOOLS_AVAILABLE and len(orders) > 0:
            try:
                result = self._solve_with_ortools(orders, vehicles)
                if result is not None:
                    return result
            except Exception as e:
                logger.error(f"OR-Tools solver encountered error: {e}. Falling back to heuristic.", exc_info=True)

        # 2. Fallback to Nearest Neighbor Heuristic with Precedence & Capacity
        return self._solve_with_heuristic(orders, vehicles)

    # =========================================================================
    # GOOGLE OR-TOOLS SOLVER (VRP-PDP with Dual-Capacity Constraints)
    # =========================================================================
    def _solve_with_ortools(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput]
    ) -> Optional[OptimizeVrpResponse]:
        num_orders = len(orders)
        num_vehicles = len(vehicles)

        node_locations: List[Tuple[float, float]] = []
        node_order_map: Dict[int, OrderDispatchInput] = {}
        node_type_map: Dict[int, str] = {}
        node_address_map: Dict[int, str] = {}

        # Pickups
        for idx, o in enumerate(orders):
            node_id = len(node_locations)
            node_locations.append((o.pickup.lat, o.pickup.lng))
            node_order_map[node_id] = o
            node_type_map[node_id] = "PICKUP"
            node_address_map[node_id] = o.pickup.address or ""

        # Deliveries
        for idx, o in enumerate(orders):
            node_id = len(node_locations)
            node_locations.append((o.delivery.lat, o.delivery.lng))
            node_order_map[node_id] = o
            node_type_map[node_id] = "DELIVERY"
            node_address_map[node_id] = o.delivery.address or ""

        # Starts
        starts = []
        for v in vehicles:
            node_id = len(node_locations)
            lat = v.currentLocation.lat if v.currentLocation else orders[0].pickup.lat
            lng = v.currentLocation.lng if v.currentLocation else orders[0].pickup.lng
            node_locations.append((lat, lng))
            starts.append(node_id)
            node_type_map[node_id] = "START"
            node_address_map[node_id] = v.currentLocation.address if v.currentLocation else "Unknown"

        # Ends
        ends = []
        for v in vehicles:
            node_id = len(node_locations)
            lat = v.currentLocation.lat if v.currentLocation else orders[0].pickup.lat
            lng = v.currentLocation.lng if v.currentLocation else orders[0].pickup.lng
            node_locations.append((lat, lng))
            ends.append(node_id)
            node_type_map[node_id] = "END"
            node_address_map[node_id] = "End Location"

        num_nodes = len(node_locations)

        distance_matrix: List[List[int]] = []
        for i in range(num_nodes):
            row = []
            for j in range(num_nodes):
                if i == j:
                    row.append(0)
                elif j in ends:
                    row.append(0)
                else:
                    dist_km = self.haversine_distance(
                        node_locations[i][0], node_locations[i][1],
                        node_locations[j][0], node_locations[j][1]
                    )
                    row.append(int(dist_km * 1000))
            distance_matrix.append(row)

        weight_demands = [0] * num_nodes
        volume_demands = [0] * num_nodes

        for idx, o in enumerate(orders):
            p_node = idx
            d_node = num_orders + idx

            w = int(math.ceil(o.weightKg))
            v = int(math.ceil(self.get_order_volume(o) * 1000))

            weight_demands[p_node] = w
            weight_demands[d_node] = -w
            volume_demands[p_node] = v
            volume_demands[d_node] = -v

        vehicle_weight_capacities = [int(v.maxWeightKg) for v in vehicles]
        vehicle_volume_capacities = [int(self.get_vehicle_max_volume(v) * 1000) for v in vehicles]

        manager = pywrapcp.RoutingIndexManager(num_nodes, num_vehicles, starts, ends)
        routing = pywrapcp.RoutingModel(manager)

        def distance_callback(from_index: int, to_index: int) -> int:
            from_node = manager.IndexToNode(from_index)
            to_node = manager.IndexToNode(to_index)
            return distance_matrix[from_node][to_node]

        transit_callback_index = routing.RegisterTransitCallback(distance_callback)
        routing.SetArcCostEvaluatorOfAllVehicles(transit_callback_index)

        routing.AddDimension(
            transit_callback_index,
            0,
            10_000_000,
            True,
            "Distance"
        )
        distance_dimension = routing.GetDimensionOrDie("Distance")

        def weight_callback(from_index: int) -> int:
            from_node = manager.IndexToNode(from_index)
            return weight_demands[from_node]

        weight_callback_index = routing.RegisterUnaryTransitCallback(weight_callback)
        routing.AddDimensionWithVehicleCapacity(
            weight_callback_index,
            0,
            vehicle_weight_capacities,
            True,
            "Weight"
        )

        def volume_callback(from_index: int) -> int:
            from_node = manager.IndexToNode(from_index)
            return volume_demands[from_node]

        volume_callback_index = routing.RegisterUnaryTransitCallback(volume_callback)
        routing.AddDimensionWithVehicleCapacity(
            volume_callback_index,
            0,
            vehicle_volume_capacities,
            True,
            "Volume"
        )

        penalty = 10_000_000
        for idx in range(num_orders):
            p_node = idx
            d_node = num_orders + idx

            pickup_index = manager.NodeToIndex(p_node)
            delivery_index = manager.NodeToIndex(d_node)

            routing.AddPickupAndDelivery(pickup_index, delivery_index)
            routing.solver().Add(
                routing.VehicleVar(pickup_index) == routing.VehicleVar(delivery_index)
            )
            routing.solver().Add(
                distance_dimension.CumulVar(pickup_index) <= distance_dimension.CumulVar(delivery_index)
            )
            routing.AddDisjunction([pickup_index], penalty)
            routing.AddDisjunction([delivery_index], penalty)

        search_parameters = pywrapcp.DefaultRoutingSearchParameters()
        search_parameters.first_solution_strategy = (
            routing_enums_pb2.FirstSolutionStrategy.PARALLEL_CHEAPEST_INSERTION
        )
        search_parameters.local_search_metaheuristic = (
            routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
        )
        search_parameters.time_limit.seconds = 1

        solution = routing.SolveWithParameters(search_parameters)
        if not solution:
            return None

        manifests: List[ManifestPlanResponse] = []
        served_order_ids = set()

        for vehicle_id in range(num_vehicles):
            vehicle_info = vehicles[vehicle_id]
            index = routing.Start(vehicle_id)

            vehicle_stops: List[ManifestStopResponse] = []
            route_distance_meters = 0
            order_ids_in_route = set()
            seq = 1

            total_weight_kg = 0.0
            total_volume_cbm = 0.0

            while not routing.IsEnd(index):
                node_id = manager.IndexToNode(index)
                stype = node_type_map.get(node_id)
                if stype in ["PICKUP", "DELIVERY"]:
                    order = node_order_map[node_id]
                    order_ids_in_route.add(order.orderId)
                    served_order_ids.add(order.orderId)

                    if stype == "PICKUP":
                        total_weight_kg += order.weightKg
                        total_volume_cbm += self.get_order_volume(order)

                    stop = ManifestStopResponse(
                        sequence=seq,
                        orderId=order.orderId,
                        orderCode=order.orderCode,
                        type=stype,
                        address=node_address_map[node_id],
                        lat=node_locations[node_id][0],
                        lng=node_locations[node_id][1]
                    )
                    vehicle_stops.append(stop)
                    seq += 1

                previous_index = index
                index = solution.Value(routing.NextVar(index))
                route_distance_meters += routing.GetArcCostForVehicle(previous_index, index, vehicle_id)

            if vehicle_stops:
                dist_km = round(route_distance_meters / 1000.0, 2)
                est_min = self.estimate_travel_minutes(dist_km, len(vehicle_stops))
                w_util = round((total_weight_kg / vehicle_info.maxWeightKg) * 100.0, 1) if vehicle_info.maxWeightKg > 0 else 0.0
                max_v = self.get_vehicle_max_volume(vehicle_info)
                v_util = round((total_volume_cbm / max_v) * 100.0, 1) if max_v > 0 else 0.0

                manifest = ManifestPlanResponse(
                    vehicleId=vehicle_info.vehicleId,
                    driverId=vehicle_info.driverId,
                    plateNumber=vehicle_info.plateNumber,
                    totalWeightKg=round(total_weight_kg, 2),
                    totalVolumeCbm=round(total_volume_cbm, 3),
                    weightUtilizationPercent=w_util,
                    volumeUtilizationPercent=v_util,
                    totalDistanceKm=dist_km,
                    estimatedMinutes=est_min,
                    orderIds=list(order_ids_in_route),
                    stops=vehicle_stops
                )
                manifests.append(manifest)

        unassigned_ids = [o.orderId for o in orders if o.orderId not in served_order_ids]

        return OptimizeVrpResponse(
            success=True,
            totalManifests=len(manifests),
            unassignedOrders=unassigned_ids,
            manifests=manifests
        )

    def _solve_with_heuristic(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput]
    ) -> OptimizeVrpResponse:
        manifests: List[ManifestPlanResponse] = []
        remaining_orders = list(orders)
        
        vehicle_loads = {v.vehicleId: {'weight': 0.0, 'volume': 0.0, 'orders': []} for v in vehicles}
        
        for order in remaining_orders:
            best_vehicle = None
            best_dist = float('inf')
            
            for vehicle in vehicles:
                max_w = vehicle.maxWeightKg
                max_v = self.get_vehicle_max_volume(vehicle)
                
                curr_w = vehicle_loads[vehicle.vehicleId]['weight']
                curr_v = vehicle_loads[vehicle.vehicleId]['volume']
                
                o_vol = self.get_order_volume(order)
                if curr_w + order.weightKg <= max_w and curr_v + o_vol <= max_v:
                    v_lat = vehicle.currentLocation.lat if vehicle.currentLocation else order.pickup.lat
                    v_lng = vehicle.currentLocation.lng if vehicle.currentLocation else order.pickup.lng
                    
                    dist = self.haversine_distance(v_lat, v_lng, order.pickup.lat, order.pickup.lng)
                    if dist < best_dist:
                        best_dist = dist
                        best_vehicle = vehicle
            
            if best_vehicle:
                vehicle_loads[best_vehicle.vehicleId]['weight'] += order.weightKg
                vehicle_loads[best_vehicle.vehicleId]['volume'] += self.get_order_volume(order)
                vehicle_loads[best_vehicle.vehicleId]['orders'].append(order)
                
        for vehicle in vehicles:
            v_orders = vehicle_loads[vehicle.vehicleId]['orders']
            if not v_orders:
                continue
                
            stops, total_dist = self._sequence_stops_for_vehicle(vehicle, v_orders)
            est_minutes = self.estimate_travel_minutes(total_dist, len(stops))
            
            w_util = round((vehicle_loads[vehicle.vehicleId]['weight'] / vehicle.maxWeightKg) * 100.0, 1) if vehicle.maxWeightKg > 0 else 0.0
            max_v = self.get_vehicle_max_volume(vehicle)
            v_util = round((vehicle_loads[vehicle.vehicleId]['volume'] / max_v) * 100.0, 1) if max_v > 0 else 0.0
            
            manifest = ManifestPlanResponse(
                vehicleId=vehicle.vehicleId,
                driverId=vehicle.driverId,
                plateNumber=vehicle.plateNumber,
                totalWeightKg=round(vehicle_loads[vehicle.vehicleId]['weight'], 2),
                totalVolumeCbm=round(vehicle_loads[vehicle.vehicleId]['volume'], 3),
                weightUtilizationPercent=w_util,
                volumeUtilizationPercent=v_util,
                totalDistanceKm=round(total_dist, 2),
                estimatedMinutes=est_minutes,
                orderIds=[o.orderId for o in v_orders],
                stops=stops
            )
            manifests.append(manifest)
            
        assigned = []
        for v in vehicle_loads.values():
            assigned.extend([o.orderId for o in v['orders']])
            
        unassigned = [o.orderId for o in orders if o.orderId not in assigned]
        
        return OptimizeVrpResponse(
            success=True,
            totalManifests=len(manifests),
            unassignedOrders=unassigned,
            manifests=manifests
        )

    def _sequence_stops_for_vehicle(
        self,
        vehicle: VehicleDispatchInput,
        orders: List[OrderDispatchInput]
    ) -> Tuple[List[ManifestStopResponse], float]:
        stops: List[ManifestStopResponse] = []
        total_distance = 0.0

        curr_lat = vehicle.currentLocation.lat if vehicle.currentLocation else orders[0].pickup.lat
        curr_lng = vehicle.currentLocation.lng if vehicle.currentLocation else orders[0].pickup.lng

        pending_pickups: Dict[str, OrderDispatchInput] = {o.orderId: o for o in orders}
        pending_deliveries: Dict[str, OrderDispatchInput] = {}

        seq = 1

        while pending_pickups or pending_deliveries:
            best_candidate = None
            best_distance = float('inf')
            best_type = None
            best_order = None

            for order_id, order in pending_pickups.items():
                dist = self.haversine_distance(curr_lat, curr_lng, order.pickup.lat, order.pickup.lng)
                if dist < best_distance:
                    best_distance = dist
                    best_candidate = order.pickup
                    best_type = "PICKUP"
                    best_order = order

            for order_id, order in pending_deliveries.items():
                dist = self.haversine_distance(curr_lat, curr_lng, order.delivery.lat, order.delivery.lng)
                if dist < best_distance:
                    best_distance = dist
                    best_candidate = order.delivery
                    best_type = "DELIVERY"
                    best_order = order

            if not best_order or not best_candidate:
                break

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

            if best_type == "PICKUP":
                del pending_pickups[best_order.orderId]
                pending_deliveries[best_order.orderId] = best_order
            else:
                del pending_deliveries[best_order.orderId]

        return stops, total_distance


# Export alias for compatibility
VrpOptimizationService = VrpService

