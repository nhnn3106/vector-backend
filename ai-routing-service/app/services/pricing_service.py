import datetime

class PricingService:
    def estimate_price(self, distance_km: float, duration_minutes: float, base_price: float = 10000) -> float:
        """
        Simple Surge Pricing Logic
        """
        # Base logic: base_price + 5000 VND / km
        price = base_price + (distance_km * 5000)

        # Time-based surge: 1.5x during peak hours (7-9 AM, 5-7 PM)
        now = datetime.datetime.now()
        is_morning_peak = 7 <= now.hour <= 9
        is_evening_peak = 17 <= now.hour <= 19
        
        surge_multiplier = 1.0
        if is_morning_peak or is_evening_peak:
            surge_multiplier = 1.5
            
        final_price = price * surge_multiplier
        
        # Round to nearest 1000
        return round(final_price / 1000) * 1000
