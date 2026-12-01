/* Ausgaben – gemeinsame Logik für Eingabe und Dashboard.
 * Daten liegen lokal (localStorage). Optional: Abgleich mit einer JSON-Datei
 * in einem PRIVATEN GitHub-Repository (siehe README).
 */
(function () {
  'use strict';

  const KEY = 'ausgaben.v1';
  const SKEY = 'ausgaben.settings.v1';

  const CATS = [
    { id: 'kochen',    name: 'Kochen',         short: 'Kochen',   color: 'var(--series-1)', rl: false },
    { id: 'essen',     name: 'Essen bestellt', short: 'Bestellt', color: 'var(--series-2)', rl: false },
    { id: 'bibi',      name: 'BIBI',           short: 'BIBI',     color: 'var(--series-3)', rl: true  },
    { id: 'sonstiges', name: 'Sonstiges',      short: 'Sonstiges',color: 'var(--series-4)', rl: true  },
    { id: 'einnahme',  name: 'Einnahme',       short: 'Einnahme', color: 'var(--income)',   rl: false, income: true },
  ];
  const CAT = Object.fromEntries(CATS.map(c => [c.id, c]));
  const EXPENSE_CATS = CATS.filter(c => !c.income);

  // Vorgaben aus deiner Excel-Monatsvorlage (Zeile 57–61), in den Einstellungen änderbar.
  const DEFAULT_SETTINGS = {
    grundkosten: 1141.86,
    budgets: { kochen: 250, essen: 150, bibi: 150, sonstiges: 600 },
    essenProTag: 11,
    einnahmenZiel: 2250,
    decimalComma: true,
    sync: { owner: '', repo: '', branch: 'main', path: 'ausgaben.json', token: '' },
    lastExport: {},   // { 'YYYY-MM': ISO-Zeit }
  };

  /* ---------- Hilfen ---------- */
  const pad = n => String(n).padStart(2, '0');
  const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const monthOf = iso => iso.slice(0, 7);
  const MONTHS = ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'];
  const monthLabel = ym => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
  const prevMonth = ym => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };
  const lastDayLabel = ym => new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const daysInMonth = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
  const fmt = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
  const fmt0 = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const eur = v => fmt.format(v || 0);
  const eur0 = v => fmt0.format(v || 0);
  const parseAmount = s => {
    if (typeof s === 'number') return s;
    s = String(s || '').trim().replace(/\s|€/g, '');
    if (!s) return NaN;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    return Math.round(parseFloat(s) * 100) / 100;
  };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style') n.setAttribute('style', v);
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  };

  /* ---------- Speicher ---------- */
  function loadRaw() {
    try { return JSON.parse(localStorage.getItem(KEY)) || { entries: [] }; }
    catch { return { entries: [] }; }
  }
  let db = loadRaw();
  function saveLocal() { localStorage.setItem(KEY, JSON.stringify(db)); }

  function loadSettings() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(SKEY)) || {}; } catch {}
    return {
      ...DEFAULT_SETTINGS, ...s,
      budgets: { ...DEFAULT_SETTINGS.budgets, ...(s.budgets || {}) },
      sync: { ...DEFAULT_SETTINGS.sync, ...(s.sync || {}) },
      lastExport: { ...(s.lastExport || {}) },
    };
  }
  let settings = loadSettings();
  function saveSettings(patch) {
    settings = { ...settings, ...patch };
    localStorage.setItem(SKEY, JSON.stringify(settings));
  }

  const listeners = new Set();
  const emit = () => listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });

  const live = () => db.entries.filter(e => !e.deleted);
  const entriesOf = ym => live().filter(e => monthOf(e.date) === ym)
    .sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt || 0) - (a.createdAt || 0));
  const months = () => {
    const cur = monthOf(todayISO()), keepFrom = prevMonth(cur);
    const set = new Set(live().map(e => monthOf(e.date)).filter(m => m >= keepFrom));
    set.add(cur);
    return [...set].sort().reverse();
  };

  function upsert(entry) {
    const now = Date.now();
    const i = db.entries.findIndex(e => e.id === entry.id);
    if (i >= 0) db.entries[i] = { ...db.entries[i], ...entry, updatedAt: now };
    else db.entries.push({ id: uid(), createdAt: now, ...entry, updatedAt: now });
    saveLocal(); emit(); Sync.schedule();
  }
  function remove(id) {
    const e = db.entries.find(x => x.id === id);
    if (!e) return;
    e.deleted = true; e.updatedAt = Date.now();
    saveLocal(); emit(); Sync.schedule();
  }
  function clearMonth(ym) {
    const now = Date.now();
    db.entries.forEach(e => { if (!e.deleted && monthOf(e.date) === ym) { e.deleted = true; e.updatedAt = now; } });
    saveLocal(); emit(); Sync.schedule();
  }
  function purgeTombstones() {
    const cutoff = Date.now() - 90 * 864e5;
    db.entries = db.entries.filter(e => !(e.deleted && e.updatedAt < cutoff));
  }

  function merge(remote) {
    const map = new Map(db.entries.map(e => [e.id, e]));
    for (const r of (remote && remote.entries) || []) {
      const l = map.get(r.id);
      if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) map.set(r.id, r);
    }
    db.entries = [...map.values()];
    purgeTombstones();
    saveLocal();
  }

  /* ---------- Kennzahlen eines Monats ---------- */
  function summary(ym) {
    const list = entriesOf(ym);
    const by = Object.fromEntries(CATS.map(c => [c.id, { real: 0, ohneRL: 0, n: 0 }]));
    for (const e of list) {
      const b = by[e.cat]; if (!b) continue;
      b.real += e.amount; b.n++;
      if (!e.rl) b.ohneRL += e.amount;
    }
    const variabelReal = EXPENSE_CATS.reduce((s, c) => s + by[c.id].real, 0);
    const variabelOhneRL = EXPENSE_CATS.reduce((s, c) => s + by[c.id].ohneRL, 0);
    const einnahmen = by.einnahme.real;
    const essen = by.kochen.real + by.essen.real;
    const days = daysInMonth(ym);
    const isCurrent = ym === monthOf(todayISO());
    const dayNow = isCurrent ? new Date().getDate() : days;
    // wie Excel: Ausgaben = Grundkosten + alles ohne Rücklagen-Käufe; Real = inkl. Rücklagen
    const ausgaben = settings.grundkosten + variabelOhneRL;
    const real = settings.grundkosten + variabelReal;
    return {
      list, by, variabelReal, variabelOhneRL, einnahmen, essen, days, dayNow, isCurrent,
      ausgaben, real, ergebnis: einnahmen - ausgaben,
      essenProTag: essen / dayNow,
    };
  }

  /* ---------- Export für Excel ---------- */
  // Spaltenblock C..N deiner Monatsblätter, einfügen ab Zelle C2 (Zeilen 2–54).
  function excelBlock(ym) {
    const list = entriesOf(ym).slice().sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
    const col = id => list.filter(e => e.cat === id);
    const num = v => {
      if (v === '' || v == null) return '';
      const s = (Math.round(v * 100) / 100).toString();
      return settings.decimalComma ? s.replace('.', ',') : s;
    };
    const clean = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
    const k = col('kochen'), es = col('essen'), bi = col('bibi'), so = col('sonstiges'), ei = col('einnahme');
    const rows = Math.max(k.length, es.length, bi.length, so.length, ei.length);
    const lines = [];
    for (let i = 0; i < rows; i++) {
      const c = [];
      const a = k[i];  c.push(a ? clean(a.label || 'Kochen') : '', a ? num(a.amount) : '');
      const b = es[i]; c.push(b ? clean(b.label || 'Essen') : '', b ? num(b.amount) : '');
      const d = bi[i]; c.push(d ? clean(d.label || 'BIBI') : '', d ? num(d.amount) : '', d ? (d.rl ? '' : num(d.amount)) : '');
      const f = so[i]; c.push(f ? clean(f.label || 'Sonstiges') : '', f ? num(f.amount) : '', f ? (f.rl ? '' : num(f.amount)) : '');
      const g = ei[i]; c.push(g ? clean(g.label || 'Einnahme') : '', g ? num(g.amount) : '');
      lines.push(c.join('\t'));
    }
    return { text: lines.join('\r\n'), rows, overflow: rows > 53 };
  }

  function csv(ym) {
    const list = entriesOf(ym).slice().sort((a, b) => a.date.localeCompare(b.date));
    const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const n = v => settings.decimalComma ? String(v).replace('.', ',') : String(v);
    const head = ['Datum', 'Kategorie', 'Notiz', 'Betrag', 'Aus Rücklage'];
    const rows = list.map(e => [e.date, CAT[e.cat]?.name || e.cat, e.label || '', n(e.amount), e.rl ? 'ja' : ''].map(q).join(';'));
    return '﻿' + [head.map(q).join(';'), ...rows].join('\r\n');
  }

  /* ---------- Excel-Datei (.xlsx) ohne externe Bibliothek ---------- */
  const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = bytes => { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  function zip(files) { // files: [{ name, text }] – unkomprimiert ("stored"), reicht für Excel
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
      const loc = new DataView(new ArrayBuffer(30));
      loc.setUint32(0, 0x04034b50, true); loc.setUint16(4, 20, true); loc.setUint16(6, 0x0800, true);
      loc.setUint16(8, 0, true); loc.setUint16(10, 0, true); loc.setUint16(12, 0x21, true);
      loc.setUint32(14, crc, true); loc.setUint32(18, data.length, true); loc.setUint32(22, data.length, true);
      loc.setUint16(26, name.length, true); loc.setUint16(28, 0, true);
      parts.push(new Uint8Array(loc.buffer), name, data);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true); cen.setUint16(12, 0, true); cen.setUint16(14, 0x21, true);
      cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
      cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cenSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cenSize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function xlsx(ym) {
    const xml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
    const colName = i => String.fromCharCode(65 + i);
    // Zelltypen: string | { n: Zahl, s: Stil } | { d: 'YYYY-MM-DD' }
    const serial = iso => { const [y, m, d] = iso.split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5); };
    const cell = (v, r, c, bold) => {
      const ref = colName(c) + r;
      if (v == null || v === '') return '';
      if (typeof v === 'object' && 'd' in v) return `<c r="${ref}" s="1"><v>${serial(v.d)}</v></c>`;
      if (typeof v === 'object') return `<c r="${ref}" s="${v.s ?? 2}"><v>${Math.round(v.n * 100) / 100}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${bold ? ' s="3"' : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    };
    const sheet = (rows, widths) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${
      rows.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => cell(v, ri + 1, ci, ri === 0 || (row._bold))).join('')}</row>`).join('')
    }</sheetData></worksheet>`;

    const list = entriesOf(ym).slice().sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
    const r1 = [['Datum', 'Kategorie', 'Notiz', 'Betrag', 'Aus Rücklage']];
    list.forEach(e => r1.push([{ d: e.date }, CAT[e.cat]?.name || e.cat, e.label || '', { n: e.amount }, e.rl ? 'ja' : '']));

    const s = summary(ym);
    const r2 = [['Kategorie', 'Summe real', 'Summe ohne Rücklage', 'Anzahl', 'Budget']];
    EXPENSE_CATS.forEach(c => r2.push([c.name, { n: s.by[c.id].real }, { n: s.by[c.id].ohneRL }, { n: s.by[c.id].n, s: 0 }, { n: settings.budgets[c.id] || 0 }]));
    r2.push([]);
    const tot = (label, v) => { const r = [label, { n: v }]; r._bold = false; return r; };
    r2.push(tot('Variable Ausgaben (real)', s.variabelReal), tot('Grundkosten', settings.grundkosten),
      tot('Ausgaben (ohne Rücklage)', s.ausgaben), tot('Ausgaben real (inkl. Rücklage)', s.real),
      tot('Einnahmen', s.einnahmen), tot('Ergebnis', s.ergebnis), tot('Essen pro Tag', s.essenProTag));

    const title = monthLabel(ym);
    return zip([
      { name: '[Content_Types].xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
      { name: '_rels/.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Einträge ${xml(title).slice(0, 18)}" sheetId="1" r:id="rId1"/><sheet name="Übersicht" sheetId="2" r:id="rId2"/></sheets></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
      { name: 'xl/worksheets/sheet1.xml', text: sheet(r1, [12, 16, 32, 12, 13]) },
      { name: 'xl/worksheets/sheet2.xml', text: sheet(r2, [30, 14, 20, 9, 11]) },
    ]);
  }

  /* ---------- Aufbewahrung: aktueller Monat + Vormonat ----------
   * Zum Monatswechsel startet der neue Monat bei null. Der Vormonat bleibt bis
   * zum Ende des laufenden Monats erhalten (zum Herunterladen), danach wird er
   * automatisch gelöscht. Bei aktivem GitHub-Abgleich wird vorher archiviert. */
  let cleaning = false;
  async function autoCleanup() {
    if (cleaning) return;
    const keepFrom = prevMonth(monthOf(todayISO()));
    const old = [...new Set(live().map(e => monthOf(e.date)).filter(m => m < keepFrom))].sort();
    if (!old.length) return;
    cleaning = true;
    try {
      for (const ym of old) {
        if (Sync.enabled()) {
          try { await Sync.archive(ym); }
          catch (e) { console.warn('Archiv fehlgeschlagen, Löschen verschoben', e); continue; }
        }
        clearMonth(ym);
      }
    } finally { cleaning = false; }
  }

  function download(name, text, type = 'text/csv;charset=utf-8') {
    const blob = text instanceof Blob ? text : new Blob([text], { type });
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = el('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text;
      document.body.append(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); return ok;
    }
  }

  function markExported(ym) { saveSettings({ lastExport: { ...settings.lastExport, [ym]: new Date().toISOString() } }); }

  /* ---------- Abgleich mit privatem GitHub-Repo (optional) ---------- */
  const Sync = (() => {
    let timer = null, state = 'off', msg = 'Nur auf diesem Gerät';
    const subs = new Set();
    const set = (s, m) => { state = s; msg = m; subs.forEach(f => f(state, msg)); };
    const cfg = () => settings.sync;
    const enabled = () => !!(cfg().owner && cfg().repo && cfg().token && cfg().path);
    const api = p => `https://api.github.com/repos/${encodeURIComponent(cfg().owner)}/${encodeURIComponent(cfg().repo)}/contents/${p.split('/').map(encodeURIComponent).join('/')}`;
    const headers = () => ({ Authorization: `Bearer ${cfg().token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
    const b64enc = str => { const bytes = new TextEncoder().encode(str); let bin = ''; bytes.forEach(b => bin += String.fromCharCode(b)); return btoa(bin); };
    const b64dec = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), c => c.charCodeAt(0)));

    async function getFile(path) {
      const r = await fetch(api(path) + `?ref=${encodeURIComponent(cfg().branch || 'main')}&t=${Date.now()}`, { headers: headers(), cache: 'no-store' });
      if (r.status === 404) return { sha: null, text: null };
      if (!r.ok) throw new Error(`GitHub ${r.status}`);
      const j = await r.json();
      return { sha: j.sha, text: b64dec(j.content || '') };
    }
    async function putFile(path, text, sha, message) {
      const body = { message, content: b64enc(text), branch: cfg().branch || 'main' };
      if (sha) body.sha = sha;
      const r = await fetch(api(path), { method: 'PUT', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.status === 409 || r.status === 422) { const e = new Error('conflict'); e.conflict = true; throw e; }
      if (!r.ok) throw new Error(`GitHub ${r.status}`);
      return r.json();
    }

    async function run(push = true) {
      if (!enabled()) { set('off', 'Nur auf diesem Gerät'); return; }
      if (!navigator.onLine) { set('err', 'Offline – wird später abgeglichen'); return; }
      set('busy', 'Gleiche ab …');
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const { sha, text } = await getFile(cfg().path);
          const before = JSON.stringify(db.entries.map(e => [e.id, e.updatedAt]).sort());
          if (text) merge(JSON.parse(text));
          if (attempt === 0) autoCleanup();
          const after = JSON.stringify(db.entries.map(e => [e.id, e.updatedAt]).sort());
          if (before !== after) emit();
          const out = JSON.stringify({ version: 1, entries: db.entries }, null, 1);
          if (!push || (text && out === text)) break;
          try { await putFile(cfg().path, out, sha, `Ausgaben ${new Date().toLocaleString('de-DE')}`); break; }
          catch (e) { if (!e.conflict || attempt === 2) throw e; }
        }
        set('ok', 'Synchronisiert ' + new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }));
      } catch (e) {
        console.error(e);
        set('err', e.message.includes('401') ? 'Token ungültig' : e.message.includes('404') ? 'Repo nicht gefunden' : 'Abgleich fehlgeschlagen');
      }
    }
    async function archive(ym) {
      if (!enabled()) return false;
      const path = `archiv/${ym}.csv`;
      const { sha } = await getFile(path);
      await putFile(path, csv(ym), sha, `Monatsabschluss ${monthLabel(ym)}`);
      return true;
    }
    return {
      enabled, archive,
      schedule() { clearTimeout(timer); if (enabled()) timer = setTimeout(() => run(true), 1200); },
      now: () => run(true),
      pull: () => run(true),
      onChange(fn) { subs.add(fn); fn(state, msg); },
    };
  })();

  /* ---------- UI-Gemeinsames ---------- */
  function toast(text) {
    let t = document.querySelector('.toast');
    if (!t) { t = el('div', { class: 'toast', role: 'status' }); document.body.append(t); }
    t.textContent = text; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2200);
  }

  function mountSyncBadge(node) {
    Sync.onChange((state, msg) => {
      node.className = 'sync-badge ' + ({ ok: 'ok', err: 'err', busy: 'busy' }[state] || '');
      node.replaceChildren(el('span', { class: 'dot' }), el('span', {}, msg));
    });
  }

  window.addEventListener('online', () => Sync.now());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { autoCleanup(); emit(); Sync.pull(); } });
  window.addEventListener('storage', ev => { if (ev.key === KEY) { db = loadRaw(); emit(); } if (ev.key === SKEY) { settings = loadSettings(); emit(); } });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  window.App = {
    CATS, CAT, EXPENSE_CATS, pad, todayISO, monthOf, monthLabel, daysInMonth, prevMonth, lastDayLabel, xlsx, eur, eur0, parseAmount, el,
    get settings() { return settings; }, saveSettings,
    entriesOf, months, upsert, remove, clearMonth, summary,
    excelBlock, csv, download, copyText, markExported,
    labelsFor: cat => {
      const count = new Map();
      live().filter(e => e.cat === cat && e.label).forEach(e => count.set(e.label, (count.get(e.label) || 0) + 1));
      return [...count.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]).slice(0, 30);
    },
    importBackup: data => {
      const before = live().length;
      merge(data && data.entries ? data : { entries: [] });
      emit();
      return live().length - before;
    },
    onChange: fn => listeners.add(fn),
    Sync, toast, mountSyncBadge,
  };
  autoCleanup();
  Sync.pull();
  // Browser bitten, die Daten dauerhaft zu behalten (nicht automatisch löschen)
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
