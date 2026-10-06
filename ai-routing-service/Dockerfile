FROM python:3.11-slim

WORKDIR /app

# Cai deps truoc de tan dung layer cache
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Chay bang user khong phai root
RUN useradd --create-home --uid 10001 appuser
COPY --chown=appuser:appuser . .
# Bang gia admin sua tren web (app/services/pricing_override_store.py). Thu muc
# phai thuoc appuser TRUOC khi gan volume: Docker chep quyen so huu nay sang
# named volume rong o lan gan dau tien.
RUN mkdir -p /app/data && chown appuser:appuser /app/data
USER appuser

EXPOSE 8087

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8087"]
