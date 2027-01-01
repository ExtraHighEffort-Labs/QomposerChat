"""Launch only the local demo worker in a Windows job on a private desktop."""
import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import subprocess
import sys
import uuid

kernel = c.WinDLL("kernel32", use_last_error=True)
user = c.WinDLL("user32", use_last_error=True)


class Startup(c.Structure):
    _fields_ = [
        ("size", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR), ("title", w.LPWSTR),
        *[(n, w.DWORD) for n in "x y cx cy cols rows fill flags".split()],
        ("show", w.WORD), ("unused", w.WORD), ("data", c.c_void_p),
        ("stdin", w.HANDLE), ("stdout", w.HANDLE), ("stderr", w.HANDLE),
    ]


class Process(c.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


class JobLimits(c.Structure):
    _fields_ = [
        ("times", c.c_int64 * 2), ("flags", w.DWORD), ("working", c.c_size_t * 2),
        ("active", w.DWORD), ("affinity", c.c_size_t), ("priority", w.DWORD),
        ("scheduling", w.DWORD), ("io", c.c_uint64 * 6), ("memory", c.c_size_t * 4),
    ]


def check(ok):
    if not ok:
        raise c.WinError(c.get_last_error())
    return ok


user.CreateDesktopW.argtypes = [w.LPCWSTR, w.LPCWSTR, c.c_void_p, w.DWORD, w.DWORD, c.c_void_p]
user.CreateDesktopW.restype = w.HANDLE
user.CloseDesktop.argtypes = [w.HANDLE]
kernel.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
kernel.CreateJobObjectW.restype = w.HANDLE
kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
kernel.GetStdHandle.argtypes = [w.DWORD]
kernel.GetStdHandle.restype = w.HANDLE
kernel.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, c.c_void_p, c.c_void_p, w.BOOL, w.DWORD,
                                 c.c_void_p, w.LPCWSTR, c.POINTER(Startup), c.POINTER(Process)]
kernel.CloseHandle.argtypes = [w.HANDLE]
kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
kernel.GetExitCodeProcess.argtypes = [w.HANDLE, c.POINTER(w.DWORD)]
kernel.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
kernel.ResumeThread.argtypes = [w.HANDLE]
kernel.ResumeThread.restype = w.DWORD


def run(desktop, job):
    # This unnamed, non-inheritable job contains only our suspended child
    # and its descendants. Closing the launcher also cleans up on abort.
    limits = JobLimits()
    limits.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    check(kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)))
    startup = Startup()
    startup.size = c.sizeof(startup)
    startup.desktop = "WinSta0\\" + desktop
    startup.flags = 0x101  # STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW (hidden)
    for name, index in (("stdin", -10), ("stdout", -11), ("stderr", -12)):
        handle = check(kernel.GetStdHandle(index))
        os.set_handle_inheritable(handle, True)
        setattr(startup, name, handle)
    command = [sys.argv[1], str(Path(__file__).with_name("demo-browser.js"))]
    line = c.create_unicode_buffer(subprocess.list2cmdline(command))
    child = Process()
    check(kernel.CreateProcessW(command[0], line, None, None, True, 0x08000004,
                                None, None, c.byref(startup), c.byref(child)))
    try:
        if not kernel.AssignProcessToJobObject(job, child.process):
            kernel.TerminateProcess(child.process, 1)
            raise RuntimeError("Cannot isolate browser")
        check(kernel.ResumeThread(child.thread) != 0xFFFFFFFF)
        check(kernel.WaitForSingleObject(child.process, 35000) == 0)
        code = w.DWORD()
        check(kernel.GetExitCodeProcess(child.process, c.byref(code)))
        return code.value
    finally:
        kernel.CloseHandle(child.thread)
        kernel.CloseHandle(child.process)


name = "orbit-" + uuid.uuid4().hex
desktop = check(user.CreateDesktopW(name, None, None, 0, 0x1FF, None))
try:
    job = check(kernel.CreateJobObjectW(None, None))
    try:
        sys.exit(run(name, job))
    finally:
        kernel.CloseHandle(job)
finally:
    user.CloseDesktop(desktop)
