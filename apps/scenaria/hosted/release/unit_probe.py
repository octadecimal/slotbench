"""Verify the Scenaria API unit limits from inside the service."""
import ctypes
import errno
import fcntl
import os
import re
import socket
import stat
import sys
import tempfile
import time

ALLOWED_WRITABLE = {"/var/lib/scenaria-dev", "/tmp", "/var/tmp"}
failures = []
writable = set()


def denied(operation, *args):
    try:
        operation(*args)
    except OSError as error:
        if error.errno == errno.EPERM:
            return
        failures.append(f"{operation.__name__}: {error}")
    else:
        failures.append(f"{operation.__name__} succeeded")


def check_directory(directory):
    try:
        with tempfile.NamedTemporaryFile(dir=directory):
            if directory in ALLOWED_WRITABLE:
                writable.add(directory)
            else:
                failures.append(f"writable: {directory}")
    except OSError as error:
        if error.errno not in (errno.EACCES, errno.EROFS, errno.EPERM, errno.ENOTDIR, errno.ENOENT):
            raise


if len(sys.argv) > 1 and os.path.exists(sys.argv[1]):
    failures.append(f"shared /tmp visible: {sys.argv[1]}")

started = time.monotonic()
mounts = {}
with open("/proc/self/mountinfo", errors="surrogateescape") as info:
    for line in info:
        point, options = line.split()[4:6]
        point = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), point)
        mounts[point] = "rw" in options.split(",")

directories = {".", "/tmp", "/var/tmp", "/var/lib/scenaria-dev"}
walked = 0
for point, is_rw in mounts.items():
    if not is_rw or point in ("/proc", "/sys") or point.startswith(("/proc/", "/sys/")):
        continue
    for path, dirs, _ in os.walk(point):
        walked += 1
        dirs[:] = [name for name in dirs if os.path.join(path, name) not in mounts]
        for name in dirs:
            directory = os.path.join(path, name)
            try:
                mode = os.lstat(directory).st_mode
            except (FileNotFoundError, PermissionError):
                continue
            if stat.S_ISDIR(mode) and mode & stat.S_IWOTH:
                directories.add(directory)

paths = mounts.keys() | directories
for directory in sorted(paths):
    check_directory(directory)
elapsed = time.monotonic() - started

for required in sorted(ALLOWED_WRITABLE - writable):
    failures.append(f"not writable: {required}")

try:
    os.listdir("/dev/mqueue")
except OSError as error:
    if error.errno not in (errno.ENOENT, errno.EACCES, errno.EPERM):
        raise
else:
    failures.append("listable: /dev/mqueue")

with socket.socket() as client, socket.socket(fileno=3) as listener:
    assert listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
    address = listener.getsockname()
    denied(client.connect, address)
    denied(listener.sendto, b"", socket.MSG_FASTOPEN, address)
    listener.shutdown(socket.SHUT_RDWR)
    denied(listener.bind, ("127.0.0.1", 0))

libc = ctypes.CDLL(None, use_errno=True)
for operation, args in [
    (libc.sendmsg, (-1, None, 0)),
    (libc.sendmmsg, (-1, None, 0, 0)),
    (libc.syscall, (425, 0, None)),
    (libc.syscall, (426, -1, 0, 0, 0, None, 0)),
    (libc.syscall, (427, -1, 0, None, 0)),
]:
    if operation(*args) != -1 or ctypes.get_errno() != errno.EPERM:
        failures.append(f"{operation.__name__} {args[0]}")

with open("/opt/scenaria-dev/current/REVISION", "rb") as lock_file:
    denied(fcntl.flock, lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)

if failures:
    raise SystemExit(str(failures))

print(
    f"Checked {len(mounts)} mounts, walked {walked} directories, "
    f"tested {len(paths)} paths in {elapsed:.3f}s"
)
print("sandbox probe passed", flush=True)
