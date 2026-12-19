# Word-by-word captions + cards as one transparent overlay (this ffmpeg has no drawtext). Run in the work dir with
#   ~/.local/share/unmark-venv/bin/python captions.py
# cards.json: [{"text","from":"<line id>"|seconds,"plus":0,"to":"<line id>"|"end"|seconds,"toPlus":0,"y":0.16,"size":104,"color":"#ffd400"}]
# The last line (the follow line) gets no word captions when cards.json has a card starting on it.
import json, os, subprocess
from PIL import Image, ImageDraw, ImageFont
T = json.load(open('timing.json')); L = T['lines']; DUR = T['duration']
W, H = 1080, 1920; FONT = os.environ.get('FONT', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'engine', 'film', 'Inter-Black.otf'))
cards = json.load(open('cards.json')) if os.path.exists('cards.json') else []
at = {l['id']: l['start'] for l in L}
def tm(v, plus=0): return (DUR if v == 'end' else at[v] if isinstance(v, str) else float(v)) + (plus or 0)
rgb = lambda c: tuple(int(c.lstrip('#')[i:i + 2], 16) for i in (0, 2, 4)) if isinstance(c, str) else tuple(c)
words = [w for l in L for w in l['words']]
cap_mode = os.environ.get('CAP_MODE', 'word').lower()
cap_y = float(os.environ.get('CAP_Y', 0.56))
items = []
if cap_mode == 'phrase':
    # Group spoken lines into punchy 2-3 word Shorts phrases with active-word highlight
    for l in L:
        lw = l.get('words') or []
        chunks = []
        cur = []
        for idx, w in enumerate(lw):
            cur.append(w)
            txt_clean = w['w'].strip('"“”')
            cur_len = sum(len(x['w']) for x in cur) + max(0, len(cur) - 1)
            end_punct = txt_clean.endswith(('.', '!', '?', ',', ';', ':', '—'))
            next_len = len(lw[idx + 1]['w']) if idx + 1 < len(lw) else 0
            if len(cur) >= 3 or end_punct or (len(cur) >= 2 and cur_len + next_len > 15) or idx == len(lw) - 1:
                chunks.append(cur)
                cur = []
        for ci, ch in enumerate(chunks):
            ch_texts = tuple(x['w'].strip('"“”') for x in ch)
            for wi, w in enumerate(ch):
                t0 = w['t']
                if wi + 1 < len(ch):
                    t1 = ch[wi + 1]['t']
                elif ci + 1 < len(chunks):
                    t1 = min(chunks[ci + 1][0]['t'], t0 + 0.9)
                else:
                    t1 = min(l['end'] + 0.35, t0 + 1.0)
                if t1 > t0 + 0.01:
                    items.append(('phrase', t0, t1, ch_texts, wi, cap_y, 88))
else:
    for i, w in enumerate(words):
        t0 = w['t']; t1 = min(words[i + 1]['t'] if i + 1 < len(words) else t0 + 0.8, t0 + 1.2)
        items.append(('word', t0, t1, w['w'].strip('"“”'), cap_y, 122, (255, 255, 255)))
for c in cards:
    items.append(('card', tm(c['from'], c.get('plus')), tm(c.get('to', 'end'), c.get('toPlus')), c['text'], c.get('y', 0.16), c.get('size', 104), rgb(c.get('color', '#ffd400'))))
cuts = sorted({0.0, DUR, *[round(x, 3) for it in items for x in it[1:3] if x < DUR]})
os.makedirs('cap', exist_ok=True); lines = []; cache = {}
for a, b in zip(cuts, cuts[1:]):
    m = (a + b) / 2; act = tuple(it for it in items if it[1] <= m < it[2])
    if act not in cache:
        im = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
        for it in act:
            kind = it[0]
            if kind == 'phrase':
                _, _, _, ch_texts, hi_idx, y, size = it
                f = ImageFont.truetype(FONT, size)
                full_str = ' '.join(ch_texts)
                while d.textlength(full_str, font=f) > W - 150 and size > 52:
                    size -= 4; f = ImageFont.truetype(FONT, size)
                space_w = d.textlength(' ', font=f)
                widths = [d.textlength(tw, font=f) for tw in ch_texts]
                total_w = sum(widths) + space_w * max(0, len(ch_texts) - 1)
                pad_x, pad_y = 32, 18
                cy = H * y
                d.rounded_rectangle(
                    [W / 2 - total_w / 2 - pad_x, cy - size * 0.62 - pad_y, W / 2 + total_w / 2 + pad_x, cy + size * 0.62 + pad_y],
                    radius=28, fill=(10, 12, 18, 148),
                )
                cx = W / 2 - total_w / 2
                sw = max(6, size // 11)
                for idx, tw in enumerate(ch_texts):
                    col = (250, 204, 21) if idx == hi_idx else (255, 255, 255)
                    d.text((cx + widths[idx] / 2, cy), tw, font=f, fill=col, anchor='mm', stroke_width=sw, stroke_fill=(0, 0, 0))
                    cx += widths[idx] + space_w
            else:
                _, _, _, txt, y, size, fill = it
                f = ImageFont.truetype(FONT, size)
                while d.textlength(txt, font=f) > W - 140 and size > 36:
                    size -= 4; f = ImageFont.truetype(FONT, size)
                if kind == 'card' and cap_mode == 'phrase':
                    tw = d.textlength(txt, font=f)
                    d.rounded_rectangle(
                        [W / 2 - tw / 2 - 28, H * y - size * 0.68, W / 2 + tw / 2 + 28, H * y + size * 0.68],
                        radius=22, fill=(12, 14, 22, 168),
                    )
                d.text((W / 2, H * y), txt, font=f, fill=fill, anchor='mm', stroke_width=max(6, size // 10), stroke_fill=(0, 0, 0))
        p = f'cap/s{len(cache):03d}.png'; im.save(p); cache[act] = p
    lines += [f"file '{os.path.basename(cache[act])}'", f'duration {b - a:.3f}']
lines.append(f"file '{os.path.basename(cache[act])}'")
open('cap/list.txt', 'w').write('\n'.join(lines) + '\n')
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'cap/list.txt', '-vf', 'fps=30,format=rgba', '-c:v', 'png', '-t', f'{DUR:.3f}', 'cap/overlay.mov'], check=True)
print('cap/overlay.mov', len(cache), 'pictures')
