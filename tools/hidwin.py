"""Minimal HID access for Windows through hid.dll and setupapi. Standard library only."""
import ctypes as C
import time
from ctypes import wintypes as W

hid = C.WinDLL("hid")
setup = C.WinDLL("setupapi", use_last_error=True)
k32 = C.WinDLL("kernel32", use_last_error=True)


class GUID(C.Structure):
    _fields_ = [("a", W.DWORD), ("b", W.WORD), ("c", W.WORD), ("d", C.c_ubyte * 8)]


class IFACE(C.Structure):
    _fields_ = [("cb", W.DWORD), ("guid", GUID), ("flags", W.DWORD), ("res", C.c_void_p)]


class ATTR(C.Structure):
    _fields_ = [("cb", W.DWORD), ("vid", W.USHORT), ("pid", W.USHORT), ("ver", W.USHORT)]


class CAPS(C.Structure):
    _fields_ = [("usage", W.USHORT), ("page", W.USHORT), ("inlen", W.USHORT),
                ("outlen", W.USHORT), ("featlen", W.USHORT), ("rest", W.USHORT * 27)]


class OVERLAPPED(C.Structure):
    _fields_ = [("i", C.c_void_p), ("ih", C.c_void_p), ("o", W.DWORD), ("oh", W.DWORD),
                ("event", W.HANDLE)]


INVALID = C.c_void_p(-1).value
setup.SetupDiGetClassDevsW.restype = C.c_void_p
setup.SetupDiGetClassDevsW.argtypes = [C.c_void_p, W.LPCWSTR, W.HWND, W.DWORD]
setup.SetupDiEnumDeviceInterfaces.argtypes = [C.c_void_p, C.c_void_p, C.c_void_p, W.DWORD, C.c_void_p]
setup.SetupDiGetDeviceInterfaceDetailW.argtypes = [C.c_void_p, C.c_void_p, C.c_void_p, W.DWORD, C.c_void_p, C.c_void_p]
setup.SetupDiDestroyDeviceInfoList.argtypes = [C.c_void_p]
k32.CreateFileW.restype = C.c_void_p
k32.CreateFileW.argtypes = [W.LPCWSTR, W.DWORD, W.DWORD, C.c_void_p, W.DWORD, W.DWORD, C.c_void_p]
k32.CreateEventW.restype = C.c_void_p
k32.CreateEventW.argtypes = [C.c_void_p, W.BOOL, W.BOOL, W.LPCWSTR]
k32.WaitForSingleObject.argtypes = [C.c_void_p, W.DWORD]
for name in ("ReadFile", "WriteFile"):
    getattr(k32, name).argtypes = [C.c_void_p, C.c_void_p, W.DWORD, C.c_void_p, C.c_void_p]
k32.GetOverlappedResult.argtypes = [C.c_void_p, C.c_void_p, C.c_void_p, W.BOOL]
k32.CancelIoEx.argtypes = [C.c_void_p, C.c_void_p]
k32.CloseHandle.argtypes = [C.c_void_p]
hid.HidD_GetAttributes.argtypes = [C.c_void_p, C.c_void_p]
hid.HidD_GetPreparsedData.argtypes = [C.c_void_p, C.c_void_p]
hid.HidD_FreePreparsedData.argtypes = [C.c_void_p]
hid.HidP_GetCaps.argtypes = [C.c_void_p, C.c_void_p]


def paths():
    guid = GUID()
    hid.HidD_GetHidGuid(C.byref(guid))
    info = setup.SetupDiGetClassDevsW(C.byref(guid), None, None, 0x12)
    index = 0
    while True:
        iface = IFACE(cb=C.sizeof(IFACE))
        if not setup.SetupDiEnumDeviceInterfaces(info, None, C.byref(guid), index, C.byref(iface)):
            break
        index += 1
        need = W.DWORD()
        setup.SetupDiGetDeviceInterfaceDetailW(info, C.byref(iface), None, 0, C.byref(need), None)
        buf = C.create_string_buffer(need.value)
        C.cast(buf, C.POINTER(W.DWORD))[0] = 8 if C.sizeof(C.c_void_p) == 8 else 6
        if setup.SetupDiGetDeviceInterfaceDetailW(info, C.byref(iface), buf, need, None, None):
            yield C.wstring_at(C.addressof(buf) + 4)
    setup.SetupDiDestroyDeviceInfoList(info)


class Device:
    """One HID top-level collection opened for overlapped reads and writes."""

    def __init__(self, vid, pid, alone=False):
        """alone: fail when another program has the device open, and keep others out."""
        self.handle = None
        want = f"vid_{vid:04x}&pid_{pid:04x}"
        for path in paths():
            if want not in path.lower():
                continue
            handle = k32.CreateFileW(path, 0xC0000000, 0 if alone else 3, None, 3, 0x40000000, None)
            if handle in (None, INVALID):
                continue
            pre, caps = C.c_void_p(), CAPS()
            hid.HidD_GetPreparsedData(handle, C.byref(pre))
            hid.HidP_GetCaps(pre, C.byref(caps))
            hid.HidD_FreePreparsedData(pre)
            if caps.outlen:
                self.handle, self.caps = handle, caps
                return
            k32.CloseHandle(handle)
        raise OSError(f"HID device {vid:04x}:{pid:04x} is not available")

    def _io(self, func, buf, size, timeout):
        ov = OVERLAPPED(event=k32.CreateEventW(None, True, False, None))
        done = W.DWORD()
        try:
            if not func(self.handle, buf, size, None, C.byref(ov)):
                if C.get_last_error() != 997:
                    raise C.WinError(C.get_last_error())
                if k32.WaitForSingleObject(ov.event, int(timeout * 1000)):
                    k32.CancelIoEx(self.handle, C.byref(ov))
                    k32.GetOverlappedResult(self.handle, C.byref(ov), C.byref(done), True)
                    return None
            if not k32.GetOverlappedResult(self.handle, C.byref(ov), C.byref(done), True):
                raise C.WinError(C.get_last_error())
            return done.value
        finally:
            k32.CloseHandle(ov.event)

    def write(self, data, timeout=2.0):
        """data starts with the report ID byte."""
        size = self.caps.outlen
        buf = C.create_string_buffer(bytes(data).ljust(size, b"\0"), size)
        if self._io(k32.WriteFile, buf, size, timeout) is None:
            raise TimeoutError("HID write timed out")

    def read(self, timeout=1.0):
        size = self.caps.inlen
        buf = C.create_string_buffer(size)
        return None if self._io(k32.ReadFile, buf, size, timeout) is None else buf.raw

    def close(self):
        if self.handle:
            k32.CloseHandle(self.handle)
            self.handle = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def query(dev, body, timeout=0.6, tries=3):
    """Send one read-only 0x4B GET and return the matching reply."""
    request = bytes([0x4B, 0x80]) + bytes(body)
    for _ in range(tries):
        dev.write(request)
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            reply = dev.read(max(0.01, end - time.monotonic()))
            if reply and reply[0] == 0x4B and reply[2] == body[0]:
                return reply
    return None
