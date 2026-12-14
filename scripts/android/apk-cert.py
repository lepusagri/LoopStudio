"""Prints the SHA-256 of the first signer's certificate from an APK's v2/v3 signing block.

Used by the Android workflow to check that a build carries the shared signing key.
"""
import hashlib
import struct
import sys


def signer_certificate_sha256(path):
    with open(path, "rb") as f:
        f.seek(0, 2)
        size = f.tell()
        f.seek(max(0, size - 70000))
        tail = f.read()
        end = tail.rfind(b"PK\x05\x06")
        central_directory = struct.unpack("<I", tail[end + 16 : end + 20])[0]
        f.seek(central_directory - 24)
        block_size, magic = struct.unpack("<Q16s", f.read(24))
        if magic != b"APK Sig Block 42":
            raise SystemExit("APK has no v2/v3 signing block")
        f.seek(central_directory - block_size - 8)
        block = f.read(block_size - 16)[8:]

    def prefixed(data, offset):
        length = struct.unpack("<I", data[offset : offset + 4])[0]
        return data[offset + 4 : offset + 4 + length], offset + 4 + length

    position = 0
    while position < len(block):
        length, block_id = struct.unpack("<QI", block[position : position + 12])
        value = block[position + 12 : position + 8 + length]
        position += 8 + length
        if block_id in (0x7109871A, 0xF05368C0):  # v2, v3
            signers, _ = prefixed(value, 0)
            signer, _ = prefixed(signers, 0)
            signed_data, _ = prefixed(signer, 0)
            _digests, offset = prefixed(signed_data, 0)
            certificates, _ = prefixed(signed_data, offset)
            certificate, _ = prefixed(certificates, 0)
            return hashlib.sha256(certificate).hexdigest()
    raise SystemExit("APK has no v2/v3 signature")


if __name__ == "__main__":
    print(signer_certificate_sha256(sys.argv[1]))
