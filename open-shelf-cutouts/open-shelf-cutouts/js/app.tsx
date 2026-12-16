const { useState, useRef, useEffect, useSyncExternalStore } = React;
type Kind = 'book' | 'topic' | 'event' | 'workshop' | 'space';
interface Item { id: string; kind: Kind; cl: string; title: string; x: number; y: number; w: number; h: number; tags: string[];
  desc: string; facts: [string, string][]; by?: string; rot?: number; bg: string; fg: string; glyph: string }
interface View { x: number; y: number; k: number }
const SC = 1.2, WW = 7200, WH = 5040;   // the canvas is 20% wider and taller: more air between thematic clusters
/** Subtopics belong to one of the six main topics. */
const SUBP: Record<string, string> = { tWiz: 'fantasy', tDys: 'scifi', tSpace: 'scifi', tEvo: 'history', tCode: 'tech', tDraw: 'art' };
const KIND: Record<Kind, { label: string; plural: string; shape: string; dot: string; bg: string; fg: string; glyph: string }> = {
  book: { label: 'Book', plural: 'Books', shape: 'covers', dot: '#8FB4FF', bg: '#8FB4FF', fg: '#10143A', glyph: '' },
  event: { label: 'Event', plural: 'Events', shape: 'tickets', dot: '#FF9F80', bg: '#FF9F80', fg: '#10143A', glyph: '' },
  workshop: { label: 'Workshop', plural: 'Workshops', shape: 'posters', dot: '#FFD84D', bg: '#FFD84D', fg: '#10143A', glyph: '' },
  space: { label: 'Space', plural: 'Spaces', shape: 'photographs', dot: '#7FE0B8', bg: '#7FE0B8', fg: '#10143A', glyph: '' },
  topic: { label: 'Topic', plural: 'Topics', shape: 'large words', dot: '#FFFFFF', bg: '#FFFFFF', fg: '#10143A', glyph: '' } };
const CL: Record<string, { name: string; x: number; y: number; c: string }> = {
  a: { name: 'Worlds of fantasy', x: 800, y: 800, c: '#f4a77a' }, b: { name: 'Beyond today', x: 2500, y: 650, c: '#8fa2ff' },
  c: { name: 'Design & make', x: 2800, y: 1950, c: '#7fd1a0' }, d: { name: 'Create & unwind', x: 1200, y: 2150, c: '#f08fb9' } };
const TAGL: Record<string, string> = { fantasy: 'Fantasy', scifi: 'Science fiction', stories: 'Storytelling', worldbuilding: 'Imagined or real worlds',
  together: 'Done together', creating: 'Making something yourself', design: 'Design thinking', tech: 'Technology', art: 'Art & drawing',
  learning: 'Learning & research', quiet: 'Quiet focus', make: 'Hands-on making', future: 'The future' };

/** Developer-only diagnostics. Hidden unless the URL has ?debug or #debug, or Ctrl+Alt+D is pressed. */
const DBG = { on: false, errors: [] as string[], anims: new Set<string>(), err(m: string) { this.errors.push(m); if (this.errors.length > 20) this.errors.shift(); } };
try { DBG.on = new URLSearchParams(location.search).has('debug') || location.hash === '#debug'; } catch (e) { /* ignore */ }
window.addEventListener('error', e => DBG.err(String(e.message || e)));
window.addEventListener('unhandledrejection', e => DBG.err('promise: ' + String((e as any).reason)));

/* =====================================================================
   BOOK DATA LAYER  (no UI code in this block; see open-shelf-open-library.md)
   1. Book data structure   2. Open Library client   3. Cache + store
   4. Subject -> theme mapping   5. Library catalogue provider (demo)
   ===================================================================== */

/* ---- 1. Reusable book data structure (external bibliographic metadata only) ---- */
interface BookRecord {
  workKey: string | null;            // "/works/OL…W", from the Search API
  title: string; subtitle: string; authors: string[];
  firstPublishYear: number | null;
  description: string; descriptionSource: 'open-library' | 'curated';
  subjects: string[];
  isbn: string | null;               // one ISBN-13 from an edition
  languages: string[];               // display names, from the editions
  editionCount: number | null;
  coverId: number | null;            // Covers API id
  publisher: string | null;
  source: 'open-library' | 'sample'; // 'sample' = bundled offline data, NOT fetched
}
interface BookSeed { title: string; author: string; sample: Partial<BookRecord> & { authors: string[]; subjects: string[] } }
type Phase = 'idle' | 'loading' | 'ready' | 'error';
interface BookView { record: BookRecord; summary: Phase; detail: Phase }

/* ---- 2. Open Library client ---- */
const OL_API = 'https://openlibrary.org', OL_COVERS = 'https://covers.openlibrary.org';
const LANG_NAMES: Record<string, string> = { eng: 'English', fre: 'French', ger: 'German', spa: 'Spanish', ita: 'Italian', dut: 'Dutch', por: 'Portuguese',
  rus: 'Russian', jpn: 'Japanese', chi: 'Chinese', swe: 'Swedish', pol: 'Polish', heb: 'Hebrew', ara: 'Arabic', tur: 'Turkish', kor: 'Korean', cze: 'Czech', dan: 'Danish',
  fin: 'Finnish', nor: 'Norwegian', hun: 'Hungarian', gre: 'Greek', cat: 'Catalan', ukr: 'Ukrainian', rum: 'Romanian', hin: 'Hindi', lat: 'Latin' };
/** At most 4 requests at a time; the rest wait in a queue, so panning over many books never floods the API. */
const slots = { n: 0, q: [] as (() => void)[] };
const olFetch = async (path: string, ms = 7000): Promise<any> => {
  if (slots.n >= 4) await new Promise<void>(r => slots.q.push(r)); slots.n++;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(OL_API + path, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); slots.n--; const nx = slots.q.shift(); if (nx) nx(); } };
/** Covers API. `?default=false` makes a missing cover a 404 (-> our fallback) instead of a 1px placeholder. */
const coverUrl = (r: BookRecord, size: 'S' | 'M' | 'L') =>
  r.coverId ? `${OL_COVERS}/b/id/${r.coverId}-${size}.jpg?default=false` : r.isbn ? `${OL_COVERS}/b/isbn/${r.isbn}-${size}.jpg?default=false` : null;
const BORING_SUBJECT = /^(accessible book|protected daisy|in library|large type books|open library|lending library|internet archive|nyt:|reading level|overdrive|fiction, general$)/i;
const cleanSubjects = (a: any): string[] => { const seen = new Set<string>(), out: string[] = [];
  (Array.isArray(a) ? a : []).forEach((s: any) => { if (typeof s !== 'string') return; const t = s.trim(), k = t.toLowerCase();
    if (!t || t.length > 42 || /[:=]/.test(t) || BORING_SUBJECT.test(t) || seen.has(k)) return; seen.add(k); out.push(t); }); return out.slice(0, 14); };
const cleanDescription = (v: any): string => {
  let s = typeof v === 'string' ? v : v && typeof v.value === 'string' ? v.value : '';
  s = s.replace(/\r/g, '').split(/\n-{3,}|\n\s*\(\[source\]/i)[0].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\[\d+\]/g, '$1').replace(/[*_`#]/g, '').trim();
  const p = (s.split(/\n\s*\n/)[0] || '').replace(/\s*\n\s*/g, ' ').trim();
  return p.length > 420 ? p.slice(0, 420).replace(/\s+\S*$/, '') + '…' : p; };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const OLApi = {
  /** Search API -> work key, title, subtitle, author, first year, ISBNs, languages, edition count, cover id, subjects. */
  async search(seed: BookSeed): Promise<Partial<BookRecord>> {
    const q = `/search.json?title=${encodeURIComponent(seed.title.replace(/’/g, "'"))}&author=${encodeURIComponent(seed.author)}&limit=3&fields=key,title,subtitle,author_name,first_publish_year,isbn,language,edition_count,cover_i,subject`;
    const docs: any[] = (await olFetch(q)).docs || []; if (!docs.length) throw new Error('No match');
    const d = docs.find(x => norm(x.title || '') === norm(seed.title)) || docs[0];
    const isbn13 = (d.isbn || []).find((i: string) => /^97[89]\d{10}$/.test(i)) || null;
    return { workKey: d.key || null, title: d.title, subtitle: d.subtitle || '', authors: d.author_name || [], firstPublishYear: d.first_publish_year ?? null,
      isbn: isbn13, languages: (d.language || []).slice(0, 8).map((c: string) => LANG_NAMES[c] || c.toUpperCase()), editionCount: d.edition_count ?? null,
      coverId: typeof d.cover_i === 'number' ? d.cover_i : null, subjects: cleanSubjects(d.subject) }; },
  /** Works API -> description, curated subjects, cover ids, subtitle. */
  async work(key: string): Promise<Partial<BookRecord>> {
    const w = await olFetch(`${key}.json`); const out: Partial<BookRecord> = { subjects: cleanSubjects(w.subjects) };
    const d = cleanDescription(w.description); if (d) { out.description = d; out.descriptionSource = 'open-library'; }
    if (w.subtitle) out.subtitle = w.subtitle; const c = (w.covers || []).find((n: number) => n > 0); if (c) out.coverId = c; return out; },
  /** Works API (editions) -> languages, ISBN-13, publisher across editions. */
  async editions(key: string): Promise<Partial<BookRecord>> {
    const e = await olFetch(`${key}/editions.json?limit=40`); const ent: any[] = e.entries || [], langs: string[] = [];
    ent.forEach(x => (x.languages || []).forEach((l: any) => { const n = LANG_NAMES[String(l.key || '').replace('/languages/', '')]; if (n && !langs.includes(n)) langs.push(n); }));
    const withIsbn = ent.find(x => (x.isbn_13 || []).length && (x.languages || []).some((l: any) => l.key === '/languages/eng')) || ent.find(x => (x.isbn_13 || []).length);
    const out: Partial<BookRecord> = {}; if (langs.length) out.languages = langs.slice(0, 8);
    if (withIsbn) { out.isbn = withIsbn.isbn_13[0]; if ((withIsbn.publishers || [])[0]) out.publisher = withIsbn.publishers[0]; }
    if (typeof e.size === 'number') out.editionCount = e.size; return out; } };

/* ---- 3. Cache + store: one request per book per stage, persisted for 7 days ---- */
const BOOK_TTL = 7 * 864e5, LS_KEY = 'openshelf.ol.v1.';
const recordFromSeed = (s: BookSeed, desc: string): BookRecord => ({ workKey: null, title: s.title, subtitle: '', authors: s.sample.authors, firstPublishYear: s.sample.firstPublishYear ?? null,
  description: desc, descriptionSource: 'curated', subjects: s.sample.subjects, isbn: s.sample.isbn ?? null, languages: s.sample.languages ?? ['English'],
  editionCount: null, coverId: null, publisher: null, source: 'sample' });
const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && !v.length) && v !== '')) as Partial<T>;
class BookStore {
  private views = new Map<string, BookView>(); private liveBits = new Map<string, Partial<BookRecord>>();
  private subs = new Set<() => void>(); private inflight = new Map<string, Promise<void>>();
  private offlineUntil = 0; version = 0;
  constructor(private seeds: Record<string, BookSeed>, curated: Record<string, string>, private onRecord: (id: string, r: BookRecord) => void) {
    Object.keys(seeds).forEach(id => { const base = recordFromSeed(seeds[id], curated[id] || ''); let v: BookView = { record: base, summary: 'idle', detail: 'idle' };
      try { const c = JSON.parse(localStorage.getItem(LS_KEY + id) || 'null');
        if (c && Date.now() - c.t < BOOK_TTL) { this.liveBits.set(id, c.live); v = { record: { ...base, ...c.live, source: 'open-library' }, summary: 'ready', detail: c.detail ? 'ready' : 'idle' }; } } catch (e) { /* storage unavailable: fine */ }
      this.views.set(id, v); }); }
  get = (id: string) => this.views.get(id)!;
  stats() { const o = { ready: 0, loading: 0, error: 0, idle: 0, queued: slots.q.length, offline: Date.now() < this.offlineUntil }; this.views.forEach(v => { (o as any)[v.summary]++; }); return o; }
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  getVersion = () => this.version;
  private set(id: string, patch: Partial<BookView>, live?: Partial<BookRecord>) {
    const v = this.get(id); let record = v.record;
    if (live) { const bits = { ...(this.liveBits.get(id) || {}), ...defined(live) }; this.liveBits.set(id, bits); record = { ...record, ...defined(live), source: 'open-library' }; }
    this.views.set(id, { ...v, ...patch, record }); this.version++;
    if (live) { this.onRecord(id, record); try { const nv = this.get(id); localStorage.setItem(LS_KEY + id, JSON.stringify({ t: Date.now(), live: this.liveBits.get(id), detail: nv.detail === 'ready' })); } catch (e) { /* ignore */ } }
    this.subs.forEach(f => f()); }
  private run(id: string, stage: 'summary' | 'detail', job: () => Promise<Partial<BookRecord>>, force = false) {
    const k = id + ':' + stage, v = this.get(id);
    if (!force && (v[stage] === 'ready' || v[stage] === 'error')) return Promise.resolve();       // never refetch a settled stage
    if (this.inflight.has(k)) return this.inflight.get(k)!;                                          // dedupe concurrent opens
    if (Date.now() < this.offlineUntil) { this.set(id, { [stage]: 'error' } as any); return Promise.resolve(); } // circuit breaker
    this.set(id, { [stage]: 'loading' } as any);
    const p = job().then(live => this.set(id, { [stage]: 'ready' } as any, live))
      .catch(err => { if (err && (err.name === 'TypeError' || err.name === 'AbortError')) this.offlineUntil = Date.now() + 60000; this.set(id, { [stage]: 'error' } as any); })
      .finally(() => { this.inflight.delete(k); });
    this.inflight.set(k, p); return p; }
  ensureSummary(id: string, force = false) { return this.run(id, 'summary', () => OLApi.search(this.seeds[id]), force); }
  async ensureDetail(id: string, force = false) {
    await this.ensureSummary(id, force); const key = this.get(id).record.workKey;
    if (!key) { if (this.get(id).detail === 'idle') this.set(id, { detail: 'error' }); return; }
    return this.run(id, 'detail', async () => ({ ...(await OLApi.work(key)), ...(await OLApi.editions(key).catch(() => ({}))) }), force); }
  retry(id: string) { this.offlineUntil = 0; this.set(id, { summary: 'idle', detail: 'idle' }); return this.ensureDetail(id, true); }
  async prefetchSummaries(ids: string[], pool = 3) { const q = ids.slice(); await Promise.all(Array.from({ length: pool }, async () => { while (q.length) await this.ensureSummary(q.shift()!); })); }
}

/* ---- 4. Subject -> Open Shelf theme mapping (not exact keyword matching) ---- */
const SUBJECT_THEMES: [string, RegExp][] = [
  ['fantasy', /fantasy|wizard|magic|dragon|hobbit|middle earth|elves|dwarves|sorcer|quest/i],
  ['worldbuilding', /imaginary (places?|worlds?|countries)|invented|middle earth|planets?|desert|galactic|island|utopia|dystopi|space colon|geograph|world history/i],
  ['stories', /fiction|stories|novel|narrative|adventure|coming of age|folklore|myth/i],
  ['scifi', /science fiction|space opera|galactic|space colon|space flight|extraterrestrial|life on other planets|cyberspace|cyberpunk|robot|time travel|psychohistory|dystopi/i],
  ['future', /future|forecast|space colon|prophe|dystop|artificial intelligence|psychohistory|technology and civili[sz]ation|surveillance|cyberspace/i],
  ['learning', /evolution|anthropolog|histor|civili[sz]ation|prehistor|social (change|evolution|science)|genetic|biolog|natural selection|epidemic|behaviou?r|heredity|astronom|cosmolog|physics|universe|\bscience\b(?! fiction)|space and time|black holes|big bang|visual perception/i],
  ['design', /design|human factors|usability|human engineering|ergonom|interface/i],
  ['tech', /technolog|engineering|electronic|computer|circuit|machine|cyberspace|hackers|microcontroller|arduino|web site|user interfaces/i],
  ['art', /\bart\b|painting|sculpture|architecture|drawing|visual arts|illustrat|photograph/i],
  ['make', /electronic circuits|experiments|amateurs|handbooks|hobbies|do-it-yourself|construction|handicraft|crafts|manuals|microcontroller|arduino/i],
  ['creating', /do-it-yourself|creative|writing|handicraft|crafts|invention|authorship|experiments/i] ];
interface ThemeHit { tag: string; via: string[] }
function themesOf(subjects: string[]): ThemeHit[] {
  const spread = (s: string) => SUBJECT_THEMES.filter(([, re]) => re.test(s)).length;   // most specific subject first when explaining a link
  return SUBJECT_THEMES.map(([tag, re]) => ({ tag, via: subjects.filter(s => re.test(s)).sort((p, q) => spread(p) - spread(q)) })).filter(h => h.via.length)
    .sort((a, b) => b.via.length - a.via.length); }   // stable: ties keep rule order

/* ---- 5. Library catalogue provider (local holdings). The demo implementation is below the item list. ---- */
interface LibraryInfo { shelf: string; status: string; available: boolean; formats: string; isDemo: boolean }
interface LibraryCatalogue { lookup(bookId: string, book: BookRecord): LibraryInfo | null }
/* ===================== END BOOK DATA LAYER ===================== */

type Def = [string, Kind, string, string, number, number, number, number, string[], string, [string, string][], Partial<Item>?];
const DEFS: Def[] = [
  ['hp','book','a','Harry Potter and the Philosopher’s Stone',-330,-150,230,330,['fantasy','worldbuilding','stories'],'An orphan finds out he is a wizard and starts at a school hidden from the ordinary world.',[['Where','Fiction, shelf R-ROW'],['Status','2 of 3 copies in'],['Also','E-book and audiobook']],{by:'J.K. Rowling',bg:'#7A1F2B',fg:'#F3D27A',glyph:'✦',rot:-3}],
  ['hobbit','book','a','The Hobbit',-300,240,200,290,['fantasy','worldbuilding','stories'],'A reluctant homebody joins a band of dwarves on a journey to win back a mountain from a dragon.',[['Where','Fiction, shelf T-OLK'],['Status','1 of 2 copies in'],['Also','Audiobook']],{by:'J.R.R. Tolkien',bg:'#2E5B46',fg:'#E8E0B8',glyph:'▲',rot:-2}],
  ['fantasy','topic','a','Fantasy',0,0,230,230,['fantasy'],'Magic, quests and invented worlds.',[['Start with','Harry Potter, The Hobbit'],['Where','Fiction, shelves R to T']],{}],
  ['fbc','event','a','Fantasy Book Club',330,-170,360,210,['fantasy','together','stories'],'A relaxed monthly talk about one fantasy novel. Tea is provided. No need to finish the book.',[['When','First Thursday, 19:30'],['Where','Room 2.1'],['Sign up','At the desk or by QR']],{bg:'#FF8A6B',rot:2}],
  ['cww','workshop','a','Creative Writing Workshop',330,230,330,230,['stories','creating','together'],'Short exercises and friendly feedback. Build a world, a character or just a first paragraph.',[['When','Saturdays, 10:00 to 12:30'],['Where','Room 2.3'],['Sign up','At the desk or by QR']],{bg:'#FFB199',rot:-2}],
  ['scifi','topic','b','Science Fiction',0,0,230,230,['scifi','future'],'Stories about what could happen next.',[['Start with','Dune, Film Night'],['Where','Fiction, shelves H to K']],{bg:'#B6E0A0',glyph:'◌'}],
  ['dune','book','b','Dune',-340,-130,230,340,['scifi','worldbuilding','stories'],'Politics, ecology and prophecy on a desert planet that holds the most valuable substance in the universe.',[['Where','Fiction, shelf H-ERB'],['Status','On loan, back 14 Dec'],['Also','E-book and audiobook']],{by:'Frank Herbert',bg:'#D9A441',fg:'#2A1A08',glyph:'◐',rot:2}],
  ['history','topic','b','History',-280,270,200,200,['learning','worldbuilding'],'How real worlds were built, fought over and lost.',[['Start with','Digital Resources archive'],['Where','First floor, 900s']],{bg:'#D2DB8A',glyph:'❖'}],
  ['dres','space','b','Digital Resources',340,-130,290,250,['learning','tech','future'],'E-books, audiobooks, newspapers, courses and research databases, from home or in the library.',[['Where','Online with your library pass'],['Open','Always']],{bg:'#A895F5',rot:-2}],
  ['film','event','b','Sci-Fi Film Night',330,230,340,200,['scifi','together','future'],'A film on the big screen followed by a short chat about the future it imagines.',[['When','Last Friday, 20:00'],['Where','Auditorium'],['Sign up','Free, just walk in']],{bg:'#FFB199',rot:2}],
  ['design','topic','c','Design',0,0,210,210,['design','creating'],'How things look, feel and work, from chairs to interfaces.',[['Start with','The Design of Everyday Things'],['Where','First floor, 700s']],{bg:'#E3EE7A',glyph:'◧'}],
  ['everyday','book','c','The Design of Everyday Things',-340,-120,270,300,['design','tech'],'Why do we pull doors that should be pushed? A classic on how good design makes things understandable.',[['Where','Non-fiction, shelf 745 NOR'],['Status','In'],['Also','E-book']],{by:'Don Norman',bg:'#1F2A44',fg:'#FFE45E',glyph:'◍',rot:1}],
  ['tech','topic','c','Technology',-250,290,220,220,['tech','make','future'],'Computers, robots, machines and what they do to everyday life.',[['Start with','Makerspace, 3D printing'],['Where','First floor, 600s']],{bg:'#A9DDB8',glyph:'⌬'}],
  ['maker','space','c','Makerspace',340,-150,260,300,['make','creating','tech','together'],'A workshop with 3D printers, a laser cutter, sewing machines and electronics benches. Staff help you start.',[['Where','Ground floor'],['Open','Daily, 10:00 to 20:00']],{rot:-1}],
  ['print','workshop','c','Introduction to 3D Printing',320,230,340,200,['make','tech','creating'],'Design a small object on screen and watch it print. Includes a safety briefing.',[['When','Every other Wednesday, 15:00'],['Where','Makerspace'],['Sign up','At the desk or by QR']],{bg:'#FF9C7E',rot:2}],
  ['art','topic','d','Art',0,0,200,200,['art','creating'],'Painting, illustration, photography and everything made to be looked at.',[['Start with','Digital Art Workshop'],['Where','First floor, 700s']],{bg:'#E0E8A0',glyph:'◉'}],
  ['dart','workshop','d','Digital Art Workshop',330,-150,330,200,['art','creating','tech','together'],'Try drawing tablets and free software. Beginners welcome, tablets can be borrowed in the session.',[['When','Sundays, 13:00 to 16:00'],['Where','Makerspace'],['Sign up','At the desk or by QR']],{bg:'#F8C1A8',rot:-3}],
  ['study','space','d','Study Spaces',-330,-120,290,220,['quiet','learning'],'Quiet desks, group rooms and a silent zone for exams, deep reading or writing.',[['Where','First floor'],['Open','Daily, 9:00 to 21:00'],['Book','Group rooms by QR']],{rot:1}],
  ['sketch','workshop','d','Sketch & Coffee',-250,260,300,190,['art','together','quiet'],'Draw whatever is in front of you with a coffee in hand. Materials are provided.',[['When','Tuesdays, 10:00'],['Where','Café'],['Sign up','Just walk in']],{bg:'#F8C1A8',rot:2}],
  ['earthsea','book','x','A Wizard of Earthsea',0,0,200,290,['fantasy','worldbuilding','stories'],'A young mage learns that names hold power, and that every spell has a price.',[['Where','Fiction, shelf L-EGU'],['Status','In'],['Also','E-book']],{by:'Ursula K. Le Guin'}],
  ['foundation','book','x','Foundation',0,0,200,290,['scifi','future','worldbuilding'],'A mathematician predicts the fall of a galactic empire and plans how to shorten the dark age after it.',[['Where','Fiction, shelf A-SIM'],['Status','In'],['Also','E-book and audiobook']],{by:'Isaac Asimov'}],
  ['sapiens','book','x','Sapiens',0,0,200,290,['learning','future'],'A fast tour of how humans came to dominate the planet, and where that might lead.',[['Where','History, shelf 909 HAR'],['Status','In'],['Also','E-book']],{by:'Yuval Noah Harari'}],
  ['gombrich','book','x','The Story of Art',0,0,200,290,['art','learning','stories'],'A friendly walk through the history of art, from cave paintings to the modern day.',[['Where','Art, shelf 709 GOM'],['Status','In'],['Also','Large print']],{by:'E.H. Gombrich'}],
  ['electronics','book','x','Make: Electronics',0,0,200,290,['make','tech','creating'],'Learn electronics by building small circuits and breaking them on purpose.',[['Where','Technology, shelf 621 PLA'],['Status','In'],['Also','None']],{by:'Charles Platt'}],
  ['guns','book','x','Guns, Germs, and Steel',0,0,200,290,['learning','worldbuilding'],'Why some societies built empires and others did not, traced through geography, crops, animals and disease.',[['Where','History, shelf 303 DIA'],['Status','In'],['Also','E-book and audiobook']],{by:'Jared Diamond'}],
  ['gene','book','x','The Selfish Gene',0,0,200,290,['learning','future'],'A gene’s-eye view of evolution that changed how many people think about behaviour, cooperation and culture.',[['Where','Science, shelf 576 DAW'],['Status','On loan, back 18 Dec'],['Also','E-book']],{by:'Richard Dawkins'}],
  ['wardrobe','book','x','The Lion, the Witch and the Wardrobe',0,0,200,290,['fantasy','stories'],'Four siblings step through a wardrobe into a snowbound land where it is always winter and never Christmas.',[['Where','Fiction, shelf L-EWI'],['Status','In'],['Also','Audiobook']],{by:'C.S. Lewis'}],
  ['neuromancer','book','x','Neuromancer',0,0,200,290,['scifi','future'],'A washed-up hacker takes one last job inside a world of corporations, artificial minds and cyberspace.',[['Where','Fiction, shelf G-IBS'],['Status','On loan, back 12 Dec'],['Also','E-book']],{by:'William Gibson'}],
  ['leftHand','book','x','The Left Hand of Darkness',0,0,200,290,['scifi','worldbuilding'],'An envoy visits a frozen world where people have no fixed gender, and learns what trust takes.',[['Where','Fiction, shelf L-EGU'],['Status','In'],['Also','E-book']],{by:'Ursula K. Le Guin'}],
  ['hitch','book','x','The Hitchhiker’s Guide to the Galaxy',0,0,200,290,['scifi','stories'],'Moments before Earth is demolished for a bypass, one human hitches a ride across the galaxy with a towel and an odd guidebook.',[['Where','Fiction, shelf A-DAM'],['Status','In'],['Also','Audiobook']],{by:'Douglas Adams'}],
  ['nineteen','book','x','Nineteen Eighty-Four',0,0,200,290,['scifi','future'],'A clerk in a state that watches everything dares to keep a private thought, and a diary.',[['Where','Fiction, shelf O-RWE'],['Status','In'],['Also','E-book and audiobook']],{by:'George Orwell'}],
  ['cosmos','book','x','Cosmos',0,0,200,290,['learning','scifi'],'A guided tour from the first stargazers to the edge of the known universe.',[['Where','Science, shelf 520 SAG'],['Status','In'],['Also','E-book']],{by:'Carl Sagan'}],
  ['brief','book','x','A Brief History of Time',0,0,200,290,['learning'],'Black holes, the big bang and the nature of time, explained without the equations.',[['Where','Science, shelf 523 HAW'],['Status','On loan, back 16 Dec'],['Also','Audiobook']],{by:'Stephen Hawking'}],
  ['drawing','book','x','Drawing on the Right Side of the Brain',0,0,200,290,['art','creating'],'A classic course that teaches you to draw by learning how to see.',[['Where','Art, shelf 741 EDW'],['Status','In'],['Also','None']],{by:'Betty Edwards'}],
  ['krug','book','x','Don’t Make Me Think',0,0,200,290,['design','tech'],'A short, funny guide to building websites and apps that people can use without a manual.',[['Where','Technology, shelf 005 KRU'],['Status','In'],['Also','E-book']],{by:'Steve Krug'}],
  ['arduino','book','x','Getting Started with Arduino',0,0,200,290,['make','tech'],'A friendly first project book for making lights blink, sensors sense and prototypes move.',[['Where','Technology, shelf 621 BAN'],['Status','In'],['Also','None']],{by:'Massimo Banzi'}],
  ['stargaze','event','x','Stargazing Night',0,0,320,170,['learning','scifi','together'],'Telescopes on the roof terrace, a short talk about what you are looking at, and hot chocolate.',[['When','First Friday, 20:30'],['Where','Roof terrace'],['Sign up','Free, just walk in']]],
  ['bookswap','event','x','Book Swap Saturday',0,0,320,170,['stories','together'],'Bring a book you loved and take home one you have not read yet.',[['When','Second Saturday, 11:00'],['Where','Ground floor'],['Sign up','Free, just walk in']]],
  ['hackday','event','x','Open Data Hack Day',0,0,320,170,['tech','learning','together','make'],'Teams explore open city data and build small tools or visualisations in one afternoon.',[['When','Quarterly, Saturday 13:00'],['Where','Makerspace'],['Sign up','At the desk or by QR']]],
  ['authors','event','x','Author Evening: Writing Worlds',0,0,320,170,['fantasy','worldbuilding','stories','together'],'A local fantasy and sci-fi author talks about inventing worlds, with questions from the audience.',[['When','Second Wednesday, 19:00'],['Where','Auditorium'],['Sign up','At the desk or by QR']]],
  ['histwalk','event','x','Local History Walk',0,0,320,170,['learning','worldbuilding','together'],'A volunteer guide leads a one-hour walk past places that appear in the city archive.',[['When','First Sunday, 14:00'],['Where','Meet at the entrance'],['Sign up','At the desk or by QR']]],
  ['zine','workshop','x','Zine Making',0,0,230,290,['art','make','creating','together'],'Fold one sheet of paper into a tiny magazine and fill it with drawings, collage or words.',[['When','Alternate Saturdays, 14:00'],['Where','Room 2.3'],['Sign up','At the desk or by QR']]],
  ['arduinoW','workshop','x','Intro to Arduino',0,0,230,290,['tech','make','learning','creating'],'Wire a small circuit and program it to react to light, touch or sound. Kits provided.',[['When','Thursdays, 17:30'],['Where','Makerspace'],['Sign up','At the desk or by QR']]],
  ['worldw','workshop','x','Worldbuilding for Stories and Games',0,0,230,290,['fantasy','worldbuilding','creating','together'],'Draw a map, invent a culture and find the story hiding in it. Good for writers and game masters.',[['When','Second Saturday, 14:00'],['Where','Room 2.1'],['Sign up','At the desk or by QR']]],
  ['uxw','workshop','x','UX Sketching Sprint',0,0,230,290,['design','creating','tech','together'],'Sketch and test a simple app idea with paper prototypes in one evening.',[['When','Last Wednesday, 18:30'],['Where','Room 1.2'],['Sign up','At the desk or by QR']]],
  ['kids','space','x','Children’s Corner',0,0,230,230,['stories','together','learning'],'Low shelves, cushions and picture books for the youngest readers and their grown-ups.',[['Where','Ground floor'],['Open','Daily, 9:00 to 18:00']]],
  ['listen','space','x','Listening Room',0,0,230,230,['quiet','art','stories'],'Headphones, a record player and shelves of audiobooks and music to borrow or hear on the spot.',[['Where','First floor'],['Open','Daily, 10:00 to 20:00']]],
  ['vrlab','space','x','Games & VR Corner',0,0,230,230,['tech','future','creating','together'],'Try virtual reality, game design tools and retro consoles in short, free sessions.',[['Where','Ground floor'],['Open','Daily, 12:00 to 19:00'],['Book','Slots by QR']]],
  ['ebooks','space','x','E-books & Audiobooks',0,0,230,230,['stories','quiet','tech'],'Borrow thousands of titles to your phone or e-reader, any time, with your library pass.',[['Where','Online with your library pass'],['Open','Always']]],
  ['courses','space','x','Online Courses',0,0,230,230,['learning','tech','creating','future'],'Free language, coding, design and craft courses at your own pace, included with your library pass.',[['Where','Online with your library pass'],['Open','Always']]],
  ['newsarch','space','x','Newspaper Archive',0,0,230,230,['learning','worldbuilding'],'Search two centuries of local and national newspapers and see how the news looked on the day.',[['Where','Online, or in the Local Archive'],['Open','Always']]],
  ['tWiz','topic','x','Wizards & Magic',0,0,470,80,['fantasy','stories'],'Spells, schools of magic and the people who study them.',[['Start with','Harry Potter, Earthsea'],['Where','Fiction, shelves R to T']]],
  ['tDys','topic','x','Dystopias',0,0,380,80,['scifi','future','worldbuilding'],'Futures that went wrong, and the books that warn us.',[['Start with','Nineteen Eighty-Four, Neuromancer'],['Where','Fiction, shelves G to O']]],
  ['tSpace','topic','x','Space & Stars',0,0,520,80,['scifi','learning','future'],'From telescopes to starships: real and imagined journeys up there.',[['Start with','Cosmos, Stargazing Night'],['Where','Science, 520s']]],
  ['tEvo','topic','x','Evolution & Deep Time',0,0,640,80,['learning','worldbuilding'],'How life, people and societies changed over millions of years.',[['Start with','Sapiens, The Selfish Gene'],['Where','Science, 570s']]],
  ['tCode','topic','x','Coding & Circuits',0,0,520,80,['tech','make','learning'],'Programs and electronics for beginners.',[['Start with','Intro to Arduino, Code for Beginners'],['Where','Technology, 000s and 600s']]],
  ['tDraw','topic','x','Drawing & Making Marks',0,0,700,80,['art','creating','make'],'Seeing, sketching and printing your own pictures.',[['Start with','Drawing on the Right Side of the Brain'],['Where','Art, 740s']]],
  ['poetry','event','x','Poetry Open Mic',0,0,320,170,['stories','together','creating'],'Read your own words or just listen. Three minutes each, everyone welcome.',[['When','Second Friday, 19:30'],['Where','Café'],['Sign up','At the desk or by QR']]],
  ['lecture','event','x','Talk: Cities in 2035',0,0,320,170,['learning','future','together'],'A local urbanist and a student panel imagine how our streets could look in ten years.',[['When','Last Tuesday, 19:00'],['Where','Auditorium'],['Sign up','At the desk or by QR']]],
  ['repair','event','x','Repair Café',0,0,320,170,['make','tech','together'],'Bring a broken lamp, toy or toaster and fix it with volunteers.',[['When','Third Saturday, 11:00'],['Where','Makerspace'],['Sign up','At the desk or by QR']]],
  ['code','workshop','x','Code for Beginners',0,0,220,220,['tech','learning','creating'],'Write your first small program with a patient guide. Laptops can be borrowed.',[['When','Mondays, 18:00'],['Where','Room 1.2'],['Sign up','At the desk or by QR']]],
  ['bookbind','workshop','x','Bookbinding Workshop',0,0,220,220,['art','make','creating'],'Fold, sew and glue your own notebook to take home.',[['When','Alternate Thursdays, 14:00'],['Where','Room 2.3'],['Sign up','At the desk or by QR']]],
  ['photo','workshop','x','Photography Walk',0,0,220,220,['art','together','creating'],'A slow walk around the neighbourhood to practise seeing. Bring any camera, a phone is fine.',[['When','Sundays, 10:00'],['Where','Meet at the entrance'],['Sign up','At the desk or by QR']]],
  ['storytime','workshop','x','Story Hour for Kids',0,0,220,220,['stories','together'],'Picture books, songs and a few surprises for ages 3 to 7.',[['When','Wednesdays, 15:30'],['Where','Children’s corner'],['Sign up','At the desk or by QR']]],
  ['quiet','space','x','Silent Reading Room',0,0,230,230,['quiet','stories','learning'],'Soft chairs, low light and a strict no-talking rule.',[['Where','First floor'],['Open','Daily, 9:00 to 21:00']]],
  ['studio','space','x','Recording Studio',0,0,230,230,['creating','tech','art'],'A sound-proofed room for podcasts and music. Book a slot online.',[['Where','Ground floor'],['Open','Daily, 12:00 to 20:00']]],
  ['archive','space','x','Local Archive',0,0,230,230,['worldbuilding','learning','quiet'],'Maps, photographs and papers from the city’s past. Ask staff to bring items out.',[['Where','Second floor'],['Open','Tue to Sat, 10:00 to 17:00']]],
  ['cafe','space','x','Library Café',0,0,230,230,['together','quiet'],'Coffee, tea and a table to talk. Part of the library, open to everyone.',[['Where','Ground floor'],['Open','Daily, 9:00 to 18:00']]],
];
const hs = (s: string, n: number) => { let h = n * 7919; for (const c of s) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; return (h % 1000) / 1000; };
const POS: Record<string, [number, number, number, number, number]> = {
  fantasy: [1100, 800, 560, 170, -3], scifi: [4700, 650, 1050, 150, 3], history: [3250, 1400, 440, 130, -2], tech: [5000, 2350, 680, 140, 2],
  design: [4000, 3650, 500, 160, -3], art: [1000, 3400, 300, 200, 3],
  hp: [600, 1450, 200, 290, -3], hobbit: [1600, 1500, 200, 290, 2], dune: [4250, 1250, 200, 290, 3], everyday: [3300, 3050, 200, 290, -2],
  guns: [3780, 2660, 200, 290, 2], gene: [2410, 1420, 200, 290, -2],
  tWiz: [1126, 1027, 470, 80, 2], tDys: [4631, 896, 380, 80, -2], tSpace: [4131, 1621, 520, 80, 3], tEvo: [3449, 1134, 640, 80, -1], tCode: [4950, 2570, 520, 80, 1], tDraw: [1022, 3645, 700, 80, -3], wardrobe: [1242, 1309, 200, 290, 2], authors: [1261, 483, 320, 170, -2], worldw: [936, 1629, 230, 290, 3], neuromancer: [4541, 1178, 200, 290, -1], leftHand: [5107, 1188, 200, 290, 1], hitch: [3346, 683, 200, 290, -3], nineteen: [5064, 1588, 200, 290, 2], cosmos: [3054, 543, 200, 290, -2], brief: [2811, 1342, 200, 290, 3], stargaze: [3885, 1362, 320, 170, -1], histwalk: [3311, 1601, 320, 170, 1], newsarch: [3263, 1908, 230, 230, -3], drawing: [606, 3367, 200, 290, 2], zine: [936, 2886, 230, 290, -2], krug: [3745, 3167, 200, 290, 3], uxw: [3403, 3437, 230, 290, -1], arduino: [4792, 2958, 200, 290, 1], arduinoW: [5431, 2695, 230, 290, -3], hackday: [4253, 1857, 320, 170, 2], vrlab: [5630, 3063, 230, 230, -2], courses: [3346, 2253, 230, 230, 3], ebooks: [2941, 2177, 230, 230, -1], bookswap: [2049, 1627, 320, 170, 1], kids: [2003, 1274, 230, 230, -3], listen: [1846, 2335, 230, 230, 2],
  fbc: [2150, 900, 320, 170, 2], film: [3700, 650, 320, 170, -2],
  cww: [1400, 2400, 230, 290, -3], print: [4350, 2700, 230, 290, 2], dart: [1850, 3350, 230, 290, -2], sketch: [600, 2750, 230, 290, 3],
  earthsea: [1800, 420, 200, 290, -2], foundation: [5450, 1350, 200, 290, 3], sapiens: [2900, 950, 200, 290, -3], gombrich: [450, 3800, 200, 290, 2], electronics: [5000, 3750, 200, 290, -2], poetry: [1000, 2000, 320, 170, -2], lecture: [3000, 2550, 320, 170, 2], repair: [5500, 1750, 320, 170, -2], code: [4700, 1850, 230, 290, -2], bookbind: [300, 2300, 230, 290, 3], photo: [1350, 2950, 230, 290, -3], storytime: [2450, 350, 230, 290, 2], quiet: [2200, 2650, 230, 230, 0], studio: [4350, 2150, 230, 230, 0], archive: [2900, 1700, 230, 230, 0], cafe: [1950, 1950, 230, 230, 0],
  study: [2600, 2150, 230, 230, 0], dres: [3700, 2100, 230, 230, 0], maker: [5300, 3050, 230, 230, 0] };
const ITEMS: Item[] = DEFS.map(d => { const K = KIND[d[1]], p = POS[d[0]];
  return { id: d[0], kind: d[1], cl: d[2], title: d[3], x: p[0] * SC, y: p[1] * SC, w: SUBP[d[0]] ? Math.round(d[3].length * 28 + 80) : d[1] === 'topic' ? Math.round(p[2] * 1.14) : p[2], h: SUBP[d[0]] ? 62 : p[3], tags: d[8], desc: d[9], facts: d[10],
    bg: K.bg, fg: K.fg, glyph: '', by: (d[11] || {}).by, rot: p[4] } as Item; });
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** Collision relaxation. Phase 1 reproduces the original layout of the first 37 resources exactly (strict margins); phase 2 settles the newer
    resources around them with tighter margins, never moving the originals. */
const NEWIDS = new Set(['wardrobe','neuromancer','leftHand','hitch','nineteen','cosmos','brief','drawing','krug','arduino','stargaze','bookswap','hackday','authors','histwalk','zine','arduinoW','worldw','uxw','kids','listen','vrlab','ebooks','courses','newsarch','tWiz','tDys','tSpace','tEvo','tCode','tDraw']);
(function relax() {
  const pass = (list: Item[], pad: number, grow: number, fixed: (i: Item) => boolean) => {
    const R = list.map(i => { const ex = i.kind === 'topic' ? 70 : 0; return { i, hw: i.w / 2 * grow + pad + ex, hh: i.h / 2 * grow + pad + ex }; });
    for (let n = 0; n < 600; n++) {
      let moved = false;
      for (let a = 0; a < R.length; a++) for (let b = a + 1; b < R.length; b++) {
        const A = R[a].i, B = R[b].i, fa = fixed(A), fb = fixed(B); if (fa && fb) continue;
        const ox = R[a].hw + R[b].hw - Math.abs(A.x - B.x), oy = R[a].hh + R[b].hh - Math.abs(A.y - B.y);
        if (ox > 0 && oy > 0) { moved = true; const k = fa || fb ? 1 : 0.5;
          if (ox < oy) { const d = ox * k * (A.x >= B.x ? 1 : -1); if (!fa) A.x += d; if (!fb) B.x -= d; } else { const d = oy * k * (A.y >= B.y ? 1 : -1); if (!fa) A.y += d; if (!fb) B.y -= d; } }
      }
      R.forEach(r => { r.i.x = clamp(r.i.x, r.hw, WW - r.hw); r.i.y = clamp(r.i.y, r.hh + 100, WH - r.hh); });
      if (!moved) break;
    }
  };
  const main = ITEMS.filter(i => !SUBP[i.id]);
  pass(main.filter(i => !NEWIDS.has(i.id)), 100, 1.1, () => false);
  pass(main, 60, 1.05, i => !NEWIDS.has(i.id));
})();
if (new Set(ITEMS.map(i => i.id)).size !== ITEMS.length) DBG.err('duplicate resource ids');
/** Each subtopic gets its own spot inside its parent's thematic area: pulled towards the middle of the resources it relates to, then moved to the
    nearest place where its label overlaps neither a card nor another label. Runs once, after the relations exist. */
function placeSubs() {
  const subs = ITEMS.filter(i => SUBP[i.id]), others = () => ITEMS.filter(i => !SUBP[i.id]);
  const box = (i: Item, pad: number) => ({ x0: i.x - i.w / 2 - pad, x1: i.x + i.w / 2 + pad, y0: i.y - i.h / 2 - pad, y1: i.y + i.h / 2 + pad });
  const placed: Item[] = [];
  subs.forEach(s => { const par = BY[SUBP[s.id]], mem = REL[s.id].map(r => BY[r.id]).filter(o => o.kind !== 'topic' && Math.hypot(o.x - par.x, o.y - par.y) < 1700);
    const cx = mem.length ? mem.reduce((a, o) => a + o.x, 0) / mem.length : par.x, cy = mem.length ? mem.reduce((a, o) => a + o.y, 0) / mem.length : par.y;
    const tx = cx * 0.7 + par.x * 0.3, ty = cy * 0.7 + par.y * 0.3, obst = [...others(), ...placed];
    let best: { x: number; y: number; c: number } | null = null;
    for (let r = 0; r <= 900 && !best; r += 50) for (let a = 0; a < 24; a++) { const ang = a / 24 * Math.PI * 2 + hs(s.id, 3) * 6, x = clamp(tx + Math.cos(ang) * r, s.w / 2 + 40, WW - s.w / 2 - 40), y = clamp(ty + Math.sin(ang) * r * 0.8, s.h / 2 + 140, WH - s.h / 2 - 40);
      const me = { x0: x - s.w / 2 - 50, x1: x + s.w / 2 + 50, y0: y - s.h / 2 - 50, y1: y + s.h / 2 + 50 };
      if (obst.some(o => { const b = box(o, o.kind === 'topic' ? 90 : 36); return me.x0 < b.x1 && me.x1 > b.x0 && me.y0 < b.y1 && me.y1 > b.y0; })) continue;
      const c = Math.hypot(x - tx, y - ty); if (!best || c < best.c) best = { x, y, c }; }
    if (best) { s.x = best.x; s.y = best.y; } placed.push(s); });
}

const BY: Record<string, Item> = Object.fromEntries(ITEMS.map(i => [i.id, i]));
const REL: Record<string, { id: string; why: string; how?: string }[]> = {};
const BOOK_IDS = ITEMS.filter(i => i.kind === 'book').map(i => i.id);
const CURATED_TAGS: Record<string, string[]> = Object.fromEntries(BOOK_IDS.map(id => [id, BY[id].tags.slice()]));
const BOOK_THEMES: Record<string, ThemeHit[]> = {};
/** Book themes come from the book's subjects (via SUBJECT_THEMES); the curated tags only pad books with fewer than two matches. */
function assignBookThemes(id: string, subjects: string[]) {
  const hits = themesOf(subjects).slice(0, 4); BOOK_THEMES[id] = hits; let tags = hits.map(h => h.tag);
  if (tags.length < 2) tags = [...tags, ...CURATED_TAGS[id].filter(t => !tags.includes(t))].slice(0, 3);
  const changed = tags.join() !== BY[id].tags.join(); BY[id].tags = tags; return changed; }
const howOf = (a: Item, b: Item, sh: string[]) => { for (const t of sh) for (const o of [a, b]) if (o.kind === 'book') {
  const h = (BOOK_THEMES[o.id] || []).find(x => x.tag === t); if (h) return `Subject “${h.via[0]}” → ${TAGL[t]}`; } return ''; };
const LINKS: [string, string][] = [];
/** Hand-written links between different kinds of resource, each with a plain-language reason. They take priority over tag matches. */
const BRIDGES: [string, string, string][] = [
  ['hobbit', 'worldw', 'Both are about inventing a whole world'], ['earthsea', 'authors', 'Le Guin built a world; this author talks about doing it'],
  ['hp', 'cww', 'Read a wizard school, then write your own first chapter'], ['wardrobe', 'storytime', 'Doorways into other worlds, for younger readers'],
  ['dune', 'film', 'See a future like Arrakis on the big screen'], ['hitch', 'film', 'Funny cosmic adventures, on page and screen'],
  ['neuromancer', 'code', 'Imagined networks, real code'], ['neuromancer', 'courses', 'Learn the real technology behind the fiction'],
  ['cosmos', 'stargaze', 'Read about the universe, then look at it'], ['brief', 'courses', 'Free physics and science courses to go further'],
  ['sapiens', 'histwalk', 'From the story of humankind to this city’s own past'], ['guns', 'archive', 'Big history meets local history'],
  ['gombrich', 'dart', 'Study the masters, then try a drawing tablet'], ['drawing', 'sketch', 'Learn to see, then draw with a coffee in hand'],
  ['drawing', 'zine', 'Turn your drawings into a small printed object'], ['everyday', 'uxw', 'Try the book’s design principles on paper'],
  ['krug', 'uxw', 'Usability principles, put into practice'], ['electronics', 'repair', 'Learn circuits, then fix real things'],
  ['arduino', 'arduinoW', 'The book, then the hands-on workshop'], ['arduino', 'maker', 'Where the projects in the book can be built'],
  ['nineteen', 'lecture', 'Fiction’s warnings and real plans for the future'], ['bookswap', 'ebooks', 'Two ways to find your next book: paper or digital'],
  ['kids', 'storytime', 'Where Story Hour for Kids happens'], ['listen', 'poetry', 'Hear poems and stories read aloud'],
  ['tWiz', 'hp', 'A good first stop for magic'], ['tDys', 'nineteen', 'The classic dystopia'], ['tSpace', 'stargaze', 'Look at what the books describe'],
  ['tEvo', 'gene', 'The idea that explains deep time'], ['tCode', 'arduinoW', 'Start building with circuits'], ['tDraw', 'zine', 'Make marks, then make a booklet'] ];
function buildRelations() {
  ITEMS.forEach(a => { const forced = BRIDGES.filter(([x, y]) => x === a.id || y === a.id).map(([x, y, w]) => ({ id: x === a.id ? y : x, why: w, how: w }));
    const fid = new Set(forced.map(f => f.id));
    const auto = ITEMS.filter(b => b.id !== a.id && !fid.has(b.id)).map(b => ({ id: b.id, sh: a.tags.filter(t => b.tags.includes(t)), b }))
      .filter(r => r.sh.length).sort((p, q) => q.sh.length - p.sh.length || Math.hypot(p.b.x - a.x, p.b.y - a.y) - Math.hypot(q.b.x - a.x, q.b.y - a.y)).map(r => ({ id: r.id, why: r.sh.map(t => TAGL[t]).join(', '), how: howOf(a, r.b, r.sh) }));
    REL[a.id] = [...forced.slice(0, 3), ...auto, ...forced.slice(3)].slice(0, 6); });
  LINKS.length = 0;
  BRIDGES.forEach(([a, b]) => LINKS.push([a, b]));
  ITEMS.forEach((a, i) => ITEMS.slice(i + 1).forEach(b => {
    if (a.tags.filter(t => b.tags.includes(t)).length >= 2 && Math.hypot(a.x - b.x, a.y - b.y) < 1500 && !LINKS.some(l => (l[0] === a.id && l[1] === b.id) || (l[0] === b.id && l[1] === a.id))) LINKS.push([a.id, b.id]); }));
  RELV++; RELSUBS.forEach(f => f()); }
let RELV = 0; const RELSUBS = new Set<() => void>();
const useRelVer = () => useSyncExternalStore((f) => { RELSUBS.add(f); return () => { RELSUBS.delete(f); }; }, () => RELV);

function Qr({ s, size = 76 }: { s: string; size?: number }) {
  let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const cells = [];
  for (let r = 0; r < 11; r++) for (let c = 0; c < 11; c++) {
    const f = (r < 3 || r > 7) && (c < 3 || c > 7) && !(r > 7 && c > 7);
    h = (Math.imul(h, 1103515245) + 12345) >>> 0;
    if (f || (h >> 16) & 1) cells.push(<rect key={r * 11 + c} x={c} y={r} width="1" height="1" />);
  }
  return <svg viewBox="0 0 11 11" width={size} height={size} fill="currentColor" shapeRendering="crispEdges">{cells}</svg>;
}

/* ---- Curated starting selection: 11 real books. `sample` is bundled offline data (written by hand, NOT fetched from Open Library);
        it is replaced field by field as live data arrives. Add a book = add a seed + an entry in DEFS/POS. ---- */
const BOOK_SEEDS: Record<string, BookSeed> = {
  hp: { title: 'Harry Potter and the Philosopher’s Stone', author: 'J. K. Rowling', sample: { authors: ['J. K. Rowling'], firstPublishYear: 1997, isbn: '9780747532699',
    subjects: ['Fantasy fiction', 'Wizards', 'Magic', 'Boarding schools', 'Orphans', 'Friendship', 'England', 'Children’s stories'] } },
  hobbit: { title: 'The Hobbit', author: 'J. R. R. Tolkien', sample: { authors: ['J. R. R. Tolkien'], firstPublishYear: 1937, isbn: '9780547928227',
    subjects: ['Fantasy fiction', 'Hobbits', 'Dragons', 'Middle Earth (Imaginary place)', 'Dwarves', 'Quests', 'Adventure stories'] } },
  dune: { title: 'Dune', author: 'Frank Herbert', sample: { authors: ['Frank Herbert'], firstPublishYear: 1965, isbn: '9780441013593',
    subjects: ['Science fiction', 'Imaginary places', 'Deserts', 'Planets', 'Prophecy', 'Politics and government', 'Space opera'] } },
  everyday: { title: 'The Design of Everyday Things', author: 'Don Norman', sample: { authors: ['Donald A. Norman'], firstPublishYear: 1988, isbn: '9780465050659',
    subjects: ['Design', 'Industrial design', 'Human factors', 'Usability', 'Human engineering', 'Product design', 'Technology'] } },
  earthsea: { title: 'A Wizard of Earthsea', author: 'Ursula K. Le Guin', sample: { authors: ['Ursula K. Le Guin'], firstPublishYear: 1968,
    subjects: ['Fantasy fiction', 'Wizards', 'Magic', 'Imaginary places', 'Islands', 'Coming of age', 'Young adult fiction'] } },
  foundation: { title: 'Foundation', author: 'Isaac Asimov', sample: { authors: ['Isaac Asimov'], firstPublishYear: 1951, isbn: '9780553293357',
    subjects: ['Science fiction', 'Galactic empire', 'Psychohistory', 'Future', 'Space colonies', 'Imaginary places'] } },
  sapiens: { title: 'Sapiens', author: 'Yuval Noah Harari', sample: { authors: ['Yuval Noah Harari'], firstPublishYear: 2011, isbn: '9780062316097',
    subjects: ['Human evolution', 'Anthropology', 'Civilization', 'History', 'Prehistoric peoples', 'Social evolution', 'Technology and civilization'] } },
  gombrich: { title: 'The Story of Art', author: 'E. H. Gombrich', sample: { authors: ['E. H. Gombrich'], firstPublishYear: 1950, isbn: '9780714832470',
    subjects: ['Art', 'Art history', 'Painting', 'Architecture', 'Sculpture', 'Visual arts'] } },
  electronics: { title: 'Make: Electronics', author: 'Charles Platt', sample: { authors: ['Charles Platt'], firstPublishYear: 2009,
    subjects: ['Electronics', 'Electronic circuits', 'Experiments', 'Amateurs’ manuals', 'Handbooks and manuals', 'Hobbies', 'Do-it-yourself', 'Technology'] } },
  guns: { title: 'Guns, Germs, and Steel', author: 'Jared Diamond', sample: { authors: ['Jared Diamond'], firstPublishYear: 1997, isbn: '9780393317558',
    subjects: ['Civilization', 'Human evolution', 'Anthropology', 'World history', 'Geography', 'Social change', 'Technology and civilization', 'Epidemics'] } },
  wardrobe: { title: 'The Lion, the Witch and the Wardrobe', author: 'C. S. Lewis', sample: { authors: ['C. S. Lewis'], firstPublishYear: 1950,
    subjects: ['Fantasy fiction', 'Magic', 'Talking animals', 'Imaginary places', 'Children’s stories', 'Brothers and sisters'] } },
  neuromancer: { title: 'Neuromancer', author: 'William Gibson', sample: { authors: ['William Gibson'], firstPublishYear: 1984, isbn: '9780441569595',
    subjects: ['Science fiction', 'Cyberspace', 'Artificial intelligence', 'Hackers', 'Dystopias', 'Computer crimes', 'Future'] } },
  leftHand: { title: 'The Left Hand of Darkness', author: 'Ursula K. Le Guin', sample: { authors: ['Ursula K. Le Guin'], firstPublishYear: 1969,
    subjects: ['Science fiction', 'Imaginary places', 'Planets', 'Social change', 'Diplomacy', 'Ice'] } },
  hitch: { title: 'The Hitchhiker’s Guide to the Galaxy', author: 'Douglas Adams', sample: { authors: ['Douglas Adams'], firstPublishYear: 1979, isbn: '9780345391803',
    subjects: ['Science fiction', 'Humorous fiction', 'Space flight', 'Extraterrestrial beings', 'Adventure stories', 'Imaginary places'] } },
  nineteen: { title: 'Nineteen Eighty-Four', author: 'George Orwell', sample: { authors: ['George Orwell'], firstPublishYear: 1949, isbn: '9780451524935',
    subjects: ['Dystopias', 'Totalitarianism', 'Political fiction', 'Science fiction', 'Future', 'Surveillance'] } },
  cosmos: { title: 'Cosmos', author: 'Carl Sagan', sample: { authors: ['Carl Sagan'], firstPublishYear: 1980,
    subjects: ['Astronomy', 'Cosmology', 'Universe', 'Space', 'Life on other planets', 'History of science'] } },
  brief: { title: 'A Brief History of Time', author: 'Stephen Hawking', sample: { authors: ['Stephen Hawking'], firstPublishYear: 1988, isbn: '9780553380163',
    subjects: ['Cosmology', 'Space and time', 'Black holes', 'Big bang theory', 'Physics', 'Universe'] } },
  drawing: { title: 'Drawing on the Right Side of the Brain', author: 'Betty Edwards', sample: { authors: ['Betty Edwards'], firstPublishYear: 1979,
    subjects: ['Drawing', 'Art', 'Creative ability', 'Visual perception', 'Handbooks and manuals'] } },
  krug: { title: 'Don’t Make Me Think', author: 'Steve Krug', sample: { authors: ['Steve Krug'], firstPublishYear: 2000, isbn: '9780321965516',
    subjects: ['Web site development', 'Web sites: design', 'Usability', 'User interfaces (Computer systems)', 'Design', 'Technology'] } },
  arduino: { title: 'Getting Started with Arduino', author: 'Massimo Banzi', sample: { authors: ['Massimo Banzi'], firstPublishYear: 2008,
    subjects: ['Microcontrollers', 'Electronics', 'Arduino', 'Electronic circuits', 'Do-it-yourself', 'Hobbies', 'Handbooks and manuals', 'Technology'] } },
  gene: { title: 'The Selfish Gene', author: 'Richard Dawkins', sample: { authors: ['Richard Dawkins'], firstPublishYear: 1976,
    subjects: ['Evolution', 'Genetics', 'Natural selection', 'Animal behavior', 'Biology', 'Heredity'] } } };

/** Live data arrives -> keep the canvas card in step and rebuild the thematic connections only if a book's themes changed. */
const BOOKS = new BookStore(BOOK_SEEDS, Object.fromEntries(BOOK_IDS.map(id => [id, BY[id].desc])), (id, r) => {
  const it = BY[id]; if (r.title) it.title = r.title; if (r.authors[0]) it.by = r.authors[0];
  if (assignBookThemes(id, r.subjects)) buildRelations(); });
BOOK_IDS.forEach(id => assignBookThemes(id, BOOKS.get(id).record.subjects));   // cached live data wins over the bundled sample
buildRelations(); placeSubs(); buildRelations();
const useBooks = () => useSyncExternalStore(BOOKS.subscribe, BOOKS.getVersion);
const useBook = (id: string) => useSyncExternalStore(BOOKS.subscribe, () => BOOKS.get(id));

/** Demo library holdings. NOT real inventory. Replace with an adapter for the real catalogue (match on ISBN / title) and set isDemo:false. */
const demoCatalogue: LibraryCatalogue = { lookup(id) { const it = BY[id]; if (!it) return null;
  const f = (k: string) => (it.facts.find(x => x[0] === k) || ['', ''])[1], st = f('Status');
  return { shelf: f('Where'), status: st === 'In' ? 'Available now' : st, available: st === 'In', formats: f('Also'), isDemo: true }; } };
let libraryCatalogue: LibraryCatalogue = demoCatalogue;

const IC: Record<Kind, JSX.Element> = {
  book: <g><path d="M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h10" /></g>,
  event: <g><path d="M3 8a2 2 0 0 0 0 8v2h18v-2a2 2 0 0 1 0-8V6H3z" /><path d="M14 6v12" strokeDasharray="2 2" /></g>,
  workshop: <g><rect x="5" y="3" width="14" height="18" rx="1" /><circle cx="12" cy="10" r="3" /><path d="M8 17h8" /></g>,
  space: <g><rect x="4" y="4" width="16" height="16" rx="1" /><path d="M4 16l5-5 4 4 3-3 4 4" /></g>,
  topic: <path d="M5 9h14M5 15h14M9 4L7 20M17 4l-2 16" /> };
function Icon({ k, size = 18 }: { k: Kind; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{IC[k]}</svg>;
}
const AMB: [number, number, number, string][] = ([[1100, 1000, 1100, '#9DB596'], [4700, 900, 1100, '#9FB4C0'], [3300, 1750, 850, '#E3C77F'],
  [5000, 2600, 950, '#8FB5A8'], [4000, 3500, 900, '#E3A98A'], [1000, 3200, 1000, '#DDA9A0'], [2500, 2250, 800, '#C9B7D4']] as [number, number, number, string][]).map(m => [m[0] * SC, m[1] * SC, m[2] * SC, m[3]] as [number, number, number, string]);
const REG: { x: number; y: number; r: number; c: string; p: [number, number, number] }[] = [
  { x: 1100, y: 1000, r: 1100, c: '#FF8A5C', p: [0.5, 1.7, 2.9] }, { x: 4700, y: 900, r: 1100, c: '#B79CFF', p: [2.1, 0.4, 1.2] },
  { x: 3300, y: 1750, r: 800, c: '#FFD23F', p: [1.1, 2.6, 0.3] }, { x: 5000, y: 2600, r: 950, c: '#59D0A0', p: [0.2, 1.1, 2.4] },
  { x: 4000, y: 3500, r: 900, c: '#FF9EC4', p: [2.7, 0.9, 1.9] }, { x: 1000, y: 3200, r: 1000, c: '#FFB347', p: [1.4, 2.2, 0.8] },
  { x: 2500, y: 2250, r: 800, c: '#FFFFFF', p: [0.9, 0.1, 2.0] }].map(g => ({ ...g, x: g.x * SC, y: g.y * SC, r: g.r * SC }));
type Pt = [number, number];
const rd = (p: Pt) => Math.round(p[0]) + ' ' + Math.round(p[1]);
const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const BLOBS = REG.map(g => {
  const pts: Pt[] = [], n = 48;
  for (let i = 0; i < n; i++) { const th = i / n * Math.PI * 2, R = g.r * 0.95 * (1 + 0.2 * Math.sin(2 * th + g.p[0]) + 0.12 * Math.sin(3 * th + g.p[1]) + 0.08 * Math.sin(5 * th + g.p[2]));
    pts.push([g.x + Math.cos(th) * R, g.y + Math.sin(th) * R]); }
  let d = 'M' + rd(mid(pts[n - 1], pts[0])); for (let i = 0; i < n; i++) d += 'Q' + rd(pts[i]) + ' ' + rd(mid(pts[i], pts[(i + 1) % n]));
  return { c: g.c, d: d + 'Z' };
});
/** The thematic regions are hand-cut paper shapes with an ink outline, a hard shadow and a dot screen. Static, so it is drawn once. */
const Terrain = React.memo(function Terrain() {
  return (<svg width={WW} height={WH} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', overflow: 'visible' }}>
    <defs><pattern id="dots" width="28" height="28" patternUnits="userSpaceOnUse"><circle cx="14" cy="14" r="3.4" fill="#10143A" fillOpacity=".16" /></pattern></defs>
    {BLOBS.map((g, i) => <path key={'s' + i} d={g.d} transform="translate(16 18)" fill="#10143A" fillOpacity=".14" />)}
    {BLOBS.map((g, i) => <path key={i} d={g.d} fill={g.c} fillOpacity=".94" stroke="#10143A" strokeWidth="6" strokeLinejoin="round" />)}
    {BLOBS.map((g, i) => <path key={'d' + i} d={g.d} fill="url(#dots)" />)}
  </svg>);
});
const MiniTerrain = React.memo(function MiniTerrain({ ms }: { ms: number }) {
  return (<svg width={WW * ms} height={WH * ms} viewBox={`0 0 ${WW} ${WH}`} style={{ position: 'absolute', left: 0, top: 0 }}>
    {BLOBS.map((g, i) => <path key={i} d={g.d} fill={g.c} stroke="#10143A" strokeWidth="26" />)}
  </svg>);
});
const COVER: Record<string, [string, string, string, number]> = {
  hp: ['#FF8A5C', '#10143A', 'repeating-linear-gradient(90deg,#10143A 0 3px,transparent 3px 12px)', 16],
  hobbit: ['#59D0A0', '#10143A', 'radial-gradient(circle at 50% 70%, transparent 0 30px, #10143A 31px 35px, transparent 36px)', 48],
  dune: ['#FFD23F', '#10143A', 'linear-gradient(to top,#FF8A5C 0 28%,#FFB347 28% 56%,transparent 56%)', 45],
  everyday: ['#FFFFFF', '#10143A', 'repeating-linear-gradient(to bottom,#FF6B4A 0 10px,transparent 10px 22px)', 28],
  earthsea: ['#8FB4FF', '#10143A', 'repeating-radial-gradient(circle at 50% 130%, transparent 0 14px, #10143A 15px 17px)', 40],
  foundation: ['#10143A', '#FFFFFF', 'repeating-radial-gradient(circle at 50% 80%, transparent 0 12px, #FFD23F 13px 15px)', 45],
  sapiens: ['#FF9EC4', '#10143A', 'linear-gradient(90deg,#10143A 0 12%,transparent 12% 24%,#10143A 24% 36%,transparent 36%)', 30],
  gombrich: ['#FFFFFF', '#10143A', 'linear-gradient(90deg,#FF6B4A 0 25%,#59D0A0 25% 50%,#FFD23F 50% 75%,#8FB4FF 75%)', 14],
  wardrobe: ['#8FB4FF', '#10143A', 'linear-gradient(to top,#FFFFFF 0 18%,transparent 18%)', 40],
  neuromancer: ['#10143A', '#59D0A0', 'repeating-linear-gradient(0deg,rgba(89,208,160,.45) 0 2px,transparent 2px 9px)', 70],
  leftHand: ['#FFFFFF', '#10143A', 'linear-gradient(160deg,transparent 50%,#B79CFF 50%)', 60],
  hitch: ['#59D0A0', '#10143A', 'radial-gradient(circle at 30% 60%,#FFD23F 0 7px,#10143A 7px 10px,transparent 11px)', 60],
  nineteen: ['#FF6B4A', '#10143A', 'linear-gradient(to bottom,transparent 40%,#10143A 40% 52%,transparent 52%)', 70],
  cosmos: ['#2B3A9E', '#FFFFFF', 'radial-gradient(circle at 70% 30%,#FFD23F 0 4px,transparent 5px),radial-gradient(circle at 30% 60%,#FFFFFF 0 3px,transparent 4px)', 100],
  brief: ['#B79CFF', '#10143A', 'repeating-radial-gradient(circle at 50% 60%,transparent 0 10px,#10143A 11px 13px)', 70],
  drawing: ['#FFFFFF', '#10143A', 'linear-gradient(90deg,#10143A 0 2px,transparent 2px) 0 0/18px 18px', 35],
  krug: ['#FFD23F', '#10143A', 'linear-gradient(to bottom,#10143A 0 6px,transparent 6px 14px,#10143A 14px 18px,transparent 18px)', 25],
  arduino: ['#59D0A0', '#10143A', 'linear-gradient(rgba(16,20,58,.3) 1px,transparent 1px) 0 0/14px 14px, linear-gradient(90deg,rgba(16,20,58,.3) 1px,transparent 1px) 0 0/14px 14px', 55],
  guns: ['#FFB347', '#10143A', 'linear-gradient(to top,#10143A 0 22%,transparent 22%)', 40],
  gene: ['#8FB4FF', '#10143A', 'repeating-linear-gradient(60deg,#10143A 0 3px,transparent 3px 16px)', 55],
  electronics: ['#2B3A9E', '#FFFFFF', 'linear-gradient(rgba(255,255,255,.28) 1px,transparent 1px) 0 0/16px 16px, linear-gradient(90deg,rgba(255,255,255,.28) 1px,transparent 1px) 0 0/16px 16px', 50] };
const TK: Record<string, string> = { stargaze: '#B79CFF', bookswap: '#FFB347', hackday: '#59D0A0', authors: '#FF9EC4', histwalk: '#FFD23F', fbc: '#FF8A5C', film: '#59D0A0', poetry: '#FFD23F', lecture: '#8FB4FF', repair: '#FF9EC4' };
const POSTER: Record<string, [string, string]> = { zine: ['#FF9EC4', '#10143A'], arduinoW: ['#59D0A0', '#10143A'], worldw: ['#B79CFF', '#10143A'], uxw: ['#FFD23F', '#FF6B4A'], cww: ['#FFD23F', '#FF6B4A'], print: ['#8FB4FF', '#10143A'], dart: ['#FF9EC4', '#2B3A9E'], sketch: ['#59D0A0', '#10143A'],
  code: ['#FFFFFF', '#FF6B4A'], bookbind: ['#FFB347', '#10143A'], photo: ['#B79CFF', '#10143A'], storytime: ['#FF8A5C', '#2B3A9E'] };
const SCENE: Record<string, JSX.Element> = {
  kids: <g><rect width="100" height="70" fill="#F0D9B0" /><rect y="50" width="100" height="20" fill="#C98B6B" /><circle cx="30" cy="48" r="14" fill="#6B8F71" /><circle cx="64" cy="50" r="11" fill="#B5593C" /><rect x="44" y="14" width="10" height="24" fill="#3F5B47" /><rect x="56" y="18" width="10" height="20" fill="#C99A3B" /><rect x="68" y="12" width="10" height="26" fill="#5C7480" /><rect x="10" y="22" width="24" height="3" fill="#8A5A3C" /></g>,
  listen: <g><rect width="100" height="70" fill="#3A2F2A" /><circle cx="36" cy="38" r="22" fill="#15110F" /><circle cx="36" cy="38" r="8" fill="#B5593C" /><circle cx="36" cy="38" r="2" fill="#F1E5CC" /><path d="M62 52v-14a14 14 0 0 1 28 0v14" fill="none" stroke="#E7DDC3" strokeWidth="4" /><rect x="58" y="46" width="8" height="14" rx="3" fill="#E7DDC3" /><rect x="86" y="46" width="8" height="14" rx="3" fill="#E7DDC3" /></g>,
  vrlab: <g><rect width="100" height="70" fill="#233D4D" /><rect x="22" y="22" width="56" height="26" rx="10" fill="#101820" /><circle cx="38" cy="35" r="7" fill="#6FD3C0" /><circle cx="62" cy="35" r="7" fill="#6FD3C0" /><path d="M10 60h80" stroke="#6FD3C0" strokeWidth="1.5" strokeDasharray="3 4" /></g>,
  maker: <g><rect width="100" height="70" fill="#C9B79A" /><rect y="48" width="100" height="22" fill="#8A7457" /><rect x="14" y="20" width="34" height="28" fill="#3F5B47" /><rect x="19" y="26" width="24" height="16" fill="#E7DDC3" /><rect x="60" y="14" width="30" height="5" fill="#6B5640" /><rect x="63" y="6" width="6" height="8" fill="#C4694A" /><rect x="73" y="8" width="6" height="6" fill="#D8B867" /><rect x="62" y="34" width="26" height="14" fill="#B5593C" /></g>,
  study: <g><rect width="100" height="70" fill="#B9C4B0" /><rect x="58" y="8" width="30" height="34" fill="#F1EBD6" /><path d="M73 8v34M58 25h30" stroke="#B9C4B0" strokeWidth="2" /><rect y="50" width="100" height="20" fill="#7C6A52" /><rect x="14" y="44" width="40" height="6" fill="#4F6B55" /><path d="M24 44V28l12-8" stroke="#2B2A26" strokeWidth="2" fill="none" /><path d="M34 16l10 6-8 8z" fill="#D8B867" /></g>,
  quiet: <g><rect width="100" height="70" fill="#D8C3A5" /><rect y="52" width="100" height="18" fill="#9B8460" /><rect x="18" y="30" width="38" height="24" rx="8" fill="#B5593C" /><rect x="14" y="36" width="10" height="20" rx="5" fill="#9C4A30" /><rect x="50" y="36" width="10" height="20" rx="5" fill="#9C4A30" /><path d="M76 52V16" stroke="#2B2A26" strokeWidth="2" /><circle cx="76" cy="14" r="7" fill="#F4E3A8" /></g>,
  studio: <g><rect width="100" height="70" fill="#2F4F3E" /><g fill="#3E6350"><rect x="8" y="8" width="16" height="16" /><rect x="28" y="8" width="16" height="16" /><rect x="8" y="28" width="16" height="16" /><rect x="28" y="28" width="16" height="16" /></g><rect y="56" width="100" height="14" fill="#1F352A" /><circle cx="70" cy="26" r="9" fill="#D8B867" /><path d="M70 35v22M60 58h20" stroke="#EDE3C8" strokeWidth="2.5" /></g>,
  cafe: <g><rect width="100" height="70" fill="#C98B6B" /><rect y="52" width="100" height="18" fill="#8A5A3C" /><circle cx="50" cy="46" r="20" fill="#F1E5CC" /><rect x="46" y="46" width="8" height="20" fill="#6B4630" /><path d="M38 40h24" stroke="#C4694A" strokeWidth="3" /><path d="M20 0v16M80 0v12" stroke="#2B2A26" /><circle cx="20" cy="18" r="5" fill="#F4E3A8" /><circle cx="80" cy="14" r="5" fill="#F4E3A8" /></g> };

/** Real cover when the Covers API image loads; otherwise the generated cover. Reports whether the image is showing. */
function CoverImg({ r, size, cls, onShow }: { r: BookRecord; size: 'S' | 'M' | 'L'; cls: string; onShow?: (v: boolean) => void }) {
  const url = coverUrl(r, size), [st, setSt] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => { setSt('idle'); }, [url]);
  useEffect(() => { onShow && onShow(st === 'ok'); }, [st]);
  if (!url || st === 'fail') return null;
  return <img className={cls} src={url} alt="" decoding="async" referrerPolicy="no-referrer" onLoad={() => setSt('ok')} onError={() => setSt('fail')} style={{ opacity: st === 'ok' ? 1 : 0 }} />;
}
function BookFace({ it, kt, xt }: { it: Item; kt: JSX.Element; xt: JSX.Element }) {
  const bv = useBook(it.id), b = bv.record, loading = bv.summary === 'loading', cv = COVER[it.id] || ['#8FB4FF', '#10143A', '', 0], [real, setReal] = useState(false), w = it.w, shelf = it.facts[0][1].split('shelf ')[1] || '';
  const author = b.authors[0] || it.by || '';
  return (<div className={`face book ${real ? 'hascv' : ''} ${loading ? 'ldg' : ''}`} style={{ background: cv[0], color: cv[1] }}><i className="spine" />
    {!real && cv[2] && <div className="mot" style={{ background: cv[2], height: `${cv[3]}%` }} />}
    <CoverImg r={b} size="M" cls="cvimg" onShow={setReal} />{kt}
    {real ? <div className="bcap"><b className="btitle">{b.title}</b><span className="by">{author}</span></div>
      : <><b className="btitle" style={{ fontSize: Math.round(w * 0.125) }}>{b.title}</b><span className="by">{author}</span></>}
    <span className="lbl">{shelf}</span>{xt}</div>);
}
function Card({ it, st, onOpen, pulse }: { it: Item; st: string; onOpen: (id: string) => void; ver?: string; pulse?: boolean }) {
  const K = KIND[it.kind], w = it.w;
  const style = { left: it.x - it.w / 2, top: it.y - it.h / 2, width: it.w, height: it.h, ['--r' as any]: `${it.rot || 0}deg` };
  const kt = <span className="kt" style={{ background: K.bg, color: K.fg }}><Icon k={it.kind} />{K.label}</span>;
  const xt = <div className="xtra">{it.kind === 'book' && <div className="dm">Demo library data</div>}{it.facts.slice(0, 3).map(f => <div key={f[0]}><b>{f[0]}</b> {f[1]}</div>)}</div>;
  let face;
  if (it.kind === 'book') face = <BookFace it={it} kt={kt} xt={xt} />;
  else if (it.kind === 'event') face = (<div className="face event">
    <div className="am">{kt}<b className="btitle" style={{ fontSize: Math.round(w * 0.078) }}>{it.title}</b><span className="by">{it.facts[0][1]}</span></div>
    <div className="as" style={{ background: TK[it.id] || '#C4694A' }}><Icon k="event" size={26} /><span>Admit one</span><i className="bar" /></div></div>);
  else if (it.kind === 'workshop') { const po = POSTER[it.id] || ['#F3E3C3', '#B5593C'];
    face = (<div className="face poster" style={{ background: po[0] }}><i className="tape" /><div className="pi" style={{ borderColor: '#10143A' }}>
      {kt}<span className="pc" style={{ background: `radial-gradient(circle, ${po[1]} 0 36%, transparent 37% 45%, ${po[1]} 46% 51%, transparent 52% 61%, ${po[1]} 62% 66%, transparent 67%)` }}><Icon k="workshop" size={30} /></span>
      <b className="btitle" style={{ fontSize: Math.round(w * 0.09) }}>{it.title}</b><span className="by">{it.facts[0][1]}</span></div>{xt}</div>); }
  else if (it.kind === 'space') {
    if (DOCS[it.id]) face = (<div className="face doc">{kt}<span className="stamp">{DOCS[it.id]}</span>
      <div><b className="btitle" style={{ fontSize: Math.round(w * 0.1) }}>{it.title}</b><span className="by" style={{ display: 'block', marginTop: 4 }}>{it.facts[0][1]}</span></div>{xt}</div>);
    else face = (<div className="face photo"><div className="ph"><svg viewBox="0 0 100 70" preserveAspectRatio="xMidYMid slice">{SCENE[it.id]}</svg>{kt}</div>
      <div className="cap"><b className="btitle" style={{ fontSize: Math.round(w * 0.078) }}>{it.title}</b><span className="by">{it.facts[0][1]}</span></div>{xt}</div>); }
  else face = SUBP[it.id] ? (<div className="face topicw sub"><b className="btitle" style={{ fontSize: 36 }}>{it.title}</b></div>)
    : (<div className="face topicw"><span className="tl">Topic</span><b className="btitle" style={{ fontSize: Math.round(it.h * 0.76) }}>{it.title}</b>
    <span className="by" style={{ color: 'var(--mute)' }}>{REL[it.id].length} related resources</span></div>);
  return <div data-id={it.id} className={`card ${st} ${pulse ? 'pulse' : ''} ${it.kind === 'topic' ? (SUBP[it.id] ? 'tsub' : 'tmain') : ''}`} style={style} role="button" tabIndex={0} aria-label={`${K.label}: ${it.title}`}
    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(it.id); } }}>
    <div className="fl" style={{ animationDuration: `${8 + hs(it.id, 6) * 5}s`, animationDelay: `-${hs(it.id, 7) * 8}s` }}>{face}</div></div>;
}

const IP: Record<string, JSX.Element> = {
  pin: <g><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.4" /></g>,
  cal: <g><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></g>,
  clock: <g><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></g>,
  check: <g><circle cx="12" cy="12" r="8.5" /><path d="M8 12.5l2.7 2.7L16 9.5" /></g>,
  ticket: <g><path d="M3 8a2 2 0 0 0 0 8v2h18v-2a2 2 0 0 1 0-8V6H3z" /><path d="M14 6v12" strokeDasharray="2 2" /></g>,
  shelf: <g><path d="M4 20V5M10 20V5M16 20l3-15M3 20h18" /></g>,
  formats: <g><path d="M4 14v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><rect x="17" y="14" width="4" height="6" rx="1.5" /></g>,
  compass: <g><circle cx="12" cy="12" r="8.5" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></g>,
  chev: <path d="M9 5l7 7-7 7" />, back: <path d="M19 12H5M11 6l-6 6 6 6" />, x: <path d="M6 6l12 12M18 6L6 18" /> };
function Ico({ n, size = 22 }: { n: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{IP[n]}</svg>;
}
const DOCS: Record<string, string> = { archive: 'Archive', dres: 'Online', ebooks: 'Online', courses: 'Online', newsarch: 'Archive' };
const isDigital = (it: Item) => ['dres', 'ebooks', 'courses', 'newsarch'].includes(it.id);
const fv = (it: Item, k: string) => { const f = it.facts.find(x => x[0] === k); return f ? f[1] : ''; };
const walkIn = (it: Item) => /walk in/i.test(fv(it, 'Sign up'));
interface Entry { id: string; scroll: number; view: View | null; focus: View | null }
function rowsOf(it: Item) {
  const R: { ic: string; label: string; value: string; tone?: string }[] = [];
  const add = (ic: string, label: string, value: string, tone?: string) => { if (value && value !== 'None') R.push({ ic, label, value, tone }); };
  if (it.kind === 'book') { const L = libraryCatalogue.lookup(it.id, BOOKS.get(it.id).record);
    if (L) { add('shelf', 'Shelf location', L.shelf); add('check', 'Availability', L.status, /loan/i.test(L.status) ? 'wait' : 'ok'); add('formats', 'Also available as', L.formats); } }
  else if (it.kind === 'event' || it.kind === 'workshop') { add('cal', 'Date and time', fv(it, 'When')); add('pin', 'Location', fv(it, 'Where')); add('ticket', 'Registration', fv(it, 'Sign up')); }
  else if (it.kind === 'space') { add('pin', isDigital(it) ? 'Access' : 'Location', fv(it, 'Where')); add('clock', isDigital(it) ? 'Availability' : 'Opening hours', fv(it, 'Open')); add('ticket', 'Booking', fv(it, 'Book')); }
  else { add('compass', 'Good places to start', fv(it, 'Start with')); add('pin', 'Find it in the library', fv(it, 'Where')); }
  return R;
}
function ctaOf(it: Item): { label: string; done: string } | null {
  if (it.kind === 'book') return /loan/i.test((libraryCatalogue.lookup(it.id, BOOKS.get(it.id).record) || { status: '' }).status) ? { label: 'Join the waiting list', done: 'You are on the waiting list' } : { label: 'Reserve this book', done: 'Reserved for you' };
  if (it.kind === 'event' || it.kind === 'workshop') return walkIn(it) ? { label: 'Add to my visit', done: 'Added to your visit' } : { label: 'Sign up', done: 'You are signed up' };
  if (it.kind === 'space' && !isDigital(it)) return fv(it, 'Book') ? { label: 'Book a room', done: 'Room requested' } : { label: 'Add to my visit', done: 'Added to your visit' };
  return null;
}
function qrTextOf(it: Item) {
  if (it.kind === 'book') return 'Scan to save this book to your phone. Reserving is a demo action for now.';
  if (it.kind === 'event' || it.kind === 'workshop') return walkIn(it) ? 'Scan to add the date to your phone’s calendar.' : 'Scan to sign up and add the date to your phone’s calendar.';
  if (it.kind === 'space') return isDigital(it) ? 'Scan to open the digital library on your phone.' : 'Scan to keep the opening hours and directions on your phone.';
  return 'Scan to get a reading list for this topic on your phone.';
}
const joinList = (a: string[]) => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
function relIntro(it: Item) {
  const c: Record<string, number> = {};
  REL[it.id].forEach(r => BY[r.id].tags.filter(t => it.tags.includes(t)).forEach(t => { c[t] = (c[t] || 0) + 1; }));
  const top = Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => TAGL[e[0]].toLowerCase());
  return `Connected to ${REL[it.id].length} other offerings through ${joinList(top)}.`;
}

const SRC_LABEL = (b: BookRecord) => b.source === 'open-library' ? 'Open Library' : 'offline sample';
function BookDetails({ it }: { it: Item }) {
  const v = BOOKS.get(it.id), b = v.record, [more, setMore] = useState(false);
  useEffect(() => { BOOKS.ensureDetail(it.id); }, [it.id]);
  const themed = new Set((BOOK_THEMES[it.id] || []).map(h => h.via[0])), busy = v.summary === 'loading' || v.detail === 'loading', failed = v.summary === 'error' || v.detail === 'error';
  const meta = [b.isbn && `ISBN ${b.isbn}`, b.editionCount && `${b.editionCount} editions`, b.languages.length && (b.languages.length > 3 ? `${b.languages.slice(0, 3).join(', ')} +${b.languages.length - 3}` : b.languages.join(', ')), b.publisher].filter(Boolean) as string[];
  return (<div className="bkd">
    {busy && <p className="bst" role="status"><i className="spin" />Loading details from Open Library…</p>}
    {!busy && failed && <p className="bst err" role="status"><span>Open Library unreachable: showing bundled sample details.</span><button onClick={() => BOOKS.retry(it.id)}>Retry</button></p>}
    <p className={`ipd ${more ? '' : 'clamp'}`}>{b.description || it.desc}</p>
    {(b.description || it.desc).length > 170 && <button className="more" onClick={() => setMore(!more)} aria-expanded={more}>{more ? 'Show less' : 'Read more'}</button>}
    {b.subjects.length > 0 && <ul className="chips" aria-label="Subjects">{b.subjects.slice(0, 6).map(s => <li key={s} className={themed.has(s) ? 'm' : ''}>{s}</li>)}</ul>}
    {meta.length > 0 && <p className="bmeta">{meta.join(' · ')}</p>}
  </div>);
}
/* =====================================================================
   RENDER CORE: camera limits, culling, memoised layers, debug HUD
   ===================================================================== */
const MAXK = 2, FLOORK = 0.15, PADW = 160, EXPOSE = 0.15, RUBBER = 140;
const CB = (() => { const xs = ITEMS.map(i => i.x - i.w / 2), xe = ITEMS.map(i => i.x + i.w / 2), ys = ITEMS.map(i => i.y - i.h / 2), ye = ITEMS.map(i => i.y + i.h / 2);
  const x0 = Math.min(...xs), x1 = Math.max(...xe), y0 = Math.min(...ys), y1 = Math.max(...ye);
  return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
    mx: ITEMS.reduce((s, i) => s + i.x, 0) / ITEMS.length, my: ITEMS.reduce((s, i) => s + i.y, 0) / ITEMS.length }; })();
interface Insets { r: number; b: number }
/** Smallest zoom: the whole populated canvas fits the viewport, but never so small that cards stop being recognisable. */
const minKOf = (w: number, h: number) => clamp(Math.max(FLOORK, Math.min(w / (CB.w + 2 * PADW), h / (CB.h + 2 * PADW))), 0.1, MAXK * 0.6);
const rub = (d: number) => RUBBER * (1 - Math.exp(-d / RUBBER));
/** Zoom limit. `soft` lets a gesture stretch slightly past the limit with growing resistance; it springs back on release. */
const limitK = (k: number, w: number, h: number, soft: boolean) => { const lo = minKOf(w, h);
  if (k < lo) return soft ? Math.max(lo * 0.8, lo * Math.pow(k / lo, 0.35)) : lo;
  if (k > MAXK) return soft ? Math.min(MAXK * 1.12, MAXK * Math.pow(k / MAXK, 0.35)) : MAXK; return k; };
/** Pan limit: the visible area may extend past the populated canvas by a small margin only. */
function limitXY(x: number, y: number, k: number, w: number, h: number, ins: Insets, soft: boolean) {
  const vw = (w - ins.r) / k, vh = (h - ins.b) / k;
  const axis = (pos: number, c0: number, c1: number, v: number) => { const lo = c0 - PADW - EXPOSE * v, hi = c1 + PADW + EXPOSE * v - v;
    if (lo > hi) return (lo + hi) / 2; if (pos < lo) return soft ? lo - rub((lo - pos) * k) / k : lo; if (pos > hi) return soft ? hi + rub((pos - hi) * k) / k : hi; return pos; };
  const left = axis(-x / k, CB.x0, CB.x1, vw), top = axis(-y / k, CB.y0, CB.y1, vh); return { x: -left * k, y: -top * k }; }
/** A composed overview: the populated canvas, centred between its bounding box and its centre of mass, slightly tighter than the minimum zoom. */
function overviewOf(w: number, h: number): View {
  const k = clamp(minKOf(w, h) * 1.04, minKOf(w, h), 0.7), cx = (CB.cx + CB.mx) / 2, cy = (CB.cy + CB.my) / 2 - 20;
  const p = limitXY(w / 2 - cx * k, h / 2 - cy * k + 24, k, w, h, { r: 0, b: 0 }, false); return { k, x: p.x, y: p.y }; }
const lodOf = (k: number) => (k < 0.42 ? 'far' : k < 0.8 ? 'mid' : 'near') + (k > 1.3 ? ' deep' : '');
/** Semantic zoom. Continuous fades driven by the camera zoom (CSS variables written with the transform, so no React render and no popping):
    --mo/--ms  main topic name: strong when far, quieter and smaller as the cards take over.
    --so       subtopic names: absent in the overview, fade in at mid zoom.
    --eo       the few resting background connections. */
const ease = (t: number) => t * t * (3 - 2 * t), ramp = (k: number, a: number, b: number) => ease(clamp((k - a) / (b - a), 0, 1));
const semVars = (k: number) => ({ ['--mo' as any]: (1 - 0.5 * ramp(k, 0.5, 1) - 0.4 * ramp(k, 1, 1.5)).toFixed(3), ['--ms' as any]: (1 - 0.42 * ramp(k, 0.5, 1.4)).toFixed(3),
  ['--so' as any]: (ramp(k, 0.42, 0.68) * (1 - 0.3 * ramp(k, 1.2, 1.7))).toFixed(3), ['--eo' as any]: ramp(k, 0.46, 0.8).toFixed(3) });
const tf = (v: View) => `translate3d(${v.x}px,${v.y}px,0) scale(${v.k})`;
/** Which resources are mounted. Everything within ~30% of a screen of the viewport, plus pinned items; leaves only after ~65%, so nothing pops while moving. */
function cullSet(v: View, w: number, h: number, prev: Set<string>, pins: Set<string>) {
  const k = v.k, ext = Math.max(w, h) / k, m1 = ext * 0.3 + 160, m2 = ext * 0.65 + 320, L = -v.x / k, T = -v.y / k, R = (w - v.x) / k, B = (h - v.y) / k, out = new Set<string>();
  for (const it of ITEMS) { const hw = it.w / 2 + 30, hh = it.h / 2 + 30, dx = Math.max(L - (it.x + hw), it.x - hw - R, 0), dy = Math.max(T - (it.y + hh), it.y - hh - B, 0), d = Math.max(dx, dy);
    if (d <= m1 || (prev.has(it.id) && d <= m2) || pins.has(it.id)) out.add(it.id); }
  if (out.size === prev.size && [...out].every(i => prev.has(i))) return prev; return out; }

const edgeCache = new Map<string, { d: string; mx: number; my: number }>();
/** A connection is a gentle curve. Of a few possible bends the one that crosses the fewest topic names (heavily weighted) and cards is used,
    so lines avoid running through labels wherever the layout allows. Cached per pair. */
const edgeGeo = (a: Item, b: Item) => { const key = a.id + '|' + b.id; let e = edgeCache.get(key);
  if (!e) { const dx = b.x - a.x, dy = b.y - a.y, obs = ITEMS.filter(o => o !== a && o !== b).map(o => ({ x0: o.x - o.w / 2 - 14, x1: o.x + o.w / 2 + 14, y0: o.y - o.h / 2 - 14, y1: o.y + o.h / 2 + 14, wt: o.kind === 'topic' ? 4 : 1 }));
    let best = { f: 0.12, c: Infinity };
    for (const f of [0.12, -0.12, 0.24, -0.24, 0.36, -0.36]) { const cx = (a.x + b.x) / 2 - dy * f, cy = (a.y + b.y) / 2 + dx * f; let c = Math.abs(f) * 3;
      for (let t = 0.08; t < 0.95; t += 0.06) { const u = 1 - t, x = u * u * a.x + 2 * u * t * cx + t * t * b.x, y = u * u * a.y + 2 * u * t * cy + t * t * b.y;
        for (const o of obs) if (x > o.x0 && x < o.x1 && y > o.y0 && y < o.y1) c += o.wt; }
      if (c < best.c) best = { f, c }; }
    const cx = (a.x + b.x) / 2 - dy * best.f, cy = (a.y + b.y) / 2 + dx * best.f;
    e = { d: `M${a.x},${a.y} Q${cx},${cy} ${b.x},${b.y}`, mx: (a.x + b.x) / 4 + cx / 2, my: (a.y + b.y) / 4 + cy / 2 }; edgeCache.set(key, e); } return e; };

/** A card that throws must not blank the map: it is replaced by a quiet placeholder and the error is logged to the debug HUD. */
class Guard extends React.Component<{ it: Item; children?: any }, { bad: boolean }> {
  state = { bad: false }; static getDerivedStateFromError() { return { bad: true }; }
  componentDidCatch(e: any) { DBG.err(`card ${this.props.it.id}: ${e && e.message}`); }
  render() { const it = this.props.it; return this.state.bad
    ? <div className="card" style={{ left: it.x - it.w / 2, top: it.y - it.h / 2, width: it.w, height: it.h }}><div className="face errf" /></div> : this.props.children; } }
const CardM = React.memo(Card);

/** How many of a resource's strongest connections are drawn at first; the rest can be revealed on request. */
const TOPN = 4;
const EDGE_COL: Record<string, string> = { book: '#2F5BFF', event: '#FF6B4A', workshop: '#FFB000', space: '#1FAE7C', topic: '#10143A' };
const shortWhy = (t: string) => (t.length > 40 ? t.slice(0, 38).trimEnd() + '…' : t);
/** A handful of important, short, cross-kind connections that rest on the map at very low opacity (and only once the cards are big enough to see). */
let sigKey = -1, sigList: [string, string][] = [];
const getSig = () => { if (sigKey === RELV) return sigList; sigKey = RELV; const per: Record<string, number> = {};
  sigList = BRIDGES.filter(([a, b]) => BY[a].kind !== 'topic' && BY[b].kind !== 'topic' && BY[a].kind !== BY[b].kind).map(([a, b]) => ({ a, b, d: Math.hypot(BY[a].x - BY[b].x, BY[a].y - BY[b].y) }))
    .filter(r => r.d < 1100).sort((p, q) => p.d - q.d).filter(r => { const ar = areaOf(BY[r.a]); per[ar] = (per[ar] || 0) + 1; return per[ar] <= 2; }).slice(0, 9).map(r => [r.a, r.b] as [string, string]); return sigList; };
type RelRow = { id: string; why: string; how?: string };
const RelGroup = ({ fid, list, glow, cls }: { fid: string; list: RelRow[]; glow: string | null; cls: string }) => (<g className={cls}>
  {list.map((r, i) => { const o = BY[r.id], e = edgeGeo(BY[fid], o), col = EDGE_COL[o.kind]; return (<g key={r.id} style={{ color: 'var(--ink)' }}>
    <g className={glow === r.id ? 'gl' : ''}><path d={e.d} className="ed" pathLength={1} fill="none" stroke="#10143A" strokeWidth={glow === r.id ? 13 : 11} strokeLinecap="round" style={{ animationDelay: `${i * 90}ms` }} />
      <path d={e.d} className="ed" pathLength={1} fill="none" stroke={col} strokeWidth={glow === r.id ? 7 : 5} strokeLinecap="round" style={{ animationDelay: `${i * 90}ms` }} /></g>
    <text className="el" x={e.mx} y={e.my} textAnchor="middle" fontSize="28" fill="#10143A" stroke="#fff" strokeWidth="12" paintOrder="stroke" style={{ fontFamily: 'DM Sans, sans-serif', fontWeight: 700, animationDelay: `${350 + i * 90}ms` }}>{shortWhy(r.how || r.why)}</text></g>); })}</g>);
/** Connection lines. Re-renders only when the selection, the shown list, the glowing line, the visible set or the relations change, never per camera frame.
    When the selection moves, the previous lines fade out while the new ones draw in. */
const Edges = React.memo(function Edges({ fid, list, glow, whisper, vis, relv }: { fid: string | null; list: RelRow[]; glow: string | null; whisper: { a: string; b: string; why: string } | null; vis: Set<string>; relv: number }) {
  const last = useRef<{ fid: string | null; list: RelRow[] }>({ fid: null, list: [] }), [ghost, setGhost] = useState<{ fid: string; list: RelRow[]; n: number } | null>(null);
  useEffect(() => { const p = last.current; let t = 0; if (p.fid && p.fid !== fid) { setGhost({ ...p, n: Date.now() } as any); t = window.setTimeout(() => setGhost(null), 700); } last.current = { fid, list }; return () => clearTimeout(t); }, [fid]);
  useEffect(() => { last.current = { fid, list }; }, [list]);
  const sig = fid ? [] : getSig().filter(([a, b]) => vis.has(a) || vis.has(b));
  return (<svg width={WW} height={WH} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', overflow: 'visible' }}>
    <g className="sig" style={{ opacity: fid ? 0 : 'var(--eo, 0)' }}>{sig.map(([a, b]) => <path key={a + b} d={edgeGeo(BY[a], BY[b]).d} fill="none" stroke="#10143A" strokeWidth="3" strokeLinecap="round" opacity=".5" />)}</g>
    {ghost && <RelGroup key={'o' + ghost.fid + ghost.n} fid={ghost.fid} list={ghost.list} glow={null} cls="eout" />}
    {fid && <RelGroup key={'i' + fid} fid={fid} list={list} glow={glow} cls="ein" />}
    {!fid && whisper && (() => { const A = BY[whisper.a], B = BY[whisper.b], e = edgeGeo(A, B); return (<g style={{ color: 'var(--ink)' }}>
      <path d={e.d} className="wh" fill="none" stroke="#B5593C" strokeWidth="5" strokeLinecap="round" />
      <text x={e.mx} y={e.my} textAnchor="middle" fontSize="30" fill="currentColor" stroke="var(--bg)" strokeWidth="9" paintOrder="stroke" style={{ fontFamily: 'DM Sans, sans-serif', fontWeight: 700 }}>{KIND[A.kind].label} ↔ {KIND[B.kind].label}: {whisper.why}</text></g>); })()}
  </svg>); });

/** Idle spotlight layer: drawn above the dark overlay in the same world coordinates, so the lit cards stay in place while the camera moves. */
function Stage({ hl, lit, next, onOpen }: { hl: string; lit: string[]; next: string | null; onOpen: (id: string) => void }) {
  return (<>
    <svg width="1" height="1" className={next ? 'hasnx' : ''} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}>
      {lit.map(id => <path key={id} d={edgeGeo(BY[hl], BY[id]).d} className={`pl ${id === next ? 'nx' : ''}`} fill="none" strokeLinecap="round" />)}</svg>
    {lit.map(id => <Guard key={'s' + id} it={BY[id]}><CardM it={BY[id]} st="rel" onOpen={onOpen} ver={BY[id].title} /></Guard>)}
    <Guard key={'s' + hl} it={BY[hl]}><CardM it={BY[hl]} st="sel" onOpen={onOpen} ver={BY[hl].title} /></Guard></>); }

function Hud({ snap }: { snap: () => any }) {
  const [s, setS] = useState<any>(null), fr = useRef({ n: 0, t: performance.now() });
  useEffect(() => { let raf = 0; const loop = () => { fr.current.n++; raf = requestAnimationFrame(loop); }; raf = requestAnimationFrame(loop);
    const iv = setInterval(() => { const now = performance.now(), f = Math.round(fr.current.n * 1000 / (now - fr.current.t)); fr.current = { n: 0, t: now }; setS({ ...snap(), fps: f }); }, 500);
    return () => { cancelAnimationFrame(raf); clearInterval(iv); }; }, []);
  if (!s) return null; const a = s.api;
  return <div className="hud" role="status">{[`zoom   ${s.zoom.toFixed(3)}  (min ${s.minK.toFixed(2)}, max ${MAXK})`, `camera ${Math.round(s.cam[0])}, ${Math.round(s.cam[1])}`, `state  ${s.mode}`,
    `items  ${s.total} total, ${s.rendered} rendered${s.stage ? ' + ' + s.stage + ' lit' : ''}`, `api    ${a.ready} ok, ${a.loading} loading, ${a.error} failed${a.offline ? ' (paused)' : ''}, ${a.queued} queued`,
    `anim   ${s.anims.length ? s.anims.join(', ') : 'none'}`, `fps    ${s.fps}`, `errors ${s.errors.length ? s.errors.length + ': ' + s.errors[s.errors.length - 1] : 'none'}`].join('\n')}</div>; }

type Mode = 'exploring' | 'reading' | 'toIdle' | 'idle' | 'returning';
const TAGLINES = ['Touch to explore', 'Follow your curiosity', 'What will you discover today?', 'One discovery leads to another', 'More than books'];
const IDLE_MS = (() => { try { const n = Number(new URLSearchParams(location.search).get('idle')); return n > 0 ? n * 1000 : 15000; } catch (e) { return 15000; } })();
const shortDesc = (d: string) => { const m = d.match(/^.*?[.!?](\s|$)/), t = (m ? m[0] : d).trim(); return t.length > 100 ? t.slice(0, 97).trimEnd() + '…' : t; };
const AREA_TOPIC: Record<string, string> = { fantasy: 'fantasy', scifi: 'scifi', future: 'scifi', learning: 'history', worldbuilding: 'history', tech: 'tech', make: 'tech', design: 'design', art: 'art', creating: 'art' };
const areaOf = (it: Item) => { if (it.kind === 'topic' && ['fantasy', 'scifi', 'history', 'tech', 'design', 'art'].includes(it.id)) return it.id; for (const t of it.tags) if (AREA_TOPIC[t]) return AREA_TOPIC[t]; return 'fantasy'; };
const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
const Ambient = Terrain;
const MiniMap = React.memo(function MiniMap({ MS }: { MS: number }) { return (<>
          <MiniTerrain ms={MS} />
          {ITEMS.map(i => SUBP[i.id] ? null : i.kind === 'topic' ? <span key={i.id} style={{ left: i.x * MS, top: i.y * MS }}>{i.title}</span>
            : <i key={i.id} style={{ left: i.x * MS, top: i.y * MS, background: KIND[i.kind].bg, width: i.kind === 'event' ? 12 : i.kind === 'book' ? 8 : 10, height: i.kind === 'event' ? 8 : i.kind === 'book' ? 12 : 10, borderRadius: i.kind === 'workshop' ? '50%' : 2 }} />)}</>); });

const snapRef = { current: (() => ({})) as () => any };
function App() {
  useBooks(); const relv = useRelVer();
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const sref = useRef(size); sref.current = size;
  const insRef = useRef<Insets>({ r: 0, b: 0 });
  const vref = useRef<View>(overviewOf(size.w, size.h)), raf = useRef(0), inert = useRef(0), settleT = useRef(0), flightEnd = useRef(0);
  const worldRef = useRef<HTMLDivElement | null>(null), stageRef = useRef<HTMLDivElement | null>(null), mmRect = useRef<HTMLDivElement | null>(null);
  const [lod, setLod] = useState(lodOf(vref.current.k)), lodRef = useRef(lod);
  const pins = useRef(new Set<string>()), visRef = useRef(new Set<string>());
  const [vis, setVis] = useState<Set<string>>(() => { const s = cullSet(vref.current, size.w, size.h, new Set(), new Set()); visRef.current = s; return s; });
  const [open, setOpen] = useState<string[]>([]), openRef = useRef<string[]>([]); openRef.current = open;
  const [trail, setTrail] = useState<Entry[]>([]), trailRef = useRef<Entry[]>([]), pendingScroll = useRef(0);
  const closeAll = () => { trailRef.current = []; setTrail([]); setOpen([]); };
  const [hl, setHl] = useState<string | null>(null);
  const [theme, setTheme] = useState<string | null>(null);
  const [leg, setLeg] = useState<Kind | null>(null);
  const [legOpen, setLegOpen] = useState(false);
  const [ph, setPh] = useState(0), [done, setDone] = useState<Record<string, boolean>>({});
  const ipRef = useRef<HTMLElement | null>(null), bodyRef = useRef<HTMLDivElement | null>(null);
  const [mode, setModeS] = useState<Mode>('exploring'), modeRef = useRef<Mode>('exploring');
  const setMode = (m: Mode) => { modeRef.current = m; setModeS(m); };
  const [rip, setRip] = useState<{ id: number; x: number; y: number }[]>([]);
  const last = useRef(Date.now());
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const g = useRef({ v: vref.current, m: { x: 0, y: 0 }, d: 0, sx: 0, sy: 0, moved: 0, t: null as Element | null, s: [] as { t: number; x: number; y: number }[] });
  const [showAll, setShowAll] = useState(false), [glow, setGlow] = useState<string | null>(null), [whisper, setWhisper] = useState<{ a: string; b: string; why: string } | null>(null);
  const [pulse, setPulse] = useState<string | null>(null), areaRef = useRef('');
  const [spot, setSpot] = useState<{ id: string; n: number; ax: number; ay: number; cw: number; ch: number; fy: number; iy: number } | null>(null), [spotOut, setSpotOut] = useState(false);
  const [lit, setLit] = useState<string[]>([]), [nextId, setNextId] = useState<string | null>(null);
  const [dbg, setDbg] = useState(DBG.on);
  const jr = useRef({ path: [] as string[], i: 0, recent: [] as string[], timers: [] as number[], tag: 0, kindIdx: 0 });

  /* ---------- camera ---------- */
  const tick = useRef({ cull: 0 });
  const commit = (v: View) => {
    vref.current = v; const t = tf(v);
    if (worldRef.current) { worldRef.current.style.transform = t; const sv = semVars(v.k); for (const n in sv) worldRef.current.style.setProperty(n, (sv as any)[n]); }
    if (stageRef.current) stageRef.current.style.transform = t;
    const { w, h } = sref.current, MS = Math.min(220, w * 0.35) / WW;
    if (mmRect.current) { const st = mmRect.current.style; st.left = -v.x / v.k * MS + 'px'; st.top = -v.y / v.k * MS + 'px'; st.width = w / v.k * MS + 'px'; st.height = h / v.k * MS + 'px'; }
    const l = lodOf(v.k); if (l !== lodRef.current) { lodRef.current = l; setLod(l); }
    const ns = cullSet(v, w, h, visRef.current, pins.current); if (ns !== visRef.current) { visRef.current = ns; setVis(ns); }
  };
  /** Constrain a requested camera. Hard: used by flights and buttons. Soft: used while a finger or wheel is moving, with rubber-band resistance. */
  const constrain = (nv: View, soft: boolean): View => { const { w, h } = sref.current, k = limitK(nv.k, w, h, soft);
    let x = nv.x, y = nv.y; if (k !== nv.k) { const cx = (w / 2 - nv.x) / nv.k, cy = (h / 2 - nv.y) / nv.k; x = w / 2 - cx * k; y = h / 2 - cy * k; }
    const p = limitXY(x, y, k, w, h, insRef.current, soft); return { k, x: p.x, y: p.y }; };
  const apply = (nv: View, soft = false) => { const v = constrain(nv, soft); commit(v); return v; };
  const stop = () => { cancelAnimationFrame(raf.current); cancelAnimationFrame(inert.current); clearTimeout(settleT.current); ['fly', 'drift', 'glide', 'settle'].forEach(a => DBG.anims.delete(a)); };
  const fly = (tx: number, ty: number, tk: number, dur = 950, tag = 'fly') => {
    stop(); if (reducedMotion()) dur = Math.min(dur, 1);
    flightEnd.current = performance.now() + dur; const s = vref.current, t0 = performance.now(); DBG.anims.add(tag);
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur), e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      apply({ x: s.x + (tx - s.x) * e, y: s.y + (ty - s.y) * e, k: s.k * Math.pow(tk / s.k, e) });
      if (p < 1) raf.current = requestAnimationFrame(step); else DBG.anims.delete(tag);
    };
    raf.current = requestAnimationFrame(step);
  };
  const flyTo = (x: number, y: number, k: number, dy = 0, dur = 950) => fly(sref.current.w / 2 - x * k, (sref.current.h - dy) / 2 - y * k, k, dur);
  const settle = () => { const v = vref.current, t = constrain(v, false);
    if (Math.abs(t.x - v.x) > 0.5 || Math.abs(t.y - v.y) > 0.5 || Math.abs(t.k - v.k) > 0.001) fly(t.x, t.y, t.k, 420, 'settle'); };
  const resetView = () => { const { w, h } = sref.current, v = overviewOf(w, h); fly(v.x, v.y, v.k, 1100); };
  const glide = (vx: number, vy: number) => {
    let lt = performance.now(); DBG.anims.add('glide');
    const step = (now: number) => {
      const dt = Math.min(40, now - lt); lt = now; const f = Math.pow(0.94, dt / 16); vx *= f; vy *= f;
      const v = vref.current, want = { k: v.k, x: v.x + vx * dt, y: v.y + vy * dt }, got = apply(want);
      if (Math.abs(got.x - want.x) > 0.5) vx *= 0.3; if (Math.abs(got.y - want.y) > 0.5) vy *= 0.3;
      if (Math.hypot(vx, vy) > 0.03) inert.current = requestAnimationFrame(step); else DBG.anims.delete('glide');
    };
    inert.current = requestAnimationFrame(step);
  };
  const zoomAt = (px: number, py: number, f: number, soft = false) => { const v = vref.current, { w, h } = sref.current, nk = limitK(v.k * f, w, h, soft);
    apply({ k: nk, x: px - (px - v.x) * (nk / v.k), y: py - (py - v.y) * (nk / v.k) }, soft); };
  const later = (fn: () => void, ms: number) => { const t = window.setTimeout(fn, ms); jr.current.timers.push(t); };
  const clearTm = () => { jr.current.timers.forEach(clearTimeout); jr.current.timers = []; };

  const fit = (list: Item[], dy = 0, maxK = 0.95, dur = 950, minK = 0.12) => {
    const { w, h } = sref.current, x0 = Math.min(...list.map(i => i.x - i.w / 2)), x1 = Math.max(...list.map(i => i.x + i.w / 2)),
      y0 = Math.min(...list.map(i => i.y - i.h / 2)), y1 = Math.max(...list.map(i => i.y + i.h / 2));
    const k = clamp(Math.min(w / (x1 - x0 + 240), (h - dy) / (y1 - y0 + 300)) * 0.92, Math.max(minK, minKOf(w, h)), maxK);
    flyTo((x0 + x1) / 2, (y0 + y1) / 2, k, dy, dur);
  };
  const focusItem = (id: string) => {
    const { w, h } = sref.current, it = BY[id], wide = w >= 900;
    const hdr = document.querySelector('.hdr') as HTMLElement | null;
    const top = hdr ? hdr.getBoundingClientRect().bottom - 8 : 90;
    const right = wide ? Math.min(420, Math.max(340, w * 0.28)) + 32 : 0, bottom = wide ? 24 : Math.min(h * 0.54, 470) + 16;
    const fw = w - right, fh = h - top - bottom;
    const near = REL[id].map(q => BY[q.id]).sort((p, q) => Math.hypot(p.x - it.x, p.y - it.y) - Math.hypot(q.x - it.x, q.y - it.y)).slice(0, 2);
    let k = w < 768 ? 0.8 : 1;
    near.forEach(o => { k = Math.min(k, (fw / 2 - 70) / (Math.abs(o.x - it.x) + o.w / 2), (fh / 2 - 50) / (Math.abs(o.y - it.y) + o.h / 2)); });
    k = clamp(k, Math.max(0.42, minKOf(w, h)), 1);
    insRef.current = { r: right, b: bottom };            // the panel will cover this part of the screen: limits are measured on what stays visible
    const v: View = { x: fw / 2 - it.x * k, y: top + fh / 2 - it.y * k, k };
    fly(v.x, v.y, v.k, 1000);
    return constrain(v, false);
  };

  /* ---------- exploration history (unchanged behaviour) ---------- */
  const noteArea = (id: string) => { const a = areaOf(BY[id]); if (a !== areaRef.current) { areaRef.current = a; if (!reducedMotion()) { setPulse(a); later(() => setPulse(p => p === a ? null : p), 1700); } } };
  const openItem = (id: string) => {
    act(); setTheme(null); setHl(null); noteArea(id);
    const tr = trailRef.current, cur = tr.length ? tr[tr.length - 1] : null;
    if (cur && cur.id === id) { focusItem(id); return; }
    if (cur) { cur.scroll = bodyRef.current ? bodyRef.current.scrollTop : 0; cur.view = performance.now() < flightEnd.current && cur.focus ? cur.focus : { ...vref.current }; }
    const entry: Entry = { id, scroll: 0, view: null, focus: null }, next = [...tr, entry].slice(-12);
    trailRef.current = next; setTrail(next); setOpen([id]);
    entry.focus = focusItem(id);
  };
  const goTo = (i: number) => {
    const tr = trailRef.current; if (i < 0 || i >= tr.length - 1) return;
    act(); setTheme(null);
    const next = tr.slice(0, i + 1), e = next[i];
    trailRef.current = next; setTrail(next); pendingScroll.current = e.scroll; setOpen([e.id]); noteArea(e.id);
    if (e.view) fly(e.view.x, e.view.y, e.view.k, 900); else e.focus = focusItem(e.id);
  };
  const goBack = () => goTo(trailRef.current.length - 2);
  const openStable = useRef(openItem); openStable.current = openItem;
  const onOpen = useRef((id: string) => openStable.current(id)).current;

  /* ---------- interaction states: exploring, reading, toIdle, idle, returning ---------- */
  const act = () => { last.current = Date.now(); if (modeRef.current === 'toIdle' || modeRef.current === 'idle') exitIdle(); };
  const exitIdle = () => {
    clearTm(); stop(); DBG.anims.delete('journey'); setMode('returning');          // freeze the camera on the highlighted resource, fade the dark overlay out
    setPulse(null); later(() => { setLit([]); setNextId(null); setSpot(null); setMode(openRef.current.length ? 'reading' : 'exploring'); }, reducedMotion() ? 50 : 700);
  };
  const areaName = (a: string) => BY[a] ? BY[a].title : a;
  const makeJourney = () => {
    const J = jr.current, kinds: Kind[] = ['book', 'event', 'workshop', 'space'], kind = kinds[J.kindIdx++ % kinds.length];
    const pool = ITEMS.filter(i => i.kind === kind && !J.recent.includes(i.id) && REL[i.id].length >= 3), start = (pool.length ? pool : ITEMS.filter(i => i.kind !== 'topic'))[Math.floor(Math.random() * (pool.length || 1))];
    const path = [start.id], len = 3 + Math.floor(Math.random() * 3);
    while (path.length < len) { const cur = BY[path[path.length - 1]], prevK = path.length > 1 ? BY[path[path.length - 2]].kind : null;
      const cands = REL[cur.id].map(r => BY[r.id]).filter(o => !path.includes(o.id) && !J.recent.includes(o.id));
      if (!cands.length) break; const diff = cands.filter(o => o.kind !== cur.kind && o.kind !== prevK && o.kind !== 'topic'), from = diff.length ? diff : cands;
      path.push(from[Math.floor(Math.random() * Math.min(2, from.length))].id); }
    return path;
  };
  const spotlight = (idx: number) => {
    const J = jr.current, id = J.path[idx], it = BY[id], { w, h } = sref.current, first = idx === 0 && J.recent.length === 0;
    J.i = idx; J.recent = [...J.recent, id].slice(-12); setHl(id); setLit([]); setNextId(null);
    const a = areaOf(it), changed = a !== areaRef.current; areaRef.current = a; if (changed && !reducedMotion()) { setPulse(a); later(() => setPulse(p => p === a ? null : p), 2200); }
    /* one fixed composition around the centre of the screen: the card in a frame, its description right under it, the invitation at a constant position below */
    const portrait = w < h, frameW = clamp(w * (portrait ? 0.6 : 0.27), 200, 440), frameH = clamp(h * (portrait ? 0.3 : 0.36), 190, 330);
    const top = Math.max(76, (h - (frameH + 150)) / 2 - h * 0.03), ax = w / 2, ay = top + frameH / 2;
    const k = clamp(Math.min(frameW * 0.92 / it.w, frameH * 0.9 / it.h), minKOf(w, h) * 1.05, 1.6), cw = it.w * k, ch = it.h * k;
    J.tag++; setSpotOut(false); setSpot({ id, n: Date.now(), ax, ay, cw, ch, fy: ay + ch / 2 + 20, iy: top + frameH + 90 });
    const D = 5200 + Math.random() * 2800, hop = first ? 2800 : 2300; DBG.anims.add('journey');
    later(() => setSpotOut(true), D - 650);                                    // the description fades out before the camera moves on
    fly(ax - it.x * k, ay - it.y * k, k, hop, 'fly');
    later(() => fly(ax - it.x * k * 1.05, ay - it.y * k * 1.05, k * 1.05, Math.max(500, D - hop - 400), 'drift'), hop + 80);     // slow push-in while the card is shown
    const nxt = J.path[idx + 1];
    later(() => setLit([...new Set([...(nxt ? [nxt] : []), ...REL[id].map(r => r.id).filter(o => BY[o].kind !== 'topic')])].slice(0, 2)), reducedMotion() ? 200 : hop + 100);
    if (nxt) later(() => setNextId(nxt), D - 1900);
    later(() => { if (idx + 1 < J.path.length) spotlight(idx + 1); else { J.path = makeJourney(); spotlight(0); } }, D);
  };
  const startIdle = () => {
    closeAll(); setTheme(null); setLeg(null); setLegOpen(false); setWhisper(null); setGlow(null); setMode('toIdle'); insRef.current = { r: 0, b: 0 };
    later(() => { if (modeRef.current !== 'toIdle') return; setMode('idle'); jr.current.path = makeJourney(); spotlight(0); }, reducedMotion() ? 100 : 1500);
  };

  useEffect(() => {
    const el = document.getElementById('vp')!;
    let wt = 0;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); act(); stop(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), true); clearTimeout(wt); wt = window.setTimeout(settle, 160); };
    el.addEventListener('wheel', onWheel, { passive: false });
    const refit = () => { setSize({ w: window.innerWidth, h: window.innerHeight }); };
    const clearPtr = () => { pts.current.clear(); };
    const onKey = (e: KeyboardEvent) => { if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'd') { DBG.on = !DBG.on; setDbg(DBG.on); return; }
      act(); const v = vref.current, st = 180, { w, h } = sref.current;
      if (e.key === 'Escape') { closeAll(); setLeg(null); }
      else if (e.key === 'ArrowLeft') apply({ ...v, x: v.x + st }); else if (e.key === 'ArrowRight') apply({ ...v, x: v.x - st });
      else if (e.key === 'ArrowUp') apply({ ...v, y: v.y + st }); else if (e.key === 'ArrowDown') apply({ ...v, y: v.y - st });
      else if (e.key === '+' || e.key === '=') zoomAt(w / 2, h / 2, 1.3); else if (e.key === '-') zoomAt(w / 2, h / 2, 0.77); };
    const onHash = () => { DBG.on = location.hash === '#debug' || DBG.on; setDbg(DBG.on); };
    window.addEventListener('resize', refit); window.addEventListener('orientationchange', refit); window.addEventListener('keydown', onKey); window.addEventListener('blur', clearPtr); window.addEventListener('hashchange', onHash);
    const idle = setInterval(() => { if (modeRef.current === 'exploring' && pts.current.size === 0 && Date.now() - last.current > IDLE_MS) startIdle(); }, 500);
    return () => { el.removeEventListener('wheel', onWheel); window.removeEventListener('resize', refit); window.removeEventListener('orientationchange', refit); window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', clearPtr); window.removeEventListener('hashchange', onHash); clearInterval(idle); clearTimeout(wt); clearTm(); stop(); };
  }, []);
  /* a resize or rotation changes the minimum zoom and the limits: bring the camera back inside them */
  useEffect(() => { sref.current = size; if (modeRef.current === 'idle' || modeRef.current === 'toIdle') return; apply(vref.current); }, [size]);
  useEffect(() => { if (open.length) { if (modeRef.current === 'exploring') setMode('reading'); last.current = Date.now(); }
    else { if (modeRef.current === 'reading') setMode('exploring'); last.current = Date.now(); insRef.current = { r: 0, b: 0 }; } }, [open.length]);

  /* gentle invitations while exploring: the selected resource's connections take turns to glow; now and then an unexpected link between two kinds is whispered */
  const panelId = open.length ? open[open.length - 1] : '', panelOn = !!panelId && (mode === 'reading' || mode === 'exploring' || mode === 'returning');
  const fid = open.length ? open[open.length - 1] : hl;
  useEffect(() => { setShowAll(false); }, [fid]);
  const rel = fid ? (showAll ? REL[fid] : REL[fid].slice(0, TOPN)) : [];     // only the strongest connections are drawn unless the visitor asks for more
  useEffect(() => { setGlow(null); if (!fid || reducedMotion()) return; let n = 0; const rl = showAll ? REL[fid] : REL[fid].slice(0, TOPN);
    const t = setInterval(() => { if (modeRef.current === 'toIdle') return; n++; setGlow(rl.length ? rl[n % rl.length].id : null); }, 3600); return () => clearInterval(t); }, [fid, relv, showAll]);
  useEffect(() => { if (reducedMotion()) return; let hide = 0;
    const t = setInterval(() => { if (modeRef.current !== 'exploring' || fid || pts.current.size || performance.now() < flightEnd.current || Date.now() - last.current < 6000) return;
      const v = vref.current, { w, h } = sref.current, onScreen = (id: string) => { const it = BY[id], x = it.x * v.k + v.x, y = it.y * v.k + v.y; return x > 0 && x < w && y > 90 && y < h; };
      const c = BRIDGES.filter(([a, b]) => BY[a].kind !== BY[b].kind && onScreen(a) && onScreen(b)); if (!c.length) return;
      const [a, b, why] = c[Math.floor(Math.random() * c.length)]; setWhisper({ a, b, why }); clearTimeout(hide); hide = window.setTimeout(() => setWhisper(null), 4600); }, 9000);
    return () => { clearInterval(t); clearTimeout(hide); }; }, [fid]);

  /* ---------- gestures ---------- */
  const rebase = () => {
    const a = [...pts.current.values()], gg = g.current; gg.v = { ...vref.current };
    if (a.length === 1) { gg.m = { ...a[0] }; gg.d = 0; }
    else if (a.length > 1) { gg.m = { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 }; gg.d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1; }
  };
  const wake = useRef(false);
  const onDown = (e: React.PointerEvent) => {
    wake.current = modeRef.current === 'toIdle' || modeRef.current === 'idle' || modeRef.current === 'returning'; act(); stop(); if (e.pointerType === 'mouse') pts.current.clear(); pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const gg = g.current;
    if (pts.current.size === 1) { gg.sx = e.clientX; gg.sy = e.clientY; gg.moved = 0; gg.t = e.target as Element; gg.s = []; }
    rebase(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId)) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const a = [...pts.current.values()], gg = g.current;
    const m = a.length > 1 ? { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 } : a[0];
    gg.moved = Math.max(gg.moved, a.length > 1 ? 99 : Math.hypot(m.x - gg.sx, m.y - gg.sy));
    if (gg.moved < 6) return;
    if (a.length > 1) {
      const d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), { w, h } = sref.current, k = limitK(gg.v.k * d / gg.d, w, h, true);
      apply({ k, x: m.x - (gg.m.x - gg.v.x) * (k / gg.v.k), y: m.y - (gg.m.y - gg.v.y) * (k / gg.v.k) }, true);
    } else apply({ k: gg.v.k, x: gg.v.x + m.x - gg.m.x, y: gg.v.y + m.y - gg.m.y }, true);
    gg.s.push({ t: performance.now(), x: m.x, y: m.y }); if (gg.s.length > 8) gg.s.shift();
  };
  const onUp = (e: React.PointerEvent) => {
    pts.current.delete(e.pointerId); const gg = g.current;
    if (pts.current.size > 0) { rebase(); gg.s = []; return; }
    if (gg.moved < 6) {
      const id = Date.now(); setRip(r => [...r, { id, x: e.clientX, y: e.clientY }]); setTimeout(() => setRip(r => r.filter(q => q.id !== id)), 700);
      const t = gg.t, c = t && (t.closest('[data-id]') as HTMLElement | null), l = t && (t.closest('[data-tag]') as HTMLElement | null);
      if (c) openItem(c.dataset.id!); else if (l) { const tg = l.dataset.tag!; closeAll(); setTheme(tg); fit(ITEMS.filter(i => i.tags.includes(tg)), 0, 0.6); } else { setTheme(null); if (!wake.current) setHl(null); }
      return;
    }
    const s = gg.s, a = s[0], b = s[s.length - 1];
    if (a && b && b.t - a.t > 0 && performance.now() - b.t < 80) { const vx = (b.x - a.x) / (b.t - a.t), vy = (b.y - a.y) / (b.t - a.t); settleNow(); if (Math.hypot(vx, vy) > 0.2) glide(vx, vy); } else settle();
  };
  /** after a drag the view may be stretched past a limit: ease it back before any glide */
  const settleNow = () => { const v = vref.current, t = constrain(v, false); if (Math.abs(t.x - v.x) > 0.5 || Math.abs(t.y - v.y) > 0.5 || Math.abs(t.k - v.k) > 0.001) commit(t); };
  const onLost = (e: React.PointerEvent) => { if (pts.current.has(e.pointerId)) { pts.current.delete(e.pointerId); if (!pts.current.size) settle(); else rebase(); } };

  /* ---------- derived render state ---------- */
  const idleish = mode === 'toIdle' || mode === 'idle' || mode === 'returning';
  useEffect(() => { const p = new Set<string>(); if (fid) { p.add(fid); REL[fid].forEach(r => p.add(r.id)); } if (hl) p.add(hl); lit.forEach(i => p.add(i)); trail.forEach(t => p.add(t.id));
    if (whisper) { p.add(whisper.a); p.add(whisper.b); } pins.current = p; const ns = cullSet(vref.current, sref.current.w, sref.current.h, visRef.current, p); if (ns !== visRef.current) { visRef.current = ns; setVis(ns); } },
    [fid, hl, lit.join(), trail.length, whisper, relv]);
  /* book data is fetched only for books that are on or near the screen; the store caches, dedupes and limits requests, and idle mode never asks for panel details */
  useEffect(() => { vis.forEach(id => { if (BY[id].kind === 'book') BOOKS.ensureSummary(id); }); }, [vis]);
  useEffect(() => { const el = ipRef.current; if (!panelOn || !el || !('ResizeObserver' in window)) { setPh(0); return; }
    const ro = new ResizeObserver(() => setPh(el.offsetHeight)); ro.observe(el); setPh(el.offsetHeight); return () => ro.disconnect(); }, [panelOn]);
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = pendingScroll.current; pendingScroll.current = 0; }, [panelId]);
  const MSV = Math.min(220, size.w * 0.35) / WW;
  const stateOf = (id: string) => { if (mode === 'idle' || mode === 'toIdle') return '';
    return fid && id === fid ? 'sel' : leg ? (BY[id].kind === leg ? 'rel' : 'dim') : !fid ? '' : rel.some(r => r.id === id) ? 'rel' : 'dim'; };
  snapRef.current = () => { const v = vref.current, { w, h } = sref.current; return { zoom: v.k, minK: minKOf(w, h), cam: [(w / 2 - v.x) / v.k, (h / 2 - v.y) / v.k], mode: modeRef.current, total: ITEMS.length, rendered: visRef.current.size, stage: lit.length + (hl && idleish ? 1 : 0),
    api: BOOKS.stats(), anims: [...DBG.anims], errors: DBG.errors, view: v, vis: [...visRef.current], lit, hl, ins: insRef.current }; };
  useEffect(() => { if (dbg) { (window as any).__os = () => snapRef.current(); (window as any).__osItem = (id: string) => BY[id]; } else { delete (window as any).__os; delete (window as any).__osItem; } }, [dbg]);
  const rootCls = `absolute inset-0 ${mode === 'toIdle' || mode === 'idle' ? 'idleOn idle' : mode === 'returning' ? 'ret' : ''}`;
  const spotIt = spot ? BY[spot.id] : null, nextIt = nextId ? BY[nextId] : null;
  const arrow = (nextIt && spotIt) ? (REL[spotIt.id].find(r => r.id === nextIt.id) || { how: '', why: '' }) : null;
  const subText = arrow && nextIt && lit.includes(nextIt.id) && !spotOut ? `Leads to ${nextIt.title}: ${arrow.how || arrow.why}` : 'One discovery leads to another.';

  return (
    <div className={rootCls} style={{ ['--ax' as any]: spot ? spot.ax + 'px' : '50%', ['--ay' as any]: spot ? spot.ay + 'px' : '40%' }}>
      <div id="vp" className={`vp ${lod}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onLostPointerCapture={onLost}>
        <div ref={worldRef} className="world" style={{ width: WW, height: WH, transform: tf(vref.current), ...semVars(vref.current.k) }}>
          <Ambient />
          <Edges fid={idleish ? null : fid} list={rel} glow={glow} whisper={whisper} vis={vis} relv={relv} />
          {ITEMS.filter(i => vis.has(i.id)).map(it => <Guard key={it.id} it={it}><CardM it={it} st={stateOf(it.id)} onOpen={onOpen} ver={it.title + '|' + (it.by || '')} pulse={pulse === it.id} /></Guard>)}
        </div>
        <div className="idleDim" />
        <div ref={stageRef} className="stage" style={{ transform: tf(vref.current) }}>{idleish && hl && <Stage hl={hl} lit={lit} next={nextId} onOpen={onOpen} />}</div>
      </div>
      {rip.map(r => <div key={r.id} className="rip" style={{ left: r.x, top: r.y }} />)}

      <header className="hdr">
        <div className="ttl"><div className="ser" style={{ fontSize: 40, lineHeight: 1 }}>Open Shelf<span className="badge">Library 2035</span></div>
          <p style={{ color: 'var(--mute)', fontSize: 16, margin: '4px 0 0', maxWidth: 440 }}>Drag to move, pinch or use + and − to zoom, tap anything to explore.</p></div>
        <div className="ctl">
          <button className="btn" aria-label="Zoom out" onClick={() => { act(); zoomAt(size.w / 2, size.h / 2, 0.7); }}>−</button>
          <button className="btn" aria-label="Zoom in" onClick={() => { act(); zoomAt(size.w / 2, size.h / 2, 1.4); }}>+</button>
          <button className="btn p disp" onClick={() => { act(); closeAll(); setHl(null); setTheme(null); setLeg(null); resetView(); }}>Reset</button>
          <button className="btn p disp dark" onClick={() => { const p = ITEMS.filter(i => i.id !== fid); openItem(p[Math.floor(Math.random() * p.length)].id); }}>Surprise me</button>
        </div>
      </header>

      {(() => { const sheet = panelOn && size.w < 900, bot = `calc(${sheet ? ph + 16 : 16}px + env(safe-area-inset-bottom, 0px))`, MS = Math.min(220, size.w * 0.35) / WW, v0 = vref.current;
        const kinds = ['book', 'event', 'workshop', 'space', 'topic'] as Kind[];
        return (<>
        <div className="lg" style={{ bottom: bot }}>
          {legOpen ? (<div className="lgp" role="group" aria-label="Map legend">
            <div className="flex items-center justify-between" style={{ padding: '0 2px 0 6px' }}><b className="disp" style={{ fontSize: 15 }}>Legend</b>
              <button className="btn sm" style={{ width: 44, height: 44 }} aria-label="Collapse legend" onClick={() => setLegOpen(false)}>×</button></div>
            {kinds.map(k => (<button key={k} className={`lgi ${leg === k ? 'on' : ''}`} aria-pressed={leg === k} onClick={() => { act(); setLeg(leg === k ? null : k); }}>
              <span className="swc"><span className={`sw sw-${k}`} style={{ background: KIND[k].bg, color: KIND[k].fg }}>{k === 'topic' ? <b className="disp" style={{ fontSize: 13 }}>Aa</b> : <Icon k={k} size={13} />}</span></span>
              <b className="disp" style={{ fontSize: 15 }}>{KIND[k].plural}</b></button>))}
            {leg && <button className="btn p disp lgb" onClick={() => setLeg(null)}>Clear</button>}
          </div>) : <button className="btn p disp lgb" onClick={() => setLegOpen(true)}>{leg ? `Legend: ${KIND[leg].plural}` : 'Legend'}</button>}
        </div>
        {!sheet && <div className="mm" role="button" tabIndex={0} aria-label="Minimap. Tap an area to go there." style={{ bottom: bot, width: WW * MS, height: WH * MS, ...(size.w >= 900 && panelOn ? { right: Math.round(Math.min(420, Math.max(340, size.w * 0.28))) + 32 } : null) }}
          onClick={e => { const r = e.currentTarget.getBoundingClientRect(); act(); flyTo((e.clientX - r.left) / MS, (e.clientY - r.top) / MS, Math.max(vref.current.k, 0.45), 0, 900); }}>
          <MiniMap MS={MS} />
          <div ref={mmRect} style={{ position: 'absolute', left: -v0.x / v0.k * MS, top: -v0.y / v0.k * MS, width: size.w / v0.k * MS, height: size.h / v0.k * MS, border: '2px solid var(--ink)', borderRadius: 3, background: 'rgba(120,120,120,.12)' }} />
        </div>}</>); })()}

      {spot && spotIt && <div className="tap" key={'t' + spot.n} aria-hidden="true" style={{ left: spot.ax, top: spot.ay, ['--cw' as any]: spot.cw + 'px', ['--ch' as any]: spot.ch + 'px' }}><i className="rg" /><i className="rg b" /><i className="dt" /></div>}
      <div className="spot" aria-live="off">
        {spot && spotIt && <p className={`sd ${spotOut ? 'out' : ''}`} key={spot.n} style={{ top: spot.fy }}>{shortDesc(spotIt.desc)}</p>}
        <div className="inv" style={{ top: spot ? spot.iy : '62%' }}><b className="ser">Touch to explore.</b>
          <span className="sub" key={subText}>{subText}</span></div>
      </div>
      {dbg && <Hud snap={() => snapRef.current()} />}
      {panelOn && (() => { const id = panelId, it = BY[id], K = KIND[it.kind], rows = rowsOf(it), cta = ctaOf(it), isDone = !!done[id];
        const canBack = trail.length > 1, shown = trail.slice(-3), base = trail.length - shown.length;
        return (
        <div className="tray">
          <section ref={ipRef} className="ip" role="dialog" aria-label={`${it.title}, details`}>
            <header className="iph">
              <div className="ipt">
                {canBack && <button className="bk" onClick={goBack} aria-label={`Back to ${BY[trail[trail.length - 2].id].title}`}><Ico n="back" size={18} />Back</button>}
                <span className="ipk" style={{ background: K.bg, color: K.fg }}><Icon k={it.kind} size={16} />{isDigital(it) ? 'Digital resource' : K.label}</span>
                <button className="xb" aria-label="Close details" onClick={closeAll}><span><Ico n="x" size={16} /></span></button>
              </div>
              {it.kind === 'book' ? (() => { const b = BOOKS.get(id).record, cv = COVER[id] || ['#8FB4FF', '#10143A', '', 0]; return (
                <div className="bkh"><div className="bkc" style={{ background: cv[0], color: cv[1] }} aria-hidden="true">
                  {cv[2] && <i style={{ background: cv[2], height: `${cv[3]}%` }} />}<span className="ser">{b.title}</span><CoverImg r={b} size="S" cls="cvimg" /></div>
                  <div className="bkt"><h2 className="ser iph2">{b.title}</h2>{b.subtitle && <div className="bks">{b.subtitle}</div>}
                    <div className="ipby">{b.authors.join(', ') || it.by}</div>
                    <div className="bkp">{[b.firstPublishYear && `First published ${b.firstPublishYear}`, b.editionCount && `${b.editionCount} editions`].filter(Boolean).join(' · ')}</div></div></div>); })()
              : <><h2 className="ser iph2">{it.title}</h2>{it.by && <div className="ipby">{it.by}</div>}</>}
            </header>
            {canBack && <nav className="trl" aria-label="Your exploration trail"><ol>
              {shown.map((en, i) => { const o = BY[en.id], OK = KIND[o.kind], last = i === shown.length - 1;
                const chip = (<><span className="sw2" style={{ background: OK.bg, color: OK.fg }}><Icon k={o.kind} size={14} /></span><span className="t">{o.title}</span></>);
                return (<li key={base + i + en.id} style={{ flex: '0 1 auto', minWidth: 0, maxWidth: shown.length === 2 ? (last ? '56%' : '44%') : (last ? '38%' : '29%') }}>
                  {i > 0 && <span className="tsep" aria-hidden="true"><Ico n="chev" size={14} /></span>}
                  {last ? <span className="tch cur" aria-current="step">{chip}</span>
                    : <button className="tch" onClick={() => goTo(base + i)} aria-label={`Return to ${o.title}`}>{chip}</button>}</li>); })}
            </ol></nav>}
            <div className="ipb" ref={bodyRef}>
              {it.kind === 'book' ? <BookDetails key={id} it={it} /> : <p className="ipd">{it.desc}</p>}
              {it.kind === 'book' && rows.length > 0 && <h3 className="sh lib">In our library <span className="demo">Demo data</span></h3>}
              {rows.length > 0 && <dl className="irs">{rows.map(r => (<div key={r.label} className={`ir ${r.value.length > 27 ? 'wide' : ''}`}><span className="iic"><Ico n={r.ic} size={16} /></span>
                <div><dt>{r.label}</dt><dd>{r.tone && <i className={`dot ${r.tone}`} />}{r.value}</dd></div></div>))}</dl>}
              <div className="rel"><h3 className="sh">Related resources</h3>
                <p className="rin">{relIntro(it)}</p>
                <div className="rls">{REL[id].map(r => { const o = BY[r.id], OK = KIND[o.kind]; return (
                  <button key={r.id} className="rl" onClick={() => openItem(r.id)}>
                    <span className="rsw" style={{ background: OK.bg, color: OK.fg }}><Icon k={o.kind} size={18} /></span>
                    <span className="rtx"><b>{o.title}</b><small>{OK.label}: {r.how || r.why.split(', ').slice(0, 2).join(', ')}</small></span><Ico n="chev" size={18} /></button>); })}</div>
                {REL[id].length > TOPN && id === fid && <button className="more" onClick={() => setShowAll(v => !v)} aria-pressed={showAll}>{showAll ? `Show only the ${TOPN} strongest on the map` : `Showing ${TOPN} of ${REL[id].length} on the map. Show all`}</button>}</div>
              {it.kind === 'book' && <p className="srcl">Book details: {SRC_LABEL(BOOKS.get(id).record)}{BOOKS.get(id).record.source === 'sample' ? ' (bundled, not fetched). ' : '. '}
                Shelf, availability and formats above are demonstration data, not our real catalogue.{BOOKS.get(id).record.workKey && BOOKS.get(id).record.source === 'open-library' && <> <a href={OL_API + BOOKS.get(id).record.workKey} target="_blank" rel="noreferrer">View on Open Library</a></>}</p>}
              <div className="qrb"><div className="qrt"><Qr s={id} size={104} /></div>
                <div className="qrx"><p>{qrTextOf(it)}</p>
                  {cta && <button className={`cta ${isDone ? 'done' : ''}`} aria-pressed={isDone} onClick={() => setDone(d => ({ ...d, [id]: !d[id] }))}>
                    {isDone ? <><Ico n="check" size={22} />{cta.done}</> : cta.label}</button>}
                </div></div>
            </div>
          </section>
        </div>); })()}
    </div>
  );
}
ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
