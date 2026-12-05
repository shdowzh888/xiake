"""生成应用图标（配色 v2「墨与瓷」）

标记：墨色圆角方 + 白色提示符 chevron + 靛青光标块。
三个形状、无文字；层次靠明度而不是投影。
Windows 的 .ico 不做系统裁切，所以圆角在图里预裁。

小尺寸（≤32px）单独加粗笔画做光学补偿，否则任务栏里会糊成一条线。

用法：cd build && python generate_icon.py
"""
from PIL import Image, ImageDraw

# 1024 空间里的几何，绘制时按超采样倍率放大
CANVAS = 1024
SS = 4  # 超采样倍率：先画 4096 再缩回目标尺寸

TILE_RADIUS = 224
TILE_TOP = (46, 44, 40)      # #2E2C28
TILE_BOTTOM = (20, 19, 18)   # #141312
CHEVRON = (255, 255, 255)
CURSOR = (74, 222, 128)      # #4ADE80 —— 终端荧光绿，压在墨底上最清楚

# 常规字重
CHEVRON_POINTS = [(314, 336), (490, 512), (314, 688)]
CHEVRON_STROKE = 92
CURSOR_BOX = (556, 622, 756, 734)  # 左上 / 右下，底边与 chevron 视觉底边对齐
CURSOR_RADIUS = 32

# 小尺寸字重：笔画更粗、光标块更大
BOLD_CHEVRON_POINTS = [(300, 328), (492, 512), (300, 696)]
BOLD_CHEVRON_STROKE = 118
BOLD_CURSOR_BOX = (548, 598, 772, 738)
BOLD_CURSOR_RADIUS = 40


def make_master(target: int, bold: bool) -> Image.Image:
    """按目标尺寸画一张超采样母版，再缩到 target。"""
    n = CANVAS * SS
    k = n / CANVAS

    # --- 墨色圆角方：自上而下的线性渐变 ---
    tile = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    grad = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for y in range(n):
        t = y / (n - 1)
        gd.line(
            [(0, y), (n, y)],
            fill=(
                round(TILE_TOP[0] + (TILE_BOTTOM[0] - TILE_TOP[0]) * t),
                round(TILE_TOP[1] + (TILE_BOTTOM[1] - TILE_TOP[1]) * t),
                round(TILE_TOP[2] + (TILE_BOTTOM[2] - TILE_TOP[2]) * t),
                255,
            ),
        )
    mask = Image.new("L", (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, n - 1, n - 1], radius=TILE_RADIUS * k, fill=255)
    tile.paste(grad, mask=mask)

    # --- 顶缘一道极淡的高光，让方块不至于死平（不做投影） ---
    hl = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hl)
    for y in range(int(n * 0.34)):
        a = round(18 * (1 - y / (n * 0.34)))
        hd.line([(0, y), (n, y)], fill=(255, 255, 255, a))
    tile.alpha_composite(Image.composite(hl, Image.new("RGBA", (n, n), (0, 0, 0, 0)), mask))

    draw = ImageDraw.Draw(tile)

    # --- 白色 chevron：圆头 + 圆角连接 ---
    pts = BOLD_CHEVRON_POINTS if bold else CHEVRON_POINTS
    stroke = (BOLD_CHEVRON_STROKE if bold else CHEVRON_STROKE) * k
    scaled = [(x * k, y * k) for x, y in pts]
    draw.line(scaled, fill=CHEVRON + (255,), width=round(stroke), joint="curve")
    r = stroke / 2
    for x, y in scaled:
        draw.ellipse([x - r, y - r, x + r, y + r], fill=CHEVRON + (255,))

    # --- 靛青光标块 ---
    box = BOLD_CURSOR_BOX if bold else CURSOR_BOX
    rad = (BOLD_CURSOR_RADIUS if bold else CURSOR_RADIUS) * k
    draw.rounded_rectangle(
        [box[0] * k, box[1] * k, box[2] * k, box[3] * k],
        radius=rad,
        fill=CURSOR + (255,),
    )

    return tile.resize((target, target), Image.Resampling.LANCZOS)


if __name__ == "__main__":
    # 1024 母版（macOS / Linux 直接用这张）
    master = make_master(1024, bold=False)
    master.save("icon.png", format="PNG")
    print("Created: icon.png (1024x1024)")

    # 多尺寸 ICO：每个尺寸各自从矢量级母版缩下来，≤32px 用加粗版
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [make_master(s, bold=s <= 32) for s in ico_sizes]
    frames[-1].save(
        "icon.ico",
        format="ICO",
        sizes=[(s, s) for s in ico_sizes],
        append_images=frames[:-1],
    )
    print("Created: icon.ico (16/24/32/48/64/128/256)")

    # 预览：把 16/24/32 放大 8 倍，方便肉眼核对小尺寸是否还认得出
    strip = Image.new("RGBA", (16 * 8 + 24 * 8 + 32 * 8 + 40, 32 * 8 + 20), (0, 0, 0, 0))
    x = 10
    for s in (16, 24, 32):
        f = make_master(s, bold=True).resize((s * 8, s * 8), Image.Resampling.NEAREST)
        strip.alpha_composite(f, (x, 10))
        x += s * 8 + 10
    strip.save("icon-preview-small.png", format="PNG")
    print("Created: icon-preview-small.png (小尺寸放大预览)")
