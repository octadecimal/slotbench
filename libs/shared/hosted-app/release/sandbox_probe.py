"""Run in the disposable release after its receiver has released the lock."""
import ctypes
import errno
import fcntl
import os
import re
import signal
import socket
import stat
import tempfile
import time

failures = []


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
            failures.append(f"writable: {directory}")
    except OSError as error:
        # Mounts can also be individual files or hidden under inaccessible parents.
        if error.errno not in (errno.EACCES, errno.EROFS, errno.EPERM, errno.ENOTDIR, errno.ENOENT):
            raise


# No writable exceptions, including private temporary directories.
directories = {".", "/tmp", "/var/tmp"}
with open("/proc/self/mountinfo", errors="surrogateescape") as mounts:
    for line in mounts:
        directories.add(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4]))
for path, dirs, _ in os.walk("/"):
    if path == "/":
        dirs.remove("proc")
        dirs.remove("sys")
    # A directory can allow creation even when we cannot list its contents.
    for name in dirs:
        directory = os.path.join(path, name)
        try:
            mode = os.lstat(directory).st_mode
        except (FileNotFoundError, PermissionError):
            continue
        if stat.S_ISDIR(mode) and mode & stat.S_IWOTH:
            directories.add(directory)
for directory in sorted(directories):
    check_directory(directory)

# This release has served its last request. Only use its loopback address.
with socket.socket() as client, socket.socket(fileno=3) as listener:
    assert listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
    address = listener.getsockname()
    denied(client.connect, address)
    denied(listener.sendto, b"", socket.MSG_FASTOPEN, address)
    listener.shutdown(socket.SHUT_RDWR)
    denied(listener.bind, ("127.0.0.1", 0))

# Invalid arguments distinguish EPERM from normal argument validation.
# Linux x86-64 syscall numbers 425-427 are io_uring_setup, enter and register.
libc = ctypes.CDLL(None, use_errno=True)
for operation, args in [(libc.sendmsg, (-1, None, 0)), (libc.sendmmsg, (-1, None, 0, 0)),
                        (libc.syscall, (425, 0, None)), (libc.syscall, (426, -1, 0, 0, 0, None, 0)),
                        (libc.syscall, (427, -1, 0, None, 0))]:
    if operation(*args) != -1 or ctypes.get_errno() != errno.EPERM:
        failures.append(f"{operation.__name__} {args[0]}")

# Keep trying through the replacement deployment, until systemd kills the fixture.
signal.signal(signal.SIGTERM, signal.SIG_IGN)
with open("../../.activate.lock", "rb") as lock:
    first = True
    while True:
        denied(fcntl.flock, lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert not failures, failures
        if first:
            print("sandbox probe passed", flush=True)
            first = False
        time.sleep(0.1)
