// Faux boîtier CCAPI pour tester l'app sans l'appareil.
// Lancement : node mock/mock-camera.mjs [port]   (puis saisir l'IP du PC dans les réglages de l'app)
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const FRAME = readFileSync(join(here, 'frame.jpg'));

const AV = ['f3.5', 'f4.0', 'f4.5', 'f5.0', 'f5.6', 'f6.3', 'f7.1', 'f8.0', 'f11', 'f16', 'f22'];
const TV = ['bulb', '30"', '1"', '0"5', '1/15', '1/30', '1/60', '1/125', '1/250', '1/500', '1/1000', '1/4000'];
const ISO = ['auto', '100', '200', '400', '800', '1600', '3200', '6400', '12800', '25600'];
const EXPOSURE = ['-3.0', '-2.0', '-1.0', '-0_2/3', '-0_1/3', '+0.0', '+0_1/3', '+0_2/3', '+1.0', '+2.0', '+3.0'];

const ROUTES = [
  // Routes annoncées par l'EOS M50 Mark II (CCAPI Reference v1.4.0, section 6.3.11), hors réglages fins.
  'deviceinformation',
  'devicestatus/storage',
  'devicestatus/battery',
  'devicestatus/lens',
  'devicestatus/temperature',
  'contents',
  'shooting/control/shutterbutton',
  'shooting/control/shutterbutton/manual',
  'shooting/control/moviemode',
  'shooting/control/recbutton',
  'shooting/control/drivefocus',
  'shooting/control/af',
  'shooting/settings',
  'shooting/settings/shootingmodedial',
  'shooting/settings/av',
  'shooting/settings/tv',
  'shooting/settings/iso',
  'shooting/settings/exposure',
  'shooting/settings/wb',
  'shooting/settings/colortemperature',
  'shooting/settings/afoperation',
  'shooting/settings/afmethod',
  'shooting/settings/stillimagequality',
  'shooting/settings/metering',
  'shooting/settings/drive',
  'shooting/settings/aeb',
  'shooting/settings/picturestyle',
  'shooting/settings/picturestyle/standard',
  'shooting/settings/picturestyle/userdef1/basepicturestyle',
  'shooting/settings/wbshift',
  'shooting/settings/wbbracket',
  'shooting/settings/soundrecording/level',
  'shooting/liveview',
  'shooting/liveview/flip',
  'shooting/liveview/flipdetail',
  'shooting/liveview/afframeposition',
  'event/polling',
  'event/monitoring',
  'shooting/information/recordable',
  'shooting/liveview/scroll',
  'shooting/liveview/angleinformation',
  'functions/datetime',
  'functions/beep',
  'functions/displayoff',
  'functions/autopoweroff',
  'functions/registeredname/author',
  'functions/registeredname/copyright',
  'functions/registeredname/ownername',
  'functions/registeredname/nickname',
];

const SENSOR = { width: 6000, height: 4000 };

// Routes en lecture seule dans la liste du vrai boîtier (put: false).
const READ_ONLY = new Set([
  'deviceinformation',
  'devicestatus/storage',
  'devicestatus/battery',
  'devicestatus/lens',
  'devicestatus/temperature',
  'shooting/settings',
  'shooting/settings/shootingmodedial',
  'shooting/settings/afoperation',
  'shooting/liveview/flip',
  'shooting/liveview/flipdetail',
  'event/polling',
  'event/monitoring',
  'shooting/information/recordable',
]);

function inRange(r, v) {
  return r && typeof v === 'number' && v >= r.min && v <= r.max;
}

/** Valide une valeur comme le boîtier : liste, plage, ou objet champ par champ. */
function validValue(setting, value) {
  const { ability } = setting;
  if (Array.isArray(ability)) return ability.includes(value);
  if (ability && typeof ability.min === 'number') return inRange(ability, value);
  if (!value || typeof value !== 'object' || !ability) return false;
  const current = setting.value;
  if (!current || typeof current !== 'object') return false;
  for (const k of Object.keys(current)) {
    if (!(k in value)) return false;
    const a = ability[k];
    if (Array.isArray(a) ? !a.includes(value[k]) : !inRange(a, value[k])) return false;
  }
  return true;
}

/**
 * @param {{ mode?: 'm' | 'av', busyShots?: number, outOfFocus?: boolean, files?: string[],
 *            streamBlocksOthers?: boolean, streamFrames?: number, busyAfterShotMs?: number }} [options]
 *   mode "av" rend la vitesse non modifiable ; busyShots fait répondre 503 "Device busy" aux N premiers
 *   déclenchements ; outOfFocus fait échouer tout déclenchement avec "Out of focus" ; files : contenu
 *   initial de la carte ; streamBlocksOthers : pendant le flux continu, les autres commandes répondent
 *   "Device busy" ; streamFrames : nombre d'images envoyées par le flux avant qu'il ne se fige ;
 *   busyAfterShotMs : après chaque photo, les informations du live view répondent "Device busy" pendant ce délai.
 */
export function createMockCamera(options = {}) {
  const mode = options.mode ?? 'm';
  const state = {
    settings: {
      shootingmodedial: { value: mode, ability: [] },
      av: { value: 'f5.6', ability: AV },
      tv: { value: '1/125', ability: mode === 'av' ? [] : TV },
      iso: { value: 'auto', ability: ISO },
      exposure: { value: '+0.0', ability: mode === 'm' ? [] : EXPOSURE },
      wb: { value: 'auto', ability: ['auto', 'daylight', 'shade', 'cloudy', 'tungsten', 'colortemp'] },
      wbshift: { value: { ba: 0, mg: 0 }, ability: { ba: { min: -9, max: 9, step: 1 }, mg: { min: -9, max: 9, step: 1 } } },
      'picturestyle/standard': {
        value: { sharpness_strength: 4, sharpness_fineness: 2, sharpness_threshold: 4, contrast: 0, saturation: 0, colortone: 0 },
        ability: {
          sharpness_strength: { min: 0, max: 7, step: 1 },
          sharpness_fineness: { min: 1, max: 5, step: 1 },
          sharpness_threshold: { min: 1, max: 5, step: 1 },
          contrast: { min: -4, max: 4, step: 1 },
          saturation: { min: -4, max: 4, step: 1 },
          colortone: { min: -4, max: 4, step: 1 },
        },
      },
      'picturestyle/userdef1/basepicturestyle': { value: 'auto', ability: ['auto', 'standard', 'portrait', 'monochrome'] },
      'soundrecording/level': { value: 0, ability: { min: 0, max: 63, step: 1 } },
      afoperation: { value: 'oneshot', ability: ['oneshot', 'servo'], readOnly: true },
      afmethod: { value: 'face+tracking', ability: ['face+tracking', 'spot', '1point', 'zone'] },
      picturestyle: { value: 'standard', ability: ['auto', 'standard', 'portrait', 'landscape', 'userdef1'] },
      stillimagequality: {
        value: { raw: 'none', jpeg: 'large_fine' },
        ability: { raw: ['none', 'raw', 'craw'], jpeg: ['none', 'large_fine', 'large_normal', 'small'] },
      },
      wbbracket: { value: '0', ability: ['0', 'ba1', 'ba2', 'ba3', 'mg1', 'mg2', 'mg3'] },
      drive: { value: 'single', ability: ['single', 'cont_high', 'self_10sec'] },
    },
    liveView: false,
    recording: false,
    movieMode: false,
    outOfFocus: options.outOfFocus ?? false,
    afPoint: { x: SENSOR.width / 2, y: SENSOR.height / 2 },
    afDone: false,
    // Comme le vrai boîtier : un autofocus démarré et jamais arrêté bloque les réglages.
    afActive: false,
    afStops: 0,
    shots: 0,
    busyShots: options.busyShots ?? 0,
    files: options.files ?? ['IMG_0001.JPG'],
    meta: {},
    added: [],
    changed: {},
    pressed: false,
    bulbs: [],
    angleOn: false,
    streaming: 0,
    streamBlocksOthers: options.streamBlocksOthers ?? false,
    streamFrames: options.streamFrames ?? Infinity,
    functions: {
      beep: { value: 'enable', ability: ['enable', 'disable', 'disabletouch'] },
      displayoff: { value: '60', ability: ['10', '20', '30', '60', '120', '180'] },
      autopoweroff: { value: 'disable', ability: ['30', '60', '180', '300', '600', 'disable'] },
    },
    names: { author: '', copyright: '', ownername: '', nickname: 'M50' },
    datetime: null,
    focus: [],
    requests: [],
  };

  const server = createServer((req, res) => {
    // En-têtes CORS : inutiles pour l'app mobile, pratiques pour tester depuis un navigateur.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://camera');
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
      const base = `http://${req.headers.host}`;
      state.requests.push(`${req.method} ${url.pathname}${url.search}`);

      const json = (code, data) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const jpeg = () => {
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': FRAME.length });
        res.end(FRAME);
      };

      if (url.pathname === '/ccapi' || url.pathname === '/ccapi/') {
        return json(200, {
          ver100: ROUTES.map((r) => ({
            url: `${base}/ccapi/ver100/${r}`,
            get: true,
            post: true,
            put: !READ_ONLY.has(r),
            delete: false,
          })),
        });
      }
      const prefix = '/ccapi/ver100/';
      if (!url.pathname.startsWith(prefix)) return json(404, { message: 'Not Found' });
      const route = url.pathname.slice(prefix.length);
      if (state.streaming > 0 && state.streamBlocksOthers && route !== 'shooting/liveview/scroll') {
        return json(503, { message: 'Device busy' });
      }

      if (route === 'deviceinformation') {
        return json(200, { productname: 'Canon EOS M50m2', firmwareversion: '1.0.4', manufacturer: 'Canon.Inc' });
      }
      if (route === 'devicestatus/battery') return json(200, { name: 'LP-E12', kind: 'battery', level: 'high', quality: 'good' });
      if (route === 'devicestatus/lens') return json(200, { name: 'EF-M15-45mm f/3.5-6.3 IS STM' });

      if (route === 'shooting/settings') {
        // Comme le vrai boîtier : les sous-réglages (avec "/") ne figurent pas dans la vue d'ensemble.
        return json(200, Object.fromEntries(Object.entries(state.settings).filter(([k]) => !k.includes('/'))));
      }
      if (route.startsWith('shooting/settings/')) {
        const name = route.slice('shooting/settings/'.length);
        const setting = state.settings[name];
        if (!setting) return json(404, { message: 'Not Found' });
        if (req.method === 'GET') return json(200, setting);
        if (req.method === 'PUT') {
          if (state.afActive) return json(503, { message: 'During shooting or recording' });
          if (setting.readOnly) return json(405, { message: 'Method Not Allowed' });
          if (!validValue(setting, body.value)) return json(400, { message: 'Invalid parameter' });
          setting.value = body.value;
          state.changed[name.replace(/\//g, '_')] = setting;
          return json(200, { value: setting.value });
        }
      }

      if (route === 'shooting/control/shutterbutton' && req.method === 'POST') {
        if (state.busyShots > 0) {
          state.busyShots--;
          return json(503, { message: 'Device busy' });
        }
        if (state.outOfFocus) {
          state.shutterAttempts = (state.shutterAttempts ?? 0) + 1;
          return json(503, { message: 'Out of focus' });
        }
        state.shots++;
        if (options.busyAfterShotMs) state.busyUntil = Date.now() + options.busyAfterShotMs;
        const name = `IMG_${String(state.files.length + 1).padStart(4, '0')}.JPG`;
        state.files.push(name);
        state.added.push(`${base}/ccapi/ver100/contents/sd/100CANON/${name}`);
        return json(200, {});
      }
      if (route === 'shooting/control/af' && req.method === 'POST') {
        if (body.action === 'stop') {
          state.afActive = false;
          state.afStops++;
          return json(200, {});
        }
        if (state.afActive) return json(503, { message: 'Already started' });
        state.afActive = true;
        state.afDone = true;
        return json(200, {});
      }
      if (route === 'shooting/control/shutterbutton/manual' && req.method === 'POST') {
        if (body.action === 'release') {
          state.afActive = false;
          if (state.pressed && state.settings.tv.value === 'bulb') {
            state.bulbs.push(Date.now() - state.pressedAt);
            state.shots++;
            const name = `IMG_${String(state.files.length + 1).padStart(4, '0')}.JPG`;
            state.files.push(name);
            state.added.push(`${base}/ccapi/ver100/contents/sd/100CANON/${name}`);
          }
          state.pressed = false;
        } else if (body.action === 'full_press') {
          state.pressed = true;
          state.pressedAt = Date.now();
        } else if (body.action === 'half_press') {
          state.afActive = true;
          state.afDone = body.af !== false;
        }
        return json(200, {});
      }
      if (route === 'shooting/control/moviemode') {
        if (req.method === 'GET') return json(200, { status: state.movieMode ? 'on' : 'off' });
        state.movieMode = body.action === 'on';
        return json(200, {});
      }
      if (route === 'shooting/control/drivefocus' && req.method === 'POST') {
        state.focus.push(body.value);
        return json(200, {});
      }
      if (route === 'shooting/control/recbutton' && req.method === 'POST') {
        if (body.action === 'start' && !state.movieMode) return json(503, { message: 'Mode not supported' });
        state.recording = body.action === 'start';
        return json(200, {});
      }

      if (route === 'shooting/liveview' && req.method === 'POST') {
        state.liveView = body.liveviewsize !== 'off';
        return json(200, {});
      }
      if (route === 'shooting/liveview/flip') {
        if (!state.liveView) return json(503, { message: 'Live view not started' });
        return jpeg();
      }
      if (route === 'shooting/liveview/afframeposition' && req.method === 'PUT') {
        if (!Number.isInteger(body.positionx) || !Number.isInteger(body.positiony)) {
          return json(400, { message: 'Invalid parameter' });
        }
        state.afPoint = { x: body.positionx, y: body.positiony };
        state.afDone = false;
        return json(200, {});
      }
      if (route === 'shooting/liveview/flipdetail') {
        if (!state.liveView) return json(503, { message: 'Live view not started' });
        if (state.busyUntil && Date.now() < state.busyUntil) return json(503, { message: 'Device busy' });
        const size = 600;
        const info = Buffer.from(
          JSON.stringify({
            liveviewdata: {
              afframe: [
                {
                  status: state.afDone ? 1 : 0,
                  select: 1,
                  x: Math.round(state.afPoint.x - size / 2),
                  y: Math.round(state.afPoint.y - size / 2),
                  width: size,
                  height: size,
                },
              ],
              image: {
                positionx: 0,
                positiony: 0,
                positionwidth: SENSOR.width,
                positionheight: SENSOR.height,
                sizex: SENSOR.width,
                sizey: SENSOR.height,
              },
              // Histogramme de luminance d'une scène plutôt sombre, puis R, G, B.
              histogram: [
                Array.from({ length: 256 }, (_, i) => (i < 3 ? 400 : Math.max(0, 200 - Math.abs(i - 70) * 3))),
                Array.from({ length: 256 }, () => 10),
                Array.from({ length: 256 }, () => 10),
                Array.from({ length: 256 }, () => 10),
              ],
            },
            ...(state.angleOn ? { angleinformation: { cameraposture: 0, rolling: 250, pitching: -120 } } : {}),
          }),
        );
        // Format Canon : 0xFF 0x00, type (0x01 = informations), taille sur 4 octets, données, 0xFF 0xFF.
        const head = Buffer.alloc(7);
        head[0] = 0xff;
        head[1] = 0x00;
        head[2] = 0x01;
        head.writeUInt32BE(info.length, 3);
        const payload = Buffer.concat([head, info, Buffer.from([0xff, 0xff])]);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': payload.length });
        res.end(payload);
        return;
      }

      if (route === 'shooting/liveview/angleinformation' && req.method === 'POST') {
        state.angleOn = body.action === 'start';
        return json(200, {});
      }
      if (route === 'shooting/liveview/scroll') {
        if (req.method === 'DELETE') {
          state.streamStopRequests = (state.streamStopRequests ?? 0) + 1;
          return json(200, {});
        }
        if (!state.liveView) return json(503, { message: 'Live view not started' });
        // Flux continu : images JPEG à la suite, en transfert "chunked", jusqu'à la déconnexion du client.
        state.streaming++;
        res.writeHead(200, { 'Content-Type': 'image/octet-stream' });
        let sent = 0;
        const timer = setInterval(() => {
          if (sent >= state.streamFrames) return; // flux figé : plus rien n'arrive
          sent++;
          // Découpe volontairement chaque image en deux morceaux pour tester le recollage.
          const cut = Math.floor(FRAME.length / 2);
          res.write(FRAME.subarray(0, cut));
          res.write(FRAME.subarray(cut));
        }, 60);
        const done = () => {
          clearInterval(timer);
          state.streaming = Math.max(0, state.streaming - 1);
        };
        // "close" de la réponse = déconnexion du client (celui de la requête arrive dès la fin du corps).
        res.on('close', done);
        return;
      }

      if (route === 'event/polling') {
        const out = { ...state.changed };
        state.changed = {};
        const added = state.added;
        state.added = [];
        if (added.length > 0) out.addedcontents = added;
        return json(200, out);
      }

      if (route === 'devicestatus/storage') {
        return json(200, {
          storagelist: [{ name: 'sd', url: `${base}/ccapi/ver100/contents/sd`, accesscapability: 'readwrite', maxsize: 32e9, spacesize: 20e9, contentsnumber: state.files.length }],
        });
      }
      if (route === 'devicestatus/temperature') return json(200, { status: 'normal' });
      if (route === 'shooting/information/recordable') return json(200, { recordableshots: 2450, remainingtime: 5400 });

      if (route.startsWith('functions/registeredname/')) {
        const kind = route.slice('functions/registeredname/'.length);
        if (!(kind in state.names)) return json(404, { message: 'Not Found' });
        if (req.method === 'PUT') state.names[kind] = String(body[kind] ?? '');
        return json(200, { [kind]: state.names[kind] });
      }
      if (route === 'functions/datetime') {
        if (req.method === 'PUT') {
          if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} [+-]\d{4}$/.test(body.datetime ?? '')) {
            return json(400, { message: 'Invalid parameter' });
          }
          state.datetime = body.datetime;
          return json(200, {});
        }
        return json(200, { datetime: state.datetime ?? 'Thu, 01 Jan 2026 00:00:00 +0000', dst: false });
      }
      if (route.startsWith('functions/') && state.functions[route.slice('functions/'.length)]) {
        const f = state.functions[route.slice('functions/'.length)];
        if (req.method === 'PUT') {
          if (!f.ability.includes(body.value)) return json(400, { message: 'Invalid parameter' });
          f.value = body.value;
        }
        return json(200, f);
      }

      if (route === 'contents') return json(200, { url: [`${base}/ccapi/ver100/contents/sd`] });
      if (route === 'contents/sd') return json(200, { url: [`${base}/ccapi/ver100/contents/sd/100CANON`] });
      if (route === 'contents/sd/100CANON') {
        // Pagination réduite (3 fichiers par page) pour tester le parcours de plusieurs pages.
        const per = 3;
        const pages = Math.max(1, Math.ceil(state.files.length / per));
        if (url.searchParams.get('kind') === 'number') return json(200, { contentsnumber: state.files.length, pagenumber: pages });
        const page = Number(url.searchParams.get('page') ?? '1');
        const type = url.searchParams.get('type');
        let list = state.files.slice((page - 1) * per, page * per);
        if (type === 'jpeg') list = list.filter((f) => /\.jpe?g$/i.test(f));
        return json(200, { url: list.map((f) => `${base}/ccapi/ver100/contents/sd/100CANON/${f}`) });
      }
      if (route.startsWith('contents/sd/100CANON/')) {
        const file = route.slice('contents/sd/100CANON/'.length);
        if (!state.files.includes(file)) return json(404, { message: 'Not Found' });
        if (req.method === 'DELETE') {
          if (state.meta[file]?.protect === 'enable') return json(503, { message: 'Protected' });
          state.files = state.files.filter((f) => f !== file);
          return json(200, {});
        }
        if (req.method === 'PUT') {
          state.meta[file] = { ...(state.meta[file] ?? {}), [body.action]: body.value };
          return json(200, {});
        }
        const kind = url.searchParams.get('kind');
        if (!/\.jpe?g$/i.test(file) && kind && kind !== 'main') return json(400, { message: 'Illegal query parameter' });
        if (kind === 'main' || !kind) {
          // Fichier "d'origine" : l'image de test répétée pour avoir une taille réaliste.
          const big = Buffer.concat(Array.from({ length: 8 }, () => FRAME));
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': big.length });
          res.end(big);
          return;
        }
        return jpeg();
      }
      return json(404, { message: 'Not Found' });
    });
  });

  return {
    state,
    /** @returns {Promise<number>} le port d'écoute */
    listen: (port = 0, host = '0.0.0.0') =>
      new Promise((resolve) => server.listen(port, host, () => resolve(server.address().port))),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 8080);
  const cam = createMockCamera({ mode: 'm' });
  cam.listen(port).then((p) => {
    console.log(`Faux boîtier CCAPI en écoute sur le port ${p}.`);
    console.log("Dans l'app : IP = adresse de ce PC sur le Wi-Fi, port = " + p + '.');
  });
}
