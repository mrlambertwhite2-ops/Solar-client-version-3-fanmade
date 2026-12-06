"""Draws the launcher icon (stickman holding TNT). Usage: python3 -I tools/make_icon.py <res dir> <tnt.png>"""
import sys
from PIL import Image, ImageDraw
res, tnt = sys.argv[1], sys.argv[2]
S = 512
im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
d.rounded_rectangle((0, 0, S - 1, S - 1), 110, fill=(255, 138, 0, 255))
d.ellipse((40, 40, S - 40, S - 40), fill=(255, 176, 40, 255))
w = 30; c = (20, 20, 30, 255)
d.ellipse((196, 70, 296, 170), fill=c)                 # head
d.line((246, 170, 246, 320), fill=c, width=w)          # body
d.line((246, 200, 160, 280), fill=c, width=w)          # left arm
d.line((246, 200, 340, 250), fill=c, width=w)          # right arm
d.line((246, 315, 180, 440), fill=c, width=w)          # legs
d.line((246, 315, 320, 440), fill=c, width=w)
t = Image.open(tnt).convert('RGBA').resize((170, 170), Image.LANCZOS)
im.alpha_composite(t, (300, 190))
for folder, size in [('xxxhdpi', 192), ('xxhdpi', 144), ('xhdpi', 96), ('hdpi', 72), ('mdpi', 48)]:
    im.resize((size, size), Image.LANCZOS).save(f'{res}/mipmap-{folder}/ic_launcher.png')
im.save(f'{res}/../../../../../desktop/icon.png')  # Windows app icon (512px)
print('icons ok')
