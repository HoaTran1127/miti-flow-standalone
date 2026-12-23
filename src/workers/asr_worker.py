"""ASR worker cho muse-backend: PCM16 mono -> van ban, giu model trong RAM.

Chinh sach (2026-10-28, do tren 4 cau TTS tieng Viet co ground truth):
  base + hotword prompt = CER 12,9 %    small + hotword prompt = CER 13,7 %
  base 2,0-3,2 s/luot                    small 5,6-8,0 s/luot
Hai model ngang nhau ve do chinh xac khi da bom hotword, nhung base nhanh hon ~2,8 lan
va nhe hon 322 MB RAM (may dang 82 % tai trong bo nho). Nen mac dinh: base chay mot luot,
chi escalate sang small khi co dau hinh roi (van ban rong / chu Thai / ngon ngu lac doan).
Model chinh doi duoc qua store.prefs.asrModel ("base" | "small") khong can cai lai.
ASR-FIX 2026-10-31: tren giong that cua thay (mic laptop, nho hon fixture 17-30 dB) chinh sach tren sai:
mac dinh doi sang small, them cong am cam + chuan hoa dinh + chan lap (xem hang so DEFAULT_MODEL...).

Giao thuc: moi dong stdin la 1 JSON
  {"id","pcm"(base64 PCM16),"sr","lang"("vi"|"auto-vi"|ma 2 chu|""),"prompt","prefer":"base"|"small","max_ms"}
moi dong stdout la {"id","text","lang","prob","ms","engine","escalated","lp","truncated"} hoac {"id","err"}.
Sau khi nap model in {"ready":true,"load_ms":N,"models":[...],"ram_mb":N}.
"""
import base64
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np

# Ngưỡng escalate theo logprob Da BI BAC: do 6 luot (base + hotword) cho thay
# lp = -0,257..-0,378 o cac luot SAI ten rieng ("Codom" <- Chrome) trong khi
# lp = -0,455..-0,708 o cac luot khac. Cac lỗi tieng Viet nam duoi ngưỡng tin cay,
# nen cong logprob chi lam them ~5 s ma khong chan duoc sai sot. Chi escalate bang
# tin hung cung: rong, chu Thai, ngon ngu lac doan.
CONFUSABLE = ("th", "lo", "km", "my")
THAI_LO, THAI_HI = 0x0E00, 0x0E80

# ASR-FIX 2026-10-31 (bang chung: .agents/tasks/acc/raw/asrfix-evidence.md). Moi so duoi day chon bang do
# tren clip that cua thay (flow.sqlite) + fixture lab, khong phai doan.
# Model mac dinh small (da co tren dia): base ra rac/sai nghia o giong that qua mic laptop.
DEFAULT_MODEL = "small"
# Beam 5: CER vi 0,1625 vs 0,164 (ngang) nhung luot that p95 6,1 s vs 4,3 s, max 10,9 s sat tran 11 s.
BEAM = 1
# Chan vong lap ngay trong giai ma (faster-whisper 1.2.1 ho tro ca hai tham so). repetition_penalty 1,1
# cat cut cau that (clip 13 s: 24 -> 5 tu) va CER tron Viet-Anh 0,344 -> 0,358, nen giu 1,0.
NO_REPEAT_NGRAM = 3
REPETITION_PENALTY = 1.0
# Cong am cam: dinh < PEAK_MIN hoac < FRAME_MIN khung 20 ms tren FRAME_DB dBFS -> tra rong, khong giai ma.
# Do 113 clip that: clip co tieng noi nho nhat co dinh 0,0298 / 39 % khung tren -45 dBFS; ba clip
# rong/rac co dinh 0,0053-0,0249. Nguong dinh 0,03 / 5 % khung tren -35 dBFS (de xuat ban dau) se nuot
# 12/113 clip co chu that (mic laptop nho hon fixture 17-30 dB).
PEAK_MIN = 0.027
FRAME_DB = -45.0
FRAME_MIN = 0.10
# [ASR-GATE-2] Bam mic khong noi gi (hoac chi mot tieng "cach") khong duoc giai ma: dai < 250 ms hoac
# RMS < -42 dBFS -> tra rong ngay. Cung bo nguong voi backend.js asrSilenceGate de hai noi khong lech nhau.
MIN_SECS = 0.25
RMS_MIN = 0.008
# Chuan hoa dinh (chi khuech dai len, khong ha) cho am da qua cong.
NORM_PEAK = 0.6
# Nguoi noi that: <= 4,2 tu/s va <= 8,1 token/s (100 luot that). Vuot 6 tu/s = vong lap.
MAX_WPS = 6.0
TOK_PER_S = 16
TOK_BASE = 16
WHISPER_MAX_LEN = 448


def audio_gate(audio, frame=320):
    """(qua_cong, dinh, ti le khung tren FRAME_DB)."""
    if not len(audio):
        return False, 0.0, 0.0
    pk = float(np.max(np.abs(audio)))
    rms = float(np.sqrt(np.mean(np.square(audio, dtype=np.float64))))
    n = len(audio) // frame
    if n:
        fr = audio[:n * frame].reshape(n, frame).astype(np.float64)
        db = 20 * np.log10(np.maximum(np.sqrt(np.mean(fr ** 2, axis=1)), 1e-9))
        frac = float(np.mean(db > FRAME_DB))
    else:
        frac = 0.0
    # [ASR-GATE-2] them do dai >= 250 ms va RMS >= -42 dBFS: mot tieng click/tap mic cua 80-200 ms co the
    # vuot dinh nhung khong the la cau noi; RMS chan nen u (hum) dang deu ma Whisper van "bia" chu.
    passed = (len(audio) >= int(MIN_SECS * 16000) and rms >= RMS_MIN and pk >= PEAK_MIN and frac >= FRAME_MIN)
    return passed, pk, frac


def max_tokens_for(model, audio, prompt):
    """Tran token moi theo do dai audio: vong lap 'Nguyen' x44 tren clip 2,2 s khong con an het 10 s."""
    cap = TOK_BASE + int(TOK_PER_S * len(audio) / 16000.0 + 0.999)
    try:
        ptoks = len(model.hf_tokenizer.encode(" " + prompt.strip()).ids) if prompt else 0
    except Exception:
        ptoks = len(prompt)
    # faster-whisper: prompt (toi da 223 token) + SOT (~4) + max_new_tokens phai < 448.
    room = WHISPER_MAX_LEN - min(ptoks, WHISPER_MAX_LEN // 2 - 1) - 8
    return max(8, min(cap, room))


def junk(text, dur_s):
    toks = str(text or "").split()
    return degenerate(text) or (len(toks) >= 6 and dur_s > 0 and len(toks) / dur_s > MAX_WPS)


def collapse(text):
    """Bo cac cua so 1-6 tu lap lien tiep (giu lan dau). Duong cuoi khi ca ban khong prompt van lap."""
    toks = str(text or "").split()
    key = [_key(t) for t in toks]
    changed = True
    while changed:
        changed = False
        for w in (1, 2, 3, 4, 5, 6):
            i = w
            while i + w <= len(toks):
                if key[i:i + w] == key[i - w:i]:
                    del toks[i:i + w]
                    del key[i:i + w]
                    changed = True
                else:
                    i += 1
    return " ".join(toks)


def has_thai(s):
    return any(THAI_LO <= ord(c) < THAI_HI for c in s)


def _key(t):
    return t.lower().strip(".,!?;:…\"'()")


def degenerate(s):
    """Cum tu bi lap vo han: whisper "chot" vao mot thuat ngu trong initial_prompt.
    Do duoc: cau c3 voi prompt chua "Visual Studio Code" -> ra dung cum do 55 lan (CER 1509 %).
    Dem cua so lien tiep giong het nhau (1-6 tu, bo dau cau/hoa thuong), tu 4 lan tro len.
    ASR-FIX: them cua so 1 tu ("Nguyen" x44, "ne" x5 cuoi cau) — no_repeat_ngram_size khong chan duoc
    vi token thoi gian xen giua cac segment."""
    toks = [_key(t) for t in str(s or "").split()]
    toks = [t for t in toks if t]
    n = len(toks)
    if n < 4:
        return False
    for w in (1, 2, 3, 4, 5, 6):
        for off in range(w):
            rep = 1
            i = off + w
            while i + w <= n:
                if toks[i:i + w] == toks[i - w:i]:
                    rep += 1
                    if rep >= 4:
                        return True
                else:
                    rep = 1
                i += w
    return False


def run(model, audio, lang, prompt="", deadline=None):
    global _LAST_NSP
    # temperature=0 co dinh (LAB-NOTES ACC-ASRFIX F1): mac dinh faster-whisper giai ma lai toi 6 nhiet do
    # khi avg_logprob < -1 -> luot that cua thay 16-23 s; temperature 0 cho CER bang het, 0/81 luot > 6 s.
    segs, info = model.transcribe(
        audio,
        language=lang or None,
        beam_size=BEAM,
        vad_filter=True,
        condition_on_previous_text=False,
        initial_prompt=prompt or None,
        temperature=0.0,
        no_repeat_ngram_size=NO_REPEAT_NGRAM,
        repetition_penalty=REPETITION_PENALTY,
        # [ASR-HALLUC] mac dinh cua faster-whisper (0,6 / -1,0) nay ghi ro: segment "khong co tieng noi"
        # bi bo, khong lay lam cau de dan.
        no_speech_threshold=0.6,
        log_prob_threshold=-1.0,
        max_new_tokens=max_tokens_for(model, audio, prompt),
    )
    # Exhaust the primary decode: the 11s budget only limits optional retries.
    # A prefix must never masquerade as a complete long dictation. Backend watchdog handles a stuck worker.
    out, lps, nsps, truncated = [], [], [], False
    for seg in segs:
        out.append(seg.text.strip())
        lps.append(seg.avg_logprob)
        nsps.append(float(getattr(seg, "no_speech_prob", 0.0) or 0.0))
    _LAST_NSP = max(nsps) if nsps else 0.0
    text = " ".join(x for x in out if x).strip()
    lp = float(np.mean(lps)) if lps else None
    return text, info, lp, truncated


def pick_lang(det, audio, lang):
    """Ngon ngu de decode: client ep -> dung luon; con lai doan bang model tiny.

    Tu doan bang model small ton them ~2,2 s (1 luot encoder 30 s), trong khi tiny chi ~0,4 s.
    Doan khong chac (prob < 0,5) thi tra "" de model tu doan nhu cu.
    """
    if lang == "auto-vi":
        # ACC-ASRFIX F2: thay noi tieng Viet la chinh -> chi nhan ngon ngu khac khi tiny chac >= 0,8.
        # Do: e1/e2 tieng Anh -> en 0,99 (CER 0); 10 dump that -> en 0,40 / ms 0,18 bi ep ve vi.
        if det is None:
            return "vi"
        try:
            d, prob, _ = det.detect_language(audio=audio, vad_filter=True)
            return d if (d != "vi" and prob >= 0.8 and d not in CONFUSABLE) else "vi"
        except Exception:
            return "vi"
    if lang:
        return lang
    if det is None:
        return ""
    try:
        d, prob, _ = det.detect_language(audio=audio, vad_filter=True)
        if prob >= 0.5:
            # Muse tung doc cau tieng Viet thanh chu Thai: nhom nay mac dinh chay tieng Viet.
            return "vi" if d in CONFUSABLE else d
    except Exception:
        pass
    return ""


def main(no_tiny=False):
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
    from faster_whisper import WhisperModel

    global _WhisperModel, _DEVICE, _COMPUTE
    _WhisperModel = WhisperModel
    _DEVICE, _COMPUTE = pick_device()
    t0 = time.time()
    models = {}
    # ASR-FIX: nap model mac dinh (small) + tiny luc khoi dong (backend prewarm 5 s sau khi mo app), de lan
    # dictation dau khong ton ~6,7 s nap small. Base chi nap khi prefs.asrModel = "base".
    # 2026-11-24: backend truyen --no-tiny khi nguoi dung khoa tieng Viet (prefs.asrLang = "vi"): khong can
    # do ngon ngu song song; tiny nap luoi o request dau tien co det != false (det_for).
    for name in ((DEFAULT_MODEL,) if no_tiny else (DEFAULT_MODEL, "tiny")):
        try:
            models[name] = load_model(name, TINY_THREADS if name == "tiny" else CPU_THREADS)
        except Exception as e:
            print("model %s khong nap duoc: %s" % (name, e), file=sys.stderr, flush=True)
    if DEFAULT_MODEL not in models:
        print(json.dumps({"ready": False, "err": "thieu model " + DEFAULT_MODEL}), flush=True)
        return
    print(json.dumps({"ready": True, "load_ms": int((time.time() - t0) * 1000),
                      "models": sorted(models), "ram_mb": resident_mb(),
                      "device": _DEVICE, "compute_type": _COMPUTE, "threads": CPU_THREADS}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        rid = req.get("id")
        try:
            pcm = base64.b64decode(req.get("pcm") or "")
            audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
            req_lang = str(req.get("lang") or "").strip().lower()
            prompt = str(req.get("prompt") or "")[:600]
            prefer = str(req.get("prefer") or DEFAULT_MODEL).strip().lower()
            t = time.time()
            dur_s = len(audio) / 16000.0
            passed, peak, frac = audio_gate(audio)
            if not passed:
                print(json.dumps({"id": rid, "text": "", "lang": req_lang or "", "prob": 0.0,
                                  "ms": int((time.time() - t) * 1000), "engine": "gate", "escalated": False,
                                  "relanged": "", "loopfix": False, "lp": None, "truncated": False,
                                  "nsp": 0.0,
                                  "gate": "peak %.4f frames %.3f dur %.0fms" % (peak, frac, dur_s * 1000), "ram_mb": resident_mb()},
                                 ensure_ascii=False), flush=True)
                continue
            if 0 < peak < NORM_PEAK:
                audio = audio * (NORM_PEAK / peak)
            # F3: tran thoi gian tinh tu luc worker nhan viec (backend dat < 15 s, moc client tu goi /llm/asr).
            try:
                max_ms = int(req.get("max_ms") or 0)
            except Exception:
                max_ms = 0
            deadline = t + max_ms / 1000.0 if max_ms > 0 else None

            def budget_left_ms():
                return 10 ** 9 if deadline is None else int((deadline - time.time()) * 1000)

            want_det = req.get("det") is not False
            det = det_for(models, want_det)
            lang = pick_lang(det, audio, req_lang)
            escalated = False
            truncated = False
            if prefer not in models:
                models[prefer] = load_model(prefer)
            # 2026-10-29: cau tieng Anh bi ep `vi` ra "nhe nhe nhe" hoac thanh cau Viet sai nghia van
            # trong nhu tieng Viet, nen khong the doan bang chu. Do lai tren fixtures-acc: detect tiny
            # dung 15/15 va chay SONG SONG voi giai ma chi ton them 0-30 ms (tuan tu 1 410 -> song song
            # 1 075 ms), nen chay luon thay vi cho mot heuristic. Request det=false (khoa vi) -> det None, bo qua.
            pool = ThreadPoolExecutor(max_workers=2) if (det is not None and lang in ("vi", "")) else None

            def _detect():
                try:
                    d, prob, _ = det.detect_language(audio=audio, vad_filter=True)
                    return d, float(prob)
                except Exception:
                    return "", 0.0

            fdet = pool.submit(_detect) if pool is not None else None
            try:
                text, info, lp, truncated = run(models[prefer], audio, lang, prompt, deadline)
            except Exception:
                if pool is not None:
                    pool.shutdown(wait=False)
                raise
            engine = prefer if prefer in ("base", "small") else "base"

            # Chi doi ngon ngu khi tiny chac >= 0,8 va khong thuoc nhom de nham (th/lo/km/my) —
            # nguong giong auto-vi. Prompt hotword la tieng Viet nen bo di khi giai ma ngon ngu khac.
            relanged = ""
            loopfix = False
            if fdet is not None:
                d, prob = fdet.result()
                pool.shutdown(wait=False)
                if d and d != "vi" and prob >= 0.8 and d not in CONFUSABLE and budget_left_ms() >= 3000:
                    t2, i2, lp2, tr2 = run(models[prefer], audio, d, "", deadline)
                    if t2 and not has_thai(t2):
                        text, info, lp, truncated = t2, i2, lp2, tr2
                        engine = prefer if prefer in ("base", "small") else "base"
                        relanged = "%s/%.2f" % (d, prob)

            # Chi dem them thoi gian bang small khi base co dau hinh roi (khong phai doan
            # logprob: da do la logprob khong phan biet duoc loi tieng Viet).
            # F3: chi escalate khi con >= 4 s ngan sach va small da nap san (nap small ~6,7 s giua hang doi).
            if engine == "base" and needs_small(text, lp, info) and budget_left_ms() >= 4000 and ("small" in models or deadline is None):
                escalated = True
                if "small" not in models:
                    models["small"] = load_model("small")
                t2, i2, lp2, tr2 = run(models["small"], audio, lang, prompt, deadline)
                if t2 or not text:
                    text, info, lp, truncated = t2, i2, lp2, tr2
                    engine = "small"

            # Van co the ra chu Thai du da chon ngon ngu: chay lai bang vi voi model chinh xac.
            if info.language != "vi" and (has_thai(text) or info.language in CONFUSABLE) and budget_left_ms() >= 4000 and ("small" in models or deadline is None):
                if "small" not in models:
                    models["small"] = load_model("small")
                t2, i2, lp2, tr2 = run(models["small"], audio, "vi", prompt, deadline)
                if t2 and not has_thai(t2):
                    text, info, lp, engine, escalated, truncated = t2, i2, lp2, "small", True, tr2

            # Chot cuoi: chu bi lap (degenerate) hoac > MAX_WPS tu/giay -> giai ma lai KHONG prompt, BAT KE ngan
            # sach con lai (tran token theo do dai audio giu lan nay ngan). Ban cu chi chay khi con >= 3 s, nen
            # dung luot can (vong lap da an het 10 s) thi khong bao gio chay. Van lap -> bo cum lap.
            if text and junk(text, dur_s):
                loopfix = True
                if prompt:
                    t2, i2, lp2, tr2 = run(models[prefer], audio, lang, "", None)
                    # Rong khi bo prompt = chu lap la do prompt bia ra (clip 13:03: base + prompt "Nguyen" x44,
                    # khong prompt -> rong), nen nhan ca ket qua rong.
                    if not junk(t2, dur_s):
                        text, info, lp, truncated = t2, i2, lp2, tr2
                        engine = prefer if prefer in ("base", "small") else "base"
                    else:
                        text = collapse(t2)
                else:
                    text = collapse(text)

            out = {
                "id": rid,
                "text": text,
                "lang": info.language,
                "prob": round(float(getattr(info, "language_probability", 0.0) or 0.0), 3),
                "ms": int((time.time() - t) * 1000),
                "engine": engine,
                "escalated": escalated,
                "relanged": relanged,
                "loopfix": loopfix,
                "lp": round(lp, 3) if lp is not None else None,
                "truncated": truncated,
                "nsp": round(_LAST_NSP, 3),
                "ram_mb": resident_mb(),
            }
        except Exception as e:
            out = {"id": rid, "err": "%s: %s" % (type(e).__name__, e)}
        print(json.dumps(out, ensure_ascii=False), flush=True)


_WhisperModel = None
# [ASR-HALLUC] no_speech_prob lon nhat cua lan giai ma gan nhat (max qua cac segment) -> backend loc cau bia.
_LAST_NSP = 0.0


def physical_cores():
    """So nhan vat ly: psutil neu co -> GetLogicalProcessorInformationEx (Windows) -> os.cpu_count() -> 4."""
    try:
        import psutil
        n = psutil.cpu_count(logical=False)
        if n:
            return int(n)
    except Exception:
        pass
    try:
        import ctypes
        k32 = ctypes.windll.kernel32
        size = ctypes.c_ulong(0)
        # RelationProcessorCore = 0; goi lan dau de lay kich thuoc buffer.
        k32.GetLogicalProcessorInformationEx(0, None, ctypes.byref(size))
        if size.value:
            buf = ctypes.create_string_buffer(size.value)
            if k32.GetLogicalProcessorInformationEx(0, buf, ctypes.byref(size)):
                raw, off, n = buf.raw, 0, 0
                while off + 8 <= size.value:
                    rel = int.from_bytes(raw[off:off + 4], "little")
                    step = int.from_bytes(raw[off + 4:off + 8], "little")
                    if step <= 0:
                        break
                    if rel == 0:
                        n += 1
                    off += step
                if n:
                    return n
    except Exception:
        pass
    return os.cpu_count() or 4


def pick_device():
    """("cuda","float16") khi ctranslate2 thay GPU CUDA, con lai ("cpu","int8")."""
    try:
        import ctranslate2
        if int(ctranslate2.get_cuda_device_count()) > 0:
            return "cuda", "float16"
    except Exception:
        pass
    return "cpu", "int8"


_DEVICE, _COMPUTE = "cpu", "int8"
CPU_THREADS = max(1, physical_cores())
TINY_THREADS = min(2, CPU_THREADS)
_TINY_FAILED = False


def _smoke(m):
    """Giai ma thu 1 s am cam: lo loi thieu cuBLAS/cuDNN ngay luc nap thay vi o luot noi dau tien."""
    segs, _ = m.transcribe(np.zeros(16000, dtype=np.float32), language="en", beam_size=1, vad_filter=False,
                           without_timestamps=True, max_new_tokens=4)
    for _s in segs:
        pass


def load_model(name, threads=None):
    global _DEVICE, _COMPUTE
    t = time.time()
    m = None
    if _DEVICE == "cuda":
        try:
            m = _WhisperModel(name, device="cuda", compute_type=_COMPUTE)
            _smoke(m)
        except Exception as e:
            print("cuda loi (%s), ve cpu int8: %s" % (name, e), file=sys.stderr, flush=True)
            m = None
            _DEVICE, _COMPUTE = "cpu", "int8"
    if m is None:
        m = _WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=threads or CPU_THREADS)
    print("nap model %s sau %d ms (%s %s)" % (name, int((time.time() - t) * 1000), _DEVICE, _COMPUTE),
          file=sys.stderr, flush=True)
    return m


def det_for(models, want):
    """Model tiny do ngon ngu cho request: want False -> None; chua nap thi nap luoi mot lan (loi -> khong thu lai)."""
    global _TINY_FAILED
    if not want:
        return None
    if "tiny" not in models and not _TINY_FAILED:
        try:
            models["tiny"] = load_model("tiny", TINY_THREADS)
        except Exception as e:
            _TINY_FAILED = True
            print("model tiny khong nap duoc: %s" % e, file=sys.stderr, flush=True)
    return models.get("tiny")


def needs_small(text, lp, info):
    """Chi dung tin hieu cung. Logprob khong du thong tin (da do, xem ESCALATE note o tren)."""
    if not text:
        return True
    if has_thai(text) or (info.language or "") in CONFUSABLE:
        return True
    return False


def resident_mb():
    """MB working set cua tien trinh (doc tu Windows, khong can thu vien ngoai)."""
    try:
        import ctypes

        class STATS(ctypes.Structure):
            _fields_ = [("cb", ctypes.c_ulong), ("PageFaultCount", ctypes.c_ulong),
                        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]

        s = STATS()
        s.cb = ctypes.sizeof(STATS)
        h = ctypes.windll.kernel32.GetCurrentProcess()
        for lib in ("kernel32", "psapi"):
            try:
                fn = getattr(ctypes.windll, lib).GetProcessMemoryInfo
            except AttributeError:
                continue
            if fn(h, ctypes.byref(s), s.cb):
                return round(s.WorkingSetSize / 2**20)
        return None
    except Exception:
        return None


def sherpa_main(model_dir, threads=4):
    """[QD-ASR-MODELS] Che do model ONNX transducer (sherpa-onnx) cho model cai trong app.
    Cung giao thuc stdin/stdout voi main(); chay bang python cua venv rieng (asr-runtime\\sherpa).
    Khong co prompt; cung cong am cam + chuan hoa dinh nhu duong whisper. Chu ra la HOA -> backend viet lai."""
    import glob
    import os
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
    t0 = time.time()
    try:
        import sherpa_onnx

        def pick(pat):
            fs = sorted(glob.glob(os.path.join(model_dir, pat)))
            if not fs:
                raise RuntimeError("thieu " + pat)
            return fs[0]

        rec = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=pick("encoder*.onnx"), decoder=pick("decoder*.onnx"), joiner=pick("joiner*.onnx"),
            tokens=os.path.join(model_dir, "tokens.txt"), num_threads=threads, sample_rate=16000,
            feature_dim=80, decoding_method="modified_beam_search", max_active_paths=4)
    except Exception as e:
        print(json.dumps({"ready": False, "err": "sherpa: %s" % e}), flush=True)
        return
    name = os.path.basename(os.path.normpath(model_dir))
    print(json.dumps({"ready": True, "load_ms": int((time.time() - t0) * 1000), "models": [name],
                      "engine": "sherpa", "ram_mb": resident_mb()}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        rid = req.get("id")
        try:
            pcm = base64.b64decode(req.get("pcm") or "")
            audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
            t = time.time()
            passed, peak, frac = audio_gate(audio)
            if not passed:
                print(json.dumps({"id": rid, "text": "", "lang": "vi", "prob": 0.0, "ms": int((time.time() - t) * 1000),
                                  "engine": "gate", "gate": "peak %.4f frames %.3f" % (peak, frac)}), flush=True)
                continue
            if 0 < peak < NORM_PEAK:
                audio = audio * (NORM_PEAK / peak)
            s = rec.create_stream()
            s.accept_waveform(16000, audio)
            rec.decode_stream(s)
            text = (s.result.text or "").strip()
            print(json.dumps({"id": rid, "text": text, "lang": "vi", "prob": 1.0, "ms": int((time.time() - t) * 1000),
                              "engine": "sherpa:" + name, "escalated": False, "loopfix": False, "lp": None,
                              "truncated": False}, ensure_ascii=False), flush=True)
        except Exception as e:
            print(json.dumps({"id": rid, "err": "sherpa decode: %s" % e}), flush=True)


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--sherpa":
        sherpa_main(sys.argv[2])
    else:
        main(no_tiny="--no-tiny" in sys.argv[1:])
