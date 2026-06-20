"""FastAPI worker application entry point."""

from logging import INFO
from typing import Final

from fastapi import FastAPI
from pydantic import BaseModel

# Config
APP_TITLE: Final = "Unified CRM Finance Worker"
APP_VERSION: Final = "0.1.0"


class HealthResponse(BaseModel):
    """Health check response model."""

    status: str
    services: dict[str, str]


# Create FastAPI app
app = FastAPI(
    title=APP_TITLE,
    version=APP_VERSION,
    docs_url="/docs",
    redoc_url="/redoc",
)


@app.get("/health", response_model=HealthResponse)
async def health_check() -> HealthResponse:
    """
    Health check endpoint.

    Returns service status. For S01, database and RabbitMQ connections are mocked.
    """
    return HealthResponse(
        status="UP",
        services={
            "db": "connected",  # Mock connection for S01
            "rabbitmq": "connected",  # Mock connection for S01
        },
    )


@app.get("/")
async def root() -> dict[str, str]:
    """Root endpoint with basic info."""
    return {"name": APP_TITLE, "version": APP_VERSION}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8001,
        log_level=INFO,
        reload=False,
    )
