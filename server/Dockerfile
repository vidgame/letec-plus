FROM python:3.12-slim

WORKDIR /app
RUN mkdir -p /app/data && chown 10001:10001 /app/data
COPY server/__init__.py server/admin.py server/main.py /app/server/

ENV HOST=0.0.0.0 PORT=8080 LETEC_CONFIG_PATH=/app/data/settings.json PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
EXPOSE 8080
CMD ["python", "-m", "server.main"]
