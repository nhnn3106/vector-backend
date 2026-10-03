from app.models.vrp_schemas import LocationPoint
from pydantic import ValidationError
import sys

def test_schemas():
    # 1. Valid zero
    loc = LocationPoint(address="Zero", lat=0, lng=0)
    assert loc.lat == 0 and loc.lng == 0

    # 2. lat > 90
    try:
        LocationPoint(address="Out", lat=91, lng=106.6)
        print("FAIL: lat > 90 accepted")
        sys.exit(1)
    except ValidationError:
        pass

    # 3. lat < -90
    try:
        LocationPoint(address="Out", lat=-91, lng=106.6)
        print("FAIL: lat < -90 accepted")
        sys.exit(1)
    except ValidationError:
        pass

    # 4. lng > 180
    try:
        LocationPoint(address="Out", lat=10, lng=181)
        print("FAIL: lng > 180 accepted")
        sys.exit(1)
    except ValidationError:
        pass

    # 5. lng < -180
    try:
        LocationPoint(address="Out", lat=10, lng=-181)
        print("FAIL: lng < -180 accepted")
        sys.exit(1)
    except ValidationError:
        pass

    # 6. NaN
    try:
        LocationPoint(address="Out", lat=float('nan'), lng=106)
        print("FAIL: NaN accepted")
        sys.exit(1)
    except ValidationError:
        pass

    # 7. Infinity
    try:
        LocationPoint(address="Out", lat=float('inf'), lng=106)
        print("FAIL: Infinity accepted")
        sys.exit(1)
    except ValidationError:
        pass

    print("PASS: Schema validation successful")

if __name__ == "__main__":
    test_schemas()
