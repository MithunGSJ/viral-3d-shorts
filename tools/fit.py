# Speed the voice up to the target length and open a clean pause before the reveal (story mode)
# or before the last line (legacy follow-line mode). Run in the work dir.
#   python3 fit.py [--target 40] [--max 1.3] [--gap 1.2] [--story-mode] [--reveal-id wait] [--no-end-gap]
# in: voice_raw.mp3 + timing_raw.json   out: voice.wav + timing.json (same shape, times on the new audio)
import argparse
import json
import subprocess

ap = argparse.ArgumentParser()
ap.add_argument('--target', type=float, default=40)
ap.add_argument('--max', type=float, default=1.3)
ap.add_argument('--gap', type=float, default=1.2)
ap.add_argument('--story-mode', action='store_true', help='Insert pause before reveal line instead of last line')
ap.add_argument('--reveal-id', default='', help='Line ID to place the dramatic dead-stop pause BEFORE (story mode)')
ap.add_argument('--no-end-gap', action='store_true', help='Tight tail after final word for crisp Shorts looping')
a = ap.parse_args()

T = json.load(open('timing_raw.json', encoding='utf-8'))
L = T['lines']
LEAD = 0.25 if any('speaker' in l for l in L) else 0.30
NL = 0.08 if a.story_mode else 0.15
TAIL = 0.18 if a.no_end_gap else 0.50
GAP = max(0.0, float(a.gap))

# Detect real leading offset from timing_raw.json so tts_free LEAD_SECONDS changes stay exact
if L:
    LEAD = min(LEAD, max(0.0, float(L[0]['start'])))

speech = max(0.5, float(L[-1]['end']) - LEAD)
A = max(1.0, min(a.max, speech / max(1.0, a.target - GAP - NL - TAIL)))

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

# Trim input to just past final word + slight decay so trailing dead air never lingers
raw_end_trim = max(float(L[-1]['end']) + 0.06, LEAD + 0.2)
f = lambda t: (t - LEAD) / A + NL

if pause_idx > 0 and GAP > 0.005:
    cut = (float(L[pause_idx - 1]['end']) + float(L[pause_idx]['start'])) / 2.0 - LEAD
    cut_s = max(0.05, cut / A)
    end_s = max(cut_s + 0.05, (raw_end_trim - LEAD) / A)
    fc = (
        f"[0:a]atrim=start={LEAD:.3f}:end={raw_end_trim:.3f},asetpts=PTS-STARTPTS,"
        f"atempo={A:.4f},asplit[a][b];"
        f"[a]atrim=0:{cut_s:.3f},asetpts=PTS-STARTPTS[p1];"
        f"[b]atrim={cut_s:.3f}:{end_s:.3f},asetpts=PTS-STARTPTS[p2];"
        f"anullsrc=r=44100:cl=mono,atrim=0:{GAP:.3f}[g];"
        f"[p1][g][p2]concat=n=3:v=0:a=1,adelay={int(NL * 1000)}:all=1[o]"
    )
    active_gap_idx = pause_idx
else:
    fc = (
        f"[0:a]atrim=start={LEAD:.3f}:end={raw_end_trim:.3f},asetpts=PTS-STARTPTS,"
        f"atempo={A:.4f},adelay={int(NL * 1000)}:all=1[o]"
    )
    active_gap_idx = -1

if a.no_end_gap:
    fc = fc.replace("[o]", f",apad=pad_dur={TAIL:.3f}[o]")

subprocess.run(
    ['ffmpeg', '-v', 'error', '-y', '-i', 'voice_raw.mp3', '-filter_complex', fc, '-map', '[o]', '-ar', '44100', '-ac', '1', 'voice.wav'],
    check=True,
)

for i, l in enumerate(L):
    g = GAP if (active_gap_idx > 0 and i >= active_gap_idx) else 0.0
    l['start'] = round(f(float(l['start'])) + g, 3)
    l['end'] = round(f(float(l['end'])) + g, 3)
    for w in l['words']:
        w['t'] = round(f(float(w['t'])) + g, 3)

T['duration'] = round(float(L[-1]['end']) + TAIL, 2)
T['tempo'] = round(A, 3)
if active_gap_idx > 0 and a.story_mode:
    T['revealPause'] = {
        'beforeLine': L[active_gap_idx]['id'],
        'start': round(float(L[active_gap_idx - 1]['end']) + 0.02, 3),
        'end': round(float(L[active_gap_idx]['start']) - 0.01, 3),
        'gap': round(GAP, 3),
    }
    T['gapBeforeEnd'] = 0.0
else:
    T['gapBeforeEnd'] = round(GAP if active_gap_idx == n - 1 else 0.0, 3)

json.dump(T, open('timing.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
for l in L:
    print(f"{l['id']}: {l['start']:.2f}-{l['end']:.2f} {l['text']}")
print(
    f"tempo x{A:.2f}  duration {T['duration']}s  pause_before="
    + (L[active_gap_idx]['id'] if active_gap_idx > 0 else "none")
    + ('  !! still over target: cut words' if T['duration'] > a.target + 2 else '')
)
