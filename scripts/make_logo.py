# Génère les icônes de Déclic (iris d'objectif + étincelle IA) en SVG puis PNG.
# Usage : cd assets && python3 ../scripts/make_logo.py  (nécessite rsvg-convert)
import math, subprocess, sys

def pt(cx, cy, r, a):
    return (cx + r * math.cos(a), cy + r * math.sin(a))

def line_circle(p, d, cx, cy, R):
    # premier point t>0 où p + t d coupe le cercle
    px, py = p[0] - cx, p[1] - cy
    a = d[0]**2 + d[1]**2
    b = 2 * (px*d[0] + py*d[1])
    c = px*px + py*py - R*R
    t = (-b + math.sqrt(b*b - 4*a*c)) / (2*a)
    return (p[0] + t*d[0], p[1] + t*d[1])

def blades(cx, cy, R, r, rot, n=6):
    V = [pt(cx, cy, r, rot + 2*math.pi*i/n) for i in range(n)]
    Q = []
    for i in range(n):
        a, b = V[i], V[(i+1) % n]
        Q.append(line_circle(b, (b[0]-a[0], b[1]-a[1]), cx, cy, R))
    paths = []
    for i in range(n):
        vi, vn, qi, qp = V[i], V[(i+1) % n], Q[i], Q[i-1]
        d = (f"M{vi[0]:.2f},{vi[1]:.2f} L{vn[0]:.2f},{vn[1]:.2f} L{qi[0]:.2f},{qi[1]:.2f} "
             f"A{R:.2f},{R:.2f} 0 0 0 {qp[0]:.2f},{qp[1]:.2f} Z")
        paths.append(d)
    return paths

def spark(cx, cy, s, k=0.2):
    # étoile à 4 branches aux flancs incurvés
    return (f"M{cx},{cy-s} C{cx+s*k},{cy-s*k} {cx+s*k},{cy-s*k} {cx+s},{cy} "
            f"C{cx+s*k},{cy+s*k} {cx+s*k},{cy+s*k} {cx},{cy+s} "
            f"C{cx-s*k},{cy+s*k} {cx-s*k},{cy+s*k} {cx-s},{cy} "
            f"C{cx-s*k},{cy-s*k} {cx-s*k},{cy-s*k} {cx},{cy-s} Z")

BLADE_COLORS = ['#ff8a5c', '#f2683f', '#e04e2e', '#c93d22', '#e04e2e', '#f7764a']

def mark(S, R_frac, with_bg_ring=True, mono=False):
    cx = cy = S / 2
    R = S * R_frac
    r = R * 0.42
    gap = S * 0.010
    out = []
    ps = blades(cx, cy, R, r, rot=-math.pi/2 + math.pi/6)
    for i, d in enumerate(ps):
        fill = '#ffffff' if mono else f'url(#b{i})'
        out.append(f'<path d="{d}" fill="{fill}"/>')
    # séparation des lamelles : traits dans la couleur du fond (ou découpe en mono)
    sep = '#000' if mono else '#151820'
    for d in ps:
        out.append(f'<path d="{d}" fill="none" stroke="{sep}" stroke-width="{gap:.2f}" stroke-linejoin="round"/>')
    if not mono:
        out.append(f'<circle cx="{cx}" cy="{cy}" r="{R:.2f}" fill="none" stroke="#151820" stroke-width="{gap*1.2:.2f}"/>')
    # étincelle IA au centre, plus une petite en satellite
    out.append(f'<path d="{spark(cx, cy, r*0.80)}" fill="{"#fff" if mono else "url(#sp)"}"/>')
    return out

def defs(S):
    d = ['<defs>',
         f'<radialGradient id="bg" cx="38%" cy="30%" r="85%">'
         '<stop offset="0" stop-color="#2a2f3a"/><stop offset="0.55" stop-color="#171a21"/>'
         '<stop offset="1" stop-color="#0b0d11"/></radialGradient>',
         '<radialGradient id="sp" cx="50%" cy="50%" r="50%">'
         '<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#ffe2c8"/></radialGradient>']
    for i, c in enumerate(BLADE_COLORS):
        d.append(f'<linearGradient id="b{i}" x1="0" y1="0" x2="1" y2="1">'
                 f'<stop offset="0" stop-color="{c}"/><stop offset="1" stop-color="{c}" stop-opacity="0.82"/></linearGradient>')
    d.append('</defs>')
    return d

def svg(S, body, extra_defs=True):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{S}" height="{S}" viewBox="0 0 {S} {S}">'
            + (''.join(defs(S)) if extra_defs else '') + ''.join(body) + '</svg>')

def render(name, content, size):
    open(name + '.svg', 'w').write(content)
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), name + '.svg', '-o', name + '.png'], check=True)

S = 1024
bg_rect = f'<rect width="{S}" height="{S}" fill="url(#bg)"/>'
# icône complète (iOS / legacy) : marque à 36 % du côté
render('icon', svg(S, [bg_rect] + mark(S, 0.33)), 1024)
# adaptative Android : fond seul + premier plan dans la zone sûre (66 % centraux)
render('android-icon-background', svg(S, [bg_rect]), 512)
render('android-icon-foreground', svg(S, mark(S, 0.29)), 512)
mono_body = ['<mask id="m"><rect width="100%" height="100%" fill="#000"/>'] + mark(S, 0.29, mono=True) + ['</mask>',
             f'<rect width="{S}" height="{S}" fill="#fff" mask="url(#m)"/>']
render('android-icon-monochrome', svg(S, mono_body, extra_defs=False), 432)
render('splash-icon', svg(S, mark(S, 0.36)), 1024)
render('favicon', svg(S, [bg_rect] + mark(S, 0.40)), 48)
print('ok')
