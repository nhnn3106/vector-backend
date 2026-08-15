from fastapi import FastAPI
from app.api.routes import router

app = FastAPI(
    title="Vector AI Routing Service",
    description="Calculates routes and pricing for Vector logistics system.",
    version="1.0.0"
)

app.include_router(router, prefix="/api/v1")

@app.get("/health")
async def health_check():
    return {"status": "ok", "service": "ai-routing-service"}
