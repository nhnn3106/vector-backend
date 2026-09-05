FROM python:3.11-slim

WORKDIR /app

# Cai deps truoc de tan dung layer cache
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Chay bang user khong phai root
RUN useradd --create-home --uid 10001 appuser
COPY --chown=appuser:appuser . .
USER appuser

EXPOSE 8087

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8087"]
