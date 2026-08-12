from fastapi import FastAPI
import os
from dotenv import load_dotenv

load_dotenv()

app = FastAPI(title="AI Routing Service", description="VRP Routing optimization endpoints")

@app.get("/")
def read_root():
    return {"message": "AI Routing Service is running"}

@app.get("/health")
def health_check():
    return {"status": "UP"}
