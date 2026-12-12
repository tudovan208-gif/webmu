FROM python:3.12-slim

# Set up non-root user (required by Hugging Face Spaces)
RUN useradd -m -u 1000 user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PORT=7860

WORKDIR /app

# Install Python backend dependencies
COPY ai-backend/requirements.txt /app/ai-backend/requirements.txt
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r /app/ai-backend/requirements.txt

# Copy storefront + clean AI backend (no .env ever included)
COPY . /app

# Ensure MediaPipe Vision 1.2.3 + WASM + Pose model exist locally inside container
RUN python -c "\
import httpx; from pathlib import Path; \
base = Path('/app/vendor/mediapipe'); wasm = base / 'wasm'; wasm.mkdir(parents=True, exist_ok=True); \
files = [ \
  ('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/vision_bundle.mjs', base / 'vision_bundle.mjs'), \
  ('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm/vision_wasm_internal.js', wasm / 'vision_wasm_internal.js'), \
  ('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm/vision_wasm_internal.wasm', wasm / 'vision_wasm_internal.wasm'), \
  ('https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task', base / 'pose_landmarker_lite.task'), \
]; \
c = httpx.Client(timeout=60, follow_redirects=True); \
[dst.write_bytes(c.get(url).raise_for_status().content) for url, dst in files if not dst.exists()]"

RUN chown -R user:user /app
USER user

EXPOSE 7860

CMD ["uvicorn", "server:app", "--app-dir", "ai-backend", "--host", "0.0.0.0", "--port", "7860"]
