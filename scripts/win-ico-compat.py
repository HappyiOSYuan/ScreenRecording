# 把 build/icon.ico 改成 Windows 兼容性最好的格式：≤128 的尺寸用 32 位 BMP（带 AND 掩码），只有 256 用 PNG。
# 全部 PNG 内嵌时，部分 Windows 资源管理器 / 安装包外壳显示不出小尺寸图标。
# 用法：先跑 render-win-icons.cjs 生成 icon.ico，再 python3 -I scripts/win-ico-compat.py
import io
import struct
import sys
from pathlib import Path

from PIL import Image

path = Path(__file__).resolve().parent.parent / 'build' / 'icon.ico'
src = Image.open(path)
images = {}
for size in sorted(src.info['sizes']):
    src.size = size
    images[size[0]] = src.copy().convert('RGBA')


def dib(img):
    w, h = img.size
    head = struct.pack('<IiiHHIIiiII', 40, w, h * 2, 1, 32, 0, 0, 0, 0, 0, 0)
    px = img.load()
    rows = bytearray()
    for y in range(h - 1, -1, -1):  # BMP 自下而上
        for x in range(w):
            r, g, b, a = px[x, y]
            rows += bytes((b, g, r, a))
    stride = ((w + 31) // 32) * 4
    mask = bytearray()
    for y in range(h - 1, -1, -1):
        line = bytearray(stride)
        for x in range(w):
            if px[x, y][3] == 0:  # 全透明像素在 AND 掩码里置 1
                line[x // 8] |= 0x80 >> (x % 8)
        mask += line
    return head + bytes(rows) + bytes(mask)


blobs = []
for s in sorted(images):
    if s >= 256:
        buf = io.BytesIO()
        images[s].save(buf, 'PNG')
        blobs.append((s, buf.getvalue()))
    else:
        blobs.append((s, dib(images[s])))

out = bytearray(struct.pack('<HHH', 0, 1, len(blobs)))
offset = 6 + 16 * len(blobs)
for s, data in blobs:
    d = 0 if s >= 256 else s
    out += struct.pack('<BBBBHHII', d, d, 0, 0, 1, 32, len(data), offset)
    offset += len(data)
for _, data in blobs:
    out += data
path.write_bytes(out)
sys.stdout.write(f'{path}: ' + ', '.join(f"{s}{'(png)' if s >= 256 else '(bmp)'}" for s, _ in blobs) + '\n')
