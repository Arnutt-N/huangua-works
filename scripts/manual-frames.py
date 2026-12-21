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


def shared_mask(size, radius):
    m = Image.new('L', (size[0] * 2, size[1] * 2), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size[0] * 2 - 1, size[1] * 2 - 1), radius=radius * 2, fill=255)
    return m.resize(size, Image.LANCZOS)


def phone_frame(screen_path, out_path, step=None):
    raw = Image.open(screen_path).convert('RGB')
    w, h = raw.size
    target = 720 / 1520
    if w / h < target:
        raw = raw.crop((0, 0, w, int(w / target)))
    else:
        nw = int(h * target)
        raw = raw.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    sw = 720
    sh = int(sw / target)
    scr = raw.resize((sw, sh), Image.LANCZOS)
    # § มือถือจริง: ตัวเครื่องสี graphite อมน้ำเงิน ขอบจอดำ กล้องเจาะรู ปุ่มด้านข้าง และเงาจาง
    # § graphite ไม่ดำสนิท ไม่งั้นตัวเครื่องกลืนเป็นก้อนทึบ; bezel ยังดำเพราะเป็นขอบกระจกจริง
    bw, bt, bb = 22, 22, 26
    ow, oh = sw + bw * 2, sh + bt + bb
    r_out, pad, ss = 88, 56, 2
    r_in = r_out - 8
    cw, ch = ow + pad * 2, oh + pad * 2

    def shape(box, radius, fill=None, outline=None, width=1):
        im = Image.new('RGBA', (cw * ss, ch * ss), (0, 0, 0, 0))
        ImageDraw.Draw(im).rounded_rectangle(tuple(v * ss for v in box), radius=radius * ss, fill=fill, outline=outline, width=width * ss)
        return im.resize((cw, ch), Image.LANCZOS)

    canvas = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
    # side buttons tucked behind the frame
    sd = ImageDraw.Draw(canvas)
    metal = (64, 70, 82, 255)
    for y0, y1 in ((150, 228), (262, 372)):
        sd.rounded_rectangle((pad - 4, pad + y0, pad + 5, pad + y1), radius=4, fill=metal)
    sd.rounded_rectangle((pad + ow - 5, pad + 280, pad + ow + 4, pad + 420), radius=4, fill=metal)
    # soft shadow under the body
    canvas.alpha_composite(shape((pad, pad + 10, pad + ow, pad + oh + 10), r_out, fill=(15, 35, 60, 62)).filter(ImageFilter.GaussianBlur(12)))
    # graphite frame (titanium-style dark grey, not pure black) with a cool sheen on the upper left
    body_mask = shape((pad, pad, pad + ow, pad + oh), r_out, fill=(255, 255, 255, 255)).getchannel('A')
    frame_poly = shape((pad, pad, pad + ow, pad + oh), r_out, fill=(44, 50, 62, 255))
    sheen = shape((pad, pad, pad + ow, pad + oh // 2), r_out, fill=(150, 164, 186, 110)).filter(ImageFilter.GaussianBlur(6))
    sheen.putalpha(Image.composite(sheen.getchannel('A'), Image.new('L', (cw, ch), 0), body_mask))
    canvas.alpha_composite(frame_poly)
    canvas.alpha_composite(sheen)
    # bevel: dark outer edge and a thin light rim so the body reads as metal
    canvas.alpha_composite(shape((pad, pad, pad + ow, pad + oh), r_out, outline=(20, 24, 32, 255), width=2))
    canvas.alpha_composite(shape((pad + 3, pad + 3, pad + ow - 3, pad + oh - 3), r_out - 3, outline=(104, 114, 132, 150), width=1))
    # black bezel around the display (the glass edge stays black on every phone)
    canvas.alpha_composite(shape((pad + bw - 10, pad + bt - 10, pad + bw + sw + 10, pad + bt + sh + 10), r_in + 10, fill=(10, 12, 16, 255)))
    # screen with rounded corners
    screen = scr.convert('RGBA')
    screen.putalpha(shared_mask((sw, sh), r_in))
    canvas.alpha_composite(screen, (pad + bw, pad + bt))
    canvas.alpha_composite(shape((pad + bw, pad + bt, pad + bw + sw, pad + bt + sh), r_in, outline=(28, 32, 40, 255), width=2))
    # dynamic island with lens and sensor
    iw, ih = 160, 42
    ix, iy = pad + bw + (sw - iw) // 2, pad + bt + 14
    d = ImageDraw.Draw(canvas)
    d.rounded_rectangle((ix, iy, ix + iw, iy + ih), radius=21, fill=(8, 11, 18, 255))
    d.ellipse((ix + iw - 50, iy + 10, ix + iw - 26, iy + 34), fill=(24, 32, 48, 255))
    d.ellipse((ix + iw - 44, iy + 14, ix + iw - 32, iy + 26), fill=(64, 88, 142, 255))
    d.ellipse((ix + 16, iy + 15, ix + 26, iy + 25), fill=(18, 24, 38, 255))
    # home indicator
    hw = 190
    hx, hy = pad + bw + (sw - hw) // 2, pad + bt + sh - 22
    d.rounded_rectangle((hx, hy, hx + hw, hy + 8), radius=4, fill=(88, 102, 122, 235))
    if step:
        r = 38
        cx, cy = 52, 52
        badge = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
        bd = ImageDraw.Draw(badge)
        bd.ellipse((cx - r - 3, cy - r - 3, cx + r + 3, cy + r + 3), fill=(255, 255, 255, 255))
        bd.ellipse((cx - r + 3, cy - r + 3, cx + r - 3, cy + r - 3), fill=(15, 100, 191, 255))
        f = ImageFont.truetype(FONT, 44)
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