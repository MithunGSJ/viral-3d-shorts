# Speed/pace the voice gently and open or detect a clean pause before the reveal (story mode)
# or before the last line (legacy follow-line mode). Run in the work dir.
#   python3 fit.py [--target 40] [--max 1.3] [--min 1.0] [--gap 1.2] [--story-mode] [--reveal-id wait] [--no-end-gap]
# in: voice_raw.wav (preferred) or voice_raw.mp3 + timing_raw.json   out: voice.wav + timing.json
import argparse
import json
import os
import subprocess

ap = argparse.ArgumentParser()
ap.add_argument('--target', type=float, default=40)
ap.add_argument('--max', type=float, default=1.3)
ap.add_argument('--min', type=float, default=1.0, help='Allow slight slow-down (<1.0) for overly rushed takes')
ap.add_argument('--gap', type=float, default=1.2)
ap.add_argument('--story-mode', action='store_true', help='Insert pause before reveal line instead of last line')
ap.add_argument('--reveal-id', default='', help='Line ID to place the dramatic dead-stop pause BEFORE (story mode)')
ap.add_argument('--no-end-gap', action='store_true', help='Tight tail after final word for crisp Shorts looping')
a = ap.parse_args()

src_audio = 'voice_raw.wav' if os.path.exists('voice_raw.wav') else 'voice_raw.mp3'
T = json.load(open('timing_raw.json', encoding='utf-8'))
L = T['lines']
is_gemini = str(T.get('engine') or '') == 'gemini'
LEAD = 0.25 if any('speaker' in l for l in L) else 0.30
NL = 0.08 if a.story_mode else 0.15
TAIL = 0.20 if a.no_end_gap else 0.50
GAP = max(0.0, float(a.gap))

# Detect real leading offset from timing_raw.json so tts_free/tts_gemini lead offset stays exact
if L:
    LEAD = min(LEAD, max(0.0, float(L[0]['start']) - (0.04 if is_gemini else 0.0)))

speech = max(0.5, float(L[-1]['end']) - LEAD)
n = len(L)
pause_idx = n - 1
if a.story_mode:
    ids = [l['id'] for l in L]
    if a.reveal_id and a.reveal_id in ids and ids.index(a.reveal_id) > 0:
        pause_idx = ids.index(a.reveal_id)
    else:
        found = -1
        for cand in ('wait', 'pivot', 'twist', 'reveal'):
            if cand in ids and ids.index(cand) > 0:
                found = ids.index(cand)
                break
        pause_idx = found if found > 0 else -1

# Preserve Gemini's natural dramatic pause before `wait` instead of slicing mid-breath!
natural_rev_gap = 0.0
if is_gemini and pause_idx > 0:
    natural_rev_gap = max(0.0, float(L[pause_idx]['start']) - float(L[pause_idx - 1]['end']))
    effective_gap = max(0.0, GAP - natural_rev_gap) if natural_rev_gap < 0.34 else 0.0
else:
    effective_gap = GAP

desired_speech = max(1.0, a.target - effective_gap - NL - TAIL)
A = max(float(a.min), min(float(a.max), speech / desired_speech))

# Trim input to just past final word + slight decay so trailing dead air never lingers
raw_end_trim = max(float(L[-1]['end']) + (0.14 if is_gemini else 0.08), LEAD + 0.2)
f = lambda t: (t - LEAD) / A + NL

if pause_idx > 0 and effective_gap > 0.005:
    cut = (float(L[pause_idx - 1]['end']) + float(L[pause_idx]['start'])) / 2.0 - LEAD
    cut_s = max(0.05, cut / A)
    end_s = max(cut_s + 0.05, (raw_end_trim - LEAD) / A)
    fc = (
        f"[0:a]atrim=start={LEAD:.3f}:end={raw_end_trim:.3f},asetpts=PTS-STARTPTS,"
        f"atempo={A:.4f},asplit[a][b];"
        f"[a]atrim=0:{cut_s:.3f},asetpts=PTS-STARTPTS[p1];"
        f"[b]atrim={cut_s:.3f}:{end_s:.3f},asetpts=PTS-STARTPTS[p2];"
        f"anullsrc=r=44100:cl=mono,atrim=0:{effective_gap:.3f}[g];"
        f"[p1][g][p2]concat=n=3:v=0:a=1,adelay={int(NL * 1000)}:all=1[o]"
    )
    active_gap_idx = pause_idx
    inserted_gap = effective_gap
else:
    fc = (
        f"[0:a]atrim=start={LEAD:.3f}:end={raw_end_trim:.3f},asetpts=PTS-STARTPTS,"
        f"atempo={A:.4f},adelay={int(NL * 1000)}:all=1[o]"
    )
    active_gap_idx = -1
    inserted_gap = 0.0

if a.no_end_gap:
    fc = fc.replace("[o]", f",apad=pad_dur={TAIL:.3f}[o]")

subprocess.run(
    ['ffmpeg', '-v', 'error', '-y', '-i', src_audio, '-filter_complex', fc, '-map', '[o]', '-ar', '44100', '-ac', '1', 'voice.wav'],
    check=True,
)

for i, l in enumerate(L):
    g = inserted_gap if (active_gap_idx > 0 and i >= active_gap_idx) else 0.0
    l['start'] = round(f(float(l['start'])) + g, 3)
    l['end'] = round(f(float(l['end'])) + g, 3)
    for w in l['words']:
        w['t'] = round(f(float(w['t'])) + g, 3)

T['duration'] = round(float(L[-1]['end']) + TAIL, 2)
T['tempo'] = round(A, 3)
if pause_idx > 0 and a.story_mode:
    r_start = round(float(L[pause_idx - 1]['end']) + 0.02, 3)
    r_end = round(float(L[pause_idx]['start']) - 0.01, 3)
    r_gap = max(0.0, r_end - r_start)
    if r_gap >= 0.12 or inserted_gap > 0.0:
        T['revealPause'] = {
            'beforeLine': L[pause_idx]['id'],
            'start': r_start,
            'end': max(r_start + 0.08, r_end),
            'gap': round(r_gap, 3),
        }
    T['gapBeforeEnd'] = 0.0
else:
    T['gapBeforeEnd'] = round(inserted_gap if active_gap_idx == n - 1 else 0.0, 3)

json.dump(T, open('timing.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
for l in L:
    print(f"{l['id']}: {l['start']:.2f}-{l['end']:.2f} {l['text']}")
print(
    f"engine={T.get('engine','edge')} tempo x{A:.3f}  duration {T['duration']}s  pause_before="
    + (L[pause_idx]['id'] if pause_idx > 0 else "none")
    + f" (natural={natural_rev_gap:.2f}s, inserted={inserted_gap:.2f}s)"
    + ('  !! still over target: cut words' if T['duration'] > a.target + 4 else '')
)
