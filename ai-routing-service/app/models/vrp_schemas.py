from pydantic import BaseModel, Field
from typing import List, Optional, Literal


class LocationPoint(BaseModel):
    lat: float = Field(..., description="Latitude coordinate")
    lng: float = Field(..., description="Longitude coordinate")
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
    lat: float = Field(..., description="Latitude")
    lng: float = Field(..., description="Longitude")
    weightKg: float = Field(default=0.0, description="Weight to load (positive) or unload (negative) at this stop")
    volumeCbm: float = Field(default=0.0, description="Volume to load (positive) or unload (negative) at this stop")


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


class OptimizeVrpRequest(BaseModel):
    orders: List[OrderDispatchInput] = Field(..., description="List of pending orders to dispatch")
    vehicles: List[VehicleDispatchInput] = Field(..., description="List of available vehicles and drivers")


class ManifestStopResponse(BaseModel):
    sequence: int = Field(..., description="1-indexed sequence order of this stop")
    orderId: str = Field(..., description="Associated Order UUID")
    orderCode: Optional[str] = Field(None, description="Order code")
    type: Literal["PICKUP", "DELIVERY"] = Field(..., description="Action to perform at this stop")
    address: Optional[str] = Field(None, description="Stop address")
    lat: float = Field(..., description="Latitude")
    lng: float = Field(..., description="Longitude")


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
