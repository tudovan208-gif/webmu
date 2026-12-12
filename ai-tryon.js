/**
 * RED DEVILS STORE (webMU) — DUAL-MODE AI VIRTUAL TRY-ON ENGINE
 * ==============================================================
 * Mode 1 (Real-Time 30 FPS, 100% Free):
 *   - Browser Webcam (getUserMedia with explicit privacy consent)
 *   - Google MediaPipe PoseLandmarker (@mediapipe/tasks-vision ESM)
 *   - Smooth EMA-filtered torso tracking + shoulder-width fallback for laptop webcams
 *   - Live 8-jersey switching, fit sliders, skeleton debug view, snapshot download
 *
 * Mode 2 (Photorealistic Generative Virtual Try-On):
 *   - Captures clean raw frame from webcam OR user-uploaded portrait photo
 *   - Sends to FastAPI /api/tryon/generate -> fal.ai FASHN v1.5 or Hugging Face IDM-VTON
 *   - Renders Before/After comparison + Download HD result
 */
(function () {
  'use strict';

  const isLocalOtherPort =
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
    window.location.port !== '' &&
    window.location.port !== '8000';
  const API_BASE = isLocalOtherPort ? 'http://127.0.0.1:8000' : '';

  // Resolve full URL for local MediaPipe assets (works at root / AND GitHub Pages subpath /webmu/#shop!)
  const LOCAL_MEDIAPIPE_BASE = API_BASE
    ? `${API_BASE}/vendor/mediapipe`
    : new URL('vendor/mediapipe', window.location.href.split('#')[0]).href.replace(/\/$/, '');
  const CDN_MEDIAPIPE_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3';
  const CDN_POSE_MODEL_URL =
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

  const tryonState = {
    isOpen: false,
    mode: 'ar', // 'ar' | 'vton'
    activeProductId: 'mu-home-24',
    cameraActive: false,
    mediaStream: null,
    rafId: null,
    lastVideoTime: -1,
    poseLandmarkerVideo: null,
    poseLandmarkerImage: null,
    poseLoading: false,
    poseReady: false,
    poseFailed: false,
    showSkeleton: false,
    uploadedImageEl: null,
    uploadedFileBlob: null,
    uploadedPoseBox: null,
    shirtImagesCache: {},
    smoothedBox: null,
    vtonBusy: false,
    vtonResultDataUri: null,
    fit: {
      scaleW: 1.06,
      scaleH: 1.06,
      offsetY: 0,
      opacity: 0.94
    }
  };

  function getProducts() {
    return Array.isArray(window.MU_PRODUCTS) ? window.MU_PRODUCTS : [];
  }

  function getProductById(id) {
    const list = getProducts();
    return list.find((p) => p.id === id) || list[0] || null;
  }

  const SHIRT_CACHE_VER = '20261212-real8';

  // Per-garment studio calibration profiles (keeps real logos/aspect ratios distortion-free!)
  const GARMENT_FIT_PROFILES = {
    'mu-home-24':       { widthMult: 1.56, collarAnchorY: 0.14 },
    'mu-away-24':       { widthMult: 1.56, collarAnchorY: 0.15 },
    'mu-third-24':      { widthMult: 1.56, collarAnchorY: 0.14 },
    'mu-retro-1999':    { widthMult: 1.56, collarAnchorY: 0.17 },
    'mu-retro-2008':    { widthMult: 1.66, collarAnchorY: 0.14 },
    'mu-gk-24':         { widthMult: 1.44, collarAnchorY: 0.14 },
    'mu-anthem-jacket': { widthMult: 1.52, collarAnchorY: 0.24 }, // Hood sits above collar
    'mu-prematch':      { widthMult: 1.56, collarAnchorY: 0.14 }
  };

  function getGarmentProfile(productId) {
    return GARMENT_FIT_PROFILES[productId] || { widthMult: 1.56, collarAnchorY: 0.14 };
  }

  function getShirtOverlayUrl(prod) {
    const pid = prod && prod.id ? prod.id : 'mu-home-24';
    const base = prod && prod.tryOnImage ? prod.tryOnImage : `images/tryon/${pid}.png`;
    const prefix = API_BASE ? `${API_BASE}/` : '';
    const sep = base.includes('?') ? '&' : '?';
    return `${prefix}${base.replace(/^\//, '')}${sep}v=${SHIRT_CACHE_VER}`;
  }

  function loadShirtImage(prod) {
    return new Promise((resolve) => {
      if (!prod) {
        resolve(null);
        return;
      }
      const url = getShirtOverlayUrl(prod);
      const cached = tryonState.shirtImagesCache[url];
      if (cached && cached.complete && cached.naturalWidth > 0) {
        resolve(cached);
        return;
      }
      if (tryonState.shirtImagesLoading && tryonState.shirtImagesLoading[url]) {
        resolve(null);
        return;
      }
      if (!tryonState.shirtImagesLoading) tryonState.shirtImagesLoading = {};
      tryonState.shirtImagesLoading[url] = true;

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        tryonState.shirtImagesLoading[url] = false;
        if (img.naturalWidth > 0) {
          tryonState.shirtImagesCache[url] = img;
          resolve(img);
        } else {
          resolve(null);
        }
      };
      img.onerror = () => {
        tryonState.shirtImagesLoading[url] = false;
        // Fallback to store image if tryon image missing
        const fallback = new Image();
        fallback.crossOrigin = 'anonymous';
        fallback.onload = () => {
          tryonState.shirtImagesCache[url] = fallback;
          resolve(fallback);
        };
        fallback.onerror = () => resolve(null);
        const prefix = API_BASE ? `${API_BASE}/` : '';
        fallback.src = `${prefix}${prod.image.replace(/^\//, '')}`;
      };
      img.src = url;
    });
  }

  function setStatusText(text, tone = 'neutral') {
    const pill = document.getElementById('tryonLiveStatus');
    if (!pill) return;
    pill.textContent = text;
    pill.className = `tryon-status-pill is-${tone}`;
  }

  function updateSelectedProductUI() {
    const prod = getProductById(tryonState.activeProductId);
    if (!prod) return;

    const titleEl = document.getElementById('tryonActiveShirtName');
    const priceEl = document.getElementById('tryonActiveShirtPrice');
    if (titleEl) titleEl.textContent = prod.name;
    if (priceEl) {
      priceEl.textContent = new Intl.NumberFormat('vi-VN').format(prod.playerPrice) + 'đ';
    }

    document.querySelectorAll('.tryon-shirt-tile').forEach((tile) => {
      tile.classList.toggle('active', tile.getAttribute('data-prod-id') === prod.id);
    });

    loadShirtImage(prod).then(() => {
      if (tryonState.uploadedImageEl && !tryonState.cameraActive) {
        renderStaticPhotoAR();
      }
    });
  }

  function renderShirtPickerGrid() {
    const grid = document.getElementById('tryonShirtGrid');
    if (!grid) return;
    const list = getProducts();
    grid.innerHTML = list
      .map(
        (p) => `
      <button type="button" class="tryon-shirt-tile ${p.id === tryonState.activeProductId ? 'active' : ''}" data-prod-id="${p.id}" title="${p.name}">
        <img src="${getShirtOverlayUrl(p)}" alt="${p.name}" loading="lazy">
        <span>${p.badge || p.categoryName}</span>
      </button>
    `
      )
      .join('');

    grid.querySelectorAll('.tryon-shirt-tile').forEach((btn) => {
      btn.addEventListener('click', () => {
        tryonState.activeProductId = btn.getAttribute('data-prod-id');
        updateSelectedProductUI();
      });
    });
  }

  // ==================== MEDIAPIPE POSE LANDMARKER ====================
  async function ensureMediaPipePose(runningMode = 'VIDEO') {
    if (runningMode === 'VIDEO' && tryonState.poseLandmarkerVideo) {
      return tryonState.poseLandmarkerVideo;
    }
    if (runningMode === 'IMAGE' && tryonState.poseLandmarkerImage) {
      return tryonState.poseLandmarkerImage;
    }

    if (tryonState.poseLoading) return null;
    tryonState.poseLoading = true;
    tryonState.poseFailed = false;
    setStatusText('Đang khởi động AI MediaPipe Pose cục bộ...', 'loading');

    const loadFromSource = async (bundleUrl, wasmPath, modelUrl) => {
      const visionMod = await import(bundleUrl);
      const { FilesetResolver, PoseLandmarker } = visionMod;
      const vision = await FilesetResolver.forVisionTasks(wasmPath);

      const createWithDelegate = async (delegate) =>
        PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: modelUrl,
            delegate
          },
          runningMode,
          numPoses: 1,
          minPoseDetectionConfidence: 0.4,
          minPosePresenceConfidence: 0.4,
          minTrackingConfidence: 0.4
        });

      try {
        return await createWithDelegate('GPU');
      } catch (_) {
        return await createWithDelegate('CPU');
      }
    };

    try {
      let detector = null;
      try {
        detector = await loadFromSource(
          `${LOCAL_MEDIAPIPE_BASE}/vision_bundle.mjs`,
          `${LOCAL_MEDIAPIPE_BASE}/wasm`,
          `${LOCAL_MEDIAPIPE_BASE}/pose_landmarker_lite.task`
        );
      } catch (localErr) {
        console.warn('Local MediaPipe fallback to CDN:', localErr);
        detector = await loadFromSource(
          `${CDN_MEDIAPIPE_BASE}/vision_bundle.mjs`,
          `${CDN_MEDIAPIPE_BASE}/wasm`,
          CDN_POSE_MODEL_URL
        );
      }

      if (runningMode === 'VIDEO') {
        tryonState.poseLandmarkerVideo = detector;
      } else {
        tryonState.poseLandmarkerImage = detector;
      }
      tryonState.poseReady = true;
      setStatusText('AI Pose Tracking sẵn sàng (30 FPS)', 'ok');
      return detector;
    } catch (err) {
      console.error('MediaPipe load error:', err);
      tryonState.poseFailed = true;
      setStatusText('Đang dùng khung mặc thử thủ công (dùng thanh trượt để căn vai)', 'warn');
      return null;
    } finally {
      tryonState.poseLoading = false;
    }
  }

  function computeTorsoTransform(landmarks, canvasW, canvasH, mirrored, shirtImg, productId) {
    if (!landmarks || landmarks.length < 25) return null;

    const lSh = landmarks[11];
    const rSh = landmarks[12];
    const lHip = landmarks[23];
    const rHip = landmarks[24];

    if (!lSh || !rSh) return null;
    if ((lSh.visibility || 0) < 0.35 && (rSh.visibility || 0) < 0.35) return null;

    const mapX = (nx) => (mirrored ? (1 - nx) * canvasW : nx * canvasW);
    const mapY = (ny) => ny * canvasH;

    const sx1 = mapX(rSh.x);
    const sy1 = mapY(rSh.y);
    const sx2 = mapX(lSh.x);
    const sy2 = mapY(lSh.y);

    const shoulderMidX = (sx1 + sx2) / 2;
    const shoulderMidY = (sy1 + sy2) / 2;
    const shoulderDist = Math.hypot(sx2 - sx1, sy2 - sy1);

    if (shoulderDist < 36) return null;

    // Shoulder tilt angle (keep upright when mirrored)
    let angle = Math.atan2(sy2 - sy1, sx2 - sx1);
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle < -Math.PI / 2) angle += Math.PI;
    angle = Math.max(-0.55, Math.min(0.55, angle));

    const profile = getGarmentProfile(productId || tryonState.activeProductId);
    const imgAspect =
      shirtImg && shirtImg.naturalWidth > 0 && shirtImg.naturalHeight > 0
        ? shirtImg.naturalWidth / shirtImg.naturalHeight
        : 0.78;

    // Check whether hips are cleanly visible in frame (laptop webcams often crop hips!)
    const hipsVisible =
      lHip &&
      rHip &&
      (lHip.visibility || 0) > 0.48 &&
      (rHip.visibility || 0) > 0.48 &&
      lHip.y < 0.95 &&
      rHip.y < 0.95;

    const shirtW = shoulderDist * profile.widthMult * tryonState.fit.scaleW;
    // Preserve true photo aspect ratio by default so MU crest & Snapdragon never squash!
    const naturalH = shirtW / imgAspect;
    let shirtH = naturalH * tryonState.fit.scaleH;
    let centerX = shoulderMidX;

    if (hipsVisible) {
      const hx1 = mapX(rHip.x);
      const hy1 = mapY(rHip.y);
      const hx2 = mapX(lHip.x);
      const hy2 = mapY(lHip.y);
      const hipMidX = (hx1 + hx2) / 2;
      const hipMidY = (hy1 + hy2) / 2;
      const measuredTorsoH = Math.hypot(hipMidX - shoulderMidX, hipMidY - shoulderMidY) * 1.24;
      // Gently blend measured torso height within natural limits (0.88x..1.16x) to prevent distortion
      const clampedTorsoH = Math.max(naturalH * 0.88, Math.min(naturalH * 1.16, measuredTorsoH));
      shirtH = (naturalH * 0.5 + clampedTorsoH * 0.5) * tryonState.fit.scaleH;
      centerX = shoulderMidX * 0.65 + hipMidX * 0.35;
    }

    // Align the garment's shoulder seam precisely on the user's shoulder midpoint
    const centerY = shoulderMidY + shirtH * (0.5 - profile.collarAnchorY);

    return {
      cx: centerX,
      cy: centerY + tryonState.fit.offsetY,
      w: shirtW,
      h: shirtH,
      angle,
      points: {
        rSh: { x: sx1, y: sy1 },
        lSh: { x: sx2, y: sy2 },
        hipsVisible,
        rHip: hipsVisible ? { x: mapX(rHip.x), y: mapY(rHip.y) } : null,
        lHip: hipsVisible ? { x: mapX(lHip.x), y: mapY(lHip.y) } : null
      }
    };
  }

  function smoothBox(target) {
    if (!target) return tryonState.smoothedBox;
    if (!tryonState.smoothedBox) {
      tryonState.smoothedBox = { ...target };
      return tryonState.smoothedBox;
    }
    const alpha = 0.36;
    const prev = tryonState.smoothedBox;
    tryonState.smoothedBox = {
      cx: prev.cx + (target.cx - prev.cx) * alpha,
      cy: prev.cy + (target.cy - prev.cy) * alpha,
      w: prev.w + (target.w - prev.w) * alpha,
      h: prev.h + (target.h - prev.h) * alpha,
      angle: prev.angle + (target.angle - prev.angle) * alpha,
      points: target.points
    };
    return tryonState.smoothedBox;
  }

  function drawShirtOnCanvas(ctx, shirtImg, box) {
    if (!shirtImg || !box || !shirtImg.complete || shirtImg.naturalWidth === 0) return;
    ctx.save();
    ctx.globalAlpha = tryonState.fit.opacity;
    ctx.shadowColor = 'rgba(15, 14, 14, 0.24)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    ctx.translate(box.cx, box.cy);
    ctx.rotate(box.angle);
    ctx.drawImage(shirtImg, -box.w / 2, -box.h / 2, box.w, box.h);
    ctx.restore();
  }

  function drawVtonPortraitFrameGuide(ctx, w, h) {
    // Draw a subtle vertical 3:4 framing crop indicator when user is in Mode 2 (VTON)
    const targetW = Math.min(w, Math.round(h * 0.75));
    const x0 = Math.round((w - targetW) / 2);
    ctx.save();
    // Dim outside crop zone subtly
    ctx.fillStyle = 'rgba(20, 19, 18, 0.34)';
    ctx.fillRect(0, 0, x0, h);
    ctx.fillRect(x0 + targetW, 0, w - (x0 + targetW), h);
    // 3:4 portrait frame border
    ctx.strokeStyle = 'rgba(250, 247, 242, 0.85)';
    ctx.setLineDash([7, 5]);
    ctx.lineWidth = 2;
    ctx.strokeRect(x0 + 1, 6, targetW - 2, h - 12);
    // Label pill at top
    ctx.fillStyle = 'rgba(200, 16, 46, 0.9)';
    const lblW = 282;
    ctx.fillRect(w / 2 - lblW / 2, 14, lblW, 24);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 11.5px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('KHUNG 3:4 CHUẨN AI · Đứng lùi lấy từ đầu đến hông', w / 2, 30);
    ctx.restore();
  }

  function drawSkeletonDebug(ctx, box) {
    if (!tryonState.showSkeleton || !box || !box.points) return;
    const { rSh, lSh, hipsVisible, rHip, lHip } = box.points;
    ctx.save();
    ctx.strokeStyle = '#C8102E';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(rSh.x, rSh.y);
    ctx.lineTo(lSh.x, lSh.y);
    if (hipsVisible && rHip && lHip) {
      ctx.lineTo(lHip.x, lHip.y);
      ctx.lineTo(rHip.x, rHip.y);
      ctx.closePath();
    }
    ctx.stroke();

    const dots = [rSh, lSh].concat(hipsVisible && rHip && lHip ? [rHip, lHip] : []);
    dots.forEach((pt) => {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#C8102E';
      ctx.lineWidth = 2;
      ctx.stroke();
    });
    ctx.restore();
  }

  function drawShoulderGuide(ctx, w, h) {
    ctx.save();
    ctx.strokeStyle = 'rgba(250, 247, 242, 0.55)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    const gx = w * 0.24;
    const gy = h * 0.26;
    const gw = w * 0.52;
    const gh = h * 0.64;
    ctx.strokeRect(gx, gy, gw, gh);
    ctx.fillStyle = 'rgba(20, 19, 18, 0.72)';
    ctx.fillRect(w * 0.5 - 125, gy - 32, 250, 24);
    ctx.fillStyle = '#FAF7F2';
    ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Đưa vai vào giữa khung để AI nhận diện', w * 0.5, gy - 16);
    ctx.restore();
  }

  // ==================== CAMERA LOOP ====================
  async function startCameraTryOn() {
    const video = document.getElementById('tryonVideo');
    const consent = document.getElementById('tryonConsentOverlay');
    const errorBox = document.getElementById('tryonCameraError');
    if (!video) return;

    if (errorBox) errorBox.style.display = 'none';

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (errorBox) {
        errorBox.style.display = 'block';
        errorBox.innerHTML =
          '<strong>Trình duyệt không hỗ trợ hoặc đang chặn Camera.</strong> Hãy mở trang qua <code>http://localhost:8000</code> hoặc dùng nút <strong>Tải Ảnh Từ Máy</strong> bên dưới.';
      }
      return;
    }

    setStatusText('Đang xin quyền bật Camera...', 'loading');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user'
        },
        audio: false
      });

      tryonState.mediaStream = stream;
      tryonState.cameraActive = true;
      tryonState.uploadedImageEl = null;
      tryonState.uploadedFileBlob = null;
      tryonState.smoothedBox = null;
      video.srcObject = stream;
      await video.play();

      if (consent) consent.style.display = 'none';
      const resultWrap = document.getElementById('tryonAiResultWrap');
      if (resultWrap) resultWrap.style.display = 'none';

      const prod = getProductById(tryonState.activeProductId);
      await loadShirtImage(prod);
      ensureMediaPipePose('VIDEO'); // Load in background so camera appears immediately!

      tryonState.lastVideoTime = -1;
      const runLoop = () => {
        if (!tryonState.cameraActive) return;
        renderCameraFrame();
        tryonState.rafId = requestAnimationFrame(runLoop);
      };
      tryonState.rafId = requestAnimationFrame(runLoop);
      updateStageActionVisibility();
    } catch (err) {
      let reason = 'Không thể truy cập camera.';
      if (err && err.name === 'NotAllowedError') {
        reason = 'Bạn đã từ chối quyền Camera. Bạn có thể bấm biểu tượng ổ khóa trên thanh địa chỉ để cho phép lại, hoặc dùng nút Tải Ảnh Từ Máy ngay bên dưới.';
      } else if (err && err.name === 'NotFoundError') {
        reason = 'Máy tính này không có webcam. Hãy dùng nút Tải Ảnh Từ Máy để thử áo AI bằng ảnh chân dung của bạn!';
      }
      if (errorBox) {
        errorBox.style.display = 'block';
        errorBox.innerHTML = `<strong>Chưa mở được Camera:</strong> ${reason}`;
      }
      setStatusText('Chưa cấp quyền Camera — Có thể tải ảnh từ máy', 'warn');
    }
  }

  function renderCameraFrame() {
    const video = document.getElementById('tryonVideo');
    const canvas = document.getElementById('tryonCanvas');
    if (!video || !canvas || video.readyState < 2) return;

    const w = video.videoWidth || 640;
    const h = video.videoHeight || 480;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // 1. Draw mirrored live webcam frame
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    ctx.restore();

    // 2. Load current shirt overlay image cleanly
    const prod = getProductById(tryonState.activeProductId);
    const overlayUrl = prod ? getShirtOverlayUrl(prod) : null;
    const shirtImg = overlayUrl ? tryonState.shirtImagesCache[overlayUrl] : null;
    if (prod && !shirtImg) {
      loadShirtImage(prod);
    }

    // 3. Run Pose Detection if MediaPipe is loaded
    let detected = null;
    if (tryonState.poseLandmarkerVideo && video.currentTime !== tryonState.lastVideoTime) {
      tryonState.lastVideoTime = video.currentTime;
      try {
        const res = tryonState.poseLandmarkerVideo.detectForVideo(video, performance.now());
        const poseList = (res && (res.landmarks || res.poseLandmarks)) || [];
        if (poseList.length > 0) {
          detected = computeTorsoTransform(poseList[0], w, h, true, shirtImg, prod ? prod.id : null);
        }
      } catch (_) {}
    }

    const box = detected ? smoothBox(detected) : tryonState.smoothedBox;

    if (box) {
      if (detected) setStatusText('Đã nhận diện dáng người · AR 30 FPS (8 áo chuẩn studio)', 'ok');
      drawShirtOnCanvas(ctx, shirtImg, box);
      drawSkeletonDebug(ctx, box);
    } else if (tryonState.poseFailed) {
      const manualBox = {
        cx: w * 0.5,
        cy: h * 0.76 + tryonState.fit.offsetY,
        w: w * 0.64 * tryonState.fit.scaleW,
        h: h * 0.78 * tryonState.fit.scaleH,
        angle: 0,
        points: null
      };
      drawShirtOnCanvas(ctx, shirtImg, manualBox);
    } else {
      drawShoulderGuide(ctx, w, h);
      if (tryonState.poseReady) {
        setStatusText('Đứng lùi nhẹ để thấy rõ 2 vai trong khung', 'neutral');
      }
    }

    if (tryonState.mode === 'vton') {
      drawVtonPortraitFrameGuide(ctx, w, h);
    }
  }

  function stopCameraTryOn(showConsentAgain = true) {
    tryonState.cameraActive = false;
    if (tryonState.rafId) {
      cancelAnimationFrame(tryonState.rafId);
      tryonState.rafId = null;
    }
    if (tryonState.mediaStream) {
      tryonState.mediaStream.getTracks().forEach((t) => t.stop());
      tryonState.mediaStream = null;
    }
    const video = document.getElementById('tryonVideo');
    if (video) video.srcObject = null;

    if (showConsentAgain && !tryonState.uploadedImageEl) {
      const consent = document.getElementById('tryonConsentOverlay');
      if (consent) consent.style.display = 'flex';
      setStatusText('Camera đã tắt an toàn', 'neutral');
    }
    updateStageActionVisibility();
  }

  // ==================== STATIC PHOTO UPLOAD FALLBACK ====================
  async function handleUploadedPortrait(file) {
    if (!file) return;
    stopCameraTryOn(false);
    tryonState.uploadedFileBlob = file;
    tryonState.uploadedPoseBox = null;

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      tryonState.uploadedImageEl = img;
      const consent = document.getElementById('tryonConsentOverlay');
      if (consent) consent.style.display = 'none';
      const resultWrap = document.getElementById('tryonAiResultWrap');
      if (resultWrap) resultWrap.style.display = 'none';

      const prod = getProductById(tryonState.activeProductId);
      await loadShirtImage(prod);

      // Try detecting torso on uploaded photo with MediaPipe IMAGE mode
      const detector = await ensureMediaPipePose('IMAGE');
      if (detector) {
        try {
          const res = detector.detect(img);
          const poseList = (res && (res.landmarks || res.poseLandmarks)) || [];
          if (poseList.length > 0) {
            tryonState.uploadedPoseBox = poseList[0];
          }
        } catch (_) {}
      }

      renderStaticPhotoAR();
      updateStageActionVisibility();
      setStatusText('Đã tải ảnh chân dung · Dùng thanh trượt để tinh chỉnh hoặc bấm Mặc Thử Chuẩn AI', 'ok');
    };
    img.src = url;
  }

  function renderStaticPhotoAR() {
    const img = tryonState.uploadedImageEl;
    const canvas = document.getElementById('tryonCanvas');
    if (!img || !canvas) return;

    const maxW = 640;
    const scale = Math.min(1, maxW / img.naturalWidth);
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const prod = getProductById(tryonState.activeProductId);
    const shirtImg = prod ? tryonState.shirtImagesCache[getShirtOverlayUrl(prod)] : null;

    let box = null;
    if (tryonState.uploadedPoseBox) {
      box = computeTorsoTransform(tryonState.uploadedPoseBox, w, h, false, shirtImg, prod ? prod.id : null);
    }
    if (!box) {
      // Clean default center torso placement preserving garment aspect ratio
      const aspect =
        shirtImg && shirtImg.naturalWidth > 0 && shirtImg.naturalHeight > 0
          ? shirtImg.naturalWidth / shirtImg.naturalHeight
          : 0.78;
      const bw = w * 0.52 * tryonState.fit.scaleW;
      box = {
        cx: w * 0.5,
        cy: h * 0.54 + tryonState.fit.offsetY,
        w: bw,
        h: (bw / aspect) * tryonState.fit.scaleH,
        angle: 0,
        points: null
      };
    }

    drawShirtOnCanvas(ctx, shirtImg, box);
    drawSkeletonDebug(ctx, box);
  }

  // ==================== MODE 2: GENERATIVE AI VIRTUAL TRY-ON ====================
  async function captureRawPersonBlob() {
    if (tryonState.cameraActive) {
      const video = document.getElementById('tryonVideo');
      if (!video || video.readyState < 2) return null;
      // Capture clean RAW <video> frame WITHOUT 2D AR shirt overlay, cleanly center-cropped to 3:4 portrait!
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 480;
      const cropW = Math.min(vw, Math.round(vh * 0.75));
      const sx = Math.round((vw - cropW) / 2);

      const rawCanvas = document.createElement('canvas');
      rawCanvas.width = 768;
      rawCanvas.height = 1024;
      const rctx = rawCanvas.getContext('2d');
      rctx.translate(rawCanvas.width, 0);
      rctx.scale(-1, 1);
      rctx.drawImage(video, sx, 0, cropW, vh, 0, 0, rawCanvas.width, rawCanvas.height);

      const previewUrl = rawCanvas.toDataURL('image/jpeg', 0.93);
      const blob = await new Promise((resolve) => rawCanvas.toBlob(resolve, 'image/jpeg', 0.93));
      return { blob, previewUrl };
    }

    if (tryonState.uploadedFileBlob && tryonState.uploadedImageEl) {
      const previewUrl = tryonState.uploadedImageEl.src;
      return { blob: tryonState.uploadedFileBlob, previewUrl };
    }

    return null;
  }

  async function triggerGenerativeVton() {
    if (tryonState.vtonBusy) return;

    const captured = await captureRawPersonBlob();
    if (!captured || !captured.blob) {
      if (typeof window.showToast === 'function') {
        window.showToast('Hãy bật Camera hoặc tải 1 ảnh chân dung trước khi chạy AI Mặc Áo Thật!', 'error');
      }
      return;
    }

    const resultWrap = document.getElementById('tryonAiResultWrap');
    const beforeImg = document.getElementById('tryonBeforeImg');
    const afterImg = document.getElementById('tryonAfterImg');
    const loadingBox = document.getElementById('tryonVtonLoading');
    const errorBox = document.getElementById('tryonVtonError');
    const providerTag = document.getElementById('tryonVtonProviderBadge');
    const providerSelect = document.getElementById('tryonProviderSelect');
    const runBtn = document.getElementById('btnRunGenerativeTryOn');

    tryonState.vtonBusy = true;
    if (runBtn) runBtn.disabled = true;
    if (resultWrap) resultWrap.style.display = 'block';
    if (beforeImg) beforeImg.src = captured.previewUrl;
    if (afterImg) afterImg.style.display = 'none';
    if (errorBox) errorBox.style.display = 'none';
    if (loadingBox) loadingBox.style.display = 'flex';
    setStatusText('Đang gửi ảnh gốc tới AI Virtual Try-On (10–25 giây)...', 'loading');

    const formData = new FormData();
    formData.append('person_image', captured.blob, 'user-portrait.jpg');
    formData.append('product_id', tryonState.activeProductId);
    formData.append('provider', providerSelect ? providerSelect.value : 'auto');

    try {
      const resp = await fetch(`${API_BASE}/api/tryon/generate`, {
        method: 'POST',
        body: formData
      });
      const data = await resp.json().catch(() => ({}));

      if (!resp.ok || !data.result_image) {
        throw new Error(data.detail || `Lỗi máy chủ (${resp.status})`);
      }

      tryonState.vtonResultDataUri = data.result_image;
      if (loadingBox) loadingBox.style.display = 'none';
      if (afterImg) {
        afterImg.src = data.result_image;
        afterImg.style.display = 'block';
      }
      if (providerTag) {
        providerTag.textContent = `Xử lý bởi: ${data.provider || 'AI Virtual Try-On'}`;
      }
      setStatusText(`Hoàn tất mặc áo thật (${data.provider})`, 'ok');
      if (typeof window.showToast === 'function') {
        window.showToast('AI đã tạo xong ảnh mặc thử áo chân thực!', 'success');
      }
    } catch (err) {
      if (loadingBox) loadingBox.style.display = 'none';
      if (errorBox) {
        errorBox.style.display = 'block';
        errorBox.textContent = err.message || 'Không thể kết nối Backend AI. Hãy chắc chắn đã chạy ai-backend/server.py.';
      }
      setStatusText('Lỗi AI Mặc Áo Thật — Chế độ AR 30 FPS vẫn sẵn sàng', 'warn');
    } finally {
      tryonState.vtonBusy = false;
      if (runBtn) runBtn.disabled = false;
    }
  }

  function downloadDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function updateStageActionVisibility() {
    const hasVisual = tryonState.cameraActive || Boolean(tryonState.uploadedImageEl);
    const bar = document.getElementById('tryonStageActions');
    const stopBtn = document.getElementById('btnTryonStopCamera');
    if (bar) bar.style.display = hasVisual ? 'flex' : 'none';
    if (stopBtn) stopBtn.style.display = tryonState.cameraActive ? 'inline-flex' : 'none';
  }

  function switchTryOnMode(mode) {
    tryonState.mode = mode;
    document.querySelectorAll('.tryon-mode-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-tryon-mode') === mode);
    });
    const arPanel = document.getElementById('tryonArControls');
    const vtonPanel = document.getElementById('tryonVtonControls');
    if (arPanel) arPanel.style.display = mode === 'ar' ? 'block' : 'none';
    if (vtonPanel) vtonPanel.style.display = mode === 'vton' ? 'block' : 'none';
  }

  function openVirtualTryOn(productId) {
    const modal = document.getElementById('aiTryOnModal');
    if (!modal) return;
    if (productId) tryonState.activeProductId = productId;
    tryonState.isOpen = true;

    renderShirtPickerGrid();
    updateSelectedProductUI();
    switchTryOnMode(tryonState.mode || 'ar');
    updateStageActionVisibility();

    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeVirtualTryOn() {
    const modal = document.getElementById('aiTryOnModal');
    stopCameraTryOn(true);
    tryonState.isOpen = false;
    if (modal) modal.classList.remove('active');
    document.body.style.overflow = '';
  }

  function initVirtualTryOn() {
    const modal = document.getElementById('aiTryOnModal');
    if (!modal) return;

    const btnClose = document.getElementById('btnCloseTryOnModal');
    const btnAllowCam = document.getElementById('btnTryonAllowCamera');
    const btnStopCam = document.getElementById('btnTryonStopCamera');
    const fileInput = document.getElementById('tryonUploadInput');
    const btnUploadConsent = document.getElementById('btnTryonUploadConsent');
    const btnUploadBar = document.getElementById('btnTryonUploadBar');
    const btnSnapAr = document.getElementById('btnTryonSnapAr');
    const btnToggleSkeleton = document.getElementById('btnTryonToggleSkeleton');
    const btnRunVton = document.getElementById('btnRunGenerativeTryOn');
    const btnRunVtonPanel = document.getElementById('btnRunGenerativeTryOnPanel');
    const btnCloseResult = document.getElementById('btnCloseVtonResult');
    const btnDownloadVton = document.getElementById('btnDownloadVtonResult');
    const btnAddCart = document.getElementById('btnTryonAddToCart');
    const btnResetFit = document.getElementById('btnTryonResetFit');

    if (btnClose) btnClose.addEventListener('click', closeVirtualTryOn);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeVirtualTryOn();
    });

    if (btnAllowCam) btnAllowCam.addEventListener('click', startCameraTryOn);
    if (btnStopCam) btnStopCam.addEventListener('click', () => stopCameraTryOn(true));

    if (btnUploadConsent && fileInput) btnUploadConsent.addEventListener('click', () => fileInput.click());
    if (btnUploadBar && fileInput) btnUploadBar.addEventListener('click', () => fileInput.click());
    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) handleUploadedPortrait(f);
        e.target.value = '';
      });
    }

    if (btnSnapAr) {
      btnSnapAr.addEventListener('click', () => {
        const canvas = document.getElementById('tryonCanvas');
        if (!canvas) return;
        downloadDataUrl(canvas.toDataURL('image/png'), `webmu-ar-${tryonState.activeProductId}.png`);
        if (typeof window.showToast === 'function') {
          window.showToast('Đã lưu ảnh mặc thử AR về máy!', 'success');
        }
      });
    }

    if (btnToggleSkeleton) {
      btnToggleSkeleton.addEventListener('click', () => {
        tryonState.showSkeleton = !tryonState.showSkeleton;
        btnToggleSkeleton.classList.toggle('active', tryonState.showSkeleton);
        if (tryonState.uploadedImageEl && !tryonState.cameraActive) renderStaticPhotoAR();
      });
    }

    if (btnRunVton) btnRunVton.addEventListener('click', triggerGenerativeVton);
    if (btnRunVtonPanel) btnRunVtonPanel.addEventListener('click', triggerGenerativeVton);

    if (btnCloseResult) {
      btnCloseResult.addEventListener('click', () => {
        const wrap = document.getElementById('tryonAiResultWrap');
        if (wrap) wrap.style.display = 'none';
      });
    }

    if (btnDownloadVton) {
      btnDownloadVton.addEventListener('click', () => {
        if (!tryonState.vtonResultDataUri) return;
        downloadDataUrl(tryonState.vtonResultDataUri, `webmu-ai-vton-${tryonState.activeProductId}.png`);
      });
    }

    if (btnAddCart) {
      btnAddCart.addEventListener('click', () => {
        const prod = getProductById(tryonState.activeProductId);
        if (prod && window.MUStoreBridge) {
          window.MUStoreBridge.quickAddToCart(prod.id);
          closeVirtualTryOn();
        }
      });
    }

    // Mode tabs
    document.querySelectorAll('.tryon-mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => switchTryOnMode(tab.getAttribute('data-tryon-mode')));
    });

    // Fit sliders
    const bindSlider = (id, key, labelId, fmt) => {
      const el = document.getElementById(id);
      const lbl = document.getElementById(labelId);
      if (!el) return;
      el.addEventListener('input', () => {
        tryonState.fit[key] = parseFloat(el.value);
        if (lbl) lbl.textContent = fmt(tryonState.fit[key]);
        if (tryonState.uploadedImageEl && !tryonState.cameraActive) renderStaticPhotoAR();
      });
    };

    bindSlider('tryonScaleW', 'scaleW', 'tryonScaleWVal', (v) => `${Math.round(v * 100)}%`);
    bindSlider('tryonScaleH', 'scaleH', 'tryonScaleHVal', (v) => `${Math.round(v * 100)}%`);
    bindSlider('tryonOffsetY', 'offsetY', 'tryonOffsetYVal', (v) => `${v > 0 ? '+' : ''}${Math.round(v)}px`);
    bindSlider('tryonOpacity', 'opacity', 'tryonOpacityVal', (v) => `${Math.round(v * 100)}%`);

    if (btnResetFit) {
      btnResetFit.addEventListener('click', () => {
        tryonState.fit = { scaleW: 1.06, scaleH: 1.06, offsetY: 0, opacity: 0.94 };
        const pairs = [
          ['tryonScaleW', 1.06, 'tryonScaleWVal', '106%'],
          ['tryonScaleH', 1.06, 'tryonScaleHVal', '106%'],
          ['tryonOffsetY', 0, 'tryonOffsetYVal', '0px'],
          ['tryonOpacity', 0.94, 'tryonOpacityVal', '94%']
        ];
        pairs.forEach(([id, val, lblId, txt]) => {
          const el = document.getElementById(id);
          const lbl = document.getElementById(lblId);
          if (el) el.value = val;
          if (lbl) lbl.textContent = txt;
        });
        if (tryonState.uploadedImageEl && !tryonState.cameraActive) renderStaticPhotoAR();
      });
    }

    // Global delegate for any [data-tryon-id] button on product cards & detail page
    document.addEventListener('click', (e) => {
      const trigger = e.target.closest('[data-tryon-id]');
      if (trigger) {
        e.preventDefault();
        e.stopPropagation();
        openVirtualTryOn(trigger.getAttribute('data-tryon-id'));
      }
    });

    window.openVirtualTryOn = openVirtualTryOn;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVirtualTryOn);
  } else {
    initVirtualTryOn();
  }
})();
