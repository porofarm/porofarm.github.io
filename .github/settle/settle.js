// 시즌 최종 정산 (서버 쪽): 끝난 시즌 순위에 있는 모든 유저의 계정 기록(saves/{uid})을 읽어,
// 게임 코드 자신의 정산(s1Finalize)으로 가방·창고 물건을 23:59 시세로 골드로 바꾼 최종 점수를 순위에 씀.
// 게임을 켜 두지 않은 사람도 똑같이 정산됨. 게임이 이미 스스로 정산해서 올린 사람(final:true)은 건드리지 않음.
// 사용: node settle.js --html index.html --sid 2971 [--dry saves.json] [--out result.json] [--readonly]
//   --readonly: 실제 서버를 읽어 계산만 하고 쓰지 않음 (미리 연습용)
//   --dry: Firestore 대신 {uid:{json, rank:{name,gold,final}}} 파일로 계산만 함 (시험용)
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const arg = k => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const KST = 9 * 3600e3, DAY = 864e5;
const sid = Number(arg('sid'));
if (!Number.isInteger(sid) || sid < 2971) throw new Error('--sid 가 이상해요');
const endAt = (sid + 1) * 7 * DAY - 3 * DAY - KST - 60e3;     // 일요일 23:59 KST (게임의 seasonEndAt 과 같음)
const at = endAt + 1000;                                        // 23:59:01 — 시세는 23:59 구간 그대로

function makeGame(htmlPath) {
  let h = fs.readFileSync(htmlPath, 'utf8');
  h = h.replace(/(^|[^_a-zA-Z0-9.$])import\(/g, '$1__noImport(');           // 서버 연결 끔
  const tail = '})();\n</script>', i = h.lastIndexOf(tail);
  if (i < 0) throw new Error('게임 코드 끝을 못 찾았어요');
  h = h.slice(0, i) + 'window.__ev=s=>eval(s);\n' + h.slice(i);
  const vc = new VirtualConsole(); vc.on('error', () => {}); vc.on('jsdomError', () => {}); vc.on('warn', () => {});
  const dom = new JSDOM(h, { url: 'https://porofarm.github.io/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      const RD = w.Date; class FD extends RD { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } }
      FD.UTC = RD.UTC; FD.parse = RD.parse; w.Date = FD;
      const noop = () => {}; const stub = new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 0 }) : (k === 'getImageData' || k === 'createImageData') ? (x, y, ww = 1, hh = 1) => ({ data: new Uint8ClampedArray(Math.max(1, ww * hh) * 4), width: ww, height: hh }) : k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern' ? () => ({ addColorStop: noop }) : noop, set: () => true });
      w.HTMLCanvasElement.prototype.getContext = () => stub; w.HTMLCanvasElement.prototype.toDataURL = () => 'data:,';
      w.ImageData = class { constructor(a, b, c) { if (typeof a === 'number') { this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4); } else { this.data = a; this.width = b; this.height = c; } } };
      w.Path2D = class { addPath() {} moveTo() {} lineTo() {} rect() {} arc() {} closePath() {} };
      w.matchMedia = () => ({ matches: false, addListener: noop, removeListener: noop, addEventListener: noop, removeEventListener: noop });
      w.scrollTo = noop; w.Element.prototype.scrollIntoView = noop;
      w.fetch = () => w.Promise.reject(new w.Error('offline')); w.WebSocket = function () { throw new w.Error('offline'); };
      w.XMLHttpRequest = function () { throw new w.Error('offline'); }; w.navigator.sendBeacon = () => false;
      w.__noImport = () => w.Promise.reject(new w.Error('offline')); w.alert = noop; w.confirm = () => false; w.prompt = () => null;
    } });
  if (typeof dom.window.__ev !== 'function') throw new Error('게임을 못 띄웠어요');
  return dom.window;
}

// 한 사람 정산: 이미 그 시즌 정산이 들어 있으면 그 값, 아니면 게임 코드로 계산
function settleOne(w, json) {
  let s; try { s = JSON.parse(json); } catch (_) { return { skip: '기록을 못 읽음' }; }
  const f = s && s.s1fin;
  if (f && Number.isFinite(f.gold) && (f.sid === undefined ? sid === 2971 : f.sid === sid)) return { gold: Math.floor(f.gold), items: Math.floor(f.items || 0), how: '게임이 이미 정산' };
  if (!s || !s.created || Number(s.season) !== sid) return { skip: `다른 시즌 기록(${s && s.season})` };
  const r = JSON.parse(w.__ev(`(()=>{localStorage.setItem(SAVE_KEY,${JSON.stringify(json)});state=load();state.s1fin=null;
    const ok=s1Finalize();const f=state.s1fin;localStorage.removeItem(SAVE_KEY);return JSON.stringify(ok&&f?{gold:f.gold,items:f.items}:{fail:1})})()`));
  if (r.fail) return { skip: '정산 계산 실패' };
  return { gold: Math.floor(r.gold), items: Math.floor(r.items), how: '서버 정산' };
}

(async () => {
  const w = makeGame(arg('html') || 'index.html');
  const out = [];
  if (arg('dry')) {
    const data = JSON.parse(fs.readFileSync(arg('dry'), 'utf8'));
    for (const [uid, v] of Object.entries(data)) {
      if (v.rank && v.rank.final) { out.push({ uid, name: v.rank.name, gold: v.rank.gold, how: '이미 최종(건드리지 않음)' }); continue; }
      out.push({ uid, name: v.rank && v.rank.name, before: v.rank && v.rank.gold, ...(v.json ? settleOne(w, v.json) : { skip: '계정 기록 없음' }) });
    }
  } else {
    const admin = require('firebase-admin');
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SA)) });
    const db = admin.firestore();
    const ps = await db.collection('seasons').doc(String(sid)).collection('players').get();
    for (const d of ps.docs) {
      const p = d.data() || {};
      if (p.final) { out.push({ uid: d.id, name: p.name, gold: p.gold, how: '이미 최종(건드리지 않음)' }); continue; }
      const sv = await db.collection('saves').doc(d.id).get();
      const json = sv.exists && typeof sv.data().json === 'string' ? sv.data().json : null;
      const r = json ? settleOne(w, json) : { skip: '계정 기록 없음' };
      out.push({ uid: d.id, name: p.name, before: p.gold, ...r });
      if (r.skip || process.argv.includes('--readonly')) continue;
      // 다시 읽어서, 그 사이 게임이 스스로 최종 점수를 올렸으면 덮어쓰지 않음
      await db.runTransaction(async t => { const cur = await t.get(d.ref); if (cur.exists && cur.data().final) return;
        t.set(d.ref, { gold: r.gold, final: true, settledBy: 'server', items: r.items, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true }); });
    }
  }
  out.sort((a, b) => (b.gold || 0) - (a.gold || 0));
  for (const o of out) console.log(`${String(o.name || '?').padEnd(12)} ${o.skip ? '건너뜀: ' + o.skip : `${o.before ?? ''} → ${o.gold} (물건 ${o.items ?? '-'}, ${o.how})`}`);
  console.log(`시즌 ${sid - 2970} 정산: ${out.filter(o => !o.skip).length}명 / 전체 ${out.length}명`);
  if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify(out, null, 1));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
