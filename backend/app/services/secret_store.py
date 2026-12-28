from __future__ import annotations

import base64
import ctypes
from ctypes import wintypes
import hashlib
import hmac
import os
import sys

from ..database import DB_PATH


DPAPI_PREFIX = "dpapi:v1:"
KEYENC_PREFIX = "keyenc:v1:"
CRYPTPROTECT_UI_FORBIDDEN = 0x1


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbData", wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_char)),
    ]


def _dpapi_protect(raw: bytes) -> bytes:
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32

    in_buffer = ctypes.create_string_buffer(raw, len(raw))
    in_blob = _DATA_BLOB(len(raw), ctypes.cast(in_buffer, ctypes.POINTER(ctypes.c_char)))
    out_blob = _DATA_BLOB()

    crypt32.CryptProtectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB),
        wintypes.LPCWSTR,
        ctypes.POINTER(_DATA_BLOB),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptProtectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p

    if not crypt32.CryptProtectData(
        ctypes.byref(in_blob),
        None,
        None,
        None,
        None,
        CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    ):
        raise OSError("Windows DPAPI CryptProtectData 加密失败")

    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _dpapi_unprotect(blob_bytes: bytes) -> bytes:
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32

    in_buffer = ctypes.create_string_buffer(blob_bytes, len(blob_bytes))
    in_blob = _DATA_BLOB(len(blob_bytes), ctypes.cast(in_buffer, ctypes.POINTER(ctypes.c_char)))
    out_blob = _DATA_BLOB()

    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB),
        ctypes.POINTER(wintypes.LPWSTR),
        ctypes.POINTER(_DATA_BLOB),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptUnprotectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p

    if not crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        None,
        None,
        None,
        CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    ):
        raise ValueError("Windows DPAPI CryptUnprotectData 解密失败（非本机当前用户加密？）")

    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _machine_key() -> bytes:
    key_path = DB_PATH.parent / "secret.key"
    if key_path.exists():
        data = key_path.read_bytes()
        if len(data) >= 32:
            return data
    key = os.urandom(32)
    key_path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(key_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, key)
    finally:
        os.close(fd)
    try:
        os.chmod(key_path, 0o600)
    except OSError:
        pass
    return key


def _keystream_xor(key: bytes, nonce: bytes, data: bytes) -> bytes:
    out = bytearray(len(data))
    block_size = 32
    for block_index in range((len(data) + block_size - 1) // block_size):
        keystream = hmac.new(
            key,
            b"stream" + nonce + block_index.to_bytes(8, "big"),
            hashlib.sha256,
        ).digest()
        start = block_index * block_size
        chunk = data[start : start + block_size]
        for offset, byte in enumerate(chunk):
            out[start + offset] = byte ^ keystream[offset]
    return bytes(out)


def _keyenc_encrypt(raw: bytes) -> bytes:
    key = _machine_key()
    nonce = os.urandom(16)
    ciphertext = _keystream_xor(key, nonce, raw)
    tag = hmac.new(key, b"mac" + nonce + ciphertext, hashlib.sha256).digest()
    return nonce + tag + ciphertext


def _keyenc_decrypt(blob_bytes: bytes) -> bytes:
    if len(blob_bytes) < 48:
        raise ValueError("密文长度非法")
    key = _machine_key()
    nonce, tag, ciphertext = blob_bytes[:16], blob_bytes[16:48], blob_bytes[48:]
    expected = hmac.new(key, b"mac" + nonce + ciphertext, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        raise ValueError("密文完整性校验失败")
    return _keystream_xor(key, nonce, ciphertext)


def is_encrypted(value: str) -> bool:
    return str(value or "").startswith((DPAPI_PREFIX, KEYENC_PREFIX))


def encrypt_secret(value: str) -> str:
    raw_text = str(value or "")
    if not raw_text or is_encrypted(raw_text):
        return raw_text
    raw = raw_text.encode("utf-8")
    if sys.platform == "win32":
        protected = _dpapi_protect(raw)
        encoded = base64.b64encode(protected).decode("ascii")
        return f"{DPAPI_PREFIX}{encoded}"
    protected = _keyenc_encrypt(raw)
    return f"{KEYENC_PREFIX}{base64.b64encode(protected).decode('ascii')}"


def decrypt_secret(value: str) -> str:
    text = str(value or "")
    if not text:
        return ""
    if text.startswith(DPAPI_PREFIX):
        raw = _dpapi_unprotect(base64.b64decode(text[len(DPAPI_PREFIX) :]))
        return raw.decode("utf-8")
    if text.startswith(KEYENC_PREFIX):
        raw = _keyenc_decrypt(base64.b64decode(text[len(KEYENC_PREFIX) :]))
        return raw.decode("utf-8")
    return text
