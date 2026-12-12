"""
RED DEVILS STORE (webMU) - AI APPLICATION BACKEND
=================================================
1. AI Support Chatbot: Vietnamese TF-IDF RAG + Google Gemini API (+ Local Fallback)
2. AI Virtual Try-On (Mode 2 - Photorealistic):
   - Primary: fal.ai FASHN v1.5 (fal-ai/fashn/tryon/v1.5) when FAL_KEY is configured
   - Fallback: Hugging Face IDM-VTON / CatVTON via gradio_client (free ZeroGPU / HF_TOKEN)
3. Serves webMU Frontend on http://localhost:8000 so browser Camera (getUserMedia) works securely.
"""

from __future__ import annotations

import base64
import io
import json
import math
import mimetypes
import os
import re
import tempfile
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional

# Ensure Windows serves .mjs, .js, .wasm with strict browser-required MIME types
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/wasm", ".wasm")

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field

# ==================== PATHS & ENVIRONMENT ====================
BACKEND_DIR = Path(__file__).resolve().parent
if (BACKEND_DIR.parent / "index.html").exists():
    WEBDESIGN_DIR = BACKEND_DIR.parent
elif (BACKEND_DIR.parent / "webdesign" / "index.html").exists():
    WEBDESIGN_DIR = BACKEND_DIR.parent / "webdesign"
else:
    WEBDESIGN_DIR = BACKEND_DIR.parent
KNOWLEDGE_PATH = BACKEND_DIR / "store_knowledge.json"
TRYON_DIR = WEBDESIGN_DIR / "images" / "tryon"

# Load local .env safely if present (Render/cloud uses OS environment variables directly)
_ENV_FILE = BACKEND_DIR / ".env"
if _ENV_FILE.exists():
    load_dotenv(dotenv_path=_ENV_FILE, override=True)

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
GEMINI_FALLBACK_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.5-flash",
]
GEMINI_IMAGE_MODELS = [
    "gemini-3.1-flash-lite-image",
    "gemini-3.1-flash-image",
]

# Product catalog mapping for garment image resolution
PRODUCT_GARMENT_MAP: Dict[str, Dict[str, str]] = {
    "mu-home-24": {
        "name": "Áo Đấu Sân Nhà 2024/25 - Manchester United Home Kit",
        "store_img": "images/home-kit-2024-25-front.png",
        "tryon_img": "images/tryon/mu-home-24.png",
        "garment_desc": "Manchester United 2024/25 red home football jersey with white Snapdragon logo and Adidas stripes",
    },
    "mu-away-24": {
        "name": "Áo Đấu Sân Khách 2024/25 - Manchester United Away Kit",
        "store_img": "images/away-kit-2024-25-front.png",
        "tryon_img": "images/tryon/mu-away-24.png",
        "garment_desc": "Manchester United 2024/25 royal navy blue away polo football jersey with Snapdragon sponsor",
    },
    "mu-third-24": {
        "name": "Áo Đấu Bộ Thứ Ba 2024/25 - Manchester United Third Kit",
        "store_img": "images/third-kit-2024-25-front.png",
        "tryon_img": "images/tryon/mu-third-24.png",
        "garment_desc": "Manchester United 2024/25 off-white cream third jersey with red-white-black chest stripe and Trefoil logo",
    },
    "mu-retro-1999": {
        "name": "Áo Đấu Retro Huyền Thoại Cú Ăn 3 - Camp Nou 1999",
        "store_img": "images/retro-treble-1999-front.png",
        "tryon_img": "images/tryon/mu-retro-1999.png",
        "garment_desc": "Manchester United 1999 Treble retro red football shirt with white polo collar and SHARP logo",
    },
    "mu-retro-2008": {
        "name": "Áo Đấu Retro Chung Kết Moscow 2008 - CR7 Champions",
        "store_img": "images/retro-moscow-2008-front.png",
        "tryon_img": "images/tryon/mu-retro-2008.png",
        "garment_desc": "Manchester United 2008 Champions League Final Moscow red football shirt with white AIG sponsor",
    },
    "mu-gk-24": {
        "name": "Áo Thủ Môn Andre Onana 2024/25 - Green Flame",
        "store_img": "images/onana-goalkeeper-2024-25-front.png",
        "tryon_img": "images/tryon/mu-gk-24.png",
        "garment_desc": "Manchester United 2024/25 vibrant green goalkeeper jersey with geometric pattern and Snapdragon logo",
    },
    "mu-anthem-jacket": {
        "name": "Áo Khoác Di Chuyển Anthem Jacket Manchester United 24/25",
        "store_img": "images/anthem-jacket-2024-25-front.png",
        "tryon_img": "images/tryon/mu-anthem-jacket.png",
        "garment_desc": "Manchester United 2024/25 red zip-up anthem football jacket with Adidas logo and club crest",
    },
    "mu-prematch": {
        "name": "Áo Khởi Động Trước Trận Đấu Pre-Match Top 2024/25",
        "store_img": "images/prematch-top-2024-25-front.png",
        "tryon_img": "images/tryon/mu-prematch.png",
        "garment_desc": "Manchester United 2024/25 black and red geometric pre-match training jersey with Tezos sponsor",
    },
}


def _env_key(name: str) -> str:
    # Reload local .env dynamically if running locally; on cloud (Render) read OS env vars
    if _ENV_FILE.exists():
        load_dotenv(dotenv_path=_ENV_FILE, override=True)
    val = (os.getenv(name) or "").strip()
    if val.startswith("dan_") or val.startswith("YOUR_"):
        return ""
    return val


# ==================== LIGHTWEIGHT VIETNAMESE RAG ENGINE ====================
def normalize_vi(text: str) -> str:
    text = text.lower().replace("đ", "d")
    nfkd = unicodedata.normalize("NFKD", text)
    stripped = "".join(ch for ch in nfkd if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9\s\.\-/]", " ", stripped)


def tokenize(text: str) -> List[str]:
    norm = normalize_vi(text)
    tokens = [t for t in re.split(r"\s+", norm) if len(t) >= 2]
    # Add bigrams for stronger Vietnamese phrase retrieval (e.g., "san nha", "thu ao")
    bigrams = [f"{tokens[i]}_{tokens[i+1]}" for i in range(len(tokens) - 1)]
    return tokens + bigrams


class StoreRAGEngine:
    def __init__(self, path: Path) -> None:
        self.docs: List[Dict[str, Any]] = []
        self.doc_tf: List[Dict[str, float]] = []
        self.idf: Dict[str, float] = {}
        self.load(path)

    def load(self, path: Path) -> None:
        if not path.exists():
            self.docs = []
            return
        self.docs = json.loads(path.read_text(encoding="utf-8"))
        df: Dict[str, int] = {}
        raw_tfs: List[Dict[str, float]] = []
        for doc in self.docs:
            combined = " ".join(
                [
                    doc.get("title", ""),
                    " ".join(doc.get("keywords", [])) * 2,
                    doc.get("content", ""),
                ]
            )
            toks = tokenize(combined)
            counts: Dict[str, float] = {}
            for tok in toks:
                counts[tok] = counts.get(tok, 0.0) + 1.0
            total = float(len(toks) or 1)
            tf = {k: v / total for k, v in counts.items()}
            raw_tfs.append(tf)
            for k in counts:
                df[k] = df.get(k, 0) + 1

        n_docs = max(len(self.docs), 1)
        self.idf = {k: math.log((n_docs + 1.0) / (v + 1.0)) + 1.0 for k, v in df.items()}
        self.doc_tf = raw_tfs

    def retrieve(self, query: str, top_k: int = 5) -> List[Dict[str, Any]]:
        q_tokens = tokenize(query)
        if not q_tokens or not self.docs:
            return self.docs[:top_k]

        q_counts: Dict[str, float] = {}
        for tok in q_tokens:
            q_counts[tok] = q_counts.get(tok, 0.0) + 1.0
        q_total = float(len(q_tokens))
        q_vec = {k: (v / q_total) * self.idf.get(k, 1.0) for k, v in q_counts.items()}
        q_norm = math.sqrt(sum(v * v for v in q_vec.values())) or 1.0

        scored: List[tuple[float, Dict[str, Any]]] = []
        norm_query = normalize_vi(query)

        for idx, doc in enumerate(self.docs):
            d_vec = {k: v * self.idf.get(k, 1.0) for k, v in self.doc_tf[idx].items()}
            d_norm = math.sqrt(sum(v * v for v in d_vec.values())) or 1.0
            dot = sum(q_vec[k] * d_vec.get(k, 0.0) for k in q_vec)
            score = dot / (q_norm * d_norm)

            # Direct keyword substring boost for short Vietnamese queries
            for kw in doc.get("keywords", []):
                if normalize_vi(kw) in norm_query:
                    score += 0.25

            scored.append((score, doc))

        scored.sort(key=lambda item: item[0], reverse=True)
        top = [doc for sc, doc in scored[:top_k] if sc > 0.01]
        return top if top else self.docs[:3]


rag_engine = StoreRAGEngine(KNOWLEDGE_PATH)


def detect_height_weight_size(text: str) -> Optional[str]:
    """Detect Vietnamese height/weight mentions like '1m75 70kg' or '172cm 65 kg'."""
    norm = normalize_vi(text)
    h_cm: Optional[float] = None
    w_kg: Optional[float] = None

    m_meter = re.search(r"1\s*m\s*(\d{2})", norm)
    m_cm = re.search(r"(1[4-9]\d|20\d)\s*cm", norm)
    m_kg = re.search(r"(\d{2,3})\s*kg", norm)

    if m_meter:
        h_cm = 100.0 + float(m_meter.group(1))
    elif m_cm:
        h_cm = float(m_cm.group(1))

    if m_kg:
        w_kg = float(m_kg.group(1))

    if h_cm is None and w_kg is None:
        return None

    # Compute recommended size matching store size chart
    score = 0
    if h_cm is not None:
        if h_cm < 165:
            score = max(score, 1)
        elif h_cm < 172:
            score = max(score, 2)
        elif h_cm < 178:
            score = max(score, 3)
        elif h_cm < 185:
            score = max(score, 4)
        else:
            score = max(score, 5)

    if w_kg is not None:
        if w_kg < 58:
            score = max(score, 1)
        elif w_kg < 68:
            score = max(score, 2)
        elif w_kg < 78:
            score = max(score, 3)
        elif w_kg < 88:
            score = max(score, 4)
        else:
            score = max(score, 5)

    size_map = {1: "S", 2: "M", 3: "L", 4: "XL", 5: "XXL"}
    rec = size_map.get(score, "L")
    next_size = size_map.get(min(score + 1, 5), rec)
    parts = []
    if h_cm:
        parts.append(f"cao {int(h_cm)}cm")
    if w_kg:
        parts.append(f"nặng {int(w_kg)}kg")
    return (
        f"Phân tích số đo ({', '.join(parts)}): Size chuẩn phù hợp nhất là **{rec}** "
        f"(nếu chọn bản Cầu Thủ Player Heat.Rdy form ôm và thích mặc rộng rãi hơn, bạn có thể lên size **{next_size}**)."
    )


def infer_chat_actions(query: str, retrieved: List[Dict[str, Any]]) -> List[Dict[str, str]]:
    """Suggest actionable UI buttons inside Chatbot responses."""
    actions: List[Dict[str, str]] = []
    norm = normalize_vi(query)
    seen_keys = set()

    # Product specific actions
    for doc in retrieved:
        pid = doc.get("product_id")
        if pid and pid in PRODUCT_GARMENT_MAP and len(actions) < 2:
            short_title = doc["title"].split(" - ")[0]
            if ("prod", pid) not in seen_keys:
                actions.append(
                    {
                        "type": "open_product",
                        "product_id": pid,
                        "label": f"Xem {short_title}",
                    }
                )
                seen_keys.add(("prod", pid))
            if ("tryon", pid) not in seen_keys and any(
                k in norm for k in ["thu ao", "camera", "mac thu", "try", "xem", "ao", "gia", "san", "retro", "ronaldo", "onana", "khoac"]
            ):
                actions.append(
                    {
                        "type": "open_tryon",
                        "product_id": pid,
                        "label": f"Thử Áo AI: {short_title}",
                    }
                )
                seen_keys.add(("tryon", pid))

    if any(k in norm for k in ["thu ao", "camera", "try on", "mac thu"]) and not any(
        a["type"] == "open_tryon" for a in actions
    ):
        actions.append(
            {
                "type": "open_tryon",
                "product_id": "mu-home-24",
                "label": "Mở Phòng Thử Áo AI Ngay",
            }
        )

    if any(k in norm for k in ["size", "chieu cao", "can nang", "vua"]):
        actions.append({"type": "open_size_guide", "label": "Mở Bảng Tính Size Tự Động"})

    if any(k in norm for k in ["voucher", "giam gia", "quiz", "penalty", "free", "thanh toan", "minigame"]):
        actions.append({"type": "navigate", "target": "checkout", "label": "Đến Trang Thanh Toán & Săn Voucher"})

    if any(k in norm for k in ["ho tro", "doi tra", "bao hanh", "hotline", "lien he"]):
        actions.append({"type": "navigate", "target": "support", "label": "Mở Trung Tâm Hỗ Trợ"})

    return actions[:3]


# ==================== FASTAPI APP ====================
app = FastAPI(
    title="Red Devils Store (webMU) — AI Application Backend",
    description="FastAPI Backend cho AI Support Chatbot (RAG + Gemini) và Phòng Thử Áo AI (FASHN / IDM-VTON).",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def disable_dev_cache(request, call_next):
    response = await call_next(request)
    if request.url.path.endswith((".html", ".js", ".css")) or request.url.path.startswith("/images/tryon/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return response


class ChatMessage(BaseModel):
    role: str = Field(..., description="'user' or 'assistant'")
    content: str


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=1500)
    history: List[ChatMessage] = Field(default_factory=list)
    current_view: Optional[str] = "home"
    active_product_id: Optional[str] = None


@app.get("/api/health")
async def health_check() -> Dict[str, Any]:
    gemini_ready = bool(_env_key("GEMINI_API_KEY"))
    hf_ready = bool(_env_key("HF_TOKEN"))
    fal_ready = bool(_env_key("FAL_KEY"))

    tryon_files = {}
    for pid, meta in PRODUCT_GARMENT_MAP.items():
        p = WEBDESIGN_DIR / meta["tryon_img"]
        tryon_files[pid] = p.exists()

    active_gemini_model = (
        GEMINI_FALLBACK_MODELS[0]
        if GEMINI_MODEL == "gemini-2.5-flash"
        else GEMINI_MODEL
    )
    return {
        "status": "ok",
        "gemini_configured": gemini_ready,
        "gemini_model": active_gemini_model,
        "fal_configured": fal_ready,
        "hf_configured": hf_ready,
        "knowledge_chunks": len(rag_engine.docs),
        "tryon_images_ready": sum(1 for v in tryon_files.values() if v),
        "tryon_images_total": len(tryon_files),
        "recommended_vton_provider": "fal" if fal_ready else ("gemini" if gemini_ready else "huggingface"),
    }


@app.get("/api/tryon/catalog")
async def tryon_catalog() -> Dict[str, Any]:
    items = []
    for pid, meta in PRODUCT_GARMENT_MAP.items():
        tryon_path = WEBDESIGN_DIR / meta["tryon_img"]
        items.append(
            {
                "id": pid,
                "name": meta["name"],
                "store_img": meta["store_img"],
                "tryon_img": meta["tryon_img"] if tryon_path.exists() else meta["store_img"],
                "has_transparent_tryon": tryon_path.exists(),
            }
        )
    return {"items": items}


@app.post("/api/chat")
async def chat_endpoint(req: ChatRequest) -> Dict[str, Any]:
    user_msg = req.message.strip()
    retrieved = rag_engine.retrieve(user_msg, top_k=5)
    size_hint = detect_height_weight_size(user_msg)

    # Also inject currently viewed product context if user says "áo này"
    if req.active_product_id and req.active_product_id in PRODUCT_GARMENT_MAP:
        active_doc = next((d for d in rag_engine.docs if d.get("product_id") == req.active_product_id), None)
        if active_doc and active_doc not in retrieved:
            retrieved.insert(0, active_doc)

    actions = infer_chat_actions(user_msg, retrieved)
    context_block = "\n\n".join(
        f"[{idx+1}. {doc['title']}]\n{doc['content']}" for idx, doc in enumerate(retrieved)
    )
    if size_hint:
        context_block = f"[GỢI Ý TÍNH SIZE TỰ ĐỘNG]\n{size_hint}\n\n" + context_block

    system_prompt = (
        "Bạn là Trợ Lý AI Chính Thức của cửa hàng áo đấu Manchester United — Red Devils Store (webMU).\n"
        "NHIỆM VỤ: Giải đáp nhanh, thân thiện, chính xác bằng tiếng Việt về sản phẩm áo đấu, tư vấn chọn size, "
        "in tên số, mã giảm giá/voucher, 2 mini-game (Trắc nghiệm 10 câu & Sút Penalty 2008), chức năng Thử Áo AI bằng camera, "
        "vận chuyển, thanh toán, đổi trả và lịch sử CLB Manchester United.\n"
        "QUY TẮC NGHIÊM NGẶT (CHỐNG ẢO GIÁC):\n"
        "1. CHỈ sử dụng giá tiền, mã voucher, hotline và thông số có trong TÀI LIỆU CỬA HÀNG bên dưới. TUYỆT ĐỐI không tự bịa giá hoặc mã giảm giá khác.\n"
        "2. Trả lời ngắn gọn, mạch lạc (tối đa 4–6 câu hoặc danh sách gạch đầu dòng ngắn gọn, dễ đọc trong khung chat nhỏ).\n"
        "3. Nếu khách hỏi nội dung ngoài phạm vi cửa hàng MU (như giải bài tập toán, viết code, chính trị...), lịch sự từ chối và hướng khách quay lại tư vấn áo đấu MU.\n"
        "4. Khi phù hợp, hãy nhắc khách có thể bấm vào nút hành động bên dưới câu trả lời (như 'Thử Áo AI' hoặc 'Mở Bảng Tính Size').\n\n"
        f"=== TÀI LIỆU CỬA HÀNG (RAG RETRIEVED CONTEXT) ===\n{context_block}"
    )

    api_key = _env_key("GEMINI_API_KEY")
    if api_key:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key)
        history_lines = []
        for turn in req.history[-6:]:
            speaker = "Khách hàng" if turn.role == "user" else "Trợ lý MU"
            history_lines.append(f"{speaker}: {turn.content}")
        history_str = "\n".join(history_lines)

        full_prompt = (
            f"Trang khách đang xem: {req.current_view or 'home'}\n"
            + (f"Lịch sử hội thoại gần đây:\n{history_str}\n\n" if history_str else "")
            + f"Câu hỏi hiện tại của khách: {user_msg}"
        )

        # Build prioritized list: start with verified active models, include .env model if custom
        candidate_models = list(GEMINI_FALLBACK_MODELS)
        if GEMINI_MODEL not in candidate_models and GEMINI_MODEL != "gemini-2.5-flash":
            candidate_models.insert(0, GEMINI_MODEL)

        last_exc: Optional[Exception] = None
        for model_name in candidate_models:
            try:
                response = client.models.generate_content(
                    model=model_name,
                    contents=full_prompt,
                    config=types.GenerateContentConfig(
                        system_instruction=system_prompt,
                        temperature=0.35,
                        max_output_tokens=450,
                    ),
                )
                reply_text = (response.text or "").strip()
                if reply_text:
                    return {
                        "reply": reply_text,
                        "engine": f"Gemini ({model_name}) + RAG",
                        "retrieved_sources": [d["title"] for d in retrieved[:3]],
                        "actions": actions,
                    }
            except Exception as exc:
                last_exc = exc
                continue

        fallback_reply = _build_local_rag_reply(user_msg, retrieved, size_hint)
        return {
            "reply": fallback_reply,
            "engine": "local-rag-fallback",
            "warning": f"Gemini tạm gián đoạn ({type(last_exc).__name__ if last_exc else 'Error'}), đã tự chuyển sang bộ trả lời RAG nội bộ.",
            "retrieved_sources": [d["title"] for d in retrieved[:3]],
            "actions": actions,
        }

    # No Gemini key configured yet -> Local RAG response
    return {
        "reply": _build_local_rag_reply(user_msg, retrieved, size_hint),
        "engine": "local-rag",
        "warning": "Chưa tìm thấy GEMINI_API_KEY trong ai-backend/.env — đang trả lời bằng RAG cục bộ.",
        "retrieved_sources": [d["title"] for d in retrieved[:3]],
        "actions": actions,
    }


def _build_local_rag_reply(
    query: str, retrieved: List[Dict[str, Any]], size_hint: Optional[str]
) -> str:
    parts: List[str] = []
    if size_hint:
        parts.append(size_hint)
    if retrieved:
        top = retrieved[0]
        parts.append(f"**{top['title']}**\n{top['content']}")
        if len(retrieved) > 1 and not size_hint:
            parts.append(f"Ngoài ra bạn có thể tham khảo thêm: {retrieved[1]['title']}.")
    else:
        parts.append(
            "Xin chào CĐV Quỷ Đỏ! Mình có thể hỗ trợ bạn xem giá 8 mẫu áo đấu MU, chọn size, săn voucher 40%–100%, "
            "hoặc hướng dẫn dùng Phòng Thử Áo AI bằng Camera."
        )
    return "\n\n".join(parts)


# ==================== VIRTUAL TRY-ON MODE 2 (GENERATIVE AI) ====================
def _prepare_person_3x4(raw: bytes, target_w: int = 768, target_h: int = 1024) -> Image.Image:
    """
    Normalize a landscape webcam frame (e.g. 640x480) or arbitrary portrait into a crisp
    3:4 (768x1024) portrait without stretching the person's shoulders or torso.
    """
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    w, h = img.size
    target_ratio = target_w / target_h  # 0.75
    cur_ratio = w / max(h, 1)

    if cur_ratio > target_ratio + 0.03:
        # Too wide (typical laptop webcam 4:3 or 16:9) -> center-crop horizontally to 3:4
        new_w = max(1, int(round(h * target_ratio)))
        x0 = (w - new_w) // 2
        img = img.crop((x0, 0, x0 + new_w, h))
    elif cur_ratio < target_ratio - 0.08:
        # Very tall phone screenshot -> top-biased crop to keep head & torso
        new_h = max(1, int(round(w / target_ratio)))
        img = img.crop((0, 0, w, min(h, new_h)))

    return img.resize((target_w, target_h), Image.Resampling.LANCZOS)


def _pil_to_data_uri(img: Image.Image, quality: int = 92) -> str:
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def _image_bytes_to_data_uri(raw: bytes, max_side: int = 1024) -> str:
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return _pil_to_data_uri(img, quality=92)


def _resolve_garment_path(product_id: str) -> Path:
    meta = PRODUCT_GARMENT_MAP.get(product_id) or PRODUCT_GARMENT_MAP["mu-home-24"]
    # Prefer clean studio flat-lay packshot in images/tryon-raw/ (extracted from Kho áo.pdf)
    raw_dir = WEBDESIGN_DIR / "images" / "tryon-raw"
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        candidate = raw_dir / f"{product_id}{ext}"
        if candidate.exists():
            return candidate
    store_path = WEBDESIGN_DIR / meta["store_img"]
    if store_path.exists():
        return store_path
    return WEBDESIGN_DIR / meta["tryon_img"]


async def _run_fal_fashn(person_bytes: bytes, garment_path: Path, fal_key: str) -> str:
    import fal_client

    os.environ["FAL_KEY"] = fal_key
    person_img = _prepare_person_3x4(person_bytes, 768, 1024)
    person_uri = _pil_to_data_uri(person_img, quality=92)
    garment_uri = _image_bytes_to_data_uri(garment_path.read_bytes(), max_side=1024)

    result = await fal_client.subscribe_async(
        "fal-ai/fashn/tryon/v1.5",
        arguments={
            "model_image": person_uri,
            "garment_image": garment_uri,
            "category": "tops",
            "garment_photo_type": "flat-lay",
            "mode": "quality",
        },
    )

    images = result.get("images") or []
    if not images or not images[0].get("url"):
        raise RuntimeError(f"fal.ai không trả về URL ảnh kết quả: {result}")

    img_url = images[0]["url"]
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.get(img_url)
        resp.raise_for_status()
        mime = resp.headers.get("content-type", "image/png").split(";")[0]
        b64 = base64.b64encode(resp.content).decode("ascii")
        return f"data:{mime};base64,{b64}"


def _run_hf_idm_vton_sync(
    person_bytes: bytes, garment_path: Path, garment_desc: str, hf_token: str
) -> str:
    from gradio_client import Client, handle_file

    with tempfile.TemporaryDirectory(prefix="mu_vton_") as tmpdir:
        person_file = Path(tmpdir) / "person.jpg"
        p_img = _prepare_person_3x4(person_bytes, 768, 1024)
        p_img.save(person_file, format="JPEG", quality=93)

        garment_file = Path(tmpdir) / "garment.jpg"
        g_img = Image.open(garment_path).convert("RGB")
        g_img.thumbnail((768, 1024), Image.Resampling.LANCZOS)
        g_img.save(garment_file, format="JPEG", quality=93)

        client = Client("yisol/IDM-VTON", token=hf_token or None)
        result = client.predict(
            dict={
                "background": handle_file(str(person_file)),
                "layers": [],
                "composite": None,
            },
            garm_img=handle_file(str(garment_file)),
            garment_des=garment_desc,
            is_checked=True,
            is_checked_crop=True,
            denoise_steps=30,
            seed=42,
            api_name="/tryon",
        )

        out_path = result[0] if isinstance(result, (list, tuple)) else result
        if isinstance(out_path, dict) and "path" in out_path:
            out_path = out_path["path"]
        out_bytes = Path(str(out_path)).read_bytes()
        b64 = base64.b64encode(out_bytes).decode("ascii")
        return f"data:image/png;base64,{b64}"


def _run_gemini_image_tryon_sync(
    person_bytes: bytes, garment_path: Path, garment_desc: str, gemini_key: str
) -> tuple[str, str]:
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=gemini_key)
    person_img = _prepare_person_3x4(person_bytes, 768, 1024)
    garment_img = Image.open(garment_path).convert("RGB")
    garment_img.thumbnail((896, 1024), Image.Resampling.LANCZOS)

    prompt = (
        "Perform a realistic virtual try-on photograph. "
        "Keep the exact same person from the first image (same face, hair, skin tone, body pose, hands, and room background). "
        "Replace ONLY the upper-body shirt/top the person is wearing with the exact football jersey shown in the second image "
        f"({garment_desc}). Preserve all logos, club crest, sponsor text, stripes, collar style, natural fabric folds, and lighting."
    )

    last_err: Optional[Exception] = None
    for model_name in GEMINI_IMAGE_MODELS:
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=[prompt, person_img, garment_img],
                config=types.GenerateContentConfig(
                    response_modalities=["IMAGE", "TEXT"],
                ),
            )
            for cand in getattr(resp, "candidates", []) or []:
                content = getattr(cand, "content", None)
                for part in getattr(content, "parts", []) or []:
                    inline = getattr(part, "inline_data", None)
                    if inline and getattr(inline, "data", None):
                        raw = inline.data
                        if isinstance(raw, str):
                            b64 = raw
                        else:
                            b64 = base64.b64encode(raw).decode("ascii")
                        mime = getattr(inline, "mime_type", None) or "image/png"
                        return f"data:{mime};base64,{b64}", f"Gemini Image ({model_name})"
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"Gemini Image Try-On thất bại: {last_err}")


@app.post("/api/tryon/generate")
async def generate_tryon(
    person_image: UploadFile = File(...),
    product_id: str = Form("mu-home-24"),
    provider: str = Form("auto"),
) -> JSONResponse:
    """
    Chế độ 2: Generative AI Virtual Try-On (chụp 1 tấm từ camera hoặc tải ảnh lên).
    Chuỗi dự phòng thông minh: fal.ai FASHN v1.5 -> Gemini Flash Image -> Hugging Face IDM-VTON.
    """
    if product_id not in PRODUCT_GARMENT_MAP:
        raise HTTPException(status_code=400, detail=f"Không tìm thấy mã sản phẩm: {product_id}")

    person_bytes = await person_image.read()
    if not person_bytes:
        raise HTTPException(status_code=400, detail="Ảnh người dùng trống.")

    garment_path = _resolve_garment_path(product_id)
    garment_desc = PRODUCT_GARMENT_MAP[product_id]["garment_desc"]

    fal_key = _env_key("FAL_KEY")
    gemini_key = _env_key("GEMINI_API_KEY")
    hf_token = _env_key("HF_TOKEN")

    errors: List[str] = []

    # 1. Try fal.ai FASHN v1.5 first if requested or auto + key present
    if provider in ("auto", "fal") and fal_key:
        try:
            data_uri = await _run_fal_fashn(person_bytes, garment_path, fal_key)
            return JSONResponse(
                {
                    "status": "ok",
                    "provider": "fal.ai (FASHN v1.5)",
                    "product_id": product_id,
                    "result_image": data_uri,
                }
            )
        except Exception as exc:
            errors.append(f"fal.ai FASHN: {exc}")
            if provider == "fal":
                raise HTTPException(
                    status_code=502,
                    detail=f"Lỗi gọi fal.ai FASHN (kiểm tra credit hoặc FAL_KEY): {exc}",
                )

    # 2. Try Gemini Native Image Virtual Try-On (uses same GEMINI_API_KEY!)
    if provider in ("auto", "gemini") and gemini_key:
        try:
            import asyncio

            data_uri, engine_name = await asyncio.to_thread(
                _run_gemini_image_tryon_sync, person_bytes, garment_path, garment_desc, gemini_key
            )
            return JSONResponse(
                {
                    "status": "ok",
                    "provider": engine_name,
                    "product_id": product_id,
                    "result_image": data_uri,
                }
            )
        except Exception as exc:
            errors.append(f"Gemini Image: {exc}")
            if provider == "gemini":
                raise HTTPException(status_code=502, detail=f"Lỗi gọi Gemini Image Try-On: {exc}")

    # 3. Fallback to Hugging Face IDM-VTON (free GPU / HF_TOKEN)
    if provider in ("auto", "huggingface"):
        try:
            import asyncio

            data_uri = await asyncio.to_thread(
                _run_hf_idm_vton_sync, person_bytes, garment_path, garment_desc, hf_token
            )
            return JSONResponse(
                {
                    "status": "ok",
                    "provider": "Hugging Face (IDM-VTON)",
                    "product_id": product_id,
                    "result_image": data_uri,
                }
            )
        except Exception as exc:
            errors.append(f"Hugging Face IDM-VTON: {exc}")

    detail_msg = (
        "Không thể tạo ảnh AI Virtual Try-On lúc này. "
        "Nguyên nhân: " + " | ".join(errors or ["Chưa cấu hình FAL_KEY / GEMINI_API_KEY / HF_TOKEN."])
        + " Bạn vẫn có thể sử dụng Chế độ 1 (AR Camera 30 FPS miễn phí) ngay trong khung này!"
    )
    raise HTTPException(status_code=503, detail=detail_msg)


# ==================== SERVE WEBMU FRONTEND ON LOCALHOST ====================
# On Vercel, Edge CDN serves static files directly and routes only /api/* to FastAPI.
if not os.getenv("VERCEL"):
    @app.get("/")
    async def serve_index() -> FileResponse:
        return FileResponse(WEBDESIGN_DIR / "index.html")

    if WEBDESIGN_DIR.exists():
        app.mount("/", StaticFiles(directory=str(WEBDESIGN_DIR), html=True), name="webdesign")


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8000"))
    host = "0.0.0.0" if os.getenv("PORT") else "127.0.0.1"
    print("\n============================================================")
    print(f"  RED DEVILS STORE (webMU) — AI BACKEND SERVER ({host}:{port})")
    print(f"  Mo trinh duyet tai: http://localhost:{port}")
    print(f"  Tai lieu API (Swagger): http://localhost:{port}/docs")
    print("============================================================\n")
    uvicorn.run("server:app", host=host, port=port, reload=False)
