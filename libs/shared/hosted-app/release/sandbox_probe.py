"""Run inside the rehearsal release, before Node serves its first request."""
import ctypes
import errno
import socket
import tempfile

failures = []
for directory in ("/tmp", "/var/tmp", "."):
    try:
        with tempfile.NamedTemporaryFile(dir=directory):
            failures.append(f"writable: {directory}")
    except OSError as error:
        if error.errno not in (errno.EACCES, errno.EROFS):
            raise

# Use only a disposable listener and an empty payload. Keep fd 3 listening.
with socket.create_server(("127.0.0.1", 0)) as fixture, socket.socket() as client, socket.socket(fileno=3) as listener:
    assert listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
    address = fixture.getsockname()
    for operation, args in [(client.connect, (address,)), (listener.sendto, (b"", socket.MSG_FASTOPEN, address))]:
        try:
            operation(*args)
        except OSError as error:
            if error.errno == errno.EPERM:
                continue
        failures.append(operation.__name__)

# Invalid arguments distinguish EPERM from normal argument validation.
# Linux x86-64 syscall numbers 425-427 are io_uring_setup, enter and register.
libc = ctypes.CDLL(None, use_errno=True)
for operation, args in [(libc.sendmsg, (-1, None, 0)), (libc.sendmmsg, (-1, None, 0, 0)),
                        (libc.syscall, (425, 0, None)), (libc.syscall, (426, -1, 0, 0, 0, None, 0)),
                        (libc.syscall, (427, -1, 0, None, 0))]:
    if operation(*args) != -1 or ctypes.get_errno() != errno.EPERM:
        failures.append(f"{operation.__name__} {args[0]}")

assert not failures, failures
