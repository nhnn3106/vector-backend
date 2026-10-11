import math
import logging
from typing import List, Dict, Any, Tuple, Optional, Set
from app.models.vrp_schemas import (
    OptimizeVrpRequest,
    OptimizeVrpResponse,
    ManifestPlanResponse,
    ManifestStopResponse,
    OrderDispatchInput,
    VehicleDispatchInput,
)
from app.services.osrm_service import OsrmService
from app.services.bin_packing_service import BinPackingService

logger = logging.getLogger("vrp_service")

# How many times a plan is re-solved after the packing check rejected items.
MAX_PACKING_REPAIRS = 6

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
    - Dynamic En-route Insertion: Supports vehicles with existing pending stops
    - Google OR-Tools Guided Local Search + Fallback Greedy PDP Heuristic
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
            return max(calculated, order.volumeCbm or 0.01)
        return order.volumeCbm or 0.01

    @staticmethod
    def get_escrow_demand(order: OrderDispatchInput) -> int:
        """Escrow the driver must hold for this order (VND), rounded up."""
        return int(math.ceil(max(0.0, order.declaredValue or 0.0)))

    @staticmethod
    def get_escrow_capacity(vehicle: VehicleDispatchInput) -> Optional[int]:
        """Escrow the driver can still hold (VND), rounded down; None = unconstrained."""
        if vehicle.escrowCapacity is None:
            return None
        return max(0, int(math.floor(vehicle.escrowCapacity)))

    @staticmethod
    def get_vehicle_max_volume(vehicle: VehicleDispatchInput) -> float:
        """Calculate vehicle box volume capacity in m³."""
        if vehicle.boxLengthM and vehicle.boxWidthM and vehicle.boxHeightM:
            calculated = vehicle.boxLengthM * vehicle.boxWidthM * vehicle.boxHeightM
            return max(calculated, vehicle.maxVolumeCbm or 5.0)
        return vehicle.maxVolumeCbm or 5.0

    async def optimize_routes(self, request: OptimizeVrpRequest) -> OptimizeVrpResponse:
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
                # The solver only sees weight/volume totals and per-item box limits. After
                # each solve, arrange every manifest's items in its cargo box (3D packing
                # with rotation); an item that does not fit is forbidden on that vehicle
                # and the plan is solved again, so it goes to another vehicle or stays
                # unassigned instead of being loaded into a box it cannot fit.
                forbidden: Set[Tuple[str, str]] = set()
                pinned: Dict[str, str] = {}
                result = None
                for attempt in range(MAX_PACKING_REPAIRS + 1):
                    result = await self._solve_with_ortools(orders, vehicles, forbidden, pinned)
                    if result is None:
                        break
                    rejected = self._packing_rejects(result, orders, vehicles)
                    if not rejected:
                        break
                    logger.warning(
                        f"Packing check rejected {sum(len(v) for v in rejected.values())} item(s) "
                        f"on attempt {attempt + 1}; re-solving without them on those vehicles."
                    )
                    # Keep what already fits where it is and only let the rejected items look
                    # for another vehicle (otherwise the solver just moves the whole load to
                    # the next vehicle and is rejected again).
                    for manifest in result.manifests:
                        for order_id in manifest.orderIds:
                            pinned[order_id] = manifest.vehicleId
                    for vehicle_id, ids in rejected.items():
                        for order_id in ids:
                            pinned.pop(order_id, None)
                            forbidden.add((order_id, vehicle_id))
                if result is not None:
                    logger.info(f"OR-Tools solver successfully optimized {result.totalManifests} manifests.")
                    return result
            except Exception as e:
                logger.error(f"OR-Tools solver encountered error: {e}. Falling back to heuristic.", exc_info=True)

        # 2. Fallback to Nearest Neighbor Heuristic with Precedence & Capacity
        logger.info("Executing robust Nearest-Neighbor PDP Heuristic solver...")
        return self._solve_with_heuristic(orders, vehicles)

    # =========================================================================
    # GOOGLE OR-TOOLS SOLVER (VRP-PDP with Dual-Capacity Constraints & En-route)
    # =========================================================================
    def _packing_rejects(
        self,
        result: OptimizeVrpResponse,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
    ) -> Dict[str, List[str]]:
        """vehicleId -> orderIds of its manifest that cannot be arranged in the cargo box."""
        order_by_id = {o.orderId: o for o in orders}
        vehicle_by_id = {v.vehicleId: v for v in vehicles}
        packer = BinPackingService()
        rejected: Dict[str, List[str]] = {}
        for manifest in result.manifests:
            vehicle = vehicle_by_id.get(manifest.vehicleId)
            items = [order_by_id[oid] for oid in manifest.orderIds if oid in order_by_id]
            if vehicle is None or len(items) < 2:
                continue
            unfit = packer.unpackable_orders(items, vehicle)
            if unfit:
                rejected[manifest.vehicleId] = unfit
        return rejected

    async def _solve_with_ortools(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput],
        forbidden: Optional[Set[Tuple[str, str]]] = None,
        pinned: Optional[Dict[str, str]] = None,
    ) -> Optional[OptimizeVrpResponse]:
        forbidden = forbidden or set()
        pinned = pinned or {}
        num_orders = len(orders)
        num_vehicles = len(vehicles)

        node_locations: List[Tuple[float, float]] = []
        node_order_map: Dict[int, OrderDispatchInput] = {}
        node_pending_map: Dict[int, Any] = {}
        node_type_map: Dict[int, str] = {}
        node_address_map: Dict[int, str] = {}

        weight_demands: List[int] = []
        volume_demands: List[int] = []

        # 1. Pickups for New Orders (nodes 0 .. num_orders - 1)
        for idx, o in enumerate(orders):
            node_id = len(node_locations)
            node_locations.append((o.pickup.lat, o.pickup.lng))
            node_order_map[node_id] = o
            node_type_map[node_id] = "PICKUP"
            node_address_map[node_id] = o.pickup.address or ""
            
            w = int(math.ceil(o.weightKg or 1.0))
            v = int(math.ceil(self.get_order_volume(o) * 1000))
            weight_demands.append(w)
            volume_demands.append(v)

        # 2. Deliveries for New Orders (nodes num_orders .. 2*num_orders - 1)
        for idx, o in enumerate(orders):
            node_id = len(node_locations)
            node_locations.append((o.delivery.lat, o.delivery.lng))
            node_order_map[node_id] = o
            node_type_map[node_id] = "DELIVERY"
            node_address_map[node_id] = o.delivery.address or ""
            
            w = int(math.ceil(o.weightKg or 1.0))
            v = int(math.ceil(self.get_order_volume(o) * 1000))
            weight_demands.append(-w)
            volume_demands.append(-v)

        # 3. Pending Stops for En-route Vehicles
        vehicle_required_nodes: Dict[int, List[int]] = {i: [] for i in range(num_vehicles)}
        for v_idx, v in enumerate(vehicles):
            stops = v.pendingStops or []
            for stop in stops:
                node_id = len(node_locations)
                node_locations.append((stop.lat, stop.lng))
                node_pending_map[node_id] = stop
                node_type_map[node_id] = "PENDING_" + (stop.type or "PICKUP")
                node_address_map[node_id] = stop.address or ""
                vehicle_required_nodes[v_idx].append(node_id)
                
                # If loading during pending pickup vs unloading pending delivery
                w = int(math.ceil(stop.weightKg or 0.0))
                v = int(math.ceil((stop.volumeCbm or 0.0) * 1000))
                if stop.type == "DELIVERY":
                    weight_demands.append(-w)
                    volume_demands.append(-v)
                else:
                    weight_demands.append(w)
                    volume_demands.append(v)

        # 4. Starts
        starts: List[int] = []
        for v in vehicles:
            node_id = len(node_locations)
            lat = v.currentLocation.lat if v.currentLocation else orders[0].pickup.lat
            lng = v.currentLocation.lng if v.currentLocation else orders[0].pickup.lng
            node_locations.append((lat, lng))
            starts.append(node_id)
            node_type_map[node_id] = "START"
            node_address_map[node_id] = "Current Location"
            
            # Start demand is 0, initial load is tracked via currentWeightKg
            weight_demands.append(0)
            volume_demands.append(0)

        # 5. Ends
        ends: List[int] = []
        for v in vehicles:
            node_id = len(node_locations)
            lat = v.currentLocation.lat if v.currentLocation else orders[0].pickup.lat
            lng = v.currentLocation.lng if v.currentLocation else orders[0].pickup.lng
            node_locations.append((lat, lng))
            ends.append(node_id)
            node_type_map[node_id] = "END"
            node_address_map[node_id] = "End Location"
            
            weight_demands.append(0)
            volume_demands.append(0)

        num_nodes = len(node_locations)

        # Distance Matrix & Time Matrix
        distance_matrix: List[List[int]] = []
        time_matrix: List[List[int]] = []
        SERVICE_TIME_MIN = 5 # 5 mins per stop
        
        try:
            # osrm_service expects (lon, lat)
            osrm_coords = [(lon, lat) for lat, lon in node_locations]
            osrm_client = OsrmService()
            matrix_data = await osrm_client.get_distance_matrix(osrm_coords)
            osrm_distances = matrix_data.get("distances_km", [])
            osrm_durations = matrix_data.get("durations_min", [])
            
            for i in range(num_nodes):
                dist_row = []
                time_row = []
                for j in range(num_nodes):
                    if i == j or j in ends:
                        dist_row.append(0)
                        time_row.append(0)
                    else:
                        dist_km = osrm_distances[i][j]
                        dur_min = osrm_durations[i][j] if i < len(osrm_durations) and j < len(osrm_durations[i]) else None
                        
                        if dist_km is None or dist_km >= 9999.0:
                            dist_km = 9999.0 # large penalty
                        if dur_min is None or dur_min >= 9999.0:
                            dur_min = (dist_km / 30.0) * 60.0 # fallback: 30 km/h
                            
                        dist_row.append(int(dist_km * 1000))
                        time_row.append(int(dur_min) + SERVICE_TIME_MIN)
                distance_matrix.append(dist_row)
                time_matrix.append(time_row)
            logger.info("Successfully fetched OSRM distance and time matrix.")
        except Exception as e:
            logger.warning(f"OSRM distance matrix failed: {e}. Falling back to Haversine.")
            distance_matrix = []
            time_matrix = []
            for i in range(num_nodes):
                dist_row = []
                time_row = []
                for j in range(num_nodes):
                    if i == j or j in ends:
                        dist_row.append(0)
                        time_row.append(0)
                    else:
                        dist_km = self.haversine_distance(
                            node_locations[i][0], node_locations[i][1],
                            node_locations[j][0], node_locations[j][1]
                        )
                        dur_min = (dist_km / 30.0) * 60.0
                        dist_row.append(int(dist_km * 1000))
                        time_row.append(int(dur_min) + SERVICE_TIME_MIN)
                distance_matrix.append(dist_row)
                time_matrix.append(time_row)

        # Demands are rounded up while capacities are rounded down, so the
        # integer model remains conservative and never creates payload room
        # that the physical vehicle does not have. A full vehicle must keep a
        # zero remaining capacity; the old 100 kg / 100 L floor allowed real
        # overloads on small or already-loaded vehicles.
        vehicle_weight_capacities = [
            max(0, math.floor(v.maxWeightKg - (v.currentWeightKg or 0)))
            for v in vehicles
        ]
        vehicle_volume_capacities = [
            max(
                0,
                math.floor(
                    (self.get_vehicle_max_volume(v) - (v.currentVolumeCbm or 0))
                    * 1000
                ),
            )
            for v in vehicles
        ]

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

        # Time Dimension
        def time_callback(from_index: int, to_index: int) -> int:
            from_node = manager.IndexToNode(from_index)
            to_node = manager.IndexToNode(to_index)
            return time_matrix[from_node][to_node]

        time_callback_index = routing.RegisterTransitCallback(time_callback)
        routing.AddDimension(
            time_callback_index,
            1440, # allow waiting time up to 24 hours
            1440, # maximum time per vehicle
            False, # Don't force start cumul to zero
            "Time"
        )
        time_dimension = routing.GetDimensionOrDie("Time")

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

        # The Weight/Volume dimensions above only bound the load on board at any
        # moment, so one vehicle could still be handed a manifest whose total is far
        # above its capacity by serving units back to back (pick up, deliver, pick
        # up, ...). A manifest is a single trip, so also cap the cumulative amount
        # picked up along the route: only pickups count, deliveries add nothing.
        total_weight_demands = [max(0, d) for d in weight_demands]
        total_volume_demands = [max(0, d) for d in volume_demands]

        def total_weight_callback(from_index: int) -> int:
            return total_weight_demands[manager.IndexToNode(from_index)]

        routing.AddDimensionWithVehicleCapacity(
            routing.RegisterUnaryTransitCallback(total_weight_callback),
            0,
            vehicle_weight_capacities,
            True,
            "TotalWeight"
        )

        def total_volume_callback(from_index: int) -> int:
            return total_volume_demands[manager.IndexToNode(from_index)]

        routing.AddDimensionWithVehicleCapacity(
            routing.RegisterUnaryTransitCallback(total_volume_callback),
            0,
            vehicle_volume_capacities,
            True,
            "TotalVolume"
        )

        # Escrow: the driver holds the declared value of every new order from
        # the moment they accept, until each order settles, so the total over
        # the whole route (pickups only, like TotalWeight) must fit the
        # driver's available balance. Pending stops of an en-route vehicle are
        # already held and have been taken out of that balance.
        escrow_demands = [0] * num_nodes
        for idx, o in enumerate(orders):
            escrow_demands[idx] = self.get_escrow_demand(o)
        escrow_capacities = [self.get_escrow_capacity(v) for v in vehicles]
        if any(escrow_demands) and any(cap is not None for cap in escrow_capacities):
            unconstrained = sum(escrow_demands)

            def escrow_callback(from_index: int) -> int:
                return escrow_demands[manager.IndexToNode(from_index)]

            routing.AddDimensionWithVehicleCapacity(
                routing.RegisterUnaryTransitCallback(escrow_callback),
                0,
                [unconstrained if cap is None else cap for cap in escrow_capacities],
                True,
                "Escrow"
            )

        penalty = 1_000_000
        
        # New Orders Constraints (Pickup & Delivery pair)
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
                routing.ActiveVar(pickup_index) == routing.ActiveVar(delivery_index)
            )
            routing.solver().Add(
                distance_dimension.CumulVar(pickup_index) <= distance_dimension.CumulVar(delivery_index)
            )
            routing.solver().Add(
                time_dimension.CumulVar(pickup_index) <= time_dimension.CumulVar(delivery_index)
            )
            # Time Windows for Orders
            order = node_order_map[p_node]
            if getattr(order, 'pickupTimeWindow', None):
                time_dimension.CumulVar(pickup_index).SetRange(
                    int(order.pickupTimeWindow.startMin),
                    int(order.pickupTimeWindow.endMin)
                )
            if getattr(order, 'deliveryTimeWindow', None):
                time_dimension.CumulVar(delivery_index).SetRange(
                    int(order.deliveryTimeWindow.startMin),
                    int(order.deliveryTimeWindow.endMin)
                )

            # Restrict the pair to vehicles that can carry the order and whose
            # box dimensions pass the current screening logic. Aggregate
            # weight and volume remain enforced by the OR-Tools dimensions at
            # every route point.
            allowed_vehicle_indices = []
            escrow_demand = self.get_escrow_demand(order)
            for vehicle_index, vehicle in enumerate(vehicles):
                escrow_capacity = escrow_capacities[vehicle_index]
                if escrow_capacity is not None and escrow_demand > escrow_capacity:
                    continue
                remaining_weight = (
                    vehicle.maxWeightKg - (vehicle.currentWeightKg or 0)
                )
                remaining_volume = (
                    self.get_vehicle_max_volume(vehicle)
                    - (vehicle.currentVolumeCbm or 0)
                )
                packing_eval = BinPackingService().evaluate_packing([order], vehicle)
                if (
                    (order.weightKg or 0.0) <= remaining_weight
                    and self.get_order_volume(order) <= remaining_volume
                    and packing_eval.get("is_feasible", False)
                    and (order.orderId, vehicle.vehicleId) not in forbidden
                ):
                    allowed_vehicle_indices.append(vehicle_index)

            pinned_vehicle = pinned.get(order.orderId)
            if pinned_vehicle is not None:
                pinned_indices = [i for i, v in enumerate(vehicles) if v.vehicleId == pinned_vehicle]
                if pinned_indices and pinned_indices[0] in allowed_vehicle_indices:
                    allowed_vehicle_indices = pinned_indices

            if allowed_vehicle_indices:
                disallowed_vehicle_indices = (
                    set(range(num_vehicles)) - set(allowed_vehicle_indices)
                )
                for vehicle_index in disallowed_vehicle_indices:
                    routing.solver().Add(
                        routing.VehicleVar(pickup_index) != vehicle_index
                    )
                    routing.solver().Add(
                        routing.VehicleVar(delivery_index) != vehicle_index
                    )
            else:
                routing.solver().Add(routing.ActiveVar(pickup_index) == 0)
                routing.solver().Add(routing.ActiveVar(delivery_index) == 0)

            # Both pickup and delivery share the same disjunction pair.
            routing.AddDisjunction([pickup_index, delivery_index], penalty, 2)

        # Pending Stops Constraints (En-route Insertion Logic)
        for v_idx, nodes in vehicle_required_nodes.items():
            for node_id in nodes:
                node_idx = manager.NodeToIndex(node_id)
                routing.solver().Add(routing.VehicleVar(node_idx) == v_idx)
                
            if len(nodes) > 0:
                for i in range(len(nodes) - 1):
                    node1_idx = manager.NodeToIndex(nodes[i])
                    node2_idx = manager.NodeToIndex(nodes[i+1])
                    routing.solver().Add(
                        distance_dimension.CumulVar(node1_idx) <= distance_dimension.CumulVar(node2_idx)
                    )
                    routing.solver().Add(
                        time_dimension.CumulVar(node1_idx) <= time_dimension.CumulVar(node2_idx)
                    )

        # Vehicle Shift Time Windows Constraints
        for v_idx, vehicle in enumerate(vehicles):
            end_idx = routing.End(v_idx)
            if getattr(vehicle, 'shiftTimeWindow', None):
                time_dimension.CumulVar(end_idx).SetMax(
                    int(vehicle.shiftTimeWindow.endMin)
                )

        search_parameters = pywrapcp.DefaultRoutingSearchParameters()
        search_parameters.first_solution_strategy = (
            routing_enums_pb2.FirstSolutionStrategy.PARALLEL_CHEAPEST_INSERTION
        )
        search_parameters.local_search_metaheuristic = (
            routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
        )
        search_parameters.time_limit.seconds = 3

        solution = routing.SolveWithParameters(search_parameters)
        if not solution:
            logger.warning("OR-Tools solver found no feasible solution within time limit.")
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
            total_weight = vehicle_info.currentWeightKg or 0.0
            total_volume = vehicle_info.currentVolumeCbm or 0.0

            while not routing.IsEnd(index):
                node_id = manager.IndexToNode(index)
                stype = node_type_map.get(node_id)
                
                if stype in ["PICKUP", "DELIVERY", "PENDING_PICKUP", "PENDING_DELIVERY"]:
                    if stype in ["PICKUP", "DELIVERY"]:
                        order = node_order_map[node_id]
                        order_ids_in_route.add(order.orderId)
                        served_order_ids.add(order.orderId)
                        
                        if stype == "PICKUP":
                            total_weight += order.weightKg or 0.0
                            total_volume += self.get_order_volume(order)
                        
                        stop_res = ManifestStopResponse(
                            sequence=seq,
                            orderId=order.orderId,
                            orderCode=order.orderCode,
                            type=stype,
                            address=node_address_map[node_id],
                            lat=node_locations[node_id][0],
                            lng=node_locations[node_id][1]
                        )
                    else:
                        stop = node_pending_map[node_id]
                        order_ids_in_route.add(stop.orderId)
                        clean_type = "PICKUP" if "PICKUP" in stype else "DELIVERY"
                        
                        stop_res = ManifestStopResponse(
                            sequence=seq,
                            orderId=stop.orderId,
                            orderCode=stop.orderCode,
                            type=clean_type,
                            address=node_address_map[node_id],
                            lat=node_locations[node_id][0],
                            lng=node_locations[node_id][1]
                        )
                    
                    vehicle_stops.append(stop_res)
                    seq += 1

                previous_index = index
                index = solution.Value(routing.NextVar(index))
                route_distance_meters += routing.GetArcCostForVehicle(previous_index, index, vehicle_id)

            if vehicle_stops:
                dist_km = round(route_distance_meters / 1000.0, 2)
                est_min = self.estimate_travel_minutes(dist_km, len(vehicle_stops))
                
                max_w = vehicle_info.maxWeightKg or 1500.0
                max_v = self.get_vehicle_max_volume(vehicle_info)
                
                # Check 3D Bin Packing
                assigned_orders = [node_order_map[node_id] for node_id in node_order_map if node_order_map[node_id].orderId in order_ids_in_route]
                # Filter unique since order_ids_in_route is a set, but node_order_map has pickups and deliveries
                unique_assigned_orders = {o.orderId: o for o in assigned_orders}.values()
                
                packing_eval = BinPackingService().evaluate_packing(list(unique_assigned_orders), vehicle_info)
                warnings = packing_eval.get("warnings", [])

                manifest = ManifestPlanResponse(
                    vehicleId=vehicle_info.vehicleId,
                    driverId=vehicle_info.driverId,
                    plateNumber=vehicle_info.plateNumber,
                    totalWeightKg=round(total_weight, 2),
                    totalVolumeCbm=round(total_volume, 3),
                    weightUtilizationPercent=round(min(100.0, (total_weight / max_w) * 100.0), 1),
                    volumeUtilizationPercent=round(min(100.0, (total_volume / max_v) * 100.0), 1),
                    totalDistanceKm=dist_km,
                    estimatedMinutes=est_min,
                    orderIds=list(order_ids_in_route),
                    stops=vehicle_stops,
                    packingWarnings=warnings
                )
                manifests.append(manifest)

        unassigned_ids = [o.orderId for o in orders if o.orderId not in served_order_ids]

        return OptimizeVrpResponse(
            success=True,
            totalManifests=len(manifests),
            unassignedOrders=unassigned_ids,
            manifests=manifests
        )

    # =========================================================================
    # ROBUST GREEDY HEURISTIC SOLVER (Guaranteed never crashes)
    # =========================================================================
    def _solve_with_heuristic(
        self,
        orders: List[OrderDispatchInput],
        vehicles: List[VehicleDispatchInput]
    ) -> OptimizeVrpResponse:
        manifests: List[ManifestPlanResponse] = []
        unassigned_orders = list(orders)

        for v in vehicles:
            if not unassigned_orders:
                break

            max_w = v.maxWeightKg or 1500.0
            max_v = self.get_vehicle_max_volume(v)
            cur_w = v.currentWeightKg or 0.0
            cur_v = v.currentVolumeCbm or 0.0

            cur_lat = v.currentLocation.lat if v.currentLocation else unassigned_orders[0].pickup.lat
            cur_lng = v.currentLocation.lng if v.currentLocation else unassigned_orders[0].pickup.lng

            assigned_orders: List[OrderDispatchInput] = []
            remaining_orders: List[OrderDispatchInput] = []
            escrow_left = self.get_escrow_capacity(v)

            for o in unassigned_orders:
                o_vol = self.get_order_volume(o)
                o_w = o.weightKg or 1.0
                o_escrow = self.get_escrow_demand(o)
                escrow_ok = escrow_left is None or o_escrow <= escrow_left
                if (cur_w + o_w <= max_w) and (cur_v + o_vol <= max_v) and escrow_ok:
                    cur_w += o_w
                    cur_v += o_vol
                    if escrow_left is not None:
                        escrow_left -= o_escrow
                    assigned_orders.append(o)
                else:
                    remaining_orders.append(o)

            if not assigned_orders:
                continue

            unassigned_orders = remaining_orders

            # Build sequence of stops: existing pending stops first (the vehicle
            # is already committed to them and must not lose them), then new
            # pickups/deliveries grouped and sorted by distance.
            stops: List[ManifestStopResponse] = []
            seq = 1
            total_dist_km = 0.0
            last_lat, last_lng = cur_lat, cur_lng

            for pending in (v.pendingStops or []):
                total_dist_km += self.haversine_distance(last_lat, last_lng, pending.lat, pending.lng)
                last_lat, last_lng = pending.lat, pending.lng
                stops.append(ManifestStopResponse(
                    sequence=seq,
                    orderId=pending.orderId,
                    orderCode=pending.orderCode,
                    type=pending.type,
                    address=pending.address or ("Pickup" if pending.type == "PICKUP" else "Delivery"),
                    lat=pending.lat,
                    lng=pending.lng
                ))
                seq += 1

            # 1. First add Pickups sorted by nearest neighbor
            pending_pickups = list(assigned_orders)
            while pending_pickups:
                nearest = min(pending_pickups, key=lambda x: self.haversine_distance(last_lat, last_lng, x.pickup.lat, x.pickup.lng))
                dist = self.haversine_distance(last_lat, last_lng, nearest.pickup.lat, nearest.pickup.lng)
                total_dist_km += dist
                last_lat, last_lng = nearest.pickup.lat, nearest.pickup.lng

                stops.append(ManifestStopResponse(
                    sequence=seq,
                    orderId=nearest.orderId,
                    orderCode=nearest.orderCode,
                    type="PICKUP",
                    address=nearest.pickup.address or "Pickup",
                    lat=nearest.pickup.lat,
                    lng=nearest.pickup.lng
                ))
                seq += 1
                pending_pickups.remove(nearest)

            # 2. Then add Deliveries sorted by nearest neighbor
            pending_deliveries = list(assigned_orders)
            while pending_deliveries:
                nearest = min(pending_deliveries, key=lambda x: self.haversine_distance(last_lat, last_lng, x.delivery.lat, x.delivery.lng))
                dist = self.haversine_distance(last_lat, last_lng, nearest.delivery.lat, nearest.delivery.lng)
                total_dist_km += dist
                last_lat, last_lng = nearest.delivery.lat, nearest.delivery.lng

                stops.append(ManifestStopResponse(
                    sequence=seq,
                    orderId=nearest.orderId,
                    orderCode=nearest.orderCode,
                    type="DELIVERY",
                    address=nearest.delivery.address or "Delivery",
                    lat=nearest.delivery.lat,
                    lng=nearest.delivery.lng
                ))
                seq += 1
                pending_deliveries.remove(nearest)

            total_dist_km = round(total_dist_km, 2)
            est_minutes = self.estimate_travel_minutes(total_dist_km, len(stops))

            # Check 3D Bin Packing
            packing_eval = BinPackingService().evaluate_packing(assigned_orders, v)
            warnings = packing_eval.get("warnings", [])

            manifest = ManifestPlanResponse(
                vehicleId=v.vehicleId,
                driverId=v.driverId,
                plateNumber=v.plateNumber,
                totalWeightKg=round(cur_w, 2),
                totalVolumeCbm=round(cur_v, 3),
                weightUtilizationPercent=round(min(100.0, (cur_w / max_w) * 100.0), 1),
                volumeUtilizationPercent=round(min(100.0, (cur_v / max_v) * 100.0), 1),
                totalDistanceKm=total_dist_km,
                estimatedMinutes=est_minutes,
                orderIds=[o.orderId for o in assigned_orders],
                stops=stops,
                packingWarnings=warnings
            )
            manifests.append(manifest)

        return OptimizeVrpResponse(
            success=True,
            totalManifests=len(manifests),
            unassignedOrders=[o.orderId for o in unassigned_orders],
            manifests=manifests
        )


# Export alias for compatibility
VrpOptimizationService = VrpService
