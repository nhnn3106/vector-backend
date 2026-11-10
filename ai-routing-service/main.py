import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from app.api.routes import router
from app.api.pricing_admin_routes import public_router as pricing_public_router
from app.api.pricing_admin_routes import router as pricing_admin_router
from app.services.pricing_change_notices import start_pricing_job
from app.services.pricing_override_store import get_pricing_provider


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Áp dụng lịch đổi giá tới hạn + phát thông báo đổi giá (xem pricing_change_notices.py).
    # Bản sao chỉ phục vụ báo giá (ai-routing-pricing) tắt job để không gửi thông báo trùng.
    job = None
    if os.getenv("PRICING_JOB_ENABLED", "true").strip().lower() not in ("false", "0", "no"):
        job = start_pricing_job(get_pricing_provider())
    yield
    if job is not None:
        job.stop()


app = FastAPI(
    lifespan=lifespan,
    title="Vector AI Routing Service",
    description="Calculates routes and pricing for Vector logistics system.",
    version="1.0.0"
)

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    print("Validation error:", exc.errors(), flush=True)
    body = await request.body()
    print("Request body:", body.decode(), flush=True)
    return JSONResponse(status_code=422, content={"detail": exc.errors()})

app.include_router(router, prefix="/api/v1")
app.include_router(pricing_admin_router, prefix="/api/v1")
app.include_router(pricing_public_router, prefix="/api/v1")

@app.get("/health")
async def health_check():
    return {"status": "ok", "service": "ai-routing-service"}
