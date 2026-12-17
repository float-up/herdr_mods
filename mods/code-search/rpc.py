"""Tiny one-shot socket client, carried over Herdr's existing SSH transport."""
import os
import socket
import sys

_HEX = frozenset("0123456789abcdef")

token, command = sys.argv[1:3]
if len(token) != 32 or not _HEX.issuperset(token) or command not in ("poll", "stop"):
    raise ValueError("Invalid search request")
path = f"/tmp/herdr-code-search-{os.getuid()}/{token}.sock"
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(2)
    try:
        client.connect(path)
    except (FileNotFoundError, ConnectionRefusedError):
        sys.stdout.write('{"pending":true}\n')
        sys.exit(0)
    client.sendall(command.encode())
    chunks, size = [], 0
    while True:
        data = client.recv(65536)
        if not data:
            break
        size += len(data)
        if size > 1024 * 1024:
            raise ValueError("Oversized search response")
        chunks.append(data)
    sys.stdout.write(b"".join(chunks).decode() + "\n")
