import type { BookmarkRecord } from '../lib/offline-db';
import { compileReplayTimeline, type ReplaySnapshot } from './replay-engine';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface OfflineReplayDocMeta {
  id: string;
  kind: string;
  title: string;
  imageSrc?: string; // relative path inside ZIP or data URL
  initialText?: string;
  initialTableRows?: string[][];
}

/**
 * Generates a 100% self-contained, zero-dependency offline `Step-by-Step-Replay.html`
 * that plays back Whiteboard, Images, PDFs, Code + Outputs, Comments, and Bookmarks
 * forever with zero internet connection.
 */
export function buildOfflineReplayHtml(
  snapshot: ReplaySnapshot,
  docsMeta: OfflineReplayDocMeta[],
  bookmarks: BookmarkRecord[] = [],
  audioRelPath?: string
): string {
  const timeline = compileReplayTimeline(snapshot, bookmarks, {
    skipPauses: true,
    filterDocId: null,
  });

  const payload = {
    roomTitle: snapshot.roomTitle,
    docs: docsMeta,
    docEdits: snapshot.docEdits ?? {},
    events: timeline.events.map((ev) => ({
      i: ev.index,
      t: ev.type,
      d: ev.docId,
      p: ev.page,
      ms: ev.virtualMs,
      dur: ev.durationMs,
      op: ev.op ? { id: ev.op.opId, k: ev.op.kind, pl: ev.op.payload } : undefined,
      ed: ev.editPayload,
      cm: ev.comment,
    })),
    chapters: timeline.chapters.map((ch) => ({
      l: ch.label,
      k: ch.kind,
      ms: ch.virtualMs,
      i: ch.eventIndex,
    })),
    totalMs: timeline.totalDurationMs,
    initDoc: timeline.initialDocId,
    initPage: timeline.initialPage,
  };

  const safeJson = JSON.stringify(payload).replace(/<\//g, '<\\/');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(snapshot.roomTitle)} — Step-by-Step Replay</title>
  <style>
    :root { --bg:#F8F7F4; --card:#FFFFFF; --text:#18181B; --muted:#71717A; --border:#E2DFD7; --accent:#2563EB; --code:#F8F7F4; }
    [data-theme="dark"] { --bg:#0F0F12; --card:#141417; --text:#F4F4F5; --muted:#A1A1AA; --border:#27272A; --accent:#3B82F6; --code:#1B1B20; }
    * { box-sizing: border-box; }
    body { margin:0; font-family:Inter,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); height:100vh; display:flex; flex-direction:column; overflow:hidden; }
    header { height:48px; flex-shrink:0; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:0 16px; background:var(--card); border-bottom:1px solid var(--border); }
    .title { font-weight:700; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .badge { font-size:11px; font-weight:600; padding:3px 10px; border-radius:999px; background:rgba(37,99,235,0.12); color:var(--accent); white-space:nowrap; }
    .hdr-right { display:flex; align-items:center; gap:8px; }
    .btn { border:1px solid var(--border); background:var(--card); color:var(--text); border-radius:8px; padding:5px 10px; font-size:12px; font-weight:600; cursor:pointer; }
    .btn:hover { opacity:0.88; }
    .btn-primary { background:var(--accent); border-color:var(--accent); color:#fff; }
    main { flex:1; min-height:0; display:flex; align-items:center; justify-content:center; padding:14px; overflow:auto; position:relative; }
    .stage-wrap { position:relative; width:100%; max-width:960px; height:100%; display:flex; flex-direction:column; align-items:center; justify-content:center; }
    .wb { position:relative; width:100%; aspect-ratio:16/10; max-height:100%; background:var(--card); border:1px solid var(--border); border-radius:14px; overflow:hidden; background-image:radial-gradient(rgba(128,128,128,0.22) 1px, transparent 1px); background-size:24px 24px; }
    .img-wrap { position:relative; display:inline-block; max-width:100%; max-height:100%; border:1px solid var(--border); border-radius:14px; overflow:hidden; background:var(--card); }
    .img-wrap img { display:block; max-height:72vh; max-width:100%; width:auto; }
    .code-card { width:100%; height:100%; display:flex; flex-direction:column; background:var(--card); border:1px solid var(--border); border-radius:14px; overflow:hidden; }
    .code-hdr { display:flex; align-items:center; justify-content:space-between; padding:8px 12px; border-bottom:1px solid var(--border); background:var(--code); font-size:12px; font-weight:600; }
    .code-scroll { flex:1; overflow:auto; padding:12px; }
    .code-stage { position:relative; width:880px; max-width:100%; margin:0 auto; }
    .code-flex { display:flex; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:13px; line-height:22px; }
    .gutter { width:44px; text-align:right; padding-right:8px; color:var(--muted); border-right:1px solid var(--border); user-select:none; }
    pre.code-body { margin:0; padding-left:12px; white-space:pre; flex:1; }
    table.csv-tbl { width:100%; border-collapse:collapse; font-size:12px; }
    table.csv-tbl th, table.csv-tbl td { border:1px solid var(--border); padding:5px 8px; text-align:left; white-space:nowrap; }
    table.csv-tbl th { background:var(--code); font-weight:700; }
    .output { width:880px; max-width:100%; margin:14px auto 0; padding:10px 12px; border-radius:10px; border:1px solid rgba(16,185,129,0.35); background:rgba(16,185,129,0.08); font-family:ui-monospace,monospace; font-size:12px; }
    .output-lbl { font-family:Inter,sans-serif; font-size:11px; font-weight:700; color:#059669; margin-bottom:4px; }
    .pdf-note { position:absolute; top:10px; left:12px; font-size:11px; color:var(--muted); background:var(--card); border:1px solid var(--border); padding:3px 8px; border-radius:6px; z-index:2; }
    canvas.ink { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
    .comment-pop { position:absolute; bottom:12px; left:14px; max-width:340px; padding:10px 12px; border-radius:12px; border:1px solid rgba(37,99,235,0.35); background:var(--card); box-shadow:0 8px 24px rgba(0,0,0,0.14); font-size:12px; z-index:5; }
    .comment-pop strong { color:var(--accent); display:block; margin-bottom:2px; }
    footer { flex-shrink:0; background:var(--card); border-top:1px solid var(--border); padding:10px 16px; }
    .chapters { display:flex; gap:6px; overflow-x:auto; padding-bottom:6px; margin-bottom:6px; }
    .ch-pill { flex-shrink:0; border:1px solid var(--border); background:var(--code); color:var(--muted); border-radius:999px; padding:3px 10px; font-size:11px; font-weight:600; cursor:pointer; max-width:170px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .ch-pill.active { background:var(--accent); border-color:var(--accent); color:#fff; }
    input[type="range"] { width:100%; cursor:pointer; accent-color:var(--accent); }
    .controls { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-top:6px; }
    .ctrl-grp { display:flex; align-items:center; gap:6px; }
    .clock { font-family:ui-monospace,monospace; font-size:11px; color:var(--muted); margin-left:6px; }
    .speeds { display:flex; border:1px solid var(--border); border-radius:8px; padding:2px; }
    .spd { border:none; background:transparent; color:var(--muted); font-size:11px; font-weight:700; padding:3px 7px; border-radius:6px; cursor:pointer; }
    .spd.active { background:var(--accent); color:#fff; }
  </style>
</head>
<body>
  <header>
    <div style="display:flex;align-items:center;gap:10px;min-width:0;">
      <span class="title">${escapeHtml(snapshot.roomTitle)} — Replay</span>
      <span id="docBadge" class="badge">Whiteboard</span>
    </div>
    <div class="hdr-right">
      <button id="themeBtn" class="btn">Dark</button>
    </div>
  </header>
  <main>
    <div id="stageWrap" class="stage-wrap"></div>
    <div id="commentPop" class="comment-pop" style="display:none;"></div>
  </main>
  <footer>
    ${audioRelPath ? `<audio id="replayAudio" src="${escapeHtml(audioRelPath)}" preload="auto" style="display:none;"></audio>` : ''}
    <div id="chapters" class="chapters"></div>
    <input id="scrubber" type="range" min="0" max="1" value="0" />
    <div class="controls">
      <div class="ctrl-grp">
        <button id="prevBtn" class="btn" title="Previous step (Left Arrow)">⏮</button>
        <button id="playBtn" class="btn btn-primary" title="Play / Pause (Space)">▶ Play</button>
        <button id="nextBtn" class="btn" title="Next step (Right Arrow)">⏭</button>
        <span id="clock" class="clock">0:00 / 0:00</span>
      </div>
      <div id="speeds" class="speeds"></div>
    </div>
  </footer>
  <script>
  (function(){
    var DATA = ${safeJson};
    var docsById = {};
    DATA.docs.forEach(function(d){ docsById[d.id] = d; });
    var currentMs = 0, playing = false, speed = 1, dark = false, lastStageKey = '', rafId = 0, lastTs = 0;

    var stageWrap = document.getElementById('stageWrap');
    var docBadge = document.getElementById('docBadge');
    var commentPop = document.getElementById('commentPop');
    var chaptersEl = document.getElementById('chapters');
    var scrubber = document.getElementById('scrubber');
    var playBtn = document.getElementById('playBtn');
    var prevBtn = document.getElementById('prevBtn');
    var nextBtn = document.getElementById('nextBtn');
    var clockEl = document.getElementById('clock');
    var speedsEl = document.getElementById('speeds');
    var themeBtn = document.getElementById('themeBtn');
    var audioEl = document.getElementById('replayAudio');
    scrubber.max = Math.max(1, DATA.totalMs);
    if (audioEl) {
      audioEl.addEventListener('loadedmetadata', function(){
        if (isFinite(audioEl.duration) && audioEl.duration > 0) {
          DATA.totalMs = Math.max(DATA.totalMs, Math.round(audioEl.duration * 1000));
          scrubber.max = Math.max(1, DATA.totalMs);
          render();
        }
      });
    }

    function fmt(ms){ var s=Math.max(0,Math.floor(ms/1000)); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
    function esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

    [0.5,1,1.5,2,4].forEach(function(sp){
      var b = document.createElement('button');
      b.className = 'spd' + (sp===1 ? ' active' : '');
      b.textContent = sp + 'x';
      b.onclick = function(){
        speed = sp;
        if (audioEl) audioEl.playbackRate = sp;
        Array.from(speedsEl.children).forEach(function(c){ c.classList.remove('active'); });
        b.classList.add('active');
      };
      speedsEl.appendChild(b);
    });

    DATA.chapters.forEach(function(ch){
      var b = document.createElement('button');
      b.className = 'ch-pill';
      b.textContent = ch.l;
      b.dataset.idx = String(ch.i);
      b.onclick = function(){ currentMs = ch.ms; render(); };
      chaptersEl.appendChild(b);
    });

    themeBtn.onclick = function(){
      dark = !dark;
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
      themeBtn.textContent = dark ? 'Light' : 'Dark';
      render();
    };

    function findCursor(ms){
      var evs = DATA.events, lo = 0, hi = evs.length - 1, ans = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (evs[mid].ms <= ms) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
      }
      return ans;
    }

    function adaptCol(c){
      var col = c || '#18181B';
      if (!dark) return col;
      var l = col.toLowerCase();
      return (l==='#18181b'||l==='#000000'||l==='#111827') ? '#F4F4F5' : col;
    }

    function drawOps(canvas, ops, anim){
      var parent = canvas.parentElement;
      if (!parent) return;
      var r = parent.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var tw = Math.round(r.width * dpr), th = Math.round(r.height * dpr);
      if (canvas.width !== tw || canvas.height !== th) { canvas.width = tw; canvas.height = th; }
      var ctx = canvas.getContext('2d');
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, r.width, r.height);
      var sc = Math.max(0.5, Math.min(1.5, r.width / 900));

      function drawOne(op, prog){
        if (!op || !op.pl) return;
        var k = op.k, pl = op.pl;
        if (k === 'stroke' || k === 'highlighter') {
          var pts = pl.points;
          if (!Array.isArray(pts) || pts.length < 2) return;
          var count = prog < 1 ? Math.max(2, Math.ceil(pts.length * prog)) : pts.length;
          ctx.save();
          ctx.strokeStyle = adaptCol(pl.color);
          ctx.globalAlpha = k === 'highlighter' ? 0.34 : 1;
          ctx.lineWidth = (k === 'highlighter' ? (pl.size||4)*3 : (pl.size||4)) * sc;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(pts[0][0]*r.width, pts[0][1]*r.height);
          for (var i=1; i<count; i++) {
            var p0 = pts[i-1], p1 = pts[i];
            var mx = ((p0[0]+p1[0])/2)*r.width, my = ((p0[1]+p1[1])/2)*r.height;
            ctx.quadraticCurveTo(p0[0]*r.width, p0[1]*r.height, mx, my);
          }
          ctx.lineTo(pts[count-1][0]*r.width, pts[count-1][1]*r.height);
          ctx.stroke();
          ctx.restore();
        } else if (k === 'shape') {
          var x1=pl.x1*r.width, y1=pl.y1*r.height;
          var x2=(pl.x1+(pl.x2-pl.x1)*prog)*r.width, y2=(pl.y1+(pl.y2-pl.y1)*prog)*r.height;
          ctx.save();
          ctx.strokeStyle = adaptCol(pl.color);
          ctx.lineWidth = (pl.size||4)*sc;
          ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          if (pl.shape === 'rect') {
            ctx.strokeRect(Math.min(x1,x2), Math.min(y1,y2), Math.abs(x2-x1), Math.abs(y2-y1));
          } else if (pl.shape === 'circle') {
            ctx.beginPath();
            ctx.ellipse((x1+x2)/2, (y1+y2)/2, Math.max(1, Math.abs(x2-x1)/2), Math.max(1, Math.abs(y2-y1)/2), 0, 0, Math.PI*2);
            ctx.stroke();
          } else {
            ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke();
            if (pl.shape !== 'line' && prog > 0.75) {
              var ang = Math.atan2(y2-y1, x2-x1), hd = (10+(pl.size||4))*sc;
              ctx.beginPath();
              ctx.moveTo(x2-hd*Math.cos(ang-Math.PI/6), y2-hd*Math.sin(ang-Math.PI/6));
              ctx.lineTo(x2,y2);
              ctx.lineTo(x2-hd*Math.cos(ang+Math.PI/6), y2-hd*Math.sin(ang+Math.PI/6));
              ctx.stroke();
            }
          }
          ctx.restore();
        } else if (k === 'text' && pl.text) {
          var txt = prog < 1 ? pl.text.slice(0, Math.max(1, Math.ceil(pl.text.length*prog))) : pl.text;
          ctx.save();
          ctx.fillStyle = adaptCol(pl.color);
          ctx.font = '600 ' + Math.max(9, (pl.fontSize||18)*sc) + 'px Inter,system-ui,sans-serif';
          ctx.fillText(txt, pl.x*r.width, pl.y*r.height);
          ctx.restore();
        }
      }
      for (var j=0; j<ops.length; j++) drawOne(ops[j], 1);
      if (anim) drawOne(anim.op, anim.prog);
      ctx.restore();
    }

    function clamp01(v){ return Math.min(1, Math.max(0, v)); }

    function resolveOps(rawOps){
      var map = new Map();
      var order = [];
      for (var i=0; i<rawOps.length; i++) {
        var o = rawOps[i];
        var pl = o.pl || {};
        if (o.k === 'stroke' || o.k === 'highlighter' || o.k === 'shape' || o.k === 'text') {
          var id = o.id || ('op_' + i);
          if (!map.has(id)) order.push(id);
          map.set(id, { id: id, k: o.k, pl: JSON.parse(JSON.stringify(pl)) });
        } else if (o.k === 'erase' && Array.isArray(pl.targetOpIds)) {
          for (var j=0; j<pl.targetOpIds.length; j++) map.delete(pl.targetOpIds[j]);
        } else if (o.k === 'move' && pl.targetOpId) {
          var t = map.get(pl.targetOpId);
          if (!t) continue;
          var dx = Number(pl.dx)||0, dy = Number(pl.dy)||0;
          if ((t.k === 'stroke' || t.k === 'highlighter') && Array.isArray(t.pl.points)) {
            t.pl.points = t.pl.points.map(function(pt){ return [clamp01((pt[0]||0)+dx), clamp01((pt[1]||0)+dy), pt[2]===undefined?0.5:pt[2]]; });
          } else if (t.k === 'shape') {
            t.pl.x1 = clamp01(t.pl.x1+dx); t.pl.y1 = clamp01(t.pl.y1+dy);
            t.pl.x2 = clamp01(t.pl.x2+dx); t.pl.y2 = clamp01(t.pl.y2+dy);
          } else if (t.k === 'text') {
            t.pl.x = clamp01(t.pl.x+dx); t.pl.y = clamp01(t.pl.y+dy);
          }
        } else if (o.k === 'edit_text' && pl.targetOpId) {
          var tt = map.get(pl.targetOpId);
          if (tt && tt.k === 'text') {
            if (typeof pl.text === 'string') tt.pl.text = pl.text;
            if (typeof pl.fontSize === 'number') tt.pl.fontSize = pl.fontSize;
            if (typeof pl.color === 'string') tt.pl.color = pl.color;
          }
        } else if (o.k === 'edit_style' && pl.targetOpId) {
          var ts = map.get(pl.targetOpId);
          if (ts) {
            if (typeof pl.size === 'number') ts.pl.size = pl.size;
            if (typeof pl.fontSize === 'number') ts.pl.fontSize = pl.fontSize;
            if (typeof pl.color === 'string') ts.pl.color = pl.color;
          }
        }
      }
      var out = [];
      for (var m=0; m<order.length; m++) {
        var item = map.get(order[m]);
        if (item) out.push(item);
      }
      return out;
    }

    function render(){
      var cur = findCursor(currentMs);
      var evs = DATA.events;
      var activeDocId = cur >= 0 ? evs[cur].d : DATA.initDoc;
      var activePage = cur >= 0 ? evs[cur].p : DATA.initPage;
      var doc = docsById[activeDocId] || DATA.docs[0] || { id:'wb-default', kind:'whiteboard', title:'Whiteboard' };

      docBadge.textContent = (doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title) + (doc.kind === 'pdf' ? ' · p.' + activePage : '');
      scrubber.value = String(Math.min(currentMs, DATA.totalMs));
      clockEl.textContent = fmt(currentMs) + ' / ' + fmt(DATA.totalMs) + '  ·  Step ' + Math.max(0, cur+1) + '/' + evs.length;

      var rawOps = [], anim = null, codeState = null, activeCm = null;
      for (var i=0; i<=cur; i++) {
        var e = evs[i];
        if (e.d === activeDocId && (e.t === 'doc_edit' || e.t === 'code_run') && e.ed) {
          codeState = Object.assign({}, codeState || {}, e.ed);
        }
        if (e.t === 'comment' && e.cm && currentMs - e.ms <= 3600) activeCm = e.cm;
        if (e.t === 'op' && e.op && e.d === activeDocId && e.p === activePage) {
          if (e.op.k === 'clear') { rawOps = []; anim = null; }
          else if (
            i === cur &&
            e.dur > 0 &&
            currentMs < e.ms + e.dur &&
            (e.op.k === 'stroke' || e.op.k === 'highlighter' || e.op.k === 'shape' || e.op.k === 'text')
          ) {
            anim = { op: e.op, prog: Math.min(1, Math.max(0.05, (currentMs - e.ms) / e.dur)) };
          } else { rawOps.push(e.op); }
        }
      }
      var ops = resolveOps(rawOps);
      if (!codeState && DATA.docEdits[activeDocId]) codeState = DATA.docEdits[activeDocId];

      if (activeCm) {
        commentPop.style.display = 'block';
        commentPop.innerHTML = '<strong>' + esc(activeCm.author) + '</strong>' + esc(activeCm.body);
      } else {
        commentPop.style.display = 'none';
      }

      var chBtns = Array.from(chaptersEl.children);
      var activeChIdx = -1;
      chBtns.forEach(function(b, idx){ if (cur >= Number(b.dataset.idx)) activeChIdx = idx; });
      chBtns.forEach(function(b, idx){ b.classList.toggle('active', idx === activeChIdx); });

      var stageKey = doc.kind + ':' + doc.id + ':' + activePage + ':' + (codeState && codeState.textContent ? codeState.textContent.length : 0) + ':' + (codeState && codeState.tableRows ? codeState.tableRows.length : 0) + ':' + (codeState && codeState.runResult ? 1 : 0);
      if (stageKey !== lastStageKey) {
        lastStageKey = stageKey;
        if (doc.kind === 'image' && doc.imageSrc) {
          stageWrap.innerHTML = '<div class="img-wrap"><img src="' + esc(doc.imageSrc) + '" alt="' + esc(doc.title) + '" /><canvas class="ink"></canvas></div>';
          var imgEl = stageWrap.querySelector('img');
          if (imgEl) imgEl.onload = function(){ var c = stageWrap.querySelector('canvas.ink'); if (c) drawOps(c, ops, anim); };
        } else if (doc.kind === 'other') {
          var rows = (codeState && Array.isArray(codeState.tableRows) && codeState.tableRows.length) ? codeState.tableRows : (Array.isArray(doc.initialTableRows) ? doc.initialTableRows : null);
          var codeTxt = (codeState && typeof codeState.textContent === 'string') ? codeState.textContent : (typeof doc.initialText === 'string' ? doc.initialText : '');
          var bodyHtml = '';
          if (rows) {
            bodyHtml = '<table class="csv-tbl">' + rows.slice(0, 120).map(function(r, ri){
              return '<tr>' + r.map(function(c){ return ri===0 ? '<th>'+esc(c)+'</th>' : '<td>'+esc(c)+'</td>'; }).join('') + '</tr>';
            }).join('') + '</table>';
          } else if (codeTxt) {
            var lines = codeTxt.split('\\n');
            var gut = lines.map(function(_, idx){ return '<div>' + (idx+1) + '</div>'; }).join('');
            bodyHtml = '<div class="code-flex"><div class="gutter">' + gut + '</div><pre class="code-body">' + esc(codeTxt) + '</pre></div>';
          } else {
            bodyHtml = '<div style="padding:36px;text-align:center;color:var(--muted);font-size:12px;">Viewing ' + esc(doc.title) + '</div>';
          }
          var outHtml = '';
          if (codeState && codeState.runResult) {
            outHtml = '<div class="output"><div class="output-lbl">▶ Output (' + esc(codeState.runResult.runtimeLabel||'Runner') + ' · ' + codeState.runResult.durationMs + 'ms)</div><pre style="margin:0;white-space:pre-wrap;">' + esc((codeState.runResult.stdout||'') + (codeState.runResult.stderr ? '\\n'+codeState.runResult.stderr : '')) + '</pre></div>';
          }
          stageWrap.innerHTML = '<div class="code-card"><div class="code-hdr"><span>' + esc(doc.title) + '</span>' + (codeTxt ? '<button id="copyCodeBtn" class="btn">Copy Code</button>' : '') + '</div><div class="code-scroll"><div class="code-stage">' + bodyHtml + '<canvas class="ink"></canvas></div>' + outHtml + '</div></div>';
          var cpBtn = document.getElementById('copyCodeBtn');
          if (cpBtn) cpBtn.onclick = function(){ navigator.clipboard && navigator.clipboard.writeText(codeTxt); cpBtn.textContent = 'Copied!'; setTimeout(function(){ cpBtn.textContent = 'Copy Code'; }, 1500); };
        } else {
          var pdfBanner = doc.kind === 'pdf' ? '<div class="pdf-note">' + esc(doc.title) + ' · Page ' + activePage + ' (Full PDF in this folder)</div>' : '';
          stageWrap.innerHTML = '<div class="wb">' + pdfBanner + '<canvas class="ink"></canvas></div>';
        }
      }
      var canvas = stageWrap.querySelector('canvas.ink');
      if (canvas) drawOps(canvas, ops, anim);
    }

    function loop(now){
      if (!playing) { rafId = 0; return; }
      var dt = Math.min(80, Math.max(0, now - lastTs));
      lastTs = now;
      currentMs += dt * speed;
      if (currentMs >= DATA.totalMs) { currentMs = DATA.totalMs; playing = false; playBtn.textContent = '▶ Play'; }
      render();
      if (playing) rafId = requestAnimationFrame(loop);
    }

    function togglePlay(){
      if (!playing && currentMs >= DATA.totalMs) { currentMs = 0; if (audioEl) audioEl.currentTime = 0; }
      playing = !playing;
      playBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
      if (audioEl) {
        audioEl.playbackRate = speed;
        if (playing) {
          if (isFinite(audioEl.duration)) audioEl.currentTime = Math.min(currentMs / 1000, Math.max(0, audioEl.duration - 0.1));
          audioEl.play().catch(function(){});
        } else {
          audioEl.pause();
        }
      }
      if (playing) { lastTs = performance.now(); rafId = requestAnimationFrame(loop); }
    }

    function step(delta){
      playing = false; playBtn.textContent = '▶ Play';
      if (audioEl) audioEl.pause();
      var cur = findCursor(currentMs);
      var nxt = Math.min(DATA.events.length - 1, Math.max(0, cur + delta));
      if (DATA.events[nxt]) {
        currentMs = DATA.events[nxt].ms + DATA.events[nxt].dur;
        if (audioEl && isFinite(audioEl.duration)) audioEl.currentTime = Math.min(currentMs / 1000, Math.max(0, audioEl.duration - 0.1));
        render();
      }
    }

    playBtn.onclick = togglePlay;
    prevBtn.onclick = function(){ step(-1); };
    nextBtn.onclick = function(){ step(1); };
    scrubber.oninput = function(){
      playing = false; playBtn.textContent = '▶ Play';
      currentMs = Number(scrubber.value);
      if (audioEl) {
        audioEl.pause();
        if (isFinite(audioEl.duration)) audioEl.currentTime = Math.min(currentMs / 1000, Math.max(0, audioEl.duration - 0.1));
      }
      render();
    };
    window.addEventListener('resize', render);
    window.addEventListener('keydown', function(e){
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); step(1); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); step(-1); }
    });
    render();
  })();
  </script>
</body>
</html>`;
}
