from pydantic import BaseModel, Field, ConfigDict, model_serializer, model_validator
from typing import List, Optional, Literal
from datetime import datetime
from uuid import UUID


class ProvenanceModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SolverProvenance(ProvenanceModel):
    engine: Literal["ORTOOLS", "HEURISTIC", "NONE"] = "NONE"
    outcome: Literal["SOLUTION", "NO_SOLUTION", "ERROR", "NOT_RUN"] = "NOT_RUN"


class MatrixProvenance(ProvenanceModel):
    distanceSource: Literal["OSRM", "HAVERSINE", "MIXED", "NONE", "UNKNOWN"] = "NONE"
    durationSource: Literal["OSRM", "SPEED_ESTIMATE", "MIXED", "NONE", "UNKNOWN"] = "NONE"
    complete: bool = False


class MetricProvenance(ProvenanceModel):
    distanceSource: Literal["OSRM", "HAVERSINE", "MIXED", "NONE", "UNKNOWN"] = "UNKNOWN"
    durationSource: Literal["SPEED_PLUS_HANDLING_ESTIMATE", "NONE", "UNKNOWN"] = "UNKNOWN"


class CoverageProvenance(ProvenanceModel):
    status: Literal["COMPLETE", "PARTIAL", "INVALID", "UNKNOWN"]
    inputCount: int = Field(ge=0)
    assignedCount: int = Field(ge=0)
    unassignedCount: int = Field(ge=0)
    physicalUnitCoverage: Literal["UNKNOWN"] = "UNKNOWN"
    pendingStopsPreserved: Literal["YES", "NO", "UNKNOWN"]


ProvenanceReason = Literal[
    "ORTOOLS_UNAVAILABLE", "SOLVER_ERROR", "NO_SOLUTION", "HEURISTIC_FALLBACK",
    "MATRIX_FALLBACK", "MATRIX_INCOMPLETE", "ESTIMATED_DURATION", "INPUT_INCOMPLETE",
    "PHYSICAL_UNIT_UNKNOWN", "COVERAGE_INVALID", "COVERAGE_PARTIAL", "PENDING_STOPS_LOST",
    "PACKING_REPAIR_LIMIT", "PACKING_FAILED", "PACKING_UNKNOWN", "EXECUTION_FAILED",
    "NO_PLANS", "METRICS_INVALID",
]


class VrpProvenance(ProvenanceModel):
    version: Literal[1] = 1
    executionId: UUID
    startedAt: datetime
    completedAt: datetime
    inputFingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    solver: SolverProvenance
    matrix: MatrixProvenance
    returnedMetrics: MetricProvenance
    coverage: CoverageProvenance
    inputsComplete: bool
    finalPacking: Literal["PASS", "FAIL", "UNKNOWN"]
    quality: Literal["VERIFIED", "DEGRADED", "UNKNOWN", "FAILED"]
    reasonCodes: List[ProvenanceReason] = Field(max_length=18)

    @model_validator(mode="after")
    def reject_unsupported_verification(self):
        if self.quality == "VERIFIED":
            raise ValueError("Version 1 cannot verify physical-unit coverage or returned estimated duration")
        return self


class LocationPoint(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0, description="Latitude coordinate")
    lng: float = Field(..., ge=-180.0, le=180.0, description="Longitude coordinate")
    address: Optional[str] = Field(None, description="Physical address string")


class TimeWindow(BaseModel):
    startMin: float = Field(default=0.0, description="Start time window in minutes from shift start")
    endMin: float = Field(default=1440.0, description="End time window in minutes from shift start")


class ManifestStopInput(BaseModel):
    sequence: int = Field(..., description="1-indexed sequence order of this stop")
    orderId: str = Field(..., description="Associated Order UUID")
    orderCode: Optional[str] = Field(None, description="Order code")
    type: Literal["PICKUP", "DELIVERY"] = Field(..., description="Action to perform at this stop")
    address: Optional[str] = Field(None, description="Stop address")
    lat: float = Field(..., ge=-90.0, le=90.0, description="Latitude")
    lng: float = Field(..., ge=-180.0, le=180.0, description="Longitude")
    weightKg: float = Field(default=0.0, description="Weight to load (positive) or unload (negative) at this stop")
    volumeCbm: float = Field(default=0.0, description="Volume to load (positive) or unload (negative) at this stop")
    stopId: Optional[str] = Field(None, description="Existing ManifestStop id, echoed back so callers can re-sequence in place")
    status: Optional[str] = Field(None, description="PENDING, IN_PROGRESS or ARRIVED; ARRIVED stops are pinned first")
    shipmentUnitIds: Optional[List[str]] = Field(None, description="Shipment units handled at this stop")


class OrderDispatchInput(BaseModel):
    orderId: str = Field(..., description="Unique Order UUID")
    orderCode: Optional[str] = Field(None, description="Readable Order Code (e.g. ORD-123456)")
    weightKg: float = Field(default=1.0, ge=0, description="Package weight in kilograms")
    volumeCbm: float = Field(default=0.01, ge=0, description="Package volume in cubic meters (m³)")
    lengthCm: Optional[float] = Field(None, description="Item length in cm")
    widthCm: Optional[float] = Field(None, description="Item width in cm")
    heightCm: Optional[float] = Field(None, description="Item height in cm")
    pickup: LocationPoint = Field(..., description="Pickup location details")
    delivery: LocationPoint = Field(..., description="Delivery location details")
    pickupTimeWindow: Optional[TimeWindow] = Field(None, description="Allowed time window for pickup")
    deliveryTimeWindow: Optional[TimeWindow] = Field(None, description="Allowed time window for delivery")
    declaredValue: float = Field(
        default=0.0, ge=0,
        description="Declared goods value (VND); the driver must hold this much in escrow to take the order",
    )


class VehicleDispatchInput(BaseModel):
    vehicleId: str = Field(..., description="Unique Vehicle UUID")
    driverId: str = Field(..., description="Unique Driver UUID")
    plateNumber: Optional[str] = Field(None, description="License plate number")
    maxWeightKg: float = Field(default=1000.0, gt=0, description="Maximum payload weight capacity in kg")
    maxVolumeCbm: float = Field(default=10.0, gt=0, description="Maximum cargo box volume capacity in m³")
    boxLengthM: Optional[float] = Field(None, description="Box inner length in meters")
    boxWidthM: Optional[float] = Field(None, description="Box inner width in meters")
    boxHeightM: Optional[float] = Field(None, description="Box inner height in meters")
    currentLocation: Optional[LocationPoint] = Field(None, description="Current GPS coordinates of the vehicle")
    currentWeightKg: float = Field(default=0.0, ge=0, description="Current weight of loaded packages")
    currentVolumeCbm: float = Field(default=0.0, ge=0, description="Current volume of loaded packages")
    shiftTimeWindow: Optional[TimeWindow] = Field(None, description="Allowed shift working hours")
    pendingStops: List[ManifestStopInput] = Field(default_factory=list, description="Pending stops for the active route")
    escrowCapacity: Optional[float] = Field(
        None,
        description=(
            "Driver's available wallet balance (VND): the declared value of all orders newly given to this "
            "vehicle must not exceed it. Null = not constrained. May be negative (driver owes the platform)."
        ),
    )


class OptimizeVrpRequest(BaseModel):
    orders: List[OrderDispatchInput] = Field(..., description="List of pending orders to dispatch")
    vehicles: List[VehicleDispatchInput] = Field(..., description="List of available vehicles and drivers")


class ManifestStopResponse(BaseModel):
    sequence: int = Field(..., description="1-indexed sequence order of this stop")
    orderId: str = Field(..., description="Associated Order UUID")
    orderCode: Optional[str] = Field(None, description="Order code")
    type: Literal["PICKUP", "DELIVERY"] = Field(..., description="Action to perform at this stop")
    address: Optional[str] = Field(None, description="Stop address")
    lat: float = Field(..., ge=-90.0, le=90.0, description="Latitude")
    lng: float = Field(..., ge=-180.0, le=180.0, description="Longitude")
    stopId: Optional[str] = Field(None, description="Existing ManifestStop id; null for stops of new orders")
    etaMin: Optional[float] = Field(None, description="Estimated arrival, minutes from now")
    delayMin: Optional[float] = Field(None, description="Minutes later than the original ETA (existing delivery stops only)")
    isNew: bool = Field(default=False, description="True for stops that belong to newly inserted orders")


class ManifestPlanResponse(BaseModel):
    vehicleId: str
    driverId: str
    plateNumber: Optional[str] = None
    totalWeightKg: float
    totalVolumeCbm: float
    weightUtilizationPercent: float
    volumeUtilizationPercent: float
    totalDistanceKm: float
    estimatedMinutes: float
    orderIds: List[str]
    stops: List[ManifestStopResponse]
    packingWarnings: List[str] = Field(default_factory=list, description="3D bin packing warnings")


class OptimizeVrpResponse(BaseModel):
    success: bool
    totalManifests: int
    unassignedOrders: List[str] = []
    manifests: List[ManifestPlanResponse]
    provenance: Optional[VrpProvenance] = None

    @model_serializer(mode="wrap")
    def serialize_response(self, handler):
        # Preserve legacy wire shape, including other null fields, when omitted.
        result = handler(self)
        if self.provenance is None:
            result.pop("provenance", None)
        return result


class ServiceMinutes(BaseModel):
    PICKUP: float = Field(default=10.0, ge=0, description="Minutes spent at a pickup stop")
    DELIVERY: float = Field(default=5.0, ge=0, description="Minutes spent at a delivery stop")


class InsertOrdersRequest(BaseModel):
    vehicle: VehicleDispatchInput = Field(..., description="Running vehicle; pendingStops are its not-yet-completed stops")
    orders: List[OrderDispatchInput] = Field(..., min_length=1, description="New orders to merge into the route")
    maxDelayMin: float = Field(default=2.0, ge=0, description="Max minutes an existing delivery stop may arrive later than before")
    serviceMinutes: ServiceMinutes = Field(default_factory=ServiceMinutes)
    timeBudgetMs: int = Field(default=1500, ge=0, le=10000, description="Local-search time budget")
    maxAdditionalMin: Optional[float] = Field(
        default=None, ge=0,
        description="Reject an order whose cheapest insertion adds more than this many minutes to the route",
    )


class PackingCheckRequest(BaseModel):
    vehicle: VehicleDispatchInput = Field(..., description="Vehicle whose cargo box the parcels must fit into together")
    orders: List[OrderDispatchInput] = Field(..., min_length=1, description="One entry per physical parcel")


class RejectedOrder(BaseModel):
    orderId: str
    reason: Literal["CAPACITY", "PRECEDENCE", "DELAY_TOLERANCE", "EXTRA_TIME", "ESCROW"]
    detail: Optional[str] = None


class StopRef(BaseModel):
    stopId: Optional[str] = None
    orderId: str
    type: Literal["PICKUP", "DELIVERY"]
    isNew: bool = False


class InsertOrdersResponse(BaseModel):
    success: bool
    acceptedOrderIds: List[str] = Field(default_factory=list)
    rejectedOrders: List[RejectedOrder] = Field(default_factory=list)
    plan: Optional[ManifestPlanResponse] = None
    reordered: bool = False
    firstStopChanged: bool = False
    previousFirstStop: Optional[StopRef] = None
    newFirstStop: Optional[StopRef] = None
    additionalMinutes: float = 0.0
    additionalDistanceKm: float = 0.0
    maxOldDeliveryDelayMin: float = 0.0
    provider: Literal["osrm", "haversine"] = "osrm"


class InsertOrdersBatchRequest(BaseModel):
    """Thử chèn cùng một nhóm đơn vào nhiều xe đang chạy trong một lời gọi.

    Trước đây dispatcher gọi /routing/insert-orders cho từng xe song song (kiểm thử
    tải 11/11/2026: nhiều lời gọi hết thời gian chờ khi ai-routing bận).
    """
    vehicles: List[VehicleDispatchInput] = Field(..., min_length=1, max_length=50)
    orders: List[OrderDispatchInput] = Field(..., min_length=1)
    maxDelayMin: float = Field(default=2.0, ge=0)
    serviceMinutes: ServiceMinutes = Field(default_factory=ServiceMinutes)
    timeBudgetMs: int = Field(default=1500, ge=0, le=10000, description="Local-search budget per vehicle")
    maxAdditionalMin: Optional[float] = Field(default=None, ge=0)


class InsertOrdersBatchItem(BaseModel):
    vehicleId: str
    result: Optional[InsertOrdersResponse] = None
    error: Optional[str] = None


class InsertOrdersBatchResponse(BaseModel):
    results: List[InsertOrdersBatchItem]
