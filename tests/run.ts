// Tests du coeur de l'app contre un faux boîtier CCAPI et une fausse API d'IA.
// Lancement : npm test
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createMockCamera } from '../mock/mock-camera.mjs';
import { Agent } from '../src/core/agent';
import { Autopilot, type AutoState } from '../src/core/autopilot';
import { base64ToBytes, bytesToBase64, sleep } from '../src/core/base64';
import { Ccapi, CcapiError, matchOption, parseLiveViewInfo } from '../src/core/ccapi';
import { LiveView } from '../src/core/liveview';
import type { ContentBlock, LlmResponse } from '../src/core/llm';
import { executeTool, type AutoController } from '../src/core/tools';

interface Recorded {
  headers: Record<string, string | string[] | undefined>;
  body: {
    model: string;
    system: string;
    messages: { role: string; content: string | ContentBlock[] }[];
    tools?: { name: string }[];
    tool_choice?: { type: string };
  };
}

/** Fausse API Messages : renvoie les réponses scriptées dans l'ordre et garde les requêtes reçues. */
async function fakeLlm(script: (LlmResponse | { status: number; error: string })[]) {
  const received: Recorded[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      const next = script.shift() ?? { content: [{ type: 'text', text: 'fin du script' }], stop_reason: 'end_turn' };
      if ('status' in next) {
        res.writeHead(next.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: next.error } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(next));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  return {
    received,
    config: () => ({ apiKey: 'cle-de-test', model: 'modele-de-test', baseUrl: `http://127.0.0.1:${port}` }),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const use = (id: string, name: string, input: Record<string, unknown> = {}): ContentBlock => ({
  type: 'tool_use',
  id,
  name,
  input,
});
const turn = (...content: ContentBlock[]): LlmResponse => ({
  content,
  stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn',
});

const noAuto: AutoController = { start: () => 'lancé', stop: () => 'arrêté', describe: () => 'inactif' };

function imagesIn(messages: Recorded['body']['messages']): number {
  let n = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') continue;
    for (const b of m.content) {
      if (b.type === 'image') n++;
      if (b.type === 'tool_result' && typeof b.content !== 'string') n += b.content.filter((x) => x.type === 'image').length;
    }
  }
  return n;
}

const tests: [string, () => Promise<void>][] = [
  [
    'base64 : encodage correct avec et sans bourrage',
    async () => {
      for (const s of ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar']) {
        assert.equal(bytesToBase64(new Uint8Array(Buffer.from(s))), Buffer.from(s).toString('base64'));
      }
      const bin = new Uint8Array(1000).map((_, i) => (i * 37) % 256);
      assert.equal(bytesToBase64(bin), Buffer.from(bin).toString('base64'));
      for (const s of ['', 'f', 'fo', 'foo', 'foobar']) {
        assert.equal(Buffer.from(base64ToBytes(Buffer.from(s).toString('base64'))).toString(), s);
      }
      assert.deepEqual([...base64ToBytes(bytesToBase64(bin))], [...bin]);
    },
  ],
  [
    'matchOption : tolère les écritures usuelles',
    async () => {
      assert.equal(matchOption('2.8', ['f2.8', 'f4.0']), 'f2.8');
      assert.equal(matchOption('f/4', ['f2.8', 'f4.0']), 'f4.0');
      assert.equal(matchOption('F8', ['f8.0', 'f11']), 'f8.0');
      assert.equal(matchOption('ISO 400', ['auto', '100', '400']), '400');
      assert.equal(matchOption('1/250', ['1/125', '1/250']), '1/250');
      assert.equal(matchOption('AUTO', ['auto', '100']), 'auto');
      assert.equal(matchOption('1/320', ['1/125', '1/250']), null);
      assert.equal(matchOption('1', ['1/125', '1"']), null);
    },
  ],
  [
    'ccapi : connexion, état, réglages validés',
    async () => {
      const mock = createMockCamera({ mode: 'av' });
      const port = await mock.listen(0, '127.0.0.1');
      try {
        const cam = new Ccapi('127.0.0.1', port);
        const { routes } = await cam.connect();
        assert.ok(routes >= 10);
        assert.equal(cam.path('shooting/settings'), '/ccapi/ver100/shooting/settings');
        assert.equal(cam.supports('shooting/liveview/flip'), true);
        assert.equal(cam.supports('shooting/control/zoom'), false);

        const status = await cam.status();
        assert.equal(status.model, 'Canon EOS M50m2');
        assert.equal(status.mode, 'av');
        assert.equal(status.battery, 'high');
        assert.equal(status.settings.av.value, 'f5.6');
        assert.ok(status.settings.iso.options.includes('400'));
        assert.equal(status.settings.wbshift, undefined, 'les réglages composés ne sont pas exposés');

        assert.equal(await cam.setSetting('AV', '8'), 'f8.0');
        assert.equal(mock.state.settings.av.value, 'f8.0');
        assert.equal(await cam.setSetting('iso', 'ISO 800'), '800');

        await assert.rejects(cam.setSetting('iso', '123'), (e: unknown) => {
          assert.ok(e instanceof CcapiError);
          assert.match(e.message, /Valeurs possibles : auto, 100/);
          return true;
        });
        await assert.rejects(cam.setSetting('tv', '1/250'), /pas modifiable dans le mode actuel/);
        await assert.rejects(cam.setSetting('inconnu', 'x'), /Not Found/);
        await assert.rejects(cam.setSetting('afoperation', 'servo'), /Method Not Allowed/);

        // Toutes les fonctions dont l'app dépend figurent dans la table du M50 Mark II.
        for (const route of [
          'deviceinformation',
          'devicestatus/battery',
          'devicestatus/lens',
          'contents',
          'shooting/settings',
          'shooting/control/shutterbutton',
          'shooting/control/af',
          'shooting/control/drivefocus',
          'shooting/control/recbutton',
          'shooting/control/moviemode',
          'shooting/liveview',
          'shooting/liveview/flip',
          'shooting/liveview/flipdetail',
          'shooting/liveview/afframeposition',
          'event/polling',
        ]) {
          assert.equal(cam.supports(route), true, route);
        }
      } finally {
        await mock.close();
      }
    },
  ],
  [
    'ccapi : déclenchement avec boîtier occupé, live view, dernière photo',
    async () => {
      const mock = createMockCamera({ busyShots: 2 });
      const port = await mock.listen(0, '127.0.0.1');
      try {
        const cam = new Ccapi(`http://127.0.0.1:${port}/`);
        await cam.connect();

        // Avant tout déclenchement : la dernière photo vient du parcours de la carte.
        const before = await cam.lastPhoto();
        assert.equal(before?.path, '/ccapi/ver100/contents/sd/100CANON/IMG_0001.JPG');

        await cam.shoot(true);
        assert.equal(mock.state.shots, 1, 'un seul déclenchement malgré deux réponses 503');
        await cam.shoot(false);

        // Après : elle vient des événements du boîtier.
        const after = await cam.lastPhoto();
        assert.equal(after?.path, '/ccapi/ver100/contents/sd/100CANON/IMG_0003.JPG');
        assert.ok(after?.base64.startsWith('/9j/'), 'JPEG attendu');

        await assert.rejects(cam.liveViewFrame(), /Live view not started/);
        const live = new LiveView(cam, 20);
        const seen: string[] = [];
        live.subscribe((f) => seen.push(f));
        await live.start();
        await sleep(200);
        live.stop();
        assert.ok(seen.length >= 2, 'la boucle de live view livre des images');
        assert.ok(seen[0].startsWith('/9j/'));
        assert.ok((await live.frame()).startsWith('/9j/'));

        await cam.driveFocus('near', 2);
        assert.deepEqual(mock.state.focus, ['near2']);
        // Le boîtier refuse d'enregistrer hors mode vidéo : le client l'active d'abord.
        await cam.record('start');
        assert.equal(mock.state.movieMode, true);
        assert.equal(mock.state.recording, true);
        await cam.record('stop');
        assert.equal(mock.state.recording, false);
      } finally {
        await mock.close();
      }
    },
  ],
  [
    'ccapi : une mise au point ratée ne déclenche pas de nouvelles tentatives',
    async () => {
      const mock = createMockCamera({ outOfFocus: true });
      const port = await mock.listen(0, '127.0.0.1');
      try {
        const cam = new Ccapi('127.0.0.1', port);
        await assert.rejects(cam.shoot(true), /Mise au point impossible, photo non prise \(Out of focus\)/);
        assert.equal(mock.state.shutterAttempts, 1);
        assert.equal(mock.state.shots, 0);
      } finally {
        await mock.close();
      }
    },
  ],
  [
    'live view : lecture des informations au format Canon, même avec un JSON approximatif',
    async () => {
      // Exemple de la référence Canon, virgules manquantes comprises.
      const doc =
        '{"liveviewdata":{"afframe":[{"status":2,"select":1,"x":1193,"y":884,"width":932,"height":700}]' +
        '"image":{"positionx":0,"positiony":320,"positionwidth":6264,"positionheight":3515,"sizex":6264,"sizey":4155,}' +
        '"visible":{"positionx":0,"positiony":320,"positionwidth":6264,"positionheight":3515,}}}';
      const body = Buffer.from(doc);
      const head = Buffer.alloc(7);
      head[0] = 0xff;
      head[2] = 0x01;
      head.writeUInt32BE(body.length, 3);
      const info = parseLiveViewInfo(new Uint8Array(Buffer.concat([head, body, Buffer.from([0xff, 0xff])])));
      assert.deepEqual(info?.image, { x: 0, y: 320, width: 6264, height: 3515 });
      assert.deepEqual(info?.frames, [{ x: 1193, y: 884, width: 932, height: 700, selected: true, focus: 'failed' }]);
      assert.equal(parseLiveViewInfo(new Uint8Array([0xff, 0x00, 0x01])), null);
    },
  ],
  [
    'mise au point sur un sujet : collimateur placé, autofocus, verdict',
    async () => {
      const mock = createMockCamera();
      const port = await mock.listen(0, '127.0.0.1');
      try {
        const cam = new Ccapi('127.0.0.1', port);
        await cam.connect();
        const live = new LiveView(cam);
        await cam.startLiveView();

        assert.deepEqual(await cam.setAfPoint(0.25, 0.75), { x: 1500, y: 3000 });
        assert.deepEqual(mock.state.afPoint, { x: 1500, y: 3000 });
        assert.deepEqual(await cam.setAfPoint(-3, 9), { x: 0, y: 4000 }, 'coordonnées bornées à l’image');

        const out = await executeTool('focus_on_point', { x: 0.8, y: 0.4 }, { cam, live, auto: noAuto });
        assert.deepEqual(mock.state.afPoint, { x: 4800, y: 1600 });
        assert.equal(mock.state.afDone, true);
        assert.match(String(out), /80 % en largeur et 40 % en hauteur ; mise au point confirmée/);
        assert.equal(mock.state.afActive, false, "l'autofocus est arrêté après usage");
        // Les réglages restent modifiables après une mise au point (bug vu sur le vrai boîtier).
        assert.equal(await cam.setSetting('iso', '400'), '400');

        const info = await cam.liveViewInfo();
        assert.equal(info.frames[0].focus, 'ok');
        assert.equal(info.frames[0].x, 4500);
      } finally {
        await mock.close();
      }
    },
  ],
  [
    'ccapi : un autofocus resté actif est relâché avant de changer un réglage',
    async () => {
      const mock = createMockCamera();
      const port = await mock.listen(0, '127.0.0.1');
      try {
        const cam = new Ccapi('127.0.0.1', port);
        await cam.connect();
        mock.state.afActive = true; // état laissé par une ancienne version de l'app
        assert.equal(await cam.setSetting('iso', '800'), '800');
        assert.equal(mock.state.afActive, false);
        assert.equal(mock.state.settings.iso.value, '800');

        const all = await cam.allSettings();
        const names = all.map((e) => e.name);
        assert.ok(names.includes('afmethod') && names.includes('wb') && names.includes('shootingmodedial'));
        assert.ok(!names.includes('wbshift'), 'réglages composés exclus');
        assert.deepEqual(all.find((e) => e.name === 'shootingmodedial')?.options, []);
      } finally {
        await mock.close();
      }
    },
  ],
  [
    'ccapi : boîtier injoignable',
    async () => {
      const cam = new Ccapi('127.0.0.1', 9, undefined, 500);
      await assert.rejects(cam.connect(), /boîtier/);
    },
  ],
  [
    'agent : commande en langage naturel, outils, images dans le contexte',
    async () => {
      const mock = createMockCamera();
      const port = await mock.listen(0, '127.0.0.1');
      const llm = await fakeLlm([
        turn(use('t1', 'get_camera_status')),
        turn(use('t2', 'set_setting', { name: 'iso', value: '400' }), use('t3', 'set_setting', { name: 'tv', value: '1/320' })),
        turn(use('t4', 'take_photo', { count: 2 })),
        turn(use('t5', 'look_live_view')),
        turn(use('t6', 'look_live_view')),
        turn(use('t7', 'review_last_photo')),
        turn({ type: 'text', text: 'Deux photos à ISO 400.' }),
      ]);
      try {
        const cam = new Ccapi('127.0.0.1', port);
        await cam.connect();
        const live = new LiveView(cam);
        const actions: string[] = [];
        const events: string[] = [];
        const agent = new Agent(llm.config, { cam, live, auto: noAuto, onAction: (k, d) => actions.push(`${k}:${d}`) });

        const reply = await agent.send('Passe à ISO 400 et prends deux photos', (e) =>
          events.push(e.type === 'tool' ? e.name : `erreur:${e.name}`),
        );
        assert.equal(reply, 'Deux photos à ISO 400.');
        assert.equal(mock.state.settings.iso.value, '400');
        assert.equal(mock.state.shots, 2);
        assert.deepEqual(actions, ['setting:iso = 400', 'shot:photo 1/2', 'shot:photo 2/2']);
        assert.ok(events.includes('erreur:set_setting'), "l'échec du réglage tv est signalé");

        const first = llm.received[0];
        assert.equal(first.headers['x-api-key'], 'cle-de-test');
        assert.equal(first.headers['anthropic-version'], '2023-06-01');
        assert.equal(first.body.model, 'modele-de-test');
        assert.ok((first.body.tools ?? []).some((t) => t.name === 'start_auto_mode'));

        // Le résultat de get_camera_status donne les valeurs possibles au modèle.
        const second = llm.received[1].body.messages[2].content as ContentBlock[];
        assert.equal(second[0].type, 'tool_result');
        const statusText = (second[0] as Extract<ContentBlock, { type: 'tool_result' }>).content as string;
        assert.match(statusText, /"valeurs_possibles":\["auto","100"/);

        // Le réglage refusé revient en erreur avec la liste des valeurs acceptées.
        const third = llm.received[2].body.messages[4].content as ContentBlock[];
        const failed = third[1] as Extract<ContentBlock, { type: 'tool_result' }>;
        assert.equal(failed.is_error, true);
        assert.match(String(failed.content), /Valeurs possibles/);

        // Trois images demandées, deux seulement gardées dans le contexte.
        const last = llm.received[llm.received.length - 1].body.messages;
        assert.equal(imagesIn(last), 2);
        assert.equal(llm.received.length, 7);
      } finally {
        await llm.close();
        await mock.close();
      }
    },
  ],
  [
    "agent : une erreur de l'IA ne corrompt pas l'historique",
    async () => {
      const mock = createMockCamera();
      const port = await mock.listen(0, '127.0.0.1');
      const llm = await fakeLlm([
        turn(use('t1', 'take_photo')),
        { status: 401, error: 'invalid x-api-key' },
        turn({ type: 'text', text: 'OK.' }),
      ]);
      try {
        const cam = new Ccapi('127.0.0.1', port);
        const agent = new Agent(llm.config, { cam, live: new LiveView(cam), auto: noAuto });
        await assert.rejects(agent.send('Photo'), /invalid x-api-key/);
        assert.equal(await agent.send('Encore'), 'OK.');
        const messages = llm.received[2].body.messages;
        assert.equal(messages.length, 1, "le tour interrompu a été retiré de l'historique");
        assert.equal(messages[0].content, 'Encore');
      } finally {
        await llm.close();
        await mock.close();
      }
    },
  ],
  [
    'mode auto : attend, règle, déclenche, puis s’arrête au quota',
    async () => {
      const mock = createMockCamera();
      const port = await mock.listen(0, '127.0.0.1');
      const llm = await fakeLlm([
        turn(use('a1', 'wait', { reason: 'personne dans le cadre' })),
        turn(use('a2', 'adjust', { name: 'iso', value: '1600', reason: 'image trop sombre' })),
        turn(use('a3', 'adjust', { name: 'iso', value: '999', reason: 'valeur invalide' })),
        turn(use('a4', 'shoot', { reason: 'sourire' })),
        turn(use('a5', 'shoot', { reason: 'second sourire' })),
        turn(use('a6', 'shoot', { reason: 'ne doit jamais être joué' })),
      ]);
      try {
        const cam = new Ccapi('127.0.0.1', port);
        await cam.connect();
        const live = new LiveView(cam);
        const states: AutoState[] = [];
        const actions: string[] = [];
        const auto = new Autopilot(
          llm.config,
          cam,
          live,
          () => ({ intervalS: 1, maxShots: 5, maxMinutes: 1 }),
          (s) => states.push(s),
          (k, d) => actions.push(`${k}:${d}`),
        );
        const started = auto.start('Déclenche quand quelqu’un sourit', { maxShots: 2, intervalS: 1 });
        assert.match(started, /arrêt après 2 photos/);
        assert.match(auto.describe(), /^actif/);

        const deadline = Date.now() + 15000;
        while (auto.current.running && Date.now() < deadline) await sleep(50);

        assert.equal(auto.current.running, false);
        assert.equal(auto.current.shots, 2);
        assert.equal(mock.state.shots, 2);
        assert.equal(mock.state.settings.iso.value, '1600');
        assert.match(auto.current.note, /Terminé : 2 photos/);
        assert.equal(llm.received.length, 5, 'aucun appel après le quota');
        assert.ok(states.some((s) => /Réglage refusé/.test(s.note)), 'un réglage invalide est noté sans arrêter le mode');
        assert.equal(actions.filter((a) => a.startsWith('shot:')).length, 2);

        const req = llm.received[3].body;
        assert.deepEqual(req.tool_choice, { type: 'any' });
        assert.equal(imagesIn(req.messages), 1);
        assert.match(req.system, /Consigne : Déclenche quand quelqu’un sourit/);
        assert.match(req.system, /iso = 1600/, 'les réglages sont relus après un changement');
        assert.match(req.system, /personne dans le cadre/, 'le journal est transmis');
        assert.equal(auto.stop(), "Le mode auto n'était pas actif.");
      } finally {
        await llm.close();
        await mock.close();
      }
    },
  ],
  [
    "mode auto : arrêt manuel et arrêt sur erreurs répétées de l'IA",
    async () => {
      const mock = createMockCamera();
      const port = await mock.listen(0, '127.0.0.1');
      const llm = await fakeLlm(Array.from({ length: 10 }, () => ({ status: 401, error: 'invalid x-api-key' })));
      try {
        const cam = new Ccapi('127.0.0.1', port);
        const auto = new Autopilot(llm.config, cam, new LiveView(cam), () => ({ intervalS: 1, maxShots: 3, maxMinutes: 1 }), () => undefined);
        auto.start('Surveille');
        const deadline = Date.now() + 15000;
        while (auto.current.running && Date.now() < deadline) await sleep(50);
        assert.equal(auto.current.running, false);
        assert.match(auto.current.note, /erreurs répétées.*invalid x-api-key/);
        assert.equal(mock.state.shots, 0);

        auto.start('Surveille encore');
        assert.match(auto.stop(), /arrêté après 0 photo/);
        assert.equal(auto.current.running, false);
      } finally {
        await llm.close();
        await mock.close();
      }
    },
  ],
];

async function main() {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok    ${name}`);
    } catch (e) {
      failed++;
      console.log(`ÉCHEC ${name}`);
      console.log(e);
    }
  }
  console.log(failed === 0 ? `\n${tests.length} tests réussis.` : `\n${failed} test(s) en échec sur ${tests.length}.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
