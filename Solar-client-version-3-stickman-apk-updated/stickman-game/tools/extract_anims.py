"""Extract a compact stickman animation pack from Quaternius' Universal Animation Library (CC0).

Input : assets-src/anim/AnimationLibrary_Godot_Standard.gltf (+ .bin)
Output: web/assets/anims.bin
  [u32 json length][json header][padding to 4][int16 data]
  header = { fps, bones: [{n, p, t, r}], clips: [{n, f, off}] }
  per clip, per frame: 4 int16 per bone (quaternion * 32767), then 3 int16 hips translation (* 10000)
Only the body bones are kept (no fingers) and everything is resampled to a fixed fps.
"""
import json, struct, sys
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'assets-src/anim/AnimationLibrary_Godot_Standard.gltf'
OUT = ROOT / 'web/assets/anims.bin'
FPS = 30
BONES = ['root', 'DEF-hips', 'DEF-spine.001', 'DEF-spine.002', 'DEF-spine.003', 'DEF-neck', 'DEF-head',
         'DEF-shoulder.L', 'DEF-upper_arm.L', 'DEF-forearm.L', 'DEF-hand.L',
         'DEF-shoulder.R', 'DEF-upper_arm.R', 'DEF-forearm.R', 'DEF-hand.R',
         'DEF-thigh.L', 'DEF-shin.L', 'DEF-foot.L', 'DEF-toe.L',
         'DEF-thigh.R', 'DEF-shin.R', 'DEF-foot.R', 'DEF-toe.R']
CLIPS = sys.argv[1:] or [
    'Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land',
    'Punch_Jab', 'Punch_Cross', 'Sword_Attack', 'Sword_Idle', 'Death01', 'Hit_Chest', 'Hit_Head',
    'PickUp_Table', 'Interact', 'Spell_Simple_Shoot', 'Push_Loop', 'Dance_Loop', 'Crouch_Idle_Loop',
    'Idle_Talking_Loop', 'Roll', 'Fixing_Kneeling', 'Sitting_Idle_Loop', 'Swim_Idle_Loop', 'Walk_Formal_Loop',
]

g = json.loads(SRC.read_text())
blob = (SRC.parent / g['buffers'][0]['uri']).read_bytes()
N = g['nodes']
idx = {n['name']: i for i, n in enumerate(N)}
parent = {c: i for i, n in enumerate(N) for c in n.get('children', [])}

def accessor(i):
    a = g['accessors'][i]; bv = g['bufferViews'][a['bufferView']]
    n = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}[a['type']]
    assert a['componentType'] == 5126
    return np.frombuffer(blob, '<f4', a['count'] * n, bv.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(a['count'], n)

def slerp(a, b, t):
    if np.dot(a, b) < 0: b = -b
    d = np.dot(a, b)
    if d > 0.9995: q = a + (b - a) * t
    else:
        th = np.arccos(d); q = (np.sin((1 - t) * th) * a + np.sin(t * th) * b) / np.sin(th)
    return q / np.linalg.norm(q)

def sample(times, vals, interp, t, quat):
    if t <= times[0] or len(times) == 1: return vals[0]
    if t >= times[-1]: return vals[-1]
    k = np.searchsorted(times, t) - 1
    if interp == 'STEP': return vals[k]
    u = (t - times[k]) / (times[k + 1] - times[k])
    return slerp(vals[k], vals[k + 1], u) if quat else vals[k] + (vals[k + 1] - vals[k]) * u

bones = []
for nm in BONES:
    n = N[idx[nm]]
    p = parent.get(idx[nm])
    bones.append({'n': nm.replace('DEF-', ''), 'p': BONES.index(N[p]['name']) if p is not None and N[p]['name'] in BONES else -1,
                  't': [round(v, 5) for v in n.get('translation', [0, 0, 0])], 'r': [round(v, 6) for v in n.get('rotation', [0, 0, 0, 1])]})

anims = {a['name']: a for a in g['animations']}
clips, data = [], []
for name in CLIPS:
    a = anims[name]
    ch = {}
    for c in a['channels']:
        s = a['samplers'][c['sampler']]
        ch[(N[c['target']['node']]['name'], c['target']['path'])] = (accessor(s['input'])[:, 0], accessor(s['output']), s.get('interpolation', 'LINEAR'))
    dur = max(v[0][-1] for v in ch.values())
    frames = max(2, int(round(dur * FPS)) + 1)
    clips.append({'n': name, 'f': frames, 'off': len(data)})
    for f in range(frames):
        t = min(dur, f / FPS)
        for b, nm in zip(bones, BONES):
            c = ch.get((nm, 'rotation'))
            q = sample(*c, t, True) if c else np.array(b['r'])
            q = q / np.linalg.norm(q)
            data.extend(int(round(v * 32767)) for v in q)
        c = ch.get(('DEF-hips', 'translation'))
        tr = sample(*c, t, False) if c else np.array(bones[1]['t'])
        data.extend(int(round(v * 10000)) for v in tr)

header = json.dumps({'fps': FPS, 'bones': bones, 'clips': clips}, separators=(',', ':')).encode()
pad = (-(4 + len(header))) % 4
OUT.write_bytes(struct.pack('<I', len(header)) + header + b' ' * pad + struct.pack(f'<{len(data)}h', *data))
print(f'{len(clips)} clips, {len(bones)} bones -> {OUT} ({OUT.stat().st_size // 1024} KB)')
