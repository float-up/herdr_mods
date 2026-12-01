"""Tiny one-shot socket client, carried over Herdr's existing SSH transport."""
import json
import os
import re
import socket
import sys

token, command = sys.argv[1:3]
if not re.fullmatch(r"[a-f0-9]{32}", token) or command not in ("poll", "stop"):
    raise ValueError("Invalid search request")
path = os.path.join("/tmp", "herdr-code-search-" + str(os.getuid()), token + ".sock")
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(2)
    try:
        client.connect(path)
    except (FileNotFoundError, ConnectionRefusedError):
        print('{"pending":true}')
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
    print(b"".join(chunks).decode())
