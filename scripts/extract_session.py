#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从正在运行的 ClassIn 客户端进程内存中提取当前登录会话。

用法:
    python extract_session.py            # 输出 JSON 到 stdout

说明:
 - 不修改 ClassIn 本体或任何文件，只读取同用户进程的只读内存。
 - 需要 ClassIn 处于已登录状态。
"""
import ctypes
import ctypes.wintypes as wt
import json
import re
import subprocess
import sys

PROCESS_QUERY_INFORMATION = 0x0400
PROCESS_VM_READ = 0x0010
MEM_COMMIT = 0x1000
READABLE = 0x100 | 0x02 | 0x04 | 0x20 | 0x40 | 0x80  # guard/readonly/readwrite/writecopy/execute_read/execute_readwrite

k32 = ctypes.WinDLL('kernel32', use_last_error=True)
k32.OpenProcess.restype = wt.HANDLE

TOKEN_RE = re.compile(rb'eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}')
SECRET_RE = re.compile(rb'secret\s*[:=]\s*["\']?([A-Za-z0-9]{16,40})')
SAFEKEY_RE = re.compile(rb'safeKey["\']?\s*[:=]\s*["\']([A-Za-z0-9]{16,40})')
DEVICE_RE = re.compile(rb'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:_(?:[0-9A-F]{2}:){5}[0-9A-F]{2})?')
SID_RES = [
    re.compile(rb'[^A-Za-z]SID[=:"]+\s*"?(\d{5,10})'),
    re.compile(rb'schoolUids[=:"]+\s*"?\[?\s*"?(\d{5,10})'),
    re.compile(rb'schoolId[=:"]+\s*"?(\d{5,10})'),
]
COURSE_RES = [
    re.compile(rb'course/detail/(\d{5,10})'),
    re.compile(rb'courseId[=:"]+\s*"?(\d{5,10})'),
]
# {"clusterId":"312310349","clusterName":"高二（3）班 · 英语",...}
CLUSTER_RE = re.compile(
    rb'"clusterId"\s*:\s*"?(\d{5,10})"?\s*,\s*"clusterName"\s*:\s*"((?:[^"\\]|\\.)*)"')


class MBI(ctypes.Structure):
    _fields_ = [
        ('BaseAddress', ctypes.c_ulonglong), ('AllocationBase', ctypes.c_ulonglong),
        ('AllocationProtect', wt.DWORD), ('__a1', wt.DWORD),
        ('RegionSize', ctypes.c_ulonglong), ('State', wt.DWORD), ('Protect', wt.DWORD),
        ('Type', wt.DWORD), ('__a2', wt.DWORD),
    ]


def list_pids():
    out = subprocess.check_output(['tasklist', '/FO', 'CSV', '/NH'], text=True, errors='ignore')
    pids = []
    for line in out.splitlines():
        parts = [p.strip('"') for p in line.split('","')]
        if len(parts) >= 2 and parts[0].lower().startswith('classin'):
            try:
                pids.append(int(parts[1]))
            except ValueError:
                pass
    return pids


def iter_regions(pid):
    h = k32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, False, pid)
    if not h:
        return
    try:
        VQ = k32.VirtualQueryEx
        VQ.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.POINTER(MBI), ctypes.c_size_t]
        VQ.restype = ctypes.c_size_t
        RPM = k32.ReadProcessMemory
        RPM.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t)]
        RPM.restype = wt.BOOL
        mbi = MBI()
        addr = 0
        buf = ctypes.create_string_buffer(4 << 20)
        while addr < 0x7FFFFFFFFFFF:
            if not VQ(h, ctypes.c_void_p(addr), ctypes.byref(mbi), ctypes.sizeof(mbi)):
                break
            base, size = mbi.BaseAddress, mbi.RegionSize
            if mbi.State == MEM_COMMIT and size > 0 and (mbi.Protect & READABLE):
                off = 0
                while off < size:
                    chunk = min(len(buf), size - off)
                    n = ctypes.c_size_t(0)
                    if RPM(h, ctypes.c_void_p(base + off), buf, chunk, ctypes.byref(n)) and n.value:
                        yield buf.raw[:n.value]
                    off += chunk
            nxt = base + size
            if nxt <= addr:
                break
            addr = nxt
    finally:
        k32.CloseHandle(h)


def main():
    pids = list_pids()
    tokens, secrets, devices, sids, courses = set(), set(), set(), set(), set()
    clusters = {}
    for pid in pids:
        try:
            for data in iter_regions(pid):
                for m in TOKEN_RE.finditer(data):
                    tokens.add(m.group().decode('latin1'))
                for m in SECRET_RE.finditer(data):
                    secrets.add(m.group(1).decode('latin1'))
                for m in SAFEKEY_RE.finditer(data):
                    secrets.add(m.group(1).decode('latin1'))
                for m in DEVICE_RE.finditer(data):
                    devices.add(m.group().decode('latin1'))
                for r in SID_RES:
                    for m in r.finditer(data):
                        sids.add(m.group(1).decode('latin1'))
                for r in COURSE_RES:
                    for m in r.finditer(data):
                        courses.add(m.group(1).decode('latin1'))
                for m in CLUSTER_RE.finditer(data):
                    cid = m.group(1).decode('latin1')
                    raw = m.group(2)
                    try:
                        name = json.loads(b'"' + raw + b'"').decode('utf-8')
                    except Exception:
                        name = raw.decode('utf-8', 'ignore')
                    if cid and name.strip():
                        clusters.setdefault(cid, name.strip())
        except Exception:
            continue

    # 解析 token 载荷得到 uid
    import base64
    best_token, uid = None, None
    for tok in sorted(tokens, key=len, reverse=True):
        try:
            payload = tok.split('.')[1]
            payload += '=' * ((4 - len(payload) % 4) % 4)
            obj = json.loads(base64.urlsafe_b64decode(payload).decode('utf-8'))
            u = (obj.get('data') or {}).get('uid')
            if u:
                best_token, uid = tok, str(u)
                break
        except Exception:
            continue
    if not best_token and tokens:
        best_token = max(tokens, key=len)

    # 过滤明显不是应用密钥的候选（纯 16 进制、太短）
    secret_candidates = [s for s in secrets if not re.fullmatch(r'[0-9a-fA-F]+', s)]

    json.dump({
        'pids': pids,
        'uid': uid,
        'token': best_token,
        'secretCandidates': sorted(set(secret_candidates)),
        'deviceIds': sorted(devices),
        'schoolSids': sorted(sids),
        'courseIds': sorted(courses),
        'clusters': clusters,
    }, sys.stdout, ensure_ascii=False, indent=2)


if __name__ == '__main__':
    main()
