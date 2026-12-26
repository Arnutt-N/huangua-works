import sys
sys.stdout.reconfigure(encoding='utf-8')
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import os

SRC = 'docs/manual/dist/previews'
OUT = 'docs/manual/assets/screenshots'
FONT = 'C:/Windows/Fonts/segoeuib.ttf'


def rounded_mask(size, radius):
    ss = 2
    m = Image.new('L', (size[0] * ss, size[1] * ss), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle((0, 0, size[0] * ss - 1, size[1] * ss - 1), radius=radius * ss, fill=255)
    return m.resize(size, Image.LANCZOS)


def phone_frame(screen_path, out_path, step=None):
    raw = Image.open(screen_path).convert('RGB')
    w, h = raw.size
    target = 9 / 19.5
    if w / h < target:
        raw = raw.crop((0, 0, w, int(w / target)))
    else:
        nw = int(h * target)
        raw = raw.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    sw = 720
    sh = int(sw / target)
    scr = raw.resize((sw, sh), Image.LANCZOS)
    bw, bt, bb = 26, 26, 34
    ow, oh = sw + bw * 2, sh + bt + bb
    r_out = 112
    r_in = r_out - bw + 6
    pad = 72
    cw, ch = ow + pad * 2, oh + pad * 2
    canvas = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
    body = Image.new('RGBA', (ow, oh), (0, 0, 0, 0))
    ImageDraw.Draw(body).rounded_rectangle((0, 0, ow - 1, oh - 1), radius=r_out, fill=(226, 232, 240, 255))
    mask = rounded_mask((ow, oh), r_out)
    screen = scr.convert('RGBA')
    screen.putalpha(rounded_mask((sw, sh), r_in))
    body.alpha_composite(screen, (bw, bt))
    rim = Image.new('RGBA', (ow, oh), (0, 0, 0, 0))
    ImageDraw.Draw(rim).rounded_rectangle((bw - 2, bt - 2, bw + sw + 1, bt + sh + 1), radius=r_in + 2, outline=(148, 163, 184, 255), width=3)
    hl = Image.new('RGBA', (ow, oh), (0, 0, 0, 0))
    ImageDraw.Draw(hl).rounded_rectangle((1, 1, ow - 2, oh - 2), radius=r_out - 1, outline=(255, 255, 255, 230), width=2)
    for layer in (body, rim, hl):
        layer.putalpha(Image.composite(layer.getchannel('A'), Image.new('L', (ow, oh), 0), mask))
        canvas.alpha_composite(layer, (pad, pad))
    d = ImageDraw.Draw(canvas)
    iw = 150
    ix, iy = (ow - iw) // 2 + pad, bt + 16 + pad
    d.rounded_rectangle((ix, iy, ix + iw, iy + 40), radius=20, fill=(203, 213, 225, 255))
    d.ellipse((ix + iw - 44, iy + 9, ix + iw - 22, iy + 31), fill=(148, 163, 184, 255))
    hw = 220
    hx, hy = (ow - hw) // 2 + pad, oh - bb + 10 + pad
    d.rounded_rectangle((hx, hy, hx + hw, hy + 9), radius=5, fill=(148, 163, 184, 255))
    if step:
        r = 40
        cx, cy = 60, 60
        badge = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
        bd = ImageDraw.Draw(badge)
        bd.ellipse((cx - r - 3, cy - r - 3, cx + r + 3, cy + r + 3), fill=(255, 255, 255, 255))
        bd.ellipse((cx - r + 3, cy - r + 3, cx + r - 3, cy + r - 3), fill=(15, 100, 191, 255))
        f = ImageFont.truetype(FONT, 46)
        bb2 = bd.textbbox((0, 0), str(step), font=f)
        bd.text((cx - (bb2[2] - bb2[0]) / 2 - bb2[0], cy - (bb2[3] - bb2[1]) / 2 - bb2[1] - 2), str(step), font=f, fill=(255, 255, 255, 255))
        canvas = Image.alpha_composite(canvas, badge)
    bg = Image.new('RGB', canvas.size, (255, 255, 255))
    bg.paste(canvas, mask=canvas.getchannel('A'))
    bg.save(out_path, 'PNG', optimize=True)


def browser_frame(shot_path, out_path):
    raw = Image.open(shot_path).convert('RGB')
    w, h = raw.size
    tw = 1400
    raw = raw.resize((tw, int(h * tw / w)), Image.LANCZOS)
    w, h = raw.size
    chrome_h, top_r = 76, 26
    ow, oh = w + 2, h + chrome_h + 2
    window = Image.new('RGBA', (ow, oh), (0, 0, 0, 0))
    wd = ImageDraw.Draw(window)
    wd.rectangle((0, 0, ow, oh), fill=(214, 222, 232, 255))
    wd.rectangle((0, 0, ow, chrome_h), fill=(226, 232, 240, 255))
    wd.line((0, chrome_h, ow, chrome_h), fill=(190, 200, 212, 255), width=2)
    for i, col in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        cx, cy = 26 + i * 26, chrome_h // 2
        wd.ellipse((cx - 9, cy - 9, cx + 9, cy + 9), fill=col + (255,))
    px0, px1 = 130, ow - 130
    wd.rounded_rectangle((px0, 18, px1, chrome_h - 20), radius=18, fill=(255, 255, 255, 235))
    wd.ellipse((px0 + 18, chrome_h // 2 - 7, px0 + 32, chrome_h // 2 + 7), fill=(120, 130, 144, 255))
    window.alpha_composite(raw.convert('RGBA'), (1, chrome_h + 1))
    window.putalpha(rounded_mask((ow, oh), top_r))
    canvas = Image.new('RGBA', (ow, oh), (0, 0, 0, 0))
    shadow = Image.new('RGBA', (ow, oh), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle((0, 0, ow - 1, oh - 1), radius=top_r, fill=(9, 22, 40, 60))
    canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(24)), (0, 6))
    canvas.alpha_composite(window)
    bg = Image.new('RGB', (ow, oh), (255, 255, 255))
    bg.paste(canvas, mask=canvas.getchannel('A'))
    bg.save(out_path, 'PNG', optimize=True)


for src, dst, step in [('liff-m-intake.png', 'liff-phone-intake.png', 1), ('liff-m-track.png', 'liff-phone-track.png', 2), ('liff-m-track-detail.png', 'liff-phone-track-detail.png', 3), ('liff-m-empty.png', 'liff-phone-empty.png', None)]:
    phone_frame(os.path.join(SRC, src), os.path.join(OUT, dst), step)
    print('wrote', dst)

for name in ['admin-dashboard', 'admin-reports', 'admin-case-detail', 'admin-users', 'admin-master-data', 'admin-queue', 'admin-chat', 'admin-chatbot', 'admin-chatbot-broadcast', 'admin-chatbot-auto-replies', 'admin-chatbot-rich-menus', 'admin-profile', 'admin-settings', 'admin-files', 'admin-health', 'admin-audit', 'admin-citizens', 'admin-responsible']:
    browser_frame(os.path.join('docs/manual/assets/screenshots', name + '.png'), os.path.join(OUT, 'frame-' + name + '.png'))
    print('wrote frame-' + name)