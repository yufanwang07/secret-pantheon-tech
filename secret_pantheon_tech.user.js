// ==UserScript==
// @name         secret pantheon tech (FCL)
// @namespace    prominence-chan/fcl
// @version      2026-12-01.2
// @description  Florent Code League: denser match history (unrated run folding) and ladder, bot versions on match rows, win rate by map / vs-team / turret / matchup stats, and a sprint tournament predictor. Uses the site's own styling.
// @match        https://code.florent.vc/*
// @updateURL    https://raw.githubusercontent.com/yufanwang07/secret-pantheon-tech/fcl/secret_pantheon_tech.user.js
// @downloadURL  https://raw.githubusercontent.com/yufanwang07/secret-pantheon-tech/fcl/secret_pantheon_tech.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const LS = 'fcl-spt:';
    const GAMES_PER_MATCH = 7;
    const LADDER_TTL_MS = 5 * 60 * 1000;
    const MAPS_TTL_MS = 10 * 60 * 1000;
    const STATS_TTL_MS = 15 * 1000;
    const GAMES_CONC = 8;              // match-games requests in flight at once
    const POLL_MS = 20 * 1000;         // new-match poll while a stats page is open and the tab is visible
    const POLL_LIVE_MS = 6 * 1000;     // ...while one of our matches is queued/running
    const BOOK_MIN_GAMES = 3;          // auto-flag (opp, oppVer, map) as book after this many identical losses
    const BOOK_TURNS = 1000;
    const H2H_WINDOW = 7 * 864e5;
    const FIELD_H2H_SPAN = 7 * 864e5;
    const FIELD_H2H_TTL = 3 * 36e5;
    const FIELD_H2H_TEAMS = 40;
    const FIELD_H2H_PAGES = 3;
    const US_PRIOR_GAMES = 8;
    const H2H_PRIOR_MAPS = 20;
    const SUB_PRE = 3 * 36e5, PRE_W = 0.6, SUB_TAU = 4 * 36e5, NOSUB_TAU = 36 * 36e5, H2H_FILL = 20;
    const RUN_GAP_MS = 2 * 36e5;
    const TURRET_TYPES = ['gunner', 'sentinel', 'launcher', 'spike'];
    const TURRET_LABELS = { gunner: 'Gunner', sentinel: 'Sentinel', launcher: 'Launcher', spike: 'Spike' };
    const WIN_COND_LABELS = {
        core_destroyed: 'Core destroyed',
        tiebreak_cores: 'Tiebreak (cores)',
        tiebreak_hp: 'Tiebreak (HP)',
        tiebreak_value: 'Tiebreak (value)',
        tiebreak_tiles: 'Tiebreak (tiles)',
        tiebreak_random: 'Tiebreak (random)',
        resign: 'Resign',
        forfeit: 'Forfeit',
        timeout: 'Timeout',
        crash: 'Crash',
        error: 'Error',
        resigned: 'Resigned',
        resources: 'Resource victory',
        titanium_collected: 'Titanium collected',
        harvesters: 'Harvesters',
        titanium_stored: 'Titanium stored',
        coinflip: 'Coinflip',
    };
    const WINDOWS = { '1h': 36e5, '3h': 3 * 36e5, '12h': 12 * 36e5, '24h': 864e5, '2d': 2 * 864e5, '7d': 7 * 864e5 };

    // Verified fallback TanStack Start _serverFn hashes (dynamically refreshed from loaded main-*.js + chunks)
    const DEFAULT_HASHES = {
        ladder: 'f043f981ce667d6058afbccc0480d022cd652d168b6939c387213d09cf92b3c9',
        teamCurrent: '57a0cfebac22b85add80a26ad79e07bf22236ead69174a1769ab31925a40a0e2',
        teamProfile: 'dc1c67546577734fb17807d4e96c73aa23843de1904c3f712154204acb3b23ab',
        teamMatches: '342e8819792d7a767255f42f4b375f76dad393aa3461091e20e25439b756de0c',
        matchDetail: '551c0477e81f343b9d687375b9118e480c530d9f785c4e1bca88dec15fca734a',
        matchGames: '8450fe0d23f291c5258bcef199bba0e39aa04eec125352ed8d454d31941d17b3',
        submissions: '412618db3677cc52474e7679674c20dd46860585a78dcb2dd2abc965f96345f9',
        mapsPool: 'dc7422494017610d3c329a9896936fcd7e9ea90880035f2aff7528aaf2041959',
        tournaments: '61be0ae62cfac122f4f6870efcbb08ec25279448463370497139c7bbe6af4c87',
        tournamentBracket: '64737feca1e06ed134f0d3bf214f32ed6d88fe8b2e892292f2264c6d294db526',
        matchesActive: '2a616c198a8606f04e8d8381512bde6c166181cffd7ebac3793bea8c612aa7ad',
        matchesHistory: '3a7122c2ee4f9aac6b37d097aeec98a2a4fb107930c9d2c06f994bbc15ea74d2',
        createChallenge: '2e9f6159c0b32197f83f85685ff3fd11c1268bef5cb9390c85ce2e4a760e7ccd',
    };

    const origFetch = typeof window !== 'undefined' && window.fetch ? window.fetch.bind(window) : null;
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    function loadJSON(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    }
    function saveJSON(key, val) {
        try { localStorage.setItem(key, JSON.stringify(val)); } catch { }
    }

    const settings = Object.assign({
        foldRuns: true,
        statsScope: 'latest',
        statsKind: 'all',
        turretWindow: 50,
        turretKind: 'all',
        matchupSpan: '24h',
        matchupSort: 'rank',
        predTab: 'all',
        predFormat: 'double',
        predGames: 7,
        predTopN: 0,
        predFrom: 16,
        predLive: true,
        predVer: '',
        hideBook: true,
        bookManual: {},   // 'oppId|map' -> true (force book) / false (never book)
    }, loadJSON(LS + 'settings', {}));
    if (!settings.bookManual || typeof settings.bookManual !== 'object') settings.bookManual = {};
    // 2026-12-01.1 shipped this toggle as `hideBooks`: carry an explicit "include" choice over
    if ('hideBooks' in settings) {
        if (settings.hideBooks === false && !('hideBook' in (loadJSON(LS + 'settings', {}) || {}))) settings.hideBook = false;
        delete settings.hideBooks;
    }
    const saveSettings = () => saveJSON(LS + 'settings', settings);

    // ---------------------------------------------------------------- Seroval codec (TanStack Start _serverFn wire format)
    function serovalEscape(s) {
        let out = '', start = 0;
        for (let i = 0; i < s.length; i++) {
            let rep = null;
            switch (s[i]) {
                case '"': rep = '\\"'; break;
                case '\\': rep = '\\\\'; break;
                case '\n': rep = '\\n'; break;
                case '\r': rep = '\\r'; break;
                case '\b': rep = '\\b'; break;
                case '\t': rep = '\\t'; break;
                case '\f': rep = '\\f'; break;
                case '<': rep = '\\x3C'; break;
                case '\u2028': rep = '\\u2028'; break;
                case '\u2029': rep = '\\u2029'; break;
            }
            if (rep !== null) {
                out += s.slice(start, i) + rep;
                start = i + 1;
            }
        }
        return start === 0 ? s : out + s.slice(start);
    }

    const UNESC_MAP = {
        '\\\\': '\\', '\\"': '"', '\\n': '\n', '\\r': '\r',
        '\\b': '\b', '\\t': '\t', '\\f': '\f', '\\u2028': '\u2028',
        '\\u2029': '\u2029', '\\x3C': '<',
    };
    function serovalUnescape(s) {
        return typeof s === 'string'
            ? s.replace(/(\\\\|\\"|\\n|\\r|\\b|\\t|\\f|\\u2028|\\u2029|\\x3C)/g, m => UNESC_MAP[m] ?? m)
            : String(s);
    }

    function toSerovalNode(val, state) {
        if (val === null) return { t: 2, s: 0 };
        if (val === undefined) return { t: 2, s: 1 };
        if (val === true) return { t: 2, s: 2 };
        if (val === false) return { t: 2, s: 3 };
        const typ = typeof val;
        if (typ === 'number') {
            if (Object.is(val, -0)) return { t: 2, s: 4 };
            if (val === Infinity) return { t: 2, s: 5 };
            if (val === -Infinity) return { t: 2, s: 6 };
            if (Number.isNaN(val)) return { t: 2, s: 7 };
            return { t: 0, s: val };
        }
        if (typ === 'string') return { t: 1, s: serovalEscape(val) };
        if (typ === 'bigint') return { t: 3, s: String(val) };
        if (typ === 'object') {
            if (state.seen.has(val)) {
                const refId = state.seen.get(val);
                state.marked.add(refId);
                return { t: 4, i: refId };
            }
            const id = state.nextId++;
            state.seen.set(val, id);
            if (val instanceof Date) {
                return { t: 5, i: id, s: Number.isNaN(val.getTime()) ? '' : val.toISOString() };
            }
            if (val instanceof Set) {
                const a = [];
                for (const item of val) a.push(toSerovalNode(item, state));
                return { t: 7, i: id, a };
            }
            if (val instanceof Map) {
                const k = [], v = [];
                for (const [mk, mv] of val) {
                    k.push(toSerovalNode(mk, state));
                    v.push(toSerovalNode(mv, state));
                }
                return { t: 8, i: id, e: { k, v } };
            }
            if (Array.isArray(val)) {
                return { t: 9, i: id, a: val.map(x => toSerovalNode(x, state)) };
            }
            const k = [], v = [];
            for (const key of Object.keys(val)) {
                k.push(serovalEscape(key));
                v.push(toSerovalNode(val[key], state));
            }
            return { t: 10, i: id, p: { k, v }, o: 0 };
        }
        return { t: 2, s: 1 };
    }

    function encodeSerovalPayload(obj) {
        const state = { nextId: 0, seen: new Map(), marked: new Set() };
        const t = toSerovalNode(obj, state);
        return JSON.stringify({ t, f: 63, m: [...state.marked] });
    }

    const CONST_VALS = {
        0: null, 1: undefined, 2: true, 3: false,
        4: -0, 5: Infinity, 6: -Infinity, 7: NaN,
    };
    const ERR_CTORS = [Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError];

    function decodeSerovalNode(node, refs) {
        if (!node || typeof node !== 'object' || typeof node.t !== 'number') return node;
        switch (node.t) {
            case 0: return Number(node.s);
            case 1: return serovalUnescape(String(node.s));
            case 2: return CONST_VALS[node.s];
            case 3: return BigInt(node.s);
            case 4: return refs.get(node.i);
            case 5: {
                const d = node.s ? new Date(node.s) : new Date(NaN);
                if (node.i != null) refs.set(node.i, d);
                return d;
            }
            case 6: {
                const rx = new RegExp(serovalUnescape(String(node.c ?? '')), String(node.m ?? ''));
                if (node.i != null) refs.set(node.i, rx);
                return rx;
            }
            case 7: {
                const st = new Set();
                if (node.i != null) refs.set(node.i, st);
                for (const item of node.a || []) st.add(decodeSerovalNode(item, refs));
                return st;
            }
            case 8: {
                const mp = new Map();
                if (node.i != null) refs.set(node.i, mp);
                const ks = node.e?.k || [], vs = node.e?.v || [];
                for (let j = 0; j < ks.length; j++) mp.set(decodeSerovalNode(ks[j], refs), decodeSerovalNode(vs[j], refs));
                return mp;
            }
            case 9: {
                const arr = [];
                if (node.i != null) refs.set(node.i, arr);
                for (const item of node.a || []) arr.push(decodeSerovalNode(item, refs));
                return arr;
            }
            case 10:
            case 11: {
                const obj = node.t === 11 ? Object.create(null) : {};
                if (node.i != null) refs.set(node.i, obj);
                const ks = node.p?.k || [], vs = node.p?.v || [];
                for (let j = 0; j < ks.length; j++) obj[serovalUnescape(String(ks[j]))] = decodeSerovalNode(vs[j], refs);
                return obj;
            }
            case 13: {
                const Ctor = ERR_CTORS[node.s] || Error;
                const msg = node.m ? serovalUnescape(String(node.m)) : '';
                const err = new Ctor(msg);
                if (node.i != null) refs.set(node.i, err);
                return err;
            }
            case 25: {
                const tag = serovalUnescape(String(node.c ?? ''));
                let inner;
                if (node.s && typeof node.s === 'object' && typeof node.s.t === 'number') {
                    inner = decodeSerovalNode(node.s, refs);
                } else if (node.s && typeof node.s === 'object') {
                    inner = {};
                    for (const [k, v] of Object.entries(node.s)) inner[k] = decodeSerovalNode(v, refs);
                } else {
                    inner = node.s;
                }
                if (tag === '$TSR/Error') {
                    const err = new Error(inner?.message || 'Server error');
                    if (inner?.stack) err.stack = inner.stack;
                    if (node.i != null) refs.set(node.i, err);
                    return err;
                }
                if (node.i != null) refs.set(node.i, inner);
                return inner;
            }
            default:
                return undefined;
        }
    }

    function decodeSerovalResponse(json) {
        if (!json || typeof json !== 'object') return json;
        const root = typeof json.t === 'object' && json.t !== null && typeof json.t.t === 'number' ? json.t : json;
        const val = typeof root.t === 'number' ? decodeSerovalNode(root, new Map()) : json;
        if (val && typeof val === 'object' && ('result' in val || 'error' in val) && 'context' in val) {
            if (val.error) throw val.error instanceof Error ? val.error : new Error(String(val.error));
            return val.result;
        }
        return val;
    }

    // ---------------------------------------------------------------- Dynamic _serverFn hash discovery
    function parseHashesFromMainSource(src) {
        const found = {};
        const varToHash = new Map();
        const bindRe = /([A-Za-z0-9_$]+)\s*=\s*[A-Za-z0-9_$]+\(\{method:"(GET|POST)"\}\)\.handler\([A-Za-z0-9_$]+\("([0-9a-f]{64})"\)\)/g;
        let m;
        while ((m = bindRe.exec(src))) varToHash.set(m[1], { method: m[2], hash: m[3] });

        const specs = [
            ['ladder', /queryKey:\s*\["ladder"\][^}]{0,120}\b([A-Za-z0-9_$]+)\(/],
            ['teamCurrent', /queryKey:\s*\["team","current"\][^}]{0,120}\b([A-Za-z0-9_$]+)\(/],
            ['teamProfile', /queryKey:\s*\["team","profile",[^\]]+\][^}]{0,140}\b([A-Za-z0-9_$]+)\(/],
            ['teamMatches', /queryKey:\s*\["team","matches",[^\]]+\][^}]{0,140}\b([A-Za-z0-9_$]+)\(/],
            ['matchDetail', /queryKey:\s*\["match",[^,\]]+\][^}]{0,140}\b([A-Za-z0-9_$]+)\(/],
            ['matchGames', /queryKey:\s*\["match",[^,\]]+,"games"\][^}]{0,140}\b([A-Za-z0-9_$]+)\(/],
            ['submissions', /queryKey:\s*\["submissions","list"\][^}]{0,120}\b([A-Za-z0-9_$]+)\(/],
            ['mapsPool', /queryKey:\s*\["maps","pool"\][^}]{0,120}\b([A-Za-z0-9_$]+)\(/],
            ['tournaments', /queryKey:\s*\["tournaments"\][^}]{0,120}\b([A-Za-z0-9_$]+)\(/],
            ['tournamentBracket', /queryKey:\s*\["tournament",[^,\]]+,"bracket"\][^}]{0,140}\b([A-Za-z0-9_$]+)\(/],
        ];
        for (const [key, rx] of specs) {
            const hit = rx.exec(src);
            if (hit && varToHash.has(hit[1])) found[key] = varToHash.get(hit[1]).hash;
        }
        const matchesRoute = /import\("\.\/(matches-[^"]+\.js)"\)/.exec(src)?.[1] || null;
        const challengeRoute = /import\("\.\/(challenge-[^"]+\.js)"\)/.exec(src)?.[1] || null;
        return { found, matchesRoute, challengeRoute };
    }

    function parseMatchesChunkHashes(routeSrc, apiChunkSrc) {
        const found = {};
        const defs = [...apiChunkSrc.matchAll(/([A-Za-z0-9_$]+)\s*=\s*[A-Za-z0-9_$]+\(\{method:"(GET|POST)"\}\)\.handler\([A-Za-z0-9_$]+\("([0-9a-f]{64})"\)\)/g)];
        const localToHash = new Map(defs.map(d => [d[1], d[3]]));
        const exportMap = new Map();
        const expMatch = /export\{([^}]+)\}/.exec(apiChunkSrc);
        if (expMatch) {
            for (const part of expMatch[1].split(',')) {
                const [loc, pub] = part.trim().split(/\s+as\s+/);
                const h = localToHash.get(loc);
                if (h) exportMap.set(pub || loc, h);
            }
        }
        if (routeSrc) {
            const imp = /import\{([^}]+)\}from"\.\/matches-[^"]+\.js"/.exec(routeSrc);
            if (imp) {
                const importedAs = new Map();
                for (const part of imp[1].split(',')) {
                    const [pub, alias] = part.trim().split(/\s+as\s+/);
                    const h = exportMap.get(pub);
                    if (h) importedAs.set(alias || pub, h);
                }
                const activeVar = /queryKey:\s*\["matches","active"\][^}]{0,120}\b([A-Za-z0-9_$]+)\(/.exec(routeSrc)?.[1];
                const histVar = /queryKey:\s*\["matches","history",[^\]]+\][^}]{0,160}\b([A-Za-z0-9_$]+)\(/.exec(routeSrc)?.[1];
                if (activeVar && importedAs.has(activeVar)) found.matchesActive = importedAs.get(activeVar);
                if (histVar && importedAs.has(histVar)) found.matchesHistory = importedAs.get(histVar);
            }
        }
        // Order fallback if export/import parsing missed
        if (!found.matchesActive && defs[0]) found.matchesActive = defs[0][3];
        if (!found.matchesHistory && defs[1]) found.matchesHistory = defs[1][3];
        return found;
    }

    function parseChallengeChunkHashes(apiChunkSrc) {
        const post = /method:"POST"\}\)\.handler\([A-Za-z0-9_$]+\("([0-9a-f]{64})"\)\)/.exec(apiChunkSrc);
        return post ? { createChallenge: post[1] } : {};
    }

    let hashesPromise = null;
    function getHashes() {
        if (hashesPromise) return hashesPromise;
        hashesPromise = (async () => {
            const out = { ...DEFAULT_HASHES };
            try {
                const findMain = () => [...document.querySelectorAll('script[type="module"][src*="/assets/main-"]')]
                    .find(s => /\/assets\/main-[^/]+\.js/.test(s.getAttribute('src') || ''))?.getAttribute('src');
                let mainSrcUrl = findMain();
                // persisted per bundle URL, so a new tab/session doesn't re-download and re-scan the 1.9 MB bundle
                const cached = loadJSON(LS + 'hashes-v2', null);
                // at document-start the bundle tag isn't parsed yet: use last session's hashes now, re-validate once it is
                if (!mainSrcUrl && document.readyState === 'loading') {
                    const recheck = new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));
                    if (cached?.h) {
                        recheck.then(() => { if (findMain() !== cached.src) { hashesPromise = null; getHashes(); } });
                        return Object.assign(out, cached.h);
                    }
                    await recheck;
                    mainSrcUrl = findMain();
                }
                if (!mainSrcUrl) return out;
                if (cached?.src === mainSrcUrl && cached.h) return Object.assign(out, cached.h);

                const base = mainSrcUrl.replace(/[^/]+$/, '');
                const mainSrc = await origFetch(mainSrcUrl, { credentials: 'same-origin' }).then(r => r.ok ? r.text() : '');
                if (!mainSrc) return out;
                const { found, matchesRoute, challengeRoute } = parseHashesFromMainSource(mainSrc);
                Object.assign(out, found);

                await Promise.all([
                    (async () => {
                        if (!matchesRoute) return;
                        const rSrc = await origFetch(base + matchesRoute, { credentials: 'same-origin' }).then(r => r.ok ? r.text() : '');
                        const apiChunk = /from"\.\/(matches-[^"]+\.js)"/.exec(rSrc)?.[1];
                        if (!apiChunk) return;
                        const aSrc = await origFetch(base + apiChunk, { credentials: 'same-origin' }).then(r => r.ok ? r.text() : '');
                        Object.assign(out, parseMatchesChunkHashes(rSrc, aSrc));
                    })().catch(() => { }),
                    (async () => {
                        if (!challengeRoute) return;
                        const rSrc = await origFetch(base + challengeRoute, { credentials: 'same-origin' }).then(r => r.ok ? r.text() : '');
                        const apiChunk = /from"\.\/(test-matches-[^"]+\.js)"/.exec(rSrc)?.[1];
                        if (!apiChunk) return;
                        const aSrc = await origFetch(base + apiChunk, { credentials: 'same-origin' }).then(r => r.ok ? r.text() : '');
                        Object.assign(out, parseChallengeChunkHashes(aSrc));
                    })().catch(() => { }),
                ]);
                saveJSON(LS + 'hashes-v2', { src: mainSrcUrl, h: out });
            } catch { }
            return out;
        })();
        return hashesPromise;
    }

    async function rpc(name, data, { method = 'GET' } = {}) {
        const hashes = await getHashes();
        const hash = hashes[name];
        if (!hash) throw new Error(`Unknown RPC: ${name}`);
        let url = '/_serverFn/' + hash;
        const headers = { 'x-tsr-serverFn': 'true', 'accept': 'application/json' };
        let body;
        if (data !== undefined) {
            const payload = encodeSerovalPayload({ data });
            if (method === 'GET') {
                url += '?payload=' + encodeURIComponent(payload);
            } else {
                headers['content-type'] = 'application/json';
                body = payload;
            }
        }
        let lastErr = '';
        for (let attempt = 0; attempt < 4; attempt++) {
            const r = await origFetch(url, { method, headers, body, credentials: 'same-origin' });
            if (r.status === 429 || r.status >= 500) {
                lastErr = String(r.status);
                const ra = Number(r.headers.get('Retry-After')) || (1 + attempt * 2);
                await sleep(Math.min(10, ra) * 1000);
                continue;
            }
            const ct = r.headers.get('content-type') || '';
            if (ct.includes('application/json')) {
                const json = await r.json();
                if (r.headers.get('x-tss-serialized')) {
                    const val = decodeSerovalResponse(json);
                    harvestAndNotify(val);
                    return val;
                }
                if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`);
                harvestAndNotify(json);
                return json;
            }
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return null;
        }
        throw new Error(`busy (${lastErr})`);
    }

    // ---------------------------------------------------------------- Match data cache (fed by our RPCs + the page's own _serverFn responses)
    const parseTs = v => typeof v === 'number' ? v : v instanceof Date ? v.getTime() : (v ? Date.parse(v) : 0);
    const matchCache = new Map();
    const matchCacheListeners = new Set();
    // teamId -> { v: version used in that team's most recent seen match, t }
    const teamVer = new Map(Object.entries(loadJSON(LS + 'teamver-v1', {}) || {}));
    let teamVerDirty = false;

    // matchId -> { [teamId]: version }; only ever gains non-null values, persisted so versions never flicker away
    const matchVer = new Map(Object.entries(loadJSON(LS + 'matchver-v1', {}) || {}));
    let matchVerDirty = false;
    function noteMatchVer(m) {
        if (!m?.id) return;
        const cur = matchVer.get(m.id) || {};
        let changed = false;
        for (const [tid, v] of [[m.teamAId, m.teamAVersion], [m.teamBId, m.teamBVersion]]) {
            if (!tid || v == null || !Number.isFinite(Number(v)) || cur[tid] === Number(v)) continue;
            cur[tid] = Number(v);
            changed = true;
        }
        if (changed) { matchVer.delete(m.id); matchVer.set(m.id, cur); matchVerDirty = true; }
    }
    function saveMatchVer() {
        if (!matchVerDirty) return;
        matchVerDirty = false;
        while (matchVer.size > 4000) matchVer.delete(matchVer.keys().next().value);
        saveJSON(LS + 'matchver-v1', Object.fromEntries(matchVer));
    }
    const verOf = (matchId, teamId) => (matchId && teamId ? matchVer.get(matchId)?.[teamId] : null) ?? null;

    function noteTeamVer(teamId, ver, t) {
        if (!teamId || ver == null || !Number.isFinite(Number(ver))) return;
        const cur = teamVer.get(teamId);
        if (!cur || t >= cur.t) {
            if (!cur || cur.v !== Number(ver) || cur.t !== t) { teamVerDirty = true; teamVerRev++; }
            teamVer.set(teamId, { v: Number(ver), t });
        }
    }
    const latestTeamVer = teamId => teamVer.get(teamId)?.v ?? null;

    function saveTeamVer() {
        if (!teamVerDirty) return;
        teamVerDirty = false;
        saveJSON(LS + 'teamver-v1', Object.fromEntries(teamVer));
    }

    function isMatchLike(o) {
        return o && typeof o === 'object' && typeof o.id === 'string' && 'teamAId' in o && 'teamBId' in o;
    }

    function harvest(val, depth = 0) {
        if (!val || typeof val !== 'object' || depth > 4) return 0;
        let n = 0;
        if (Array.isArray(val)) {
            for (const x of val) n += harvest(x, depth + 1);
            return n;
        }
        if (isMatchLike(val)) {
            const prev = matchCache.get(val.id);
            let merged = val;
            if (prev) {
                // never let a later, thinner payload (live poll etc.) blank out fields we already know
                merged = Object.assign({}, prev);
                for (const k of Object.keys(val)) if (val[k] != null) merged[k] = val[k];
            }
            matchCache.set(val.id, merged);
            noteMatchVer(merged);
            if (prev && prev.status !== 'complete' && merged.status === 'complete' && stats.teamId
                && (merged.teamAId === stats.teamId || merged.teamBId === stats.teamId) && !stats.seenMatches.has(merged.id)) {
                queueQuickSync(merged.id);
            }
            if (val.status === 'complete' || val.status === 'running') {
                const t = parseTs(val.completedAt || val.startedAt || val.createdAt);
                noteTeamVer(val.teamAId, val.teamAVersion, t);
                noteTeamVer(val.teamBId, val.teamBVersion, t);
            }
            return 1;
        }
        for (const k of ['matches', 'items', 'data', 'result', 'history', 'recentMatches']) {
            if (val[k] && typeof val[k] === 'object') n += harvest(val[k], depth + 1);
        }
        return n;
    }

    let harvestNotifyQueued = false;
    function harvestAndNotify(val) {
        let n = 0;
        try { n = harvest(val); } catch { }
        if (!n || harvestNotifyQueued) return;
        harvestNotifyQueued = true;
        setTimeout(() => {
            harvestNotifyQueued = false;
            saveTeamVer();
            saveMatchVer();
            matchCacheListeners.forEach(fn => { try { fn(); } catch { } });
        }, 50);
    }

    // Passive tap on the page's own _serverFn calls: the response is cloned, the page gets the original untouched.
    function installFetchTap() {
        if (typeof window === 'undefined' || !origFetch || window.__fptFetchTap) return;
        window.__fptFetchTap = true;
        const pageFetch = window.fetch;
        window.fetch = function (input, init) {
            const p = pageFetch.apply(this, arguments);
            try {
                const url = typeof input === 'string' ? input : (input?.url || String(input || ''));
                if (url.includes('/_serverFn/')) {
                    p.then(r => {
                        const ct = r.headers.get('content-type') || '';
                        if (!r.ok || !ct.includes('application/json')) return;
                        const serialized = !!r.headers.get('x-tss-serialized');
                        r.clone().json().then(j => harvestAndNotify(serialized ? decodeSerovalResponse(j) : j)).catch(() => { });
                    }).catch(() => { });
                }
            } catch { }
            return p;
        };
    }

    // Lazy per-match fallback for native rows the tap could not see (framed/streamed responses)
    const detailQueue = [];
    const detailRequested = new Set();
    let detailWorkers = 0;
    const DETAIL_CAP = 600;
    function requestMatchDetail(id) {
        if (detailRequested.has(id) || detailRequested.size >= DETAIL_CAP) return;
        detailRequested.add(id);
        detailQueue.push(id);
        while (detailWorkers < 2 && detailQueue.length) {
            detailWorkers++;
            (async () => {
                for (let mid; (mid = detailQueue.shift());) {
                    try { harvestAndNotify(await rpc('matchDetail', { matchId: mid })); }
                    catch { setTimeout(() => detailRequested.delete(mid), 30e3); }
                }
            })().finally(() => { detailWorkers--; });
        }
    }

    // ---------------------------------------------------------------- Cached core data loaders
    let mePromise = null;
    function getMe() {
        mePromise ??= (async () => {
            try {
                const d = await rpc('teamCurrent');
                const team = d?.team || null;
                return { teamId: team?.id ?? null, teamName: team?.name ?? null };
            } catch {
                return { teamId: null, teamName: null };
            }
        })();
        return mePromise;
    }

    let ladderPromise = null;
    function getLadder(force = false) {
        if (ladderPromise && !force) return ladderPromise;
        if (!force) {
            const cached = loadJSON(LS + 'ladder-v1', null);
            if (cached && Date.now() - cached.at < LADDER_TTL_MS && Array.isArray(cached.rows) && cached.rows.length) {
                return (ladderPromise = Promise.resolve(cached.rows));
            }
        }
        ladderPromise = (async () => {
            let rows = null;
            try {
                const r = await origFetch('/api/ladder', { credentials: 'same-origin' });
                if (r.ok) {
                    const data = await r.json();
                    if (Array.isArray(data)) rows = data;
                }
            } catch { }
            if (!rows) {
                try {
                    const d = await rpc('ladder');
                    if (Array.isArray(d?.rankings)) rows = d.rankings;
                } catch { }
            }
            rows = (rows || []).map((t, idx) => ({
                teamId: t.teamId,
                teamName: t.teamName,
                rating: Number(t.rating || 0),
                matchesPlayed: Number(t.matchesPlayed || 0),
                region: t.region || 'non-nordic',
                studentStatus: t.studentStatus || 'non-student',
                bio: t.bio || '',
                devTeam: !!t.devTeam,
                ladderBanned: !!t.ladderBanned,
                sprintWins: t.sprintWins || [],
                nameStyle: t.nameStyle ?? null,
                rank: idx + 1,
            }));
            if (rows.length) saveJSON(LS + 'ladder-v1', { at: Date.now(), rows });
            return rows;
        })().catch(() => []);
        return ladderPromise;
    }

    async function getLadderMap() {
        const rows = await getLadder();
        return new Map(rows.map(r => [r.teamId, r]));
    }

    let mapsPromise = null;
    function getMapsPool() {
        if (mapsPromise) return mapsPromise;
        const cached = loadJSON(LS + 'maps-v1', null);
        if (cached && Date.now() - cached.at < MAPS_TTL_MS && Array.isArray(cached.maps) && cached.maps.length) {
            return (mapsPromise = Promise.resolve(cached.maps));
        }
        mapsPromise = rpc('mapsPool')
            .then(list => {
                const maps = (Array.isArray(list) ? list : [])
                    .map(m => typeof m === 'string' ? m : (m?.name || m?.mapName))
                    .filter(Boolean);
                if (maps.length) saveJSON(LS + 'maps-v1', { at: Date.now(), maps });
                return maps;
            })
            .catch(() => []);
        return mapsPromise;
    }

    let submissionsPromise = null;
    function getSubmissions() {
        submissionsPromise ??= rpc('submissions')
            .then(list => Array.isArray(list) ? list : [])
            .catch(() => []);
        return submissionsPromise;
    }

    let tournamentsPromise = null;
    function getTournaments() {
        tournamentsPromise ??= rpc('tournaments')
            .then(list => Array.isArray(list) ? list : [])
            .catch(() => []);
        return tournamentsPromise;
    }

    const bracketCache = new Map();
    function getTournamentBracket(tournamentId) {
        if (bracketCache.has(tournamentId)) return bracketCache.get(tournamentId);
        const p = rpc('tournamentBracket', { tournamentId }).catch(() => null);
        bracketCache.set(tournamentId, p);
        return p;
    }

    // Games of a completed match never change: keep them in IndexedDB keyed by match id (memory-only fallback).
    const gamesDB = (() => {
        let dbp = null;
        const open = () => dbp ??= new Promise(res => {
            try {
                if (typeof indexedDB === 'undefined' || !indexedDB) return res(null);
                const req = indexedDB.open('fcl-spt', 1);
                req.onupgradeneeded = () => { try { req.result.createObjectStore('games'); } catch { } };
                req.onsuccess = () => res(req.result);
                req.onerror = () => res(null);
                req.onblocked = () => res(null);
            } catch { res(null); }
        });
        const pending = new Map();
        let flushQueued = false;
        async function flush() {
            flushQueued = false;
            const db = await open();
            if (!db || !pending.size) { pending.clear(); return; }
            const batch = [...pending]; pending.clear();
            try {
                const tx = db.transaction('games', 'readwrite');
                const st = tx.objectStore('games');
                for (const [k, v] of batch) st.put(v, k);
            } catch { }
        }
        return {
            async get(id) {
                if (pending.has(id)) return pending.get(id);
                const db = await open();
                if (!db) return null;
                return new Promise(res => {
                    try {
                        const rq = db.transaction('games', 'readonly').objectStore('games').get(id);
                        rq.onsuccess = () => res(rq.result ?? null);
                        rq.onerror = () => res(null);
                    } catch { res(null); }
                });
            },
            put(id, val) {
                pending.set(id, val);
                if (!flushQueued) { flushQueued = true; setTimeout(flush, 300); }
            },
        };
    })();

    // Keep every primitive field (so per-game score/titanium fields, if the API ever sends them, survive the cache)
    // plus the turret maps; drop long strings like replay keys.
    function compactGame(g) {
        const o = {};
        for (const [k, v] of Object.entries(g || {})) {
            if (v == null) continue;
            if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 64 && !/s3key/i.test(k))) o[k] = v;
            else if (v instanceof Date) o[k] = v.toISOString();
            else if (/^turrets[AB]$/.test(k) && typeof v === 'object') o[k] = v;
            else if (typeof v === 'object' && /stat|score|result|titan|resource|final/i.test(k)) {
                try { if (JSON.stringify(v).length <= 600) o[k] = v; } catch { }
            }
        }
        return o;
    }

    const gameKeysSeen = new Set(loadJSON(LS + 'gamekeys', []) || []);
    function noteGameKeys(games) {
        let added = false;
        for (const g of games) for (const k of Object.keys(g || {})) if (!gameKeysSeen.has(k)) { gameKeysSeen.add(k); added = true; }
        if (added) saveJSON(LS + 'gamekeys', [...gameKeysSeen]);
    }

    const net = { matchGames: 0, history: 0 };
    const matchGamesMem = new Map();
    // persist=true only for completed matches (games of a running match are still changing)
    function getMatchGames(matchId, persist = true) {
        if (matchGamesMem.has(matchId)) return matchGamesMem.get(matchId);
        const p = (async () => {
            if (persist) {
                const hit = await gamesDB.get(matchId);
                if (Array.isArray(hit) && hit.length) return hit;
            }
            net.matchGames++;
            const g = await rpc('matchGames', { matchId });
            const list = Array.isArray(g) ? g : [];
            noteGameKeys(list);
            const games = list.map(compactGame);
            if (persist && games.length) gamesDB.put(matchId, games);
            return games;
        })().catch(() => []).then(games => {
            if (!games.length) matchGamesMem.delete(matchId);   // failed/empty: allow a retry next sync
            return games;
        });
        matchGamesMem.set(matchId, p);
        while (matchGamesMem.size > 3000) matchGamesMem.delete(matchGamesMem.keys().next().value);
        return p;
    }

    // Bounded-concurrency queue: push items any time, drain() resolves once everything pushed has finished.
    function workPool(limit, fn) {
        const q = [];
        let active = 0, idle = null, idleRes = null;
        const pump = () => {
            while (active < limit && q.length) {
                const item = q.shift();
                active++;
                Promise.resolve().then(() => fn(item)).catch(() => { }).finally(() => { active--; pump(); });
            }
            if (!active && !q.length && idleRes) { idleRes(); idle = idleRes = null; }
        };
        return {
            push(item) { q.push(item); pump(); },
            drain() {
                if (!active && !q.length) return Promise.resolve();
                return idle ??= new Promise(r => { idleRes = r; });
            },
        };
    }

    async function fetchMatchesHistory(opts = {}) {
        const payload = {
            cursor: opts.cursor ?? null,
            limit: opts.limit ?? 50,
            teamIdsLeft: opts.teamIdsLeft?.length ? opts.teamIdsLeft : null,
            teamIdsRight: opts.teamIdsRight?.length ? opts.teamIdsRight : null,
            botVersion: opts.botVersion ?? null,
            winSide: opts.winSide ?? null,
            maps: opts.maps?.length ? opts.maps : null,
            dateFrom: opts.dateFrom ?? null,
            dateTo: opts.dateTo ?? null,
            matchTypes: opts.matchTypes?.length ? opts.matchTypes : null,
        };
        net.history++;
        const d = await rpc('matchesHistory', payload);
        return {
            matches: d?.matches || [],
            nextCursor: d?.nextCursor ?? null,
            userTeamId: d?.userTeamId ?? null,
        };
    }

    // ---------------------------------------------------------------- Formatting & DOM helpers
    const pct = x => Math.round(x * 100) + '%';
    const pctS = p => p < 0.0005 ? '0%' : p < 0.01 ? (p * 100).toFixed(1) + '%' : Math.round(p * 100) + '%';

    function h(tag, attrs, ...children) {
        const el = document.createElement(tag);
        if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
                if (v == null || v === false) continue;
                if (k === 'class') el.className = v;
                else if (k === 'style') el.style.cssText = v;
                else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
                else if (k in el && k !== 'list' && k !== 'type' && k !== 'role') el[k] = v;
                else el.setAttribute(k, v === true ? '' : String(v));
            }
        }
        const add = c => {
            if (c == null || c === false) return;
            if (Array.isArray(c)) c.forEach(add);
            else el.append(typeof c === 'object' ? c : document.createTextNode(String(c)));
        };
        children.forEach(add);
        return el;
    }

    function spaNav(href, ev) {
        if (ev && (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0)) return;
        if (ev) ev.preventDefault();
        history.pushState({}, '', href);
        window.dispatchEvent(new PopStateEvent('popstate'));
        queueRoute();
    }

    const setText = (el, txt) => { if (el.textContent !== txt) el.textContent = txt; };
    const setAttr = (el, k, v) => { if (v == null) { if (el.hasAttribute(k)) el.removeAttribute(k); } else if (el.getAttribute(k) !== v) el.setAttribute(k, v); };

    // Class strings copied verbatim from the site's own components (shadcn table, headings, filter pills, inputs)
    const CLS = {
        tableWrap: 'border rounded-md overflow-x-auto',
        table: 'w-full caption-bottom text-xs',
        thead: '[&_tr]:border-b',
        tbody: '[&_tr:last-child]:border-0',
        tr: 'border-b transition-colors hover:bg-muted/50',
        th: 'h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground',
        td: 'p-2 align-middle whitespace-nowrap',
        num: 'text-right font-mono tabular-nums',
        mut: 'text-muted-foreground',
        section: 'flex flex-col gap-2',
        sectionHead: 'flex items-center gap-2',
        h2: 'text-sm font-semibold',
        meta: 'text-xs text-muted-foreground tabular-nums',
        label: 'text-[10px] text-muted-foreground uppercase tracking-wider',
        wrapRow: 'flex flex-wrap items-start gap-3',
        ctlRow: 'flex flex-wrap items-center gap-2',
        select: 'h-7 rounded-md border border-input bg-background px-2 py-1 text-xs',
        pill: 'self-start inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border transition-colors',
        pillOff: 'border-border text-muted-foreground/60 hover:text-muted-foreground hover:border-border/80',
        pillOn: 'border-primary/50 bg-primary/10 text-primary font-medium',
        empty: 'text-sm text-muted-foreground py-4',
        link: 'hover:underline',
        ver: 'text-muted-foreground/60 ml-0.5',
    };

    const teamLink = (id, name) => id
        ? h('a', { href: `/team/${id}`, class: CLS.link, onclick: e => spaNav(`/team/${id}`, e) }, name || id.slice(0, 8))
        : (name || '—');

    // Plain data table. cols: [{ label, num?, title? }]; rows: [[cell, ...]] or { cells, title }
    function dataTable(cols, rows) {
        return h('div', { class: CLS.tableWrap },
            h('table', { class: CLS.table, 'data-fpt-dense': '' },
                h('thead', { class: CLS.thead }, h('tr', { class: CLS.tr },
                    cols.map(c => h('th', { class: `${CLS.th}${c.num ? ' text-right' : ''}`, title: c.title || null }, c.label)))),
                h('tbody', { class: CLS.tbody }, rows.map(r => {
                    const cells = Array.isArray(r) ? r : r.cells;
                    return h('tr', { class: CLS.tr, title: Array.isArray(r) ? null : (r.title || null) },
                        cols.map((c, i) => h('td', { class: `${CLS.td}${c.num ? ' ' + CLS.num : ''}` }, cells[i] ?? '')));
                })),
            ),
        );
    }

    function section(title, metaEl, ...body) {
        return h('div', { class: CLS.section },
            h('div', { class: CLS.sectionHead }, h('h2', { class: CLS.h2 }, title), metaEl || null),
            ...body,
        );
    }

    function selectEl(options, current, onChange, title) {
        return h('select', { class: CLS.select, title: title || null, onchange: e => onChange(e.target.value) },
            options.map(([v, l]) => {
                const o = h('option', { value: String(v) }, l);
                if (String(current) === String(v)) o.selected = true;
                return o;
            }));
    }

    function pillToggle(label, on, onToggle, title) {
        const b = h('button', {
            type: 'button',
            title: title || null,
            class: `${CLS.pill} ${on ? CLS.pillOn : CLS.pillOff}`,
            onclick: () => onToggle(),
        }, label);
        return b;
    }

    const emptyMsg = txt => h('p', { class: CLS.empty }, txt);

    // ---------------------------------------------------------------- Quick unrated challenges (team page only)
    async function sendQuickChallenge(oppId, { mode = 'random', btn = null, statusEl = null } = {}) {
        if (!oppId) return;
        const say = (txt, href) => {
            if (!statusEl) return;
            statusEl.replaceChildren(href ? h('a', { href, class: 'text-xs underline underline-offset-2', onclick: e => spaNav(href, e) }, txt) : txt);
        };
        if (btn) btn.disabled = true;
        try {
            let chosen = null;
            if (mode === 'least') {
                const pool = await getMapsPool();
                if (pool.length) chosen = leastDataMaps(oppId, pool, GAMES_PER_MATCH);
            }
            const payload = { opponentTeamId: oppId };
            if (chosen?.length) payload.mapNames = chosen;
            const res = await rpc('createChallenge', payload, { method: 'POST' });
            if (res?.error) say(String(res.error));
            else if (res?.matchId) say('challenge sent, open match', `/match/${res.matchId}`);
            else say('challenge sent');
        } catch (err) {
            say('challenge failed: ' + (err?.message || 'error'));
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ---------------------------------------------------------------- Personal stats & game-level cache
    const stats = (() => {
        const cached = loadJSON(LS + 'stats-v1', null);
        return {
            teamId: cached?.teamId || null,
            recs: Array.isArray(cached?.recs) ? cached.recs : [],
            seenMatches: new Set(Array.isArray(cached?.seen) ? cached.seen : []),
            main: cached?.main ?? null,
            active: cached?.active ?? null,
            latest: cached?.latest ?? null,
            versions: Array.isArray(cached?.versions) ? cached.versions : [],
            at: cached?.at || 0,
            fullAt: cached?.fullAt || 0,   // last time a sync walked back to the 14d cut or to already-covered matches
            rev: 1,                        // bumps whenever recs change (memo key for derived views)
            busy: null,
            again: false,
            done: 0,
            total: 0,
            listeners: new Set(),
        };
    })();

    // Coalesced listener notification: paints as games land without repainting per request.
    let statsNotifyTimer = null;
    function notifyStats(done) {
        if (done) {
            clearTimeout(statsNotifyTimer); statsNotifyTimer = null;
            stats.listeners.forEach(fn => { try { fn(true); } catch { } });
            return;
        }
        if (statsNotifyTimer) return;
        statsNotifyTimer = setTimeout(() => {
            statsNotifyTimer = null;
            stats.listeners.forEach(fn => { try { fn(false); } catch { } });
        }, 120);
    }
    let statsSaveTimer = null;
    function saveStatsSoon() {
        if (statsSaveTimer) return;
        statsSaveTimer = setTimeout(() => { statsSaveTimer = null; saveStats(); }, 1500);
    }

    function saveStats() {
        const cut = Date.now() - 14 * 864e5;
        stats.recs = stats.recs.filter(r => r.t >= cut);
        const keepMatchIds = new Set(stats.recs.map(r => r.mid));
        for (const id of [...stats.seenMatches]) {
            if (!keepMatchIds.has(id) && stats.seenMatches.size > 3000) stats.seenMatches.delete(id);
        }
        saveJSON(LS + 'stats-v1', {
            teamId: stats.teamId,
            recs: stats.recs,
            seen: [...stats.seenMatches].slice(-3000),
            main: stats.main,
            active: stats.active,
            latest: stats.latest,
            versions: stats.versions,
            at: stats.at,
            fullAt: stats.fullAt,
        });
    }

    // main = our active submission (isActive) -> else version of our latest rated game -> else newest version seen
    function recomputeVersions(subs = []) {
        const vers = new Set();
        const ratedLatest = { v: null, t: 0 };
        let active = null;
        for (const s of subs) {
            if (s?.version == null) continue;
            vers.add(Number(s.version));
            if (s.isActive || s.active || s.isCurrent) active = Number(s.version);
        }
        for (const r of stats.recs) {
            if (r.ver != null) {
                vers.add(r.ver);
                if (r.kind === 'rated' && r.t > ratedLatest.t) {
                    ratedLatest.t = r.t;
                    ratedLatest.v = r.ver;
                }
            }
        }
        stats.versions = [...vers].sort((a, b) => b - a);
        stats.latest = stats.versions[0] ?? null;
        if (subs.length) stats.active = active;
        stats.main = stats.active ?? ratedLatest.v ?? stats.latest;
    }

    // Version our stats/H2H use: active (main) if it has any games, otherwise the newest version that has games.
    function ourVer() {
        if (stats.main != null && stats.recs.some(r => r.ver === stats.main)) return stats.main;
        let best = null;
        for (const r of stats.recs) if (r.ver != null && (best == null || r.ver > best)) best = r.ver;
        return best ?? stats.main ?? null;
    }

    function extractGameRec(match, game, focusTeamId) {
        const isA = match.teamAId === focusTeamId;
        const isB = match.teamBId === focusTeamId;
        if (!isA && !isB) return null;
        const won = game.winnerId
            ? game.winnerId === focusTeamId
            : (game.winnerSide === (isA ? 'a' : 'b'));
        const kind = (match.rated === false || match.triggeredBy === 'unrated') ? 'unrated' : 'rated';
        const myTurrets = isA ? (game.turretsA || {}) : (game.turretsB || {});
        const oppTurrets = isA ? (game.turretsB || {}) : (game.turretsA || {});
        return {
            id: game.id || `${match.id}:${game.gameNumber}`,
            mid: match.id,
            t: parseTs(match.completedAt || match.createdAt || game.createdAt),
            kind,
            ver: isA ? (match.teamAVersion ?? null) : (match.teamBVersion ?? null),
            opp: isA ? match.teamBId : match.teamAId,
            oppName: isA ? match.teamBName : match.teamAName,
            oppVer: isA ? (match.teamBVersion ?? null) : (match.teamAVersion ?? null),
            map: game.mapName || 'Unknown',
            res: won ? 1 : 0,
            cond: game.winCondition || null,
            turns: game.turnsPlayed ?? null,
            oppTi: sideTitanium(game, isA ? 'b' : 'a'),
            myT: cleanTurrets(myTurrets),
            oppT: cleanTurrets(oppTurrets),
        };
    }

    // Final titanium for one side, if the games payload carries it (titaniumA / teamBTitanium / stats.a.titanium ...)
    function keySide(k) {
        if (/(?:A|_a)$/.test(k) || /^(?:team)?A[A-Z_]/.test(k) || /^(?:team_?)?a$/i.test(k)) return 'a';
        if (/(?:B|_b)$/.test(k) || /^(?:team)?B[A-Z_]/.test(k) || /^(?:team_?)?b$/i.test(k)) return 'b';
        return null;
    }
    function sideTitanium(game, side) {
        if (!game || typeof game !== 'object') return null;
        const num = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;
        for (const [k, v] of Object.entries(game)) {
            if (/titan/i.test(k) && num(v) != null && keySide(k.replace(/titanium/i, '')) === side) return v;
        }
        for (const [k, v] of Object.entries(game)) {
            if (!v || typeof v !== 'object' || /^turrets/.test(k)) continue;
            if (keySide(k) === side) {
                for (const [k2, v2] of Object.entries(v)) if (/titan/i.test(k2) && num(v2) != null) return v2;
            }
            for (const [k2, v2] of Object.entries(v)) {
                if (keySide(k2) !== side || !v2 || typeof v2 !== 'object') continue;
                for (const [k3, v3] of Object.entries(v2)) if (/titan/i.test(k3) && num(v3) != null) return v3;
            }
        }
        return null;
    }

    function cleanTurrets(obj) {
        const out = {};
        if (!obj || typeof obj !== 'object') return out;
        for (const k of TURRET_TYPES) {
            const v = Number(obj[k] || 0);
            if (v > 0) out[k] = v;
        }
        return out;
    }

    // Incremental sync of our own per-game records.
    // Newest history page first; unseen completed matches go straight into a GAMES_CONC-wide pool while the next page
    // loads, so the first games paint after ~2 round trips. Paging stops at the 14d cut or at matches an earlier full
    // sync already covered (seen matches never get their games refetched; games are also cached in IndexedDB).
    function ensureStats(force = false) {
        if (stats.busy) { if (force) stats.again = true; return stats.busy; }
        if (!force && stats.at && Date.now() - stats.at < STATS_TTL_MS && stats.recs.length) {
            return Promise.resolve(stats);
        }
        stats.again = false;
        stats.busy = (async () => {
            const mine = await getMe();
            if (!mine.teamId) return stats;
            if (stats.teamId && stats.teamId !== mine.teamId) {
                stats.recs = [];
                stats.seenMatches.clear();
                stats.fullAt = 0;
                stats.rev++;
            }
            stats.teamId = mine.teamId;
            let subs = [];
            const subsP = getSubmissions().then(x => { subs = x; recomputeVersions(subs); notifyStats(false); });
            const startedAt = Date.now();
            const cut = startedAt - 14 * 864e5;
            // matches finishing slightly out of order: re-check an hour behind the last full sync
            const covered = stats.fullAt ? Math.max(cut, stats.fullAt - 36e5) : cut;
            const incremental = !!stats.fullAt && stats.recs.length > 0;
            const existingIds = new Set(stats.recs.map(r => r.id));
            stats.done = 0;
            stats.total = 0;
            const pool = workPool(GAMES_CONC, async m => {
                const games = await getMatchGames(m.id, true);
                if (games.length) {
                    let added = false;
                    for (const g of games) {
                        const rec = extractGameRec(m, g, mine.teamId);
                        if (rec && !existingIds.has(rec.id)) {
                            existingIds.add(rec.id);
                            stats.recs.push(rec);
                            added = true;
                        }
                    }
                    stats.seenMatches.add(m.id);
                    if (added) { stats.rev++; recomputeVersions(subs); saveStatsSoon(); }
                }
                stats.done++;
                notifyStats(false);
            });
            const queued = stats.queued = new Set();
            let cursor = null, reachedEnd = false;
            const limit = incremental ? 25 : 50;
            for (let page = 0; page < 8; page++) {
                let d;
                try { d = await fetchMatchesHistory({ cursor, limit, teamIdsLeft: [mine.teamId] }); }
                catch { break; }   // keep what landed; next poll retries from the top
                if (page === 7) reachedEnd = true;   // page cap: treat as covered so polls stay one request
                const batch = d.matches || [];
                let hitOld = false;
                for (const m of batch) {
                    const ts = parseTs(m.completedAt || m.createdAt);
                    if (ts < covered) hitOld = true;
                    if (m.status !== 'complete' || ts < cut) continue;
                    if (!stats.seenMatches.has(m.id) && !queued.has(m.id)) {
                        queued.add(m.id);
                        stats.total++;
                        pool.push(m);
                    }
                }
                if (hitOld || !d.nextCursor || !batch.length) { reachedEnd = true; break; }
                cursor = d.nextCursor;
                notifyStats(false);
            }
            await pool.drain();
            await subsP.catch(() => { });
            recomputeVersions(subs);
            stats.at = Date.now();
            if (reachedEnd && stats.done === stats.total && [...queued].every(id => stats.seenMatches.has(id))) stats.fullAt = startedAt;
            saveStats();
            return stats;
        })().catch(() => stats).finally(() => {
            stats.busy = null;
            notifyStats(true);
            if (stats.again) { stats.again = false; setTimeout(() => ensureStats(true), 0); }
        });
        return stats.busy;
    }

    // Poll for newly finished matches while a stats page is open and the tab is visible (one cheap history request).
    let lastPollAt = 0;
    function statsPageOpen() { return !!(ladderHook || teamHook || matchesHook || predictorHook); }
    function ourLiveMatch() {
        if (!stats.teamId) return false;
        const cut = Date.now() - 2 * 36e5;
        for (const m of matchCache.values()) {
            if ((m.status === 'running' || m.status === 'queued') && (m.teamAId === stats.teamId || m.teamBId === stats.teamId)
                && parseTs(m.startedAt || m.createdAt) > cut) return true;
        }
        return false;
    }
    function statsPollTick() {
        if (typeof document === 'undefined' || document.visibilityState === 'hidden' || !statsPageOpen()) return;
        const every = ourLiveMatch() ? POLL_LIVE_MS : POLL_MS;
        if (Date.now() - lastPollAt < every - 500) return;
        lastPollAt = Date.now();
        ensureStats(true);
    }
    // The page's own polling (match page, live list) told us one of our matches just finished: sync right away.
    let quickSyncTimer = null;
    const quickSyncIds = new Set();
    function queueQuickSync(id) {
        quickSyncIds.add(id);
        if (quickSyncTimer) return;
        quickSyncTimer = setTimeout(() => {
            quickSyncTimer = null;
            const need = [...quickSyncIds].some(x => !stats.seenMatches.has(x) && !stats.queued?.has(x));
            quickSyncIds.clear();
            if (!need) return;
            lastPollAt = Date.now();
            ensureStats(true);
        }, 800);
    }

    // ---------------------------------------------------------------- Pure stats & aggregation math
    function groupBy(recs, keyFn) {
        const m = new Map();
        for (const r of recs) {
            for (const k of keyFn(r)) {
                if (k == null || k === '') continue;
                let arr = m.get(k);
                if (!arr) m.set(k, (arr = []));
                arr.push(r);
            }
        }
        return m;
    }

    // Map-normalized against a single opponent: each map weighted equally
    function mapNormWR(recs) {
        const by = new Map();
        for (const r of recs) {
            const o = by.get(r.map) || [0, 0];
            o[0] += r.res; o[1]++;
            by.set(r.map, o);
        }
        if (!by.size) return null;
        let sum = 0;
        for (const [w, n] of by.values()) sum += w / n;
        const byMap = [...by].map(([map, [w, n]]) => ({ map, wr: w / n, w, n })).sort((a, b) => a.wr - b.wr || b.n - a.n);
        return { wr: sum / by.size, n: recs.length, maps: by.size, raw: recs.reduce((a, r) => a + r.res, 0) / recs.length, byMap };
    }

    // Normalized across both opponents AND maps (each opponent's map-norm WR weighted equally)
    function normWR(recs) {
        if (!recs.length) return null;
        const byOpp = groupBy(recs, r => [r.opp]);
        let sum = 0, cnt = 0;
        for (const list of byOpp.values()) {
            const mn = mapNormWR(list);
            if (mn) { sum += mn.wr; cnt++; }
        }
        const raw = recs.reduce((a, r) => a + r.res, 0) / recs.length;
        return { wr: cnt ? sum / cnt : raw, n: recs.length, opps: cnt, raw };
    }

    // Keep only games against the opponent's latest bot version (latest by time, from any match data we have seen)
    function filterOppLatest(rs, oppId) {
        if (!rs.length) return rs;
        let newest = rs[0];
        for (const r of rs) if (r.t > newest.t) newest = r;
        const known = teamVer.get(oppId);
        const target = known && (newest.oppVer == null || known.t >= newest.t) ? known.v : newest.oppVer;
        return target == null ? rs : rs.filter(r => r.oppVer === target);
    }

    // ---------------------------------------------------------------- Book (hardcoded build order) detection
    // Some opponents play a fixed build on some maps that we always lose; those games say nothing about the matchup.
    // Auto rule per (opponent, opponent version, map), pooled over all our versions:
    //   - exact (when the games payload carries final titanium): >= BOOK_MIN_GAMES games, all lost, the opponent's
    //     final titanium identical in every game;
    //   - otherwise: >= BOOK_MIN_GAMES games, all lost on titanium_collected at turn BOOK_TURNS (went the distance).
    // Once one version of that opponent is flagged on a map, its other versions on the same map are flagged too when
    // every game there still fits the pattern (any count): the build survived the re-upload.
    // Manual overrides (settings.bookManual, 'oppId|map'): true = always book (all versions), false = never book.
    const isBookLoss = r => r.res === 0 && r.cond === 'titanium_collected' && (r.turns ?? 0) >= BOOK_TURNS;
    const bookKey = (opp, map) => opp + '|' + map;
    let bookMemo = null;
    function bookState() {
        const mk = JSON.stringify(settings.bookManual || {});
        if (bookMemo && bookMemo.rev === stats.rev && bookMemo.mk === mk) return bookMemo;
        const groups = new Map();
        for (const r of stats.recs) {
            if (!r.opp || !r.map) continue;
            const k = bookKey(r.opp, r.map);
            let g = groups.get(k);
            if (!g) groups.set(k, (g = { opp: r.opp, map: r.map, oppName: r.oppName, all: [], byVer: new Map() }));
            if (r.oppName) g.oppName = r.oppName;
            g.all.push(r);
            const vk = r.oppVer ?? 'null';
            let arr = g.byVer.get(vk);
            if (!arr) g.byVer.set(vk, (arr = []));
            arr.push(r);
        }
        const ids = new Set(), flags = [], byOpp = new Map(), byMap = new Map(), byMid = new Map(), suppressed = [];
        const mark = (g, rs, f) => {
            for (const r of rs) {
                ids.add(r.id);
                const m = byMid.get(r.mid) || { w: 0, l: 0 };
                if (r.res) m.w++; else m.l++;
                byMid.set(r.mid, m);
            }
            flags.push(f);
            if (!byOpp.has(g.opp)) byOpp.set(g.opp, new Set());
            byOpp.get(g.opp).add(g.map);
            if (!byMap.has(g.map)) byMap.set(g.map, []);
            byMap.get(g.map).push(f);
        };
        const exactTi = rs => rs.length && rs.every(r => r.oppTi != null && r.res === 0) && rs.every(r => r.oppTi === rs[0].oppTi) ? rs[0].oppTi : null;
        // titanium known for every game -> it alone decides (exact); otherwise the went-the-distance heuristic
        const hasTi = rs => rs.every(r => r.oppTi != null);
        for (const [k, g] of groups) {
            const man = settings.bookManual?.[k];
            if (man === false) { suppressed.push({ opp: g.opp, oppName: g.oppName, map: g.map, n: g.all.length }); continue; }
            if (man === true) {
                mark(g, g.all, { opp: g.opp, oppName: g.oppName, map: g.map, ver: null, n: g.all.length, src: 'manual', signal: 'marked by hand' });
                continue;
            }
            const anchors = [], anchorTi = new Set();
            for (const [vk, rs] of g.byVer) {
                if (rs.length < BOOK_MIN_GAMES) continue;
                const ti = exactTi(rs);
                if (ti != null) { anchors.push([vk, rs, `opp titanium ${ti} every game`]); anchorTi.add(ti); }
                else if (!hasTi(rs) && rs.every(isBookLoss)) anchors.push([vk, rs, `lost on titanium at turn ${BOOK_TURNS}`]);
            }
            if (!anchors.length) continue;
            const anchored = new Set(anchors.map(a => a[0]));
            for (const [vk, rs, signal] of anchors) {
                mark(g, rs, { opp: g.opp, oppName: g.oppName, map: g.map, ver: vk === 'null' ? null : vk, n: rs.length, src: 'auto', signal });
            }
            for (const [vk, rs] of g.byVer) {
                if (anchored.has(vk)) continue;
                const ti = exactTi(rs);
                if (hasTi(rs) ? ti != null && (anchorTi.has(ti) || rs.every(isBookLoss)) : rs.every(isBookLoss)) {
                    mark(g, rs, { opp: g.opp, oppName: g.oppName, map: g.map, ver: vk === 'null' ? null : vk, n: rs.length, src: 'auto', signal: 'same pattern on a newer/older upload' });
                }
            }
        }
        flags.sort((a, b) => String(a.oppName || a.opp).localeCompare(String(b.oppName || b.opp)) || a.map.localeCompare(b.map) || (Number(b.ver) || 0) - (Number(a.ver) || 0));
        return (bookMemo = { rev: stats.rev, mk, ids, flags, byOpp, byMap, byMid, suppressed });
    }
    // recs -> { keep, excl }: book games removed when settings.hideBook is on
    function bookSplit(recs) {
        if (!settings.hideBook || !recs.length) return { keep: recs, excl: [] };
        const { ids } = bookState();
        if (!ids.size) return { keep: recs, excl: [] };
        const keep = [], excl = [];
        for (const r of recs) (ids.has(r.id) ? excl : keep).push(r);
        return { keep, excl };
    }
    const bookNote = n => n ? `excl. ${n} book game${n === 1 ? '' : 's'}` : '';
    const bookMapsFor = oppId => (settings.hideBook && bookState().byOpp.get(oppId)) || new Set();
    const flagLabel = f => `${f.oppName || String(f.opp).slice(0, 8)}${f.ver != null ? ` v${f.ver}` : ''}`;

    function vsRecs(oppId, list, ver = ourVer()) {
        const all = list || stats.recs;
        const now = Date.now();
        const rs = all.filter(r => r.opp === oppId && (ver == null || r.ver === ver) && now - r.t < H2H_WINDOW);
        const latest = filterOppLatest(rs, oppId);
        const { keep, excl } = bookSplit(latest);
        const out = keep === latest ? [...latest] : keep;
        out.excl = excl.length;
        out.exclRecs = excl;
        return out;
    }

    // opp -> recs (our version `ver`, their latest version, last 7d) for every opponent at once; book games removed
    // (count per opponent in .excl). Memoized: the ladder repaints on every match-cache update.
    let teamVerRev = 0;
    let vsIndexMemo = null;
    function vsIndex(ver = ourVer(), list = stats.recs) {
        const now = Date.now();
        const key = list === stats.recs
            ? [stats.rev, ver, settings.hideBook ? 1 : 0, JSON.stringify(settings.bookManual || {}), teamVerRev, Math.floor(now / 60e3)].join('|')
            : null;
        if (key && vsIndexMemo?.key === key) return vsIndexMemo.by;
        const by = new Map();
        for (const r of list) {
            if (!r.opp || (ver != null && r.ver !== ver) || now - r.t >= H2H_WINDOW) continue;
            let arr = by.get(r.opp);
            if (!arr) by.set(r.opp, (arr = []));
            arr.push(r);
        }
        by.excl = new Map();
        for (const [opp, rs] of by) {
            const { keep, excl } = bookSplit(filterOppLatest(rs, opp));
            if (excl.length) by.excl.set(opp, excl.length);
            if (keep.length) by.set(opp, keep); else by.delete(opp);
        }
        if (key) vsIndexMemo = { key, by };
        return by;
    }

    function statsScope(recs) {
        const sc = settings.statsScope || 'latest';
        let out = recs;
        if (settings.statsKind && settings.statsKind !== 'all') out = out.filter(r => r.kind === settings.statsKind);
        const ov = ourVer();
        if (sc === 'latest' && ov != null) out = out.filter(r => r.ver === ov);
        else if (sc === 'newest' && stats.latest != null) out = out.filter(r => r.ver === stats.latest);
        else if (WINDOWS[sc]) out = out.filter(r => Date.now() - r.t < WINDOWS[sc]);
        return out;
    }

    function aggregateTurrets(recs, side = 'myT') {
        const totalGames = recs.length;
        const totalTurrets = recs.reduce((acc, r) => {
            const obj = r[side] || {};
            return acc + TURRET_TYPES.reduce((s, k) => s + (obj[k] || 0), 0);
        }, 0);
        return TURRET_TYPES.map(type => {
            let builtGames = 0, wins = 0, totalCount = 0;
            for (const r of recs) {
                const c = (r[side] && r[side][type]) || 0;
                if (c > 0) {
                    builtGames++;
                    wins += r.res;
                    totalCount += c;
                }
            }
            return {
                type,
                label: TURRET_LABELS[type],
                builtGames,
                totalGames,
                gameRate: totalGames ? builtGames / totalGames : 0,
                share: totalTurrets ? totalCount / totalTurrets : 0,
                avgPerGame: totalGames ? totalCount / totalGames : 0,
                avgWhenBuilt: builtGames ? totalCount / builtGames : 0,
                wr: builtGames ? wins / builtGames : null,
                count: totalCount,
            };
        }).sort((a, b) => b.share - a.share || b.builtGames - a.builtGames);
    }

    function leastDataMaps(oppId, pool, count = GAMES_PER_MATCH) {
        // book maps are a known loss with nothing to learn: only use them if the pool can't fill the series otherwise
        const book = bookMapsFor(oppId);
        if (book.size) {
            const rest = pool.filter(m => !book.has(m));
            if (rest.length >= count) pool = rest;
        }
        const counts = {}, last = {};
        for (const r of vsRecs(oppId)) {
            counts[r.map] = (counts[r.map] || 0) + 1;
            last[r.map] = Math.max(last[r.map] || 0, r.t);
        }
        return pool
            .map(name => ({ name, n: counts[name] || 0, t: last[name] || 0, k: Math.random() }))
            .sort((a, b) => a.n - b.n || a.t - b.t || a.k - b.k)
            .slice(0, count)
            .map(x => x.name);
    }

    function hasFullMapCoverage(oppId, pool) {
        if (!pool?.length) return false;
        const have = new Set(vsRecs(oppId).map(r => r.map));
        const book = bookMapsFor(oppId);
        return pool.every(m => have.has(m) || book.has(m));
    }
    // ---------------------------------------------------------------- Run folding & Match row rendering
    const isUnrated = m => m.rated === false || m.triggeredBy === 'unrated';
    const matchPairKey = m => [m.teamAId || '', m.teamBId || ''].sort().join('|');

    // Fold only when both teams ran the exact same bot versions in both matches (unknown versions never fold)
    const verKey = m => (m.teamAVersion == null || m.teamBVersion == null) ? null
        : [`${m.teamAId}:${m.teamAVersion}`, `${m.teamBId}:${m.teamBVersion}`].sort().join('|');
    const sameVersions = (a, b) => { const ka = verKey(a); return ka != null && ka === verKey(b); };

    function withinRunGap(a, b) {
        const ta = parseTs(a.completedAt || a.createdAt), tb = parseTs(b.completedAt || b.createdAt);
        return !ta || !tb || Math.abs(ta - tb) < RUN_GAP_MS;
    }

    function foldRuns(matches) {
        const out = [];
        for (const m of matches) {
            const prev = out[out.length - 1];
            const prevLast = prev?.matches[prev.matches.length - 1];
            const canFold = prev
                && isUnrated(m) && isUnrated(prevLast)
                && m.status === 'complete' && prevLast.status === 'complete'
                && matchPairKey(m) === matchPairKey(prevLast)
                && sameVersions(m, prevLast)
                && withinRunGap(prevLast, m);
            if (canFold) prev.matches.push(m);
            else out.push({ matches: [m] });
        }
        return out;
    }

    // ---------------------------------------------------------------- Native match lists: tighter rows, bot versions, unrated run folding
    const NATIVE_ROW_GRID = 'grid-cols-[1fr_2.5rem_auto_2.5rem_1fr_7.5rem]';
    const openRuns = new Set();
    const listHooks = new Map(); // container -> { mo, queued }

    function isNativeMatchRow(el) {
        return el && el.tagName === 'A'
            && /^\/match\/[^/?#]+/.test(el.getAttribute('href') || '')
            && typeof el.className === 'string' && el.className.includes(NATIVE_ROW_GRID);
    }
    const rowMatchId = row => (row.getAttribute('href') || '').match(/^\/match\/([^/?#]+)/)?.[1] || null;
    const linkTeamId = a => a?.getAttribute('href')?.match(/^\/team\/([^/?#]+)/)?.[1] || null;

    // Build a minimal match-like record for a native row (cache data when we have it, DOM otherwise)
    function rowRecord(row) {
        const id = rowMatchId(row);
        const m = id ? matchCache.get(id) : null;
        const sideA = row.children[0], sideB = row.children[4];
        const scoreTxt = (row.children[2]?.textContent || '').trim();
        const sm = scoreTxt.match(/^(\d+)-(\d+)$/);
        const domUnrated = !!row.querySelector('[title^="Unrated match"]');
        return {
            id,
            row,
            cached: !!m,
            rated: m ? m.rated : !domUnrated,
            triggeredBy: m ? m.triggeredBy : (domUnrated ? 'unrated' : null),
            status: m ? m.status : (sm ? 'complete' : 'other'),
            teamAId: m?.teamAId ?? linkTeamId(sideA?.querySelector('a[href^="/team/"]')),
            teamBId: m?.teamBId ?? linkTeamId(sideB?.querySelector('a[href^="/team/"]')),
            teamAName: sideA?.querySelector('a[href^="/team/"]')?.textContent?.trim() || m?.teamAName || '',
            teamBName: sideB?.querySelector('a[href^="/team/"]')?.textContent?.trim() || m?.teamBName || '',
            teamAVersion: null,
            teamBVersion: null,
            // DOM order (left/right) so scores line up with the DOM-ordered team ids below
            scoreA: sm ? Number(sm[1]) : (m ? (m.scoreA ?? 0) : 0),
            scoreB: sm ? Number(sm[2]) : (m ? (m.scoreB ?? 0) : 0),
            winnerId: m?.winnerId ?? null,
            completedAt: m ? (m.completedAt || m.createdAt || null) : null,
            ...rowVersions(id, m, sideA, sideB),
        };
    }

    // Versions keyed by team id (the site can flip sides, e.g. "my team left"), DOM side order wins
    function rowVersions(id, m, sideA, sideB) {
        const lid = linkTeamId(sideA?.querySelector('a[href^="/team/"]')) ?? m?.teamAId ?? null;
        const rid = linkTeamId(sideB?.querySelector('a[href^="/team/"]')) ?? m?.teamBId ?? null;
        const fromCache = tid => !m || !tid ? null : tid === m.teamAId ? (m.teamAVersion ?? null) : tid === m.teamBId ? (m.teamBVersion ?? null) : null;
        const lv = fromCache(lid) ?? verOf(id, lid), rv = fromCache(rid) ?? verOf(id, rid);
        return {
            teamAId: lid, teamBId: rid,
            teamAVersion: lv != null ? Number(lv) : null,
            teamBVersion: rv != null ? Number(rv) : null,
            leftVer: lv != null ? Number(lv) : null,
            rightVer: rv != null ? Number(rv) : null,
        };
    }

    function paintRowVersion(side, ver, mid, before = false) {
        if (!side) return;
        let el = side.querySelector(':scope > [data-fpt-ver]');
        if (ver == null) { if (el && el.getAttribute('data-fpt-ver') !== String(mid)) el.remove(); return; } // unknown for now: keep whatever we painted before rather than blinking out
        const link = side.querySelector('a[href^="/team/"]');
        let anchor = link;
        while (anchor && anchor.parentElement && anchor.parentElement !== side) anchor = anchor.parentElement;
        if (!anchor || anchor.parentElement !== side) { if (el) el.remove(); return; }
        if (!el) el = h('span', { class: 'text-[10px] font-mono tabular-nums text-muted-foreground/60 shrink-0', 'data-fpt-ver': '' });
        setAttr(el, 'data-fpt-ver', String(mid));
        setText(el, `v${ver}`);
        if (before) { if (anchor.previousElementSibling !== el) anchor.before(el); }
        else if (anchor.nextElementSibling !== el) anchor.after(el);
    }

    function runSummary(recs) {
        const aId = recs[0].teamAId, bId = recs[0].teamBId;
        let mapsA = 0, mapsB = 0, winsA = 0, winsB = 0;
        for (const r of recs) {
            const flip = r.teamAId !== aId;
            const sa = flip ? r.scoreB : r.scoreA, sb = flip ? r.scoreA : r.scoreB;
            mapsA += sa; mapsB += sb;
            if (r.winnerId ? r.winnerId === aId : sa > sb) winsA++;
            else if (r.winnerId ? r.winnerId === bId : sb > sa) winsB++;
        }
        return `${recs.length} unrated matches in a row: ${recs[0].teamAName} ${mapsA}-${mapsB} ${recs[0].teamBName} on maps, ${winsA}-${winsB} in matches`;
    }

    function clearRunHead(row) {
        row.querySelector('[data-fpt-run]')?.remove();
        row.querySelectorAll('[data-fpt-fold]').forEach(el => el.removeAttribute('data-fpt-fold'));
    }

    function enhanceMatchList(container) {
        const rows = [...container.children].filter(isNativeMatchRow);
        const recs = [];
        for (const row of rows) {
            setAttr(row, 'data-fpt-row', '');
            const rec = rowRecord(row);
            if (rec.id && (rec.leftVer == null || rec.rightVer == null) && (rec.status === 'complete' || !rec.cached)) requestMatchDetail(rec.id);
            paintRowVersion(row.children[0], rec.leftVer, rec.id, true);
            paintRowVersion(row.children[4], rec.rightVer, rec.id);
            recs.push(rec);
        }
        const runs = settings.foldRuns ? foldRuns(recs) : recs.map(r => ({ matches: [r] }));
        for (const run of runs) {
            const list = run.matches;
            const head = list[0].row;
            if (list.length < 2) {
                clearRunHead(head);
                setAttr(head, 'data-fpt-fold', null);
                continue;
            }
            const key = list[list.length - 1].id;
            const open = openRuns.has(key);
            setAttr(head, 'data-fpt-fold', null);
            const metaCell = head.children[5];
            const nativeBadge = metaCell?.querySelector('[title^="Unrated match"]');
            let badge = metaCell?.querySelector('[data-fpt-run]');
            if (metaCell && !badge) {
                badge = h('span', {
                    'data-fpt-run': '',
                    role: 'button',
                    class: nativeBadge ? nativeBadge.className : 'text-[10px] text-muted-foreground',
                    onclick: e => {
                        e.preventDefault();
                        e.stopPropagation();
                        const k = e.currentTarget.getAttribute('data-key');
                        if (openRuns.has(k)) openRuns.delete(k); else openRuns.add(k);
                        enhanceMatchList(container);
                    },
                });
                metaCell.prepend(badge);
            }
            if (badge) {
                setAttr(badge, 'data-key', key);
                setText(badge, `${list.length}x ${open ? '▾' : '▸'}`);
                setAttr(badge, 'title', runSummary(list) + (open ? ' (click to fold)' : ' (click to expand)'));
            }
            if (nativeBadge) setAttr(nativeBadge, 'data-fpt-fold', 'hidden');
            for (let i = 1; i < list.length; i++) {
                clearRunHead(list[i].row);
                setAttr(list[i].row, 'data-fpt-fold', open ? null : 'hidden');
            }
        }
    }

    function scanMatchLists() {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        const found = new Set();
        if (main) {
            for (const row of main.querySelectorAll(`a[href^="/match/"][class*="${NATIVE_ROW_GRID}"]`)) {
                if (row.parentElement) found.add(row.parentElement);
            }
        }
        for (const [c, hk] of listHooks) {
            if (!found.has(c) || !c.isConnected) { hk.mo.disconnect(); listHooks.delete(c); }
        }
        for (const c of found) {
            if (listHooks.has(c)) continue;
            const hk = { queued: false, mo: null };
            hk.mo = new MutationObserver(() => {
                if (hk.queued) return;
                hk.queued = true;
                requestAnimationFrame(() => { hk.queued = false; if (c.isConnected) enhanceMatchList(c); });
            });
            // subtree: React re-renders a row's insides (or reuses a row for another match) without touching the list itself
            hk.mo.observe(c, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
            listHooks.set(c, hk);
            enhanceMatchList(c);
        }
    }

    matchCacheListeners.add(() => { for (const c of listHooks.keys()) if (c.isConnected) enhanceMatchList(c); });

    function cleanupMatchLists() {
        for (const [c, hk] of listHooks) {
            hk.mo.disconnect();
            c.querySelectorAll('[data-fpt-ver], [data-fpt-run]').forEach(el => el.remove());
            c.querySelectorAll('[data-fpt-fold], [data-fpt-row]').forEach(el => { el.removeAttribute('data-fpt-fold'); el.removeAttribute('data-fpt-row'); });
        }
        listHooks.clear();
    }


    // ---------------------------------------------------------------- Ladder (/ladder): tighter rows + real "vs" column
    // The column is a <th>/<td> pair inserted directly after the native "Rating" cell, in the header and in every body row,
    // so header and body always have the same number of cells at the same index.
    let ladderHook = null;
    const nativeCells = tr => [...tr.children].filter(c => !c.hasAttribute('data-fpt-col'));

    function ladderAnchorIndex(headRow) {
        const nat = nativeCells(headRow);
        const i = nat.findIndex(th => (th.textContent || '').trim() === 'Rating');
        return i >= 0 ? i : Math.min(1, nat.length - 1);
    }

    function vsCellInfo(teamId, idx, myTeamId) {
        if (!teamId || teamId === myTeamId) return { text: '', title: null, muted: true };
        const rs = idx.get(teamId) || [];
        const mn = rs.length ? mapNormWR(rs) : null;
        const nb = idx.excl?.get(teamId) || 0;
        const bookMaps = nb ? [...bookMapsFor(teamId)].sort() : [];
        const bookLine = nb ? `\n${bookNote(nb)} (${bookMaps.join(', ')})` : '';
        if (!mn) return { text: '–', title: (nb ? 'Only book games vs their current bot on our active bot (7d)' : 'No games vs their current bot on our active bot (7d)') + bookLine, muted: true };
        const ov = rs[0]?.oppVer;
        return {
            text: pct(mn.wr),
            muted: false,
            title: `map-normalized ${pct(mn.wr)} (raw ${pct(mn.raw)}), ${mn.n} games over ${mn.maps} maps, last 7d`
                + `${ourVer() != null ? `, us v${ourVer()}` : ''}${ov != null ? ` vs v${ov}` : ''}\n`
                + mn.byMap.map(m => `${m.map}: ${pct(m.wr)} (${m.n})`).join('\n') + bookLine,
        };
    }

    // Insert/refresh the vs column; returns { headCount, rows: [{ cells, ok }] } so callers/tests can verify alignment.
    function paintLadderTable(table, idx, myTeamId) {
        const headRow = table.tHead?.rows?.[0];
        const tbody = table.tBodies?.[0];
        if (!headRow || !tbody) return null;
        const ai = ladderAnchorIndex(headRow);
        const headNat = nativeCells(headRow);
        const anchorTh = headNat[ai];
        let th = headRow.querySelector(':scope > th[data-fpt-col]');
        if (!th) {
            th = h('th', {
                'data-fpt-col': 'vs',
                class: anchorTh.className,
                title: 'Map-normalized win rate vs this team: our active bot vs their latest bot, last 7 days',
            }, 'vs');
        }
        if (anchorTh.nextElementSibling !== th) anchorTh.after(th);
        let nb = 0;
        for (const n of idx.excl?.values() || []) nb += n;
        setAttr(th, 'title', 'Map-normalized win rate vs this team: our active bot vs their latest bot, last 7 days'
            + (nb ? `; ${bookNote(nb)} (toggle on the Matches page)` : ''));

        for (const tr of [...tbody.rows]) {
            const nat = nativeCells(tr);
            let td = tr.querySelector(':scope > td[data-fpt-col]');
            if (nat.length !== headNat.length) { if (td) td.remove(); continue; }
            const anchor = nat[ai];
            if (!td) td = h('td', { 'data-fpt-col': 'vs', class: `${anchor.className} font-mono tabular-nums` });
            if (anchor.nextElementSibling !== td) anchor.after(td);
            const teamId = linkTeamId(tr.querySelector('a[href^="/team/"]'));
            const info = vsCellInfo(teamId, idx, myTeamId);
            setText(td, info.text);
            setAttr(td, 'title', info.title);
            if (td.classList.contains('text-muted-foreground') !== info.muted) td.classList.toggle('text-muted-foreground', info.muted);
        }
        return checkTableAlignment(table);
    }

    function checkTableAlignment(table) {
        const headRow = table.tHead?.rows?.[0];
        const headCount = headRow ? headRow.children.length : 0;
        const headIdx = headRow ? [...headRow.children].findIndex(c => c.hasAttribute('data-fpt-col')) : -1;
        const rows = [...(table.tBodies?.[0]?.rows || [])].map(tr => {
            const cells = tr.children.length;
            const ci = [...tr.children].findIndex(c => c.hasAttribute('data-fpt-col'));
            return { cells, idx: ci, ok: cells === headCount && ci === headIdx };
        });
        return { headCount, headIdx, rows, ok: rows.every(r => r.ok) };
    }

    function enhanceLadder() {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        const h1 = main && [...main.querySelectorAll('h1')].find(el => el.textContent.trim() === 'Ladder');
        if (!h1) return;
        const table = main.querySelector('table');
        if (!table || !table.tBodies?.[0]) return;
        if (ladderHook && ladderHook.table === table && ladderHook.tbody === table.tBodies[0]) return;
        cleanupLadder();

        const tbody = table.tBodies[0];
        const hook = { table, tbody, myTeamId: null, queued: false };
        const paint = () => {
            if (!table.isConnected) return;
            paintLadderTable(table, vsIndex(), hook.myTeamId);
        };
        const queuePaint = () => {
            if (hook.queued) return;
            hook.queued = true;
            requestAnimationFrame(() => { hook.queued = false; paint(); });
        };
        hook.paint = paint;
        hook.onStats = queuePaint;
        hook.mo = new MutationObserver(queuePaint);
        hook.mo.observe(tbody, { childList: true });
        stats.listeners.add(hook.onStats);
        matchCacheListeners.add(hook.onStats);
        ladderHook = hook;
        paint();

        getMe().then(m => {
            hook.myTeamId = m.teamId;
            paint();
            ensureStats().then(() => paint());
        });
    }

    function cleanupLadder() {
        if (!ladderHook) return;
        ladderHook.mo.disconnect();
        stats.listeners.delete(ladderHook.onStats);
        matchCacheListeners.delete(ladderHook.onStats);
        ladderHook = null;
        document.querySelectorAll('[data-fpt-col]').forEach(el => el.remove());
        document.querySelectorAll('table[data-fpt-dense]').forEach(el => { if (!el.closest('[data-fpt-root], [data-fpt-card]')) el.removeAttribute('data-fpt-dense'); });
    }


    // ---------------------------------------------------------------- Team page (/team, /team/$teamId): turret / map / matchup tables
    let teamHook = null;

    // Recent matches (always fresh, 2 pages) + per-game records (games only fetched for matches not cached yet)
    async function fetchTeamData(teamId, maxMatches = 60) {
        const key = LS + 'teamrecs:' + teamId;
        const cached = loadJSON(key, null);
        const have = new Map((Array.isArray(cached?.recs) ? cached.recs : []).map(r => [r.id, r]));
        const haveMids = new Set([...have.values()].map(r => r.mid));
        const matches = [];
        const complete = [];
        // games for page 1 start loading while page 2 is fetched
        const pool = workPool(GAMES_CONC, async m => {
            for (const g of await getMatchGames(m.id, true)) {
                const rec = extractGameRec(m, g, teamId);
                if (rec) have.set(rec.id, rec);
            }
        });
        let cursor = null;
        for (let p = 0; p < 2 && matches.length < 100; p++) {
            const d = await fetchMatchesHistory({ cursor, limit: 50, teamIdsLeft: [teamId] });
            matches.push(...(d.matches || []));
            for (const m of d.matches || []) {
                if (m.status !== 'complete' || complete.length >= maxMatches) continue;
                complete.push(m);
                if (!haveMids.has(m.id)) pool.push(m);
            }
            if (!d.nextCursor || !(d.matches || []).length || complete.length >= maxMatches) break;
            cursor = d.nextCursor;
        }
        await pool.drain();
        const keep = new Set(complete.map(m => m.id));
        const recs = [...have.values()].filter(r => keep.has(r.mid)).sort((a, b) => b.t - a.t);
        saveJSON(key, { at: Date.now(), recs: recs.slice(0, 500) });
        return { recs, matches };
    }

    // A card built from the class names of the page's own "Most used turret" card
    function nativeCard(ref, title) {
        const hd = ref?.querySelector('[data-slot="card-header"]');
        const ttl = hd?.firstElementChild;
        const ct = ref?.querySelector('[data-slot="card-content"]');
        const ctl = h('div', { class: CLS.ctlRow });
        const body = h('div', {}, emptyMsg('Loading…'));
        const el = h('div', { class: ref?.className || CLS.tableWrap, 'data-fpt-card': '' },
            h('div', { class: hd?.className || 'p-3 pb-0' }, h('div', { class: ttl?.className || CLS.h2 }, title)),
            h('div', { class: ct?.className || 'p-3' }, h('div', { class: CLS.section }, ctl, body)),
        );
        const titleEl = el.firstElementChild.firstElementChild;
        return { el, ctl, body, titleEl };
    }

    function turretTable(recs, side = 'myT') {
        const rows = aggregateTurrets(recs, side).filter(t => t.builtGames > 0);
        return dataTable(
            [{ label: 'Turret' }, { label: 'Share', num: true, title: 'share of all turrets built' }, { label: 'Avg/g', num: true }, { label: 'Built', num: true, title: 'games where at least one was built' }, { label: 'WR', num: true, title: 'win rate in games where it was built' }],
            rows.map(r => [r.label, pct(r.share), r.avgPerGame.toFixed(1), `${r.builtGames}/${r.totalGames}`, r.wr != null ? pct(r.wr) : '–']),
        );
    }

    // excluded book recs -> Map(map -> { n, who: Set('Team vN') })
    function bookInfoOf(excl) {
        const m = new Map();
        for (const r of excl || []) {
            let b = m.get(r.map);
            if (!b) m.set(r.map, (b = { n: 0, who: new Set() }));
            b.n++;
            b.who.add(`${r.oppName || String(r.opp).slice(0, 8)}${r.oppVer != null ? ` v${r.oppVer}` : ''}`);
        }
        return m;
    }

    // rows: [{ map, s }]; bookInfo (optional): maps with excluded book games get a muted "book −N" tag + tooltip,
    // and maps whose games were all book still get a row so nothing disappears silently.
    function mapTable(rows, bookInfo) {
        const all = [...rows];
        if (bookInfo) for (const map of bookInfo.keys()) if (!rows.some(r => r.map === map)) all.push({ map, s: null });
        return dataTable(
            [{ label: 'Map' }, { label: 'WR', num: true }, { label: 'Games', num: true }],
            all.map(({ map, s }) => {
                const b = bookInfo?.get(map);
                const bookTxt = b ? `book vs ${[...b.who].join(', ')}: ${b.n} game${b.n === 1 ? '' : 's'} excluded` : null;
                const title = [s?.raw != null ? `raw ${pct(s.raw)}${s.opps ? `, ${s.opps} opponents` : ''}` : null, bookTxt].filter(Boolean).join('\n') || null;
                return {
                    cells: [b ? h('span', {}, map, h('span', { class: CLS.ver, title: bookTxt }, ` book −${b.n}`)) : map, s ? pct(s.wr) : '–', s ? s.n : 0],
                    title,
                };
            }),
        );
    }

    const bookPill = onChange => {
        const b = pillToggle('hide book maps', !!settings.hideBook, () => {
            settings.hideBook = !settings.hideBook;
            saveSettings();
            b.className = `${CLS.pill} ${settings.hideBook ? CLS.pillOn : CLS.pillOff}`;
            onChange();
        }, 'Exclude games on maps where an opponent plays a hardcoded build we always lose (auto-detected, overridable on the Matches page)');
        return b;
    };

    function byMapRows(recs, normalize = true) {
        return [...groupBy(recs, r => [r.map])]
            .map(([map, rs]) => ({ map, s: normalize ? normWR(rs) : { wr: rs.reduce((a, r) => a + r.res, 0) / rs.length, n: rs.length } }))
            .filter(x => x.s)
            .sort((a, b) => a.s.wr - b.s.wr || b.s.n - a.s.n);
    }

    function enhanceTeam(teamIdFromUrl) {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        if (!main) return;
        const h1 = main.querySelector('h1');
        if (!h1 || h1.textContent.trim() === 'Team not found') return;
        const grid = main.querySelector('div[class*="lg:grid-cols-[1fr_1fr]"]');
        if (!grid || grid.children.length < 2) { if (teamHook && !teamHook.grid.isConnected) cleanupTeam(); return; }
        const key = teamIdFromUrl || 'my-team';
        if (teamHook && teamHook.key === key && teamHook.grid === grid) return;
        cleanupTeam();

        const leftCol = grid.children[0];
        const refCard = [...leftCol.querySelectorAll('[data-slot="card"]')].find(c => c.querySelector('[data-slot="card-header"]')) || null;
        const added = [];
        let dead = false;
        const destroyFns = [];
        teamHook = {
            key,
            grid,
            destroy() {
                dead = true;
                destroyFns.forEach(fn => { try { fn(); } catch { } });
                added.forEach(el => el.remove());
            },
        };

        (async () => {
            const [mine, lmap] = await Promise.all([getMe(), getLadderMap()]);
            if (dead) return;
            const teamId = teamIdFromUrl || mine.teamId;
            if (!teamId) return;
            const isOwn = !!mine.teamId && teamId === mine.teamId;
            const teamName = lmap.get(teamId)?.teamName || h1.textContent.trim() || 'Team';
            const data = { recs: [], matches: [], loading: true };

            // Quick unrated challenges next to the native "Unrated Challenge" button (opponent pages only)
            if (!isOwn && mine.teamId) {
                const chal = main.querySelector('a[href^="/challenge"]');
                const nativeBtn = chal?.querySelector('button') || chal;
                if (chal?.parentElement) {
                    const status = h('span', { class: 'text-xs text-muted-foreground', style: 'margin-left:8px' });
                    const mk = (label, mode, title) => {
                        const b = h('button', { type: 'button', class: nativeBtn.className, style: 'margin-left:6px', title }, label);
                        b.addEventListener('click', () => sendQuickChallenge(teamId, { mode, btn: b, statusEl: status }));
                        return b;
                    };
                    const box = h('span', { 'data-fpt-card': '' },
                        mk('Quick 7', 'random', `Unrated vs ${teamName} on ${GAMES_PER_MATCH} random maps`),
                        mk('Least-data 7', 'least', `Unrated vs ${teamName} on the ${GAMES_PER_MATCH} maps we have the fewest recent games on`),
                        status);
                    chal.after(box);
                    added.push(box);
                }
            }

            // Turret builds
            const tc = nativeCard(refCard, 'Turret builds');
            tc.ctl.append(
                selectEl([[5, 'last 5 games'], [50, 'last 50 games'], [500, 'last 500 games']], settings.turretWindow, v => { settings.turretWindow = Number(v); saveSettings(); paintTurrets(); }),
                selectEl([['all', 'all kinds'], ['rated', 'rated'], ['unrated', 'unrated']], settings.turretKind, v => { settings.turretKind = v; saveSettings(); paintTurrets(); }),
            );
            const tMeta = h('span', { class: CLS.meta });
            tc.ctl.append(tMeta);
            function paintTurrets() {
                let list = data.recs, nExcl = 0;
                if (isOwn) { const sp = bookSplit(list); list = sp.keep; nExcl = sp.excl.length; }
                if (settings.turretKind !== 'all') list = list.filter(r => r.kind === settings.turretKind);
                list = list.slice(0, settings.turretWindow || 50);
                setText(tMeta, [list.length ? `${list.length} games` : '', bookNote(nExcl)].filter(Boolean).join(', '));
                tc.body.replaceChildren(list.length ? turretTable(list) : emptyMsg(data.loading ? 'Loading…' : 'No turret data.'));
            }

            // Win rate by map (own) / us vs them by map (opponent)
            const mc = nativeCard(refCard, isOwn ? 'Win rate by map' : `Us vs ${teamName} by map`);
            const mMeta = h('span', { class: CLS.meta });
            mc.ctl.append(bookPill(() => { mapsSig = ''; paintMaps(); paintTurrets(); paintMatchups(); }), mMeta);
            let mapsSig = '';
            function paintMaps() {
                const sig = [stats.rev, settings.statsScope, settings.statsKind, settings.hideBook, JSON.stringify(settings.bookManual), stats.busy && stats.total ? 1 : 0, data.loading, data.recs.length, teamVerRev].join('|');
                if (sig === mapsSig) return;
                mapsSig = sig;
                if (isOwn) {
                    const { keep: list, excl } = bookSplit(statsScope(stats.recs));
                    const rows = byMapRows(list);
                    const ov = ourVer();
                    setText(mMeta, [list.length ? `${settings.statsScope === 'latest' && ov != null ? `v${ov}, ` : ''}${list.length} games, opponent/map normalized` : '', bookNote(excl.length)].filter(Boolean).join(', '));
                    mc.body.replaceChildren(rows.length || excl.length ? mapTable(rows, bookInfoOf(excl)) : emptyMsg(stats.busy ? 'Loading…' : 'No games yet.'));
                    return;
                }
                const rs = vsRecs(teamId);
                const mn = mapNormWR(rs);
                const exclRecs = rs.exclRecs || [];
                if (mn || exclRecs.length) {
                    const ov = ourVer(), tv = (rs[0] || exclRecs[0])?.oppVer;
                    setText(mc.titleEl, `Us vs ${teamName} by map`);
                    setText(mMeta, [`${ov != null ? `v${ov}` : 'us'} vs ${tv != null ? `v${tv}` : 'them'}, 7d: ${mn ? `${pct(mn.wr)} map-normalized, ${mn.n} games` : 'only book games'}`, bookNote(exclRecs.length)].filter(Boolean).join(', '));
                    mc.body.replaceChildren(mapTable(mn ? mn.byMap.map(m => ({ map: m.map, s: { wr: m.wr, n: m.n } })) : [], bookInfoOf(exclRecs)));
                    return;
                }
                const rows = byMapRows(data.recs);
                setText(mc.titleEl, `${teamName} win rate by map`);
                setText(mMeta, rows.length ? `no recent games vs their current bot; their last ${data.recs.length} games` : '');
                mc.body.replaceChildren(rows.length ? mapTable(rows) : emptyMsg(data.loading ? 'Loading…' : 'No games yet.'));
            }

            // Matchups
            const uc = nativeCard(refCard, `${isOwn ? 'Our' : teamName} matchups`);
            uc.ctl.append(
                selectEl(Object.keys(WINDOWS).map(k => [k, `last ${k}`]), settings.matchupSpan, v => { settings.matchupSpan = v; saveSettings(); paintMatchups(); }),
                selectEl([['rank', 'by rank'], ['wr', 'by win rate'], ['games', 'by games']], settings.matchupSort, v => { settings.matchupSort = v; saveSettings(); paintMatchups(); }),
            );
            const uMeta = h('span', { class: CLS.meta });
            uc.ctl.append(uMeta);
            function paintMatchups() {
                const cut = Date.now() - (WINDOWS[settings.matchupSpan] || WINDOWS['24h']);
                const byOpp = new Map();
                // own page: book games come off the map scores (match W-L stays as played)
                const bookMid = isOwn && settings.hideBook ? bookState().byMid : null;
                let nExcl = 0;
                for (const m of data.matches) {
                    if (m.status !== 'complete' || parseTs(m.completedAt || m.createdAt) < cut) continue;
                    const isA = m.teamAId === teamId;
                    const oppId = isA ? m.teamBId : m.teamAId;
                    if (!oppId) continue;
                    const myS = isA ? (m.scoreA ?? 0) : (m.scoreB ?? 0);
                    const opS = isA ? (m.scoreB ?? 0) : (m.scoreA ?? 0);
                    const cur = byOpp.get(oppId) || { id: oppId, name: isA ? m.teamBName : m.teamAName, w: 0, l: 0, mw: 0, ml: 0 };
                    const bk = bookMid?.get(m.id);
                    cur.w += Math.max(0, myS - (bk?.w || 0)); cur.l += Math.max(0, opS - (bk?.l || 0));
                    if (bk) nExcl += bk.w + bk.l;
                    if (m.winnerId ? m.winnerId === teamId : myS > opS) cur.mw++;
                    else if (m.winnerId ? m.winnerId === oppId : opS > myS) cur.ml++;
                    byOpp.set(oppId, cur);
                }
                setText(uMeta, bookNote(nExcl));
                const rows = [...byOpp.values()].map(x => ({ ...x, n: x.w + x.l, wr: (x.w + x.l) ? x.w / (x.w + x.l) : 0, rank: lmap.get(x.id)?.rank ?? 9999 })).filter(x => x.n > 0 || x.mw + x.ml > 0);
                if (settings.matchupSort === 'wr') rows.sort((a, b) => a.wr - b.wr || b.n - a.n);
                else if (settings.matchupSort === 'games') rows.sort((a, b) => b.n - a.n || a.rank - b.rank);
                else rows.sort((a, b) => a.rank - b.rank || b.n - a.n);
                uc.body.replaceChildren(rows.length
                    ? dataTable(
                        [{ label: '#', num: true }, { label: 'Team' }, { label: 'Maps', num: true }, { label: 'WR', num: true }, { label: 'Matches', num: true }],
                        rows.slice(0, 20).map(r => [r.rank < 9999 ? r.rank : '–', teamLink(r.id, r.name), `${r.w}-${r.l}`, pct(r.wr), `${r.mw}-${r.ml}`]))
                    : emptyMsg(data.loading ? 'Loading…' : `No matches in the last ${settings.matchupSpan}.`));
            }

            leftCol.append(tc.el, mc.el, uc.el);
            added.push(tc.el, mc.el, uc.el);

            // Matches of interest: every match between us and this team (opponent pages only)
            if (!isOwn && mine.teamId) {
                const ic = nativeCard(refCard, 'Matches of interest');
                const iMeta = h('span', { class: CLS.meta });
                ic.ctl.append(iMeta);
                const h2h = [];
                let cursor = null, done = false, busy = false;
                const more = h('button', { type: 'button', class: CLS.select, style: 'align-self:flex-start' }, 'Load more');
                more.addEventListener('click', () => loadH2H());
                // Rows are built exactly like the site's own match history rows (same grid/classes), us on the left,
                // tinted from our side; the native-list enhancer then adds versions + run folding to them too.
                const agoTxt = t => {
                    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
                    return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
                };
                const crown = () => {
                    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                    svg.setAttribute('viewBox', '0 0 24 24');
                    svg.setAttribute('width', '24'); svg.setAttribute('height', '24'); svg.setAttribute('fill', 'currentColor');
                    svg.setAttribute('class', 'remixicon size-3 text-yellow-500 shrink-0');
                    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                    path.setAttribute('d', 'M2.00488 19H22.0049V21H2.00488V19ZM2.00488 5L7.00488 8L12.0049 2L17.0049 8L22.0049 5V17H2.00488V5Z');
                    svg.append(path);
                    return svg;
                };
                // borrow each team's native name styling (rank colour/effect) from any native row on the page
                const teamStyle = tid => {
                    for (const a of document.querySelectorAll(`main a[href="/team/${tid}"]`)) {
                        if (a.closest('[data-fpt-card]') || !a.closest('a[href^="/match/"]')) continue;
                        return { class: a.className, style: a.getAttribute('style') };
                    }
                    return { class: 'truncate font-medium hover:underline', style: null };
                };
                function nativeH2HRow(m) {
                    const weA = m.teamAId === mine.teamId;
                    const side = a => ({
                        id: a ? m.teamAId : m.teamBId,
                        name: (a ? m.teamAName : m.teamBName) || '?',
                        score: (a ? m.scoreA : m.scoreB) ?? 0,
                        before: a ? m.ratingABefore : m.ratingBBefore,
                        now: a ? m.teamARating : m.teamBRating,
                        games: a ? m.teamAMatchesPlayed : m.teamBMatchesPlayed,
                        delta: a ? m.eloDeltaA : m.eloDeltaB,
                    });
                    const L = side(weA), R = side(!weA);
                    const done = m.status === 'complete';
                    const unrated = m.rated === false || m.triggeredBy === 'unrated';
                    const tint = !done || !m.winnerId ? '' : m.winnerId === L.id ? ' bg-green-500/8' : ' bg-red-500/8';
                    const rating = x => {
                        const r = x.before ?? x.now;
                        return r == null ? null : h('span', { class: 'font-mono tabular-nums font-semibold text-muted-foreground text-[10px] shrink-0', title: `${Math.round(r)} Elo${x.games != null ? ` (${x.games} matches)` : ''}` }, String(Math.round(r)));
                    };
                    const name = x => {
                        const st = teamStyle(x.id);
                        return h('span', { class: 'inline-flex items-center gap-1 min-w-0' },
                            h('a', { href: `/team/${x.id}`, class: st.class, style: st.style, onclick: e => { e.stopPropagation(); spaNav(`/team/${x.id}`, e); } }, x.name));
                    };
                    const delta = (x, left) => !done || unrated || x.delta == null ? h('span')
                        : h('span', { class: `tabular-nums font-mono text-[10px] font-medium ${left ? 'text-right' : 'text-left'} px-1 ${x.delta >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}` },
                            `${x.delta >= 0 ? '+' : ''}${Math.round(x.delta)}`);
                    const t = parseTs(m.completedAt || m.createdAt);
                    return h('a', {
                        href: `/match/${m.id}`,
                        class: `group grid ${NATIVE_ROW_GRID} items-center gap-0 px-2 py-1.5 text-xs border-b last:border-b-0 hover:bg-muted/50 transition-colors${tint}`,
                        onclick: e => spaNav(`/match/${m.id}`, e),
                    },
                        h('div', { class: 'flex items-center gap-1.5 min-w-0 justify-end' }, done && m.winnerId === L.id ? crown() : null, name(L), rating(L)),
                        delta(L, true),
                        h('span', { class: 'text-xs font-mono font-semibold tabular-nums w-10 text-center' }, done ? `${L.score}-${R.score}` : (m.status || '…')),
                        delta(R, false),
                        h('div', { class: 'flex items-center gap-1.5 min-w-0' }, rating(R), name(R), done && m.winnerId === R.id ? crown() : null),
                        h('div', { class: 'flex items-center justify-end gap-1 min-w-0' },
                            unrated ? h('span', { class: 'shrink-0 rounded bg-muted/50 px-1 py-px text-[9px] font-medium uppercase tracking-wider text-muted-foreground/60', title: 'Unrated match — no rating change' }, 'Unrated') : null,
                            h('span', { class: 'text-muted-foreground/60 text-right text-xs whitespace-nowrap overflow-hidden' }, t ? agoTxt(t) : '')),
                    );
                }
                function paintH2H() {
                    let w = 0, l = 0;
                    for (const m of h2h) {
                        if (m.status !== 'complete') continue;
                        const weA = m.teamAId === mine.teamId;
                        w += weA ? (m.scoreA ?? 0) : (m.scoreB ?? 0);
                        l += weA ? (m.scoreB ?? 0) : (m.scoreA ?? 0);
                    }
                    setText(iMeta, h2h.length ? `${h2h.length} matches, ${w}-${l} in games` : '');
                    ic.body.replaceChildren(
                        h2h.length
                            ? h('div', { class: 'border rounded-md max-h-[60vh] overflow-y-auto' }, h2h.map(nativeH2HRow))
                            : emptyMsg(busy ? 'Loading…' : `No matches between your team and ${teamName} yet.`),
                        ...(done || !h2h.length ? [] : [more]),
                    );
                    scanMatchLists();
                }
                async function loadH2H() {
                    if (busy || done) return;
                    busy = true;
                    try {
                        const d = await fetchMatchesHistory({ cursor, limit: 25, teamIdsLeft: [mine.teamId], teamIdsRight: [teamId] });
                        if (dead) return;
                        harvestAndNotify(d.matches);
                        const seen = new Set(h2h.map(m => m.id));
                        h2h.push(...d.matches.filter(m => !seen.has(m.id) && [m.teamAId, m.teamBId].includes(teamId)));
                        cursor = d.nextCursor;
                        done = !cursor || !d.matches.length;
                    } catch { done = true; }
                    busy = false;
                    if (!dead) paintH2H();
                }
                const rightCol = grid.children[1];
                rightCol.prepend(ic.el);
                added.push(ic.el);
                busy = true; paintH2H(); busy = false;
                loadH2H();
            }
            const paintAll = () => { if (!dead) { paintTurrets(); paintMaps(); paintMatchups(); } };
            paintAll();
            let lastRev = stats.rev;
            const onStats = () => {
                if (dead) return;
                paintMaps();
                if (isOwn && stats.rev !== lastRev) { lastRev = stats.rev; paintTurrets(); paintMatchups(); }
            };
            stats.listeners.add(onStats);
            destroyFns.push(() => stats.listeners.delete(onStats));

            ensureStats().then(() => { if (!dead) paintMaps(); });
            fetchTeamData(teamId, 60).then(res => {
                if (dead) return;
                Object.assign(data, res, { loading: false });
                paintAll();
            }).catch(() => { if (!dead) { data.loading = false; paintAll(); } });
        })();
    }

    function cleanupTeam() {
        if (teamHook) {
            teamHook.destroy();
            teamHook = null;
        }
    }


    // ---------------------------------------------------------------- Matches page (/matches): statistics section
    let matchesHook = null;

    function parseMatchesSearch() {
        const sp = new URLSearchParams(location.search);
        const csv = k => (sp.get(k) || '').split(',').map(s => s.trim()).filter(Boolean);
        const iso = k => { const v = sp.get(k); if (!v) return null; const d = new Date(v); return Number.isFinite(d.getTime()) ? d.toISOString() : null; };
        return {
            teamIdsLeft: csv('teamIdsLeft'),
            teamIdsRight: csv('teamIdsRight'),
            myTeamLeft: sp.get('myTeamLeft') === 'true',
            botVersion: sp.get('botVersion') ? Number(sp.get('botVersion')) : null,
            maps: csv('maps'),
            dateFrom: iso('dateFrom'),
            dateTo: iso('dateTo'),
            matchType: sp.get('matchType') || 'all',
        };
    }

    function gameFacts(recs) {
        const won = recs.filter(r => r.res === 1), lost = recs.filter(r => r.res === 0);
        const avgTurns = arr => {
            const ts = arr.map(r => r.turns).filter(x => x != null && x > 0);
            return ts.length ? Math.round(ts.reduce((a, b) => a + b, 0) / ts.length) : null;
        };
        const topConds = arr => {
            const m = new Map();
            for (const r of arr) if (r.cond) m.set(r.cond, (m.get(r.cond) || 0) + 1);
            return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
                .map(([c, n]) => `${WIN_COND_LABELS[c] || c} ${Math.round((n / arr.length) * 100)}%`).join(', ');
        };
        const out = [];
        const wt = avgTurns(won), lt = avgTurns(lost);
        if (wt != null || lt != null) out.push(['Avg turns', `${wt ?? '–'} in wins, ${lt ?? '–'} in losses`]);
        if (won.length && topConds(won)) out.push(['Wins by', topConds(won)]);
        if (lost.length && topConds(lost)) out.push(['Losses by', topConds(lost)]);
        return out;
    }

    function renderStatsSection(ladderMapRef) {
        const meta = h('span', { class: CLS.meta });
        const ctl = h('div', { class: CLS.ctlRow },
            selectEl([
                ['latest', 'active bot'], ['newest', 'newest upload'], ['1h', 'last hour'], ['3h', 'last 3h'],
                ['12h', 'last 12h'], ['24h', 'last 24h'], ['7d', 'last 7 days'], ['all', 'all loaded (14d)'],
            ], settings.statsScope || 'latest', v => { settings.statsScope = v; saveSettings(); paint(); }),
            selectEl([['all', 'all kinds'], ['rated', 'rated'], ['unrated', 'unrated']], settings.statsKind || 'all', v => { settings.statsKind = v; saveSettings(); paint(); }),
            bookPill(() => paint(true)),
        );
        const titleEl = h('h2', { class: CLS.h2 }, 'Statistics');
        const body = h('div', { class: CLS.wrapRow }, emptyMsg('Loading…'));
        const el = h('div', { class: CLS.section, 'data-fpt-root': '' },
            h('div', { class: CLS.sectionHead }, titleEl, meta),
            ctl,
            body,
        );
        let pair = null;
        let lastSig = '';

        const block = (label, node) => h('div', { class: 'flex flex-col gap-0.5 min-w-0' }, h('span', { class: CLS.label }, label), node);

        // Detected/manual book maps + manual override (mark / unmark a team+map)
        function bookBlock() {
            const B = bookState();
            const setMan = (opp, map, v) => {
                const k = bookKey(opp, map);
                if (v === undefined) delete settings.bookManual[k]; else settings.bookManual[k] = v;
                saveSettings();
                paint(true);
            };
            const btn = (label, fn, title) => h('button', { type: 'button', class: `${CLS.pill} ${CLS.pillOff}`, title: title || null, onclick: fn }, label);
            const rows = B.flags.map(f => [
                teamLink(f.opp, f.oppName),
                f.ver != null ? `v${f.ver}` : (f.src === 'manual' ? 'all' : '?'),
                f.map,
                f.n,
                h('span', { class: CLS.mut }, f.signal),
                f.src === 'manual'
                    ? btn('unmark', () => setMan(f.opp, f.map, undefined), 'Remove the manual mark (auto-detection applies again)')
                    : btn('not book', () => setMan(f.opp, f.map, false), 'Never treat this team+map as book'),
            ]);
            for (const x of B.suppressed) rows.push([teamLink(x.opp, x.oppName), 'all', x.map, x.n, h('span', { class: CLS.mut }, 'never book (manual)'), btn('reset', () => setMan(x.opp, x.map, undefined), 'Back to auto-detection')]);
            // manual add: any opponent / map we have games on
            const opps = new Map(), maps = new Set();
            for (const r of stats.recs) { if (r.opp) opps.set(r.opp, r.oppName || r.opp.slice(0, 8)); if (r.map) maps.add(r.map); }
            const oppSel = selectEl([['', 'team…'], ...[...opps].sort((a, b) => String(a[1]).localeCompare(String(b[1])))], '', () => { });
            const mapSel = selectEl([['', 'map…'], ...[...maps].sort().map(m => [m, m])], '', () => { });
            const add = h('div', { class: CLS.ctlRow }, oppSel, mapSel,
                btn('mark as book', () => { if (oppSel.value && mapSel.value) setMan(oppSel.value, mapSel.value, true); }, 'Treat every game vs this team on this map as book'));
            const tbl = rows.length
                ? dataTable([{ label: 'Team' }, { label: 'Bot' }, { label: 'Map' }, { label: 'Games', num: true }, { label: 'Signal' }, { label: '' }], rows)
                : emptyMsg('No book maps detected.');
            return block(`Book maps${settings.hideBook ? ' (excluded)' : ' (shown, not excluded)'}`, h('div', { class: CLS.section }, tbl, add));
        }

        function paint(forceRepaint) {
            const isPair = !!pair;
            const syncing = !isPair && !!stats.busy && stats.total > 0;
            const sig = [isPair ? pair.key : '', stats.rev, settings.statsScope, settings.statsKind, settings.hideBook, JSON.stringify(settings.bookManual), syncing ? `${stats.done}/${stats.total}` : '', ourVer()].join('|');
            if (!forceRepaint && sig === lastSig) return;
            lastSig = sig;
            ctl.style.display = isPair ? 'none' : '';
            setText(titleEl, isPair ? `Statistics: ${pair.teamName} vs ${pair.oppName}` : 'Statistics');
            // book games only exist for our own games; pair view filters them too when we are the left team
            const split = isPair ? (pair.aId === stats.teamId ? bookSplit(pair.recs) : { keep: pair.recs, excl: [] }) : bookSplit(statsScope(stats.recs));
            const recs = split.keep;
            const ov = ourVer();
            const bn = bookNote(split.excl.length);
            if (syncing) setText(meta, `syncing games ${stats.done}/${stats.total}`);
            else if (!recs.length) setText(meta, bn);
            else {
                const s = isPair ? mapNormWR(recs) : normWR(recs);
                setText(meta, `${pct(s.wr)} ${isPair ? 'map-normalized' : 'normalized'} win rate, raw ${pct(s.raw)}, ${s.n} games`
                    + (!isPair && s.opps ? `, ${s.opps} opponents` : '')
                    + (!isPair && settings.statsScope === 'latest' && ov != null ? `, v${ov}` : '')
                    + (bn ? `, ${bn}` : ''));
            }
            if (!recs.length) {
                body.replaceChildren(emptyMsg(syncing ? 'Loading match games…' : 'No games in this scope.'), ...(isPair ? [] : [bookBlock()]));
                return;
            }
            const parts = [];
            parts.push(block('By map', mapTable(byMapRows(recs, !isPair), bookInfoOf(split.excl))));
            const vsT = aggregateTurrets(recs, 'oppT').filter(t => t.builtGames > 0).sort((a, b) => a.wr - b.wr);
            if (vsT.length) parts.push(block('Vs enemy turret', dataTable(
                [{ label: 'Turret' }, { label: 'WR', num: true }, { label: 'Games', num: true }],
                vsT.map(t => [t.label, pct(t.wr), t.builtGames]))));
            const withT = aggregateTurrets(recs, 'myT').filter(t => t.builtGames > 0).sort((a, b) => b.wr - a.wr);
            if (withT.length) parts.push(block(isPair ? `${pair.teamName} turrets` : 'With our turret', dataTable(
                [{ label: 'Turret' }, { label: 'WR', num: true }, { label: 'Games', num: true }, { label: 'Avg/g', num: true }],
                withT.map(t => [t.label, pct(t.wr), t.builtGames, t.avgPerGame.toFixed(1)]))));
            if (!isPair) {
                const opps = [...groupBy(recs, r => [r.opp])]
                    .map(([oppId, rs]) => ({ oppId, name: rs[0]?.oppName || ladderMapRef.map?.get(oppId)?.teamName || oppId.slice(0, 8), s: mapNormWR(rs) }))
                    .filter(x => x.s && x.s.n >= 3)
                    .sort((a, b) => a.s.wr - b.s.wr || b.s.n - a.s.n)
                    .slice(0, 10);
                if (opps.length) parts.push(block('Toughest opponents', dataTable(
                    [{ label: 'Team' }, { label: 'WR', num: true }, { label: 'Games', num: true }],
                    opps.map(o => ({ cells: [teamLink(o.oppId, o.name), pct(o.s.wr), o.s.n], title: `map-normalized over ${o.s.maps} maps, raw ${pct(o.s.raw)}` })))));
            }
            const facts = gameFacts(recs);
            if (facts.length) parts.push(block('Games', dataTable([{ label: 'Metric' }, { label: 'Value' }], facts)));
            if (!isPair) parts.push(bookBlock());
            body.replaceChildren(...parts);
        }

        return { el, paint, setPair(p) { pair = p; paint(true); } };
    }

    function enhanceMatches() {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        const h1 = main && [...main.querySelectorAll('h1')].find(el => el.textContent.trim() === 'Matches');
        if (!h1) return;
        const pageContainer = h1.closest('div.max-w-7xl') || h1.parentElement?.parentElement;
        if (!pageContainer) return;

        const searchKey = location.search;
        if (matchesHook && matchesHook.container === pageContainer && matchesHook.panel.el.isConnected) {
            if (matchesHook.searchKey !== searchKey) {
                matchesHook.searchKey = searchKey;
                matchesHook.syncPair();
            }
            return;
        }
        cleanupMatches();

        let dead = false;
        let myTeamId = null;
        let pairRun = 0;
        const ladderMapRef = { map: null };
        const panel = renderStatsSection(ladderMapRef);
        pageContainer.append(panel.el);

        // Single team vs single team in the native filters -> stats for exactly that pair
        async function syncPair() {
            const run = ++pairRun;
            const q = parseMatchesSearch();
            const left = q.myTeamLeft && myTeamId ? [myTeamId] : q.teamIdsLeft;
            const right = q.teamIdsRight;
            if (!(left.length === 1 && right.length === 1 && left[0] !== right[0])) { panel.setPair(null); return; }
            const aId = left[0], bId = right[0];
            const res = await fetchMatchesHistory({
                limit: 30, teamIdsLeft: [aId], teamIdsRight: [bId],
                matchTypes: q.matchType === 'all' ? null : [q.matchType],
                dateFrom: q.dateFrom, dateTo: q.dateTo, maps: q.maps, botVersion: q.botVersion,
            }).catch(() => ({ matches: [] }));
            if (dead || run !== pairRun) return;
            const recs = [];
            const complete = (res.matches || []).filter(m => m.status === 'complete').slice(0, 20);
            const pool = workPool(GAMES_CONC, async m => {
                for (const g of await getMatchGames(m.id, true)) {
                    const rec = extractGameRec(m, g, aId);
                    if (rec) recs.push(rec);
                }
            });
            complete.forEach(m => pool.push(m));
            await pool.drain();
            if (dead || run !== pairRun) return;
            panel.setPair({
                aId,
                key: `${aId}|${bId}|${location.search}|${recs.length}`,
                teamName: ladderMapRef.map?.get(aId)?.teamName || 'Team A',
                oppName: ladderMapRef.map?.get(bId)?.teamName || 'Team B',
                recs,
            });
        }

        const onStats = () => { if (!dead) panel.paint(); };
        stats.listeners.add(onStats);
        matchesHook = {
            container: pageContainer,
            panel,
            searchKey,
            syncPair,
            destroy() {
                dead = true;
                stats.listeners.delete(onStats);
                panel.el.remove();
            },
        };
        panel.paint();
        Promise.all([getMe(), getLadderMap()]).then(([m, lmap]) => {
            if (dead) return;
            myTeamId = m.teamId;
            ladderMapRef.map = lmap;
            syncPair();
            ensureStats().then(() => { if (!dead) panel.paint(); });
        });
    }

    function cleanupMatches() {
        if (matchesHook) {
            matchesHook.destroy();
            matchesHook = null;
        }
    }

    // ---------------------------------------------------------------- Tournament Predictor (/predictor)
    const fieldH2H = (() => {
        const groups = {};
        // rows: [t, teamA, teamB, mapsA, mapsB, versionA, versionB]
        const c = loadJSON(LS + 'fieldH2H-v2', null);
        if (c?.v === 2 && Array.isArray(c.g)) {
            for (const row of c.g) {
                const [dt, ai, bi, wa, wb, va, vb] = row;
                const t = c.t0 + dt * 1000;
                const a = c.ids[ai], b = c.ids[bi];
                if (a && b) groups[h2hKey(t, a, b)] = [t, a, b, wa, wb, va ?? null, vb ?? null];
            }
        }
        return { groups, teams: c?.v === 2 ? (c.teams || {}) : {}, busy: null, done: 0, total: 0, pairs: null, listeners: new Set() };
    })();

    function h2hKey(t, a, b) { return Math.round(t / 1000) + a.slice(0, 8) + b.slice(0, 8); }

    function saveFieldH2H() {
        const cut = Date.now() - FIELD_H2H_SPAN;
        const ids = [], ix = new Map(), g = [];
        const at = id => ix.has(id) ? ix.get(id) : (ix.set(id, ids.length), ids.push(id), ids.length - 1);
        for (const [k, r] of Object.entries(fieldH2H.groups)) if (r[0] < cut) delete fieldH2H.groups[k];
        const rows = Object.values(fieldH2H.groups);
        const t0 = rows.length ? Math.min(Date.now(), ...rows.map(r => r[0])) : Date.now();
        for (const [t, a, b, wa, wb, va, vb] of rows) g.push([Math.round((t - t0) / 1000), at(a), at(b), wa, wb, va ?? null, vb ?? null]);
        saveJSON(LS + 'fieldH2H-v2', { v: 2, t0, ids, g, teams: fieldH2H.teams });
        saveTeamVer();
    }

    function ensureFieldH2H(ids, known) {
        const stale = ids.slice(0, FIELD_H2H_TEAMS).filter(id => !(Date.now() - (fieldH2H.teams[id]?.at || 0) < FIELD_H2H_TTL));
        if (!stale.length || fieldH2H.busy) return fieldH2H.busy;
        fieldH2H.done = 0; fieldH2H.total = stale.length;
        const walk = async id => {
            const prev = fieldH2H.teams[id]?.newest || 0;
            const cut = Math.max(prev, Date.now() - FIELD_H2H_SPAN);
            let cursor = null, newest = prev;
            for (let page = 0; page < FIELD_H2H_PAGES; page++) {
                const d = await fetchMatchesHistory({ cursor, limit: 50, teamIdsLeft: [id], matchTypes: ['ladder'] });
                let old = false;
                for (const m of d.matches || []) {
                    if (m.status !== 'complete') continue;
                    const t = parseTs(m.completedAt || m.createdAt);
                    if (t <= cut) { old = true; continue; }
                    newest = Math.max(newest, t);
                    if (!m.teamAId || !m.teamBId || !known.has(m.teamAId) || !known.has(m.teamBId)) continue;
                    fieldH2H.groups[h2hKey(t, m.teamAId, m.teamBId)] = [t, m.teamAId, m.teamBId, m.scoreA || 0, m.scoreB || 0, m.teamAVersion ?? null, m.teamBVersion ?? null];
                }
                if (old || !d.nextCursor) break;
                cursor = d.nextCursor;
            }
            fieldH2H.teams[id] = { at: Date.now(), newest };
        };
        fieldH2H.busy = (async () => {
            const q = [...stale];
            await Promise.all([0, 1, 2, 3].map(async () => {
                for (let id; (id = q.shift());) {
                    try { await walk(id); } catch { fieldH2H.teams[id] = { ...fieldH2H.teams[id], at: Date.now() }; }
                    fieldH2H.done++;
                    fieldH2H.listeners.forEach(fn => fn(false));
                }
            }));
            fieldH2H.pairs = null;
            saveFieldH2H();
        })().finally(() => {
            fieldH2H.busy = null;
            fieldH2H.listeners.forEach(fn => fn(true));
        });
        return fieldH2H.busy;
    }

    function gameWeight(t, freezeAt, now) {
        if (freezeAt == null) return Math.exp(-(now - t) / NOSUB_TAU);
        if (t >= freezeAt) return 1;
        if (t >= freezeAt - SUB_PRE) return PRE_W;
        return PRE_W * Math.exp(-(freezeAt - SUB_PRE - t) / SUB_TAU);
    }

    function fieldPairs() {
        if (fieldH2H.pairs) return fieldH2H.pairs;
        const now = Date.now(), cut = now - FIELD_H2H_SPAN, games = new Map();
        // Only games where each side played its latest known bot version (when versions are known)
        const stale = (id, v) => v != null && latestTeamVer(id) != null && v !== latestTeamVer(id);
        for (const [t, a, b, wa, wb, va, vb] of Object.values(fieldH2H.groups)) {
            if (t < cut || wa + wb === 0) continue;
            if (stale(a, va) || stale(b, vb)) continue;
            const flip = a > b, k = flip ? b + '|' + a : a + '|' + b;
            let arr = games.get(k);
            if (!arr) games.set(k, (arr = []));
            arr.push({ t, w: flip ? wb : wa, n: wa + wb });
        }
        const m = new Map();
        for (const [k, gs] of games) {
            let wRecent = 0, wOld = 0;
            for (const g of gs) {
                g.k = gameWeight(g.t, null, now);
                if (g.k >= PRE_W) wRecent += g.k * g.n;
                else wOld += g.k * g.n;
            }
            const boost = wRecent < H2H_FILL && wOld > 0 ? Math.max(1, (H2H_FILL - wRecent) / wOld) : 1;
            const r = { w: 0, n: 0, raw: 0, g: gs.length };
            for (const g of gs) {
                const kw = g.k >= PRE_W ? g.k : Math.min(PRE_W, g.k * boost);
                r.w += kw * g.w; r.n += kw * g.n; r.raw += g.n;
            }
            m.set(k, r);
        }
        return (fieldH2H.pairs = m);
    }

    function pairH2H(a, b) {
        const r = fieldPairs().get(a < b ? a + '|' + b : b + '|' + a);
        return !r ? null : a < b ? r : { ...r, w: r.n - r.w };
    }

    // Exact Best-of-N series win probability from single-game win probability p
    function seriesP(p, bo) {
        const need = (bo + 1) >> 1;
        let out = 0, bin = 1;
        for (let k = 0; k < need; k++) {
            if (k > 0) bin = bin * (need - 1 + k) / k;
            out += bin * (p ** need) * ((1 - p) ** k);
        }
        return out;
    }

    // Standard power-of-2 bracket seeding order (1vN, 8v9, ...)
    function bracketOrder(size) {
        let ord = [1, 2];
        while (ord.length < size) {
            const sum = ord.length * 2 + 1;
            const next = [];
            for (const x of ord) { next.push(x); next.push(sum - x); }
            ord = next;
        }
        return ord;
    }

    function seedSlots(field) {
        const n = field.length;
        if (n <= 1) return [n === 1 ? 0 : null, null];
        let size = 2;
        while (size < n) size <<= 1;
        return bracketOrder(size).map(s => (s <= n ? s - 1 : null));
    }

    const roundName = (size, r) => {
        const left = size >> r;
        return left === 2 ? 'Final' : left === 4 ? 'Semis' : left === 8 ? 'Quarters' : 'Ro' + left;
    };

    // Our version for predictor H2H: explicit pick (if it has games) -> active bot -> newest version with games
    const predVersion = () => {
        const v = settings.predVer;
        return v !== '' && v != null && stats.recs.some(r => r.ver === Number(v)) ? Number(v) : ourVer();
    };

    function buildPairPredictor(field, games, mineId) {
        const ver = predVersion();
        // our games on `ver` vs each opponent's latest version (last 7d)
        const h2h = mineId ? vsIndex(ver) : new Map();
        fieldH2H.pairs = null;
        const cache = new Map();
        return (a, b) => {
            if (a === b) return 0.5;
            const key = a * 4096 + b;
            let v = cache.get(key);
            if (v != null) return v;
            const A = field[a], B = field[b];
            let p = 1 / (1 + 10 ** (((B.rating || 1500) - (A.rating || 1500)) / 400));
            const vs = A.id === mineId ? h2h.get(B.id) : B.id === mineId ? h2h.get(A.id) : null;
            if (vs?.length) {
                const pm = A.id === mineId ? p : 1 - p;
                const d = mapNormWR(vs).wr;
                const post = (US_PRIOR_GAMES * pm + vs.length * d) / (US_PRIOR_GAMES + vs.length);
                p = A.id === mineId ? post : 1 - post;
            } else {
                const r = pairH2H(A.id, B.id);
                if (r?.n) p = (H2H_PRIOR_MAPS * p + r.w) / (H2H_PRIOR_MAPS + r.n);
            }
            v = seriesP(p, games);
            cache.set(key, v);
            cache.set(b * 4096 + a, 1 - v);
            return v;
        };
    }
    // Parse an FCL tournament bracket RPC payload into { field, slots, format, games, known }
    function parseFCLTournament(bracketData) {
        if (!bracketData?.tournament) return null;
        const t = bracketData.tournament;
        const matches = bracketData.matches || [];
        const byTeam = new Map();
        const snapToTeam = new Map();
        for (const m of matches) {
            for (const side of [m.teamA, m.teamB]) {
                if (!side?.teamId) continue;
                const cur = byTeam.get(side.teamId);
                if (!cur || (side.seed != null && (cur.seed == null || side.seed < cur.seed))) {
                    byTeam.set(side.teamId, {
                        id: side.teamId,
                        name: side.teamName || 'Unknown',
                        rating: Number(side.rating || 1500),
                        seed: side.seed ?? 9999,
                    });
                }
            }
            if (m.teamASnapshotId && m.teamA?.teamId) snapToTeam.set(m.teamASnapshotId, m.teamA.teamId);
            if (m.teamBSnapshotId && m.teamB?.teamId) snapToTeam.set(m.teamBSnapshotId, m.teamB.teamId);
        }
        const field = [...byTeam.values()].sort((a, b) => a.seed - b.seed || b.rating - a.rating);
        field.forEach((f, i) => { f.seed = f.seed < 9999 ? f.seed : i + 1; });
        const idxOf = new Map(field.map((f, i) => [f.id, i]));
        const known = new Map();
        const totalRounds = t.totalRounds || Math.max(0, ...matches.map(m => m.roundNumber || 0));
        const isDE = (t.eliminationCount || 1) >= 2;

        for (const m of matches) {
            if (m.isBye || !m.winnerSnapshotId) continue;
            if (t.status === 'streaming' && t.hideFromRound != null && m.roundNumber >= t.hideFromRound && !m.revealed) continue;
            const aId = snapToTeam.get(m.teamASnapshotId) || m.teamA?.teamId;
            const bId = snapToTeam.get(m.teamBSnapshotId) || m.teamB?.teamId;
            const wId = snapToTeam.get(m.winnerSnapshotId);
            const ai = idxOf.get(aId), bi = idxOf.get(bId), wi = idxOf.get(wId);
            if (ai == null || bi == null || wi == null) continue;
            const br = isDE
                ? (m.roundNumber >= totalRounds - 1 ? 'f' : (m.lossCount === 1 ? 'l' : 'u'))
                : 'u';
            const lo = Math.min(ai, bi), hi = Math.max(ai, bi);
            const sA = m.realMatch?.scoreA, sB = m.realMatch?.scoreB;
            const wScore = wi === ai ? sA : sB;
            const lScore = wi === ai ? sB : sA;
            known.set(`${br}:${lo}:${hi}`, { w: wi, ws: wScore, ls: lScore });
        }

        return {
            id: t.id,
            name: t.name,
            type: t.type,
            status: t.status,
            format: isDE ? 'double' : 'single',
            games: t.gamesPerMatch || GAMES_PER_MATCH,
            field,
            slots: seedSlots(field),
            known,
        };
    }

    function getKnown(knownMap, br, a, b) {
        if (!knownMap || a == null || b == null) return null;
        return knownMap.get(`${br}:${Math.min(a, b)}:${Math.max(a, b)}`) || null;
    }

    // Exact Single-Elimination solver
    function solveSingleElim(field, games, mineId, knownMap = null, slots = seedSlots(field)) {
        const n = field.length, size = slots.length;
        const pb0 = buildPairPredictor(field, games, mineId);
        const pBeat = (a, b) => {
            const k = getKnown(knownMap, 'u', a, b);
            return k ? (k.w === a ? 1 : 0) : pb0(a, b);
        };
        const rounds = Math.max(1, Math.round(Math.log2(size)));
        const reach = field.map(() => new Float64Array(rounds));
        const lossTo = field.map(() => Array.from({ length: rounds }, () => new Map()));
        const cols = {};
        let blocks = slots.map(i => i != null ? new Map([[i, 1]]) : new Map());
        for (let r = 0; r < rounds; r++) {
            const next = [];
            for (let i = 0; i < blocks.length; i += 2) {
                const A = blocks[i], B = blocks[i + 1], out = new Map();
                const side = (X, Y) => {
                    for (const [a, pa] of X) {
                        if (!Y.size) { out.set(a, pa); reach[a][r] += pa; continue; }
                        let w = 0;
                        for (const [b, pb] of Y) {
                            const q = pBeat(a, b);
                            w += pb * q;
                            const lm = lossTo[a][r];
                            lm.set(b, (lm.get(b) || 0) + pa * pb * (1 - q));
                        }
                        out.set(a, pa * w);
                        reach[a][r] += pa * w;
                    }
                };
                side(A, B); side(B, A);
                next.push(out);
            }
            blocks = next;
            if (blocks.length <= 64) cols[blocks.length] = blocks;
        }
        return { n, size, rounds, reach, lossTo, pBeat, cols };
    }

    // Chunked Double-Elimination Monte Carlo solver (up to 20,000 sims, non-blocking)
    function solveDoubleElim(field, games, mineId, sims, knownMap, onProgress, isCancelled) {
        const slots = seedSlots(field);
        const n = field.length, size = slots.length;
        const pb0 = buildPairPredictor(field, games, mineId);
        const pBeat = (a, b) => pb0(a, b);
        const rounds = Math.max(1, Math.round(Math.log2(size)));
        // place[i] = [win, final(top2), top4, top8, top16, sumPlace]
        const place = field.map(() => new Float64Array(6));
        const elimBy = field.map(() => new Map());
        const ubCols = Array.from({ length: rounds }, () => []);
        const lbCols = [];
        const ubM = [], lbM = [];
        const gf = [new Map(), new Map()];

        // Deterministic "favourite always wins" run first (100% consistent bracket, respecting locked matches + H2H) + MC runs
        const detBracket = new Map();
        let done = 0;

        const addMap = (m, k) => m.set(k, (m.get(k) || 0) + 1);
        const notePairs = (arr, pairs) => {
            for (let i = 0; i < pairs.length; i++) {
                arr[i] ??= [new Map(), new Map()];
                if (pairs[i][0] != null) addMap(arr[i][0], pairs[i][0]);
                if (pairs[i][1] != null) addMap(arr[i][1], pairs[i][1]);
            }
        };

        function play(a, b, br, det) {
            if (a == null) return b;
            if (b == null) return a;
            const kn = getKnown(knownMap, br, a, b);
            if (kn) return kn.w;
            const p = pBeat(a, b);
            return det ? (p >= 0.5 ? a : b) : (Math.random() < p ? a : b);
        }

        function one(det) {
            let alive = n;
            const out = (loser, winner, rem) => {
                if (loser == null) return;
                const pl = rem + 1;
                const row = place[loser];
                if (pl <= 2) row[1]++;
                if (pl <= 4) row[2]++;
                if (pl <= 8) row[3]++;
                if (pl <= 16) row[4]++;
                row[5] += pl;
                if (winner != null) elimBy[loser].set(winner, (elimBy[loser].get(winner) || 0) + 1);
            };
            const rec = (k, a, b, w) => {
                if (det) detBracket.set(k, { a: a ?? -1, b: b ?? -1, w: w ?? -1 });
            };

            let ub = [...slots];
            let lb = [];
            let lr = 0;
            for (let u = 0; u < rounds; u++) {
                const nextUb = [], drop = [];
                if (ub.length <= 64) {
                    const pr = [];
                    for (let i = 0; i < ub.length; i += 2) pr.push([ub[i], ub[i + 1]]);
                    ubM[u] ??= [];
                    if (!det) notePairs(ubM[u], pr);
                }
                for (let i = 0; i < ub.length; i += 2) {
                    const a = ub[i], b = ub[i + 1];
                    const w = play(a, b, 'u', det);
                    const l = a != null && b != null ? (w === a ? b : a) : null;
                    nextUb.push(w);
                    drop.push(l);
                    if (ub.length <= 64) rec(`u${u}:${i / 2}`, a, b, w);
                }
                ub = nextUb;
                if (!det && ub.length <= 64) {
                    for (let i = 0; i < ub.length; i++) {
                        ubCols[u][i] ??= new Map();
                        if (ub[i] != null) addMap(ubCols[u][i], ub[i]);
                    }
                }
                if (u === 0) {
                    lb = drop;
                } else {
                    // Drop-in round: reverse/swap halves on alternating rounds to avoid instant rematches
                    const dOrdered = (u % 2 === 1) ? [...drop].reverse() : drop;
                    const nl = [], elim = [];
                    if (lb.length <= 64) {
                        const pr = [];
                        for (let i = 0; i < lb.length; i++) pr.push([lb[i], dOrdered[i]]);
                        lbM[lr] ??= { drop: true, pairs: [] };
                        if (!det) notePairs(lbM[lr].pairs, pr);
                    }
                    for (let i = 0; i < lb.length; i++) {
                        const a = lb[i], b = dOrdered[i];
                        const w = play(a, b, 'l', det);
                        nl.push(w);
                        if (a != null && b != null) elim.push([w === a ? b : a, w]);
                        if (lb.length <= 64) rec(`l${lr}:${i}`, a, b, w);
                    }
                    if (!det) {
                        alive -= elim.length;
                        for (const [l, w] of elim) out(l, w, alive);
                    }
                    lb = nl;
                    if (!det && lb.length <= 64) {
                        lbCols[lr] ??= { len: lb.length, drop: true, slots: [] };
                        for (let i = 0; i < lb.length; i++) {
                            lbCols[lr].slots[i] ??= new Map();
                            if (lb[i] != null) addMap(lbCols[lr].slots[i], lb[i]);
                        }
                    }
                    lr++;
                }
                // Halve LB if > 1 (except right after final drop-in when lb.length === 1)
                if (lb.length > 1) {
                    const nl = [], elim = [];
                    if (lb.length <= 64) {
                        const pr = [];
                        for (let i = 0; i < lb.length; i += 2) pr.push([lb[i], lb[i + 1]]);
                        lbM[lr] ??= { drop: false, pairs: [] };
                        if (!det) notePairs(lbM[lr].pairs, pr);
                    }
                    for (let i = 0; i < lb.length; i += 2) {
                        const a = lb[i], b = lb[i + 1];
                        const w = play(a, b, 'l', det);
                        nl.push(w);
                        if (a != null && b != null) elim.push([w === a ? b : a, w]);
                        if (lb.length <= 64) rec(`l${lr}:${i / 2}`, a, b, w);
                    }
                    if (!det) {
                        alive -= elim.length;
                        for (const [l, w] of elim) out(l, w, alive);
                    }
                    lb = nl;
                    if (!det && lb.length <= 64) {
                        lbCols[lr] ??= { len: lb.length, drop: false, slots: [] };
                        for (let i = 0; i < lb.length; i++) {
                            lbCols[lr].slots[i] ??= new Map();
                            if (lb[i] != null) addMap(lbCols[lr].slots[i], lb[i]);
                        }
                    }
                    lr++;
                }
            }
            const champ = ub[0], chall = lb[0];
            if (!det) {
                if (champ != null) addMap(gf[0], champ);
                if (chall != null) addMap(gf[1], chall);
            }
            const w = play(champ, chall, 'f', det);
            rec('gf', champ, chall, w);
            if (!det) {
                if (champ != null && chall != null) { alive--; out(w === champ ? chall : champ, w, alive); }
                if (w != null) {
                    place[w][0]++; place[w][1]++; place[w][2]++; place[w][3]++; place[w][4]++; place[w][5] += 1;
                }
            }
        }

        // First deterministic pass builds the 100% consistent favourite-advances bracket
        one(true);

        function step() {
            if (isCancelled?.()) return;
            const t0 = performance.now();
            while (done < sims && performance.now() - t0 < 28) {
                one(false);
                done++;
            }
            onProgress({ n, size, rounds, done, sims, place, elimBy, ubCols, lbCols, gf, ubM, lbM, detBracket, pBeat });
            if (done < sims && !isCancelled?.()) setTimeout(step, 0);
        }
        step();
    }

    // Consistent projected bracket (favourite advances at each match, respecting locked results + H2H)
    function mostCommonBracket(R) {
        return R?.detBracket || null;
    }

    // Deterministic favourite-advances single-elim bracket (respects locked results), for the projection table
    function detSingleElim(field, slots, pBeat, knownMap) {
        const out = [];
        let cur = [...slots];
        let r = 0;
        while (cur.length > 1) {
            const next = [];
            for (let i = 0; i < cur.length; i += 2) {
                const a = cur[i], b = cur[i + 1];
                let w;
                if (a == null) w = b;
                else if (b == null) w = a;
                else {
                    const kn = getKnown(knownMap, 'u', a, b);
                    w = kn ? kn.w : (pBeat(a, b) >= 0.5 ? a : b);
                    out.push({ round: r, size: cur.length, a, b, w, known: !!kn });
                }
                next.push(w);
            }
            cur = next;
            r++;
        }
        return out;
    }

    // Sidebar entry: a clone of the native "Tournaments" item (same classes, same icon), pointed at /predictor
    function ensurePredictorSidebar() {
        const tournLi = document.querySelector('li[data-tour="nav-tournaments"]');
        if (!tournLi) return;
        const onPred = /^\/predictor\/?$/.test(location.pathname);
        let li = document.querySelector('li[data-tour="nav-predictor"]');
        if (!li) {
            li = tournLi.cloneNode(true);
            li.setAttribute('data-tour', 'nav-predictor');
            const a = li.querySelector('a');
            if (!a) return;
            a.setAttribute('href', '/predictor');
            const walker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
            for (let n; (n = walker.nextNode());) if (/Tournaments/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace('Tournaments', 'Predictor');
            a.addEventListener('click', e => spaNav('/predictor', e));
            tournLi.after(li);
        }
        const a = li.querySelector('a');
        if (a) {
            setAttr(a, 'data-active', onPred ? 'true' : 'false');
            if (onPred) setAttr(a, 'aria-current', 'page'); else setAttr(a, 'aria-current', null);
        }
        if (onPred) {
            const ta = tournLi.querySelector('a');
            if (ta && ta.getAttribute('data-active') === 'true') ta.setAttribute('data-active', 'false');
        }
    }

    let predictorHook = null;

    function mountPredictor() {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        if (!main) return;
        if (predictorHook && predictorHook.root.isConnected) return;
        cleanupPredictor();

        const root = h('div', { class: 'flex flex-col gap-4 mx-auto max-w-7xl', 'data-fpt-root': '' });
        setAttr(main, 'data-fpt-pred', '');
        main.append(root);

        let dead = false;
        let runId = 0;
        let ladderRows = [];
        let mine = { teamId: null, teamName: null };
        let sprints = [];
        const parsedTournaments = new Map();

        const statusEl = h('p', { class: 'text-sm text-muted-foreground' }, 'Loading ladder…');
        const ctlBar = h('div', { class: CLS.ctlRow });
        const content = h('div', { class: 'flex flex-col gap-6' });
        root.append(
            h('div', {},
                h('h1', { class: 'text-base font-bold tracking-tight' }, 'Predictor'),
                statusEl),
            ctlBar,
            content,
        );

        const onFieldH2H = done => {
            if (dead) return;
            if (!done) setText(statusEl, `Syncing head-to-head ${fieldH2H.done}/${fieldH2H.total}…`);
            else renderSim();
        };
        // only re-simulate when our games actually changed (the stats poll completes every ~20s)
        let simRev = stats.rev;
        const onStats = done => { if (!dead && done && stats.rev !== simRev) { simRev = stats.rev; buildControls(); renderSim(); } };
        fieldH2H.listeners.add(onFieldH2H);
        stats.listeners.add(onStats);

        predictorHook = {
            root,
            destroy() {
                dead = true;
                runId++;
                fieldH2H.listeners.delete(onFieldH2H);
                stats.listeners.delete(onStats);
                root.remove();
                main.removeAttribute('data-fpt-pred');
            },
        };

        const LADDER_TABS = [
            ['all', 'Ladder field: all'],
            ['nordic', 'Ladder field: Nordic'],
            ['non-nordic', 'Ladder field: Non-Nordic'],
            ['student', 'Ladder field: Student'],
            ['non-student', 'Ladder field: Non-Student'],
        ];

        const ctlGroup = (label, el) => h('div', { class: 'flex flex-col gap-0.5' }, h('span', { class: CLS.label }, label), el);

        function buildControls() {
            const tabs = [...sprints.map(t => ['t:' + t.id, `${t.name}${t.status ? ` (${String(t.status).replace(/_/g, ' ')})` : ''}`]), ...LADDER_TABS];
            if (!tabs.some(([id]) => id === settings.predTab)) settings.predTab = tabs[0]?.[0] || 'all';
            const isTourn = settings.predTab.startsWith('t:');
            const ov = ourVer();
            const verOpts = [['', ov != null ? `active (v${ov})` : 'active'], ...stats.versions.map(v => [String(v), `v${v}`])];
            ctlBar.replaceChildren(...[
                ctlGroup('Field', selectEl(tabs, settings.predTab, v => { settings.predTab = v; saveSettings(); buildControls(); renderSim(); })),
                ctlGroup('Format', selectEl([['double', 'double elim'], ['single', 'single elim']], settings.predFormat, v => { settings.predFormat = v; saveSettings(); renderSim(); })),
                ctlGroup('Series', selectEl([5, 7, 9, 15, 21].map(n => [n, `Bo${n}`]), settings.predGames, v => { settings.predGames = Number(v); saveSettings(); renderSim(); })),
                !isTourn ? ctlGroup('Size', selectEl([[0, 'full field'], [64, 'top 64'], [32, 'top 32'], [16, 'top 16'], [8, 'top 8']], settings.predTopN, v => { settings.predTopN = Number(v); saveSettings(); renderSim(); })) : null,
                ctlGroup('Our bot', selectEl(verOpts, settings.predVer ?? '', v => { settings.predVer = v; saveSettings(); renderSim(); }, 'Bot version used for our head-to-head results')),
                ctlGroup('Book maps', selectEl([['1', 'excluded'], ['0', 'included']], settings.hideBook ? '1' : '0', v => { settings.hideBook = v === '1'; saveSettings(); renderSim(); }, 'Exclude games on detected book maps from our head-to-head results')),
                ctlGroup('Bracket', selectEl([[64, 'from Ro64'], [32, 'from Ro32'], [16, 'from Ro16'], [8, 'from quarters'], [4, 'from semis']], settings.predFrom, v => { settings.predFrom = Number(v); saveSettings(); renderSim(); })),
                isTourn ? ctlGroup('Results', selectEl([['1', 'lock played matches'], ['0', 'ignore played matches']], settings.predLive ? '1' : '0', v => { settings.predLive = v === '1'; saveSettings(); renderSim(); })) : null,
            ].filter(Boolean));
        }

        function getFieldForTab() {
            if (settings.predTab.startsWith('t:')) {
                const parsed = parsedTournaments.get(settings.predTab.slice(2));
                if (!parsed) return null;
                return { field: parsed.field, slots: parsed.slots, known: settings.predLive ? parsed.known : null, tournament: parsed };
            }
            let list = ladderRows.filter(r => r.rating > 0 && !r.ladderBanned && !r.devTeam);
            const tab = settings.predTab;
            if (tab === 'nordic' || tab === 'non-nordic') list = list.filter(r => r.region === tab);
            else if (tab === 'student' || tab === 'non-student') list = list.filter(r => r.studentStatus === tab);
            list.sort((a, b) => b.rating - a.rating);
            if (settings.predTopN > 0) list = list.slice(0, settings.predTopN);
            const field = list.map((r, i) => ({ id: r.teamId, name: r.teamName, rating: r.rating, seed: i + 1 }));
            return { field, slots: seedSlots(field), known: null };
        }

        const nameCell = f => f.id === mine.teamId ? h('b', {}, teamLink(f.id, f.name)) : teamLink(f.id, f.name);

        function oddsTable(rows) {
            const sorted = [...rows].sort((a, b) => b.win - a.win || b.fin - a.fin || b.t4 - a.t4 || a.seed - b.seed);
            const hasAvg = rows[0]?.avg != null;
            return section('Title odds', h('span', { class: CLS.meta }, `${rows.length} teams`),
                dataTable(
                    [{ label: 'Seed', num: true }, { label: 'Team' }, { label: 'Elo', num: true }, { label: 'Win', num: true }, { label: 'Final', num: true }, { label: 'Top 4', num: true }, { label: 'Top 8', num: true }, ...(hasAvg ? [{ label: 'Avg place', num: true }] : [])],
                    sorted.slice(0, 64).map(r => [r.seed, nameCell(r), Math.round(r.rating), pctS(r.win), pctS(r.fin), pctS(r.t4), pctS(r.t8), ...(hasAvg ? [r.avg.toFixed(1)] : [])])));
        }

        function yourRun(field, summary, extraRows, extraTitle) {
            const idx = mine.teamId ? field.findIndex(f => f.id === mine.teamId) : -1;
            if (idx < 0) return null;
            const me = field[idx];
            const ver = predVersion();
            return section(`Our run: seed ${me.seed}, ${Math.round(me.rating)} Elo${ver != null ? `, v${ver}` : ''}`, null,
                dataTable([{ label: 'Win', num: true }, { label: 'Final', num: true }, { label: 'Top 4', num: true }, { label: 'Top 8', num: true }, ...(summary.avg != null ? [{ label: 'Avg place', num: true }] : [])],
                    [[pctS(summary.win), pctS(summary.fin), pctS(summary.t4), pctS(summary.t8), ...(summary.avg != null ? [summary.avg.toFixed(1)] : [])]]),
                extraRows?.length ? dataTable(extraTitle, extraRows) : null);
        }

        function bracketTable(title, matches, field, pBeat, games) {
            if (!matches.length) return null;
            return section(title, h('span', { class: CLS.meta }, `favourite advances, Bo${games}`),
                dataTable(
                    [{ label: 'Round' }, { label: 'Seed', num: true }, { label: 'Team A' }, { label: 'P(A)', num: true }, { label: 'Seed', num: true }, { label: 'Team B' }, { label: 'Advances' }],
                    matches.map(m => ({
                        cells: [m.label, field[m.a].seed, nameCell(field[m.a]), m.known ? 'played' : pctS(pBeat(m.a, m.b)), field[m.b].seed, nameCell(field[m.b]), field[m.w].name],
                        title: m.known ? 'result already played' : (field[m.w].seed > field[m.w === m.a ? m.b : m.a].seed ? 'predicted upset' : null),
                    }))));
        }

        async function renderSim() {
            const myRun = ++runId;
            if (settings.predTab.startsWith('t:')) {
                const tid = settings.predTab.slice(2);
                if (!parsedTournaments.has(tid)) {
                    setText(statusEl, 'Loading tournament bracket…');
                    const raw = await getTournamentBracket(tid);
                    if (dead || myRun !== runId) return;
                    const parsed = parseFCLTournament(raw);
                    if (parsed) {
                        parsedTournaments.set(tid, parsed);
                        settings.predFormat = parsed.format;
                        settings.predGames = parsed.games;
                        buildControls();
                    }
                }
            }
            const cfg = getFieldForTab();
            if (!cfg || cfg.field.length < 2) {
                setText(statusEl, cfg?.tournament ? 'This sprint has no bracket yet. Pick a ladder field to project it.' : 'Not enough teams to simulate.');
                content.replaceChildren();
                return;
            }
            const { field, slots, known } = cfg;
            const games = settings.predGames || GAMES_PER_MATCH;
            ensureFieldH2H(field.map(f => f.id), new Set(field.map(f => f.id)));
            const ver = predVersion();
            let nBook = 0;
            if (mine.teamId) for (const n of vsIndex(ver).excl?.values() || []) nBook += n;
            const verNote = (ver != null ? `, our H2H on v${ver} vs each team's latest bot` : '') + (nBook ? `, ${bookNote(nBook)}` : '');

            if (settings.predFormat === 'single') {
                const R = solveSingleElim(field, games, mine.teamId, known, slots);
                const rds = R.rounds;
                const rows = field.map((f, i) => ({
                    ...f,
                    win: R.reach[i][rds - 1],
                    fin: rds >= 2 ? R.reach[i][rds - 2] : 1,
                    t4: rds >= 3 ? R.reach[i][rds - 3] : 1,
                    t8: rds >= 4 ? R.reach[i][rds - 4] : 1,
                    avg: null,
                }));
                setText(statusEl, `${field.length} teams, exact single elimination, Bo${games}${verNote}`);
                const meIdx = mine.teamId ? field.findIndex(f => f.id === mine.teamId) : -1;
                const roundRows = meIdx < 0 ? [] : Array.from({ length: rds }, (_, r) => {
                    const top = [...R.lossTo[meIdx][r].entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
                    return [roundName(R.size, r), pctS(R.reach[meIdx][r]), top.map(([o, p]) => `${field[o].name} ${pctS(p)}`).join(', ') || '–'];
                });
                const det = detSingleElim(field, slots, R.pBeat, known)
                    .filter(m => m.size <= Math.max(2, settings.predFrom || 16))
                    .map(m => ({ ...m, label: roundName(R.size, m.round) }));
                content.replaceChildren(...[
                    meIdx >= 0 ? yourRun(field, rows[meIdx], roundRows, [{ label: 'Round' }, { label: 'Win round', num: true }, { label: 'Most likely to knock us out' }]) : null,
                    oddsTable(rows),
                    bracketTable('Projected bracket', det, field, R.pBeat, games),
                ].filter(Boolean));
                return;
            }

            const SIMS = 20000;
            setText(statusEl, `Simulating ${field.length} teams…`);
            let lastPaint = 0;
            solveDoubleElim(field, games, mine.teamId, SIMS, known, R => {
                if (dead || myRun !== runId) return;
                const now = performance.now();
                if (R.done < SIMS && now - lastPaint < 250) return;
                lastPaint = now;
                setText(statusEl, R.done < SIMS
                    ? `Simulating ${R.done.toLocaleString()}/${SIMS.toLocaleString()}…`
                    : `${field.length} teams, ${SIMS.toLocaleString()} double elimination sims, Bo${games}${verNote}`);
                const rows = field.map((f, i) => ({
                    ...f,
                    win: R.place[i][0] / R.done,
                    fin: R.place[i][1] / R.done,
                    t4: R.place[i][2] / R.done,
                    t8: R.place[i][3] / R.done,
                    avg: R.place[i][5] / R.done,
                }));
                const meIdx = mine.teamId ? field.findIndex(f => f.id === mine.teamId) : -1;
                const elimRows = meIdx < 0 ? [] : [...R.elimBy[meIdx].entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
                    .map(([o, c]) => [nameCell(field[o]), pctS(c / R.done)]);
                const from = Math.max(2, settings.predFrom || 16);
                const ubStart = Math.max(0, Math.round(Math.log2(R.size)) - Math.round(Math.log2(from)));
                const det = [];
                const lbCount = R.lbM.length;
                for (const [k, m] of R.detBracket) {
                    if (m.a < 0 || m.b < 0) continue;
                    let label, order, keep = true;
                    if (k === 'gf') { label = 'Grand final'; order = 1e6; }
                    else if (k[0] === 'u') {
                        const [r, i] = k.slice(1).split(':').map(Number);
                        keep = r >= ubStart;
                        label = `Upper ${roundName(R.size, r)}`; order = r * 1000 + i;
                    } else {
                        const [r, i] = k.slice(1).split(':').map(Number);
                        const pairs = R.lbM[r]?.pairs?.length ?? 0;
                        keep = pairs > 0 && pairs <= from / 2;
                        label = r === lbCount - 1 ? 'Lower final' : `Lower R${r + 1}`; order = 500000 + r * 1000 + i;
                    }
                    const kn = getKnown(known, k === 'gf' ? 'f' : k[0], m.a, m.b);
                    if (keep) det.push({ label, order, a: m.a, b: m.b, w: m.w, known: !!kn });
                }
                det.sort((x, y) => x.order - y.order);
                content.replaceChildren(...[
                    meIdx >= 0 ? yourRun(field, rows[meIdx], elimRows, [{ label: 'Most likely to eliminate us' }, { label: 'Chance', num: true }]) : null,
                    oddsTable(rows),
                    bracketTable('Projected bracket', det, field, R.pBeat, games),
                ].filter(Boolean));
            }, () => dead || myRun !== runId);
        }

        Promise.all([getMe(), getLadder(), getTournaments()]).then(([m, rows, ts]) => {
            if (dead) return;
            mine = m;
            ladderRows = rows;
            // Sprints only (no qualifiers / finals)
            sprints = ts.filter(t => t && t.id && t.name && String(t.type || '').toLowerCase() === 'sprint')
                .sort((a, b) => parseTs(b.createdAt) - parseTs(a.createdAt));
            buildControls();
            renderSim();
            ensureStats();
        });
    }

    function cleanupPredictor() {
        if (predictorHook) {
            predictorHook.destroy();
            predictorHook = null;
        }
    }


    // ---------------------------------------------------------------- Spacing-only CSS (no colours, fonts or borders of our own)
    function injectStyle() {
        if (document.getElementById('fpt-style')) return;
        const style = document.createElement('style');
        style.id = 'fpt-style';
        style.textContent = `
[data-fpt-fold="hidden"] { display: none !important; }
[data-fpt-run] { cursor: pointer; }
table[data-fpt-dense] > thead > tr > th { height: 1.75rem !important; padding-top: 0 !important; padding-bottom: 0 !important; }
table[data-fpt-dense] > tbody > tr > td { padding-top: 2px !important; padding-bottom: 2px !important; }
main[data-fpt-pred] > :not([data-fpt-root]) { display: none !important; }
`;
        (document.head || document.documentElement).append(style);
    }

    // ---------------------------------------------------------------- Router & lifecycle
    let routing = false;
    function route() {
        if (routing) return;
        routing = true;
        try {
            injectStyle();
            ensurePredictorSidebar();
            const p = location.pathname;
            const isLadder = /^\/ladder\/?$/.test(p);
            const teamM = p.match(/^\/team(?:\/([^/?#]+))?\/?$/);
            const isMatches = /^\/matches\/?$/.test(p);
            const isPred = /^\/predictor\/?$/.test(p);

            if (!isLadder) cleanupLadder();
            if (!teamM) cleanupTeam();
            if (!isMatches) cleanupMatches();
            if (!isPred) cleanupPredictor();

            if (isLadder) enhanceLadder();
            else if (teamM) enhanceTeam(teamM[1] || null);
            else if (isMatches) enhanceMatches();
            else if (isPred) mountPredictor();
            scanMatchLists();
        } finally {
            routing = false;
        }
    }

    let routeQueued = false;
    function queueRoute() {
        if (routeQueued) return;
        routeQueued = true;
        requestAnimationFrame(() => { routeQueued = false; route(); });
    }

    // Optional test hook when explicitly requested by automated test harness
    if (typeof globalThis !== 'undefined' && globalThis.__FPT_TEST_HOOK__) {
        globalThis.__FPT_EXPORTS__ = {
            rpc,
            fetchMatchesHistory,
            encodeSerovalPayload,
            decodeSerovalResponse,
            parseHashesFromMainSource,
            parseMatchesChunkHashes,
            parseChallengeChunkHashes,
            mapNormWR,
            normWR,
            aggregateTurrets,
            foldRuns,
            leastDataMaps,
            seriesP,
            bracketOrder,
            seedSlots,
            solveSingleElim,
            solveDoubleElim,
            detSingleElim,
            mostCommonBracket,
            parseFCLTournament,
            buildPairPredictor,
            vsRecs,
            vsIndex,
            ourVer,
            recomputeVersions,
            harvest,
            noteTeamVer,
            latestTeamVer,
            fieldPairs,
            fieldH2H,
            paintLadderTable,
            checkTableAlignment,
            enhanceMatchList,
            rowRecord,
            matchCache,
            teamVer,
            DEFAULT_HASHES,
            stats,
            ensureStats,
            bookState,
            bookSplit,
            extractGameRec,
            sideTitanium,
            workPool,
            net,
            settings,
        };
    }

    function boot() {
        if (typeof document === 'undefined') return;
        installFetchTap();
        injectStyle();
        getHashes();
        getMe();
        new MutationObserver(queueRoute).observe(document.documentElement, { childList: true, subtree: true });
        for (const fn of ['pushState', 'replaceState']) {
            const orig = history[fn];
            history[fn] = function () {
                const r = orig.apply(this, arguments);
                queueRoute();
                return r;
            };
        }
        window.addEventListener('popstate', queueRoute);
        document.addEventListener('DOMContentLoaded', queueRoute);
        setInterval(route, 1500);
        setInterval(statsPollTick, 2000);
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') statsPollTick(); });
        queueRoute();
    }

    if (typeof document !== 'undefined' && !(typeof globalThis !== 'undefined' && globalThis.__FPT_NO_BOOT__)) {
        if (document.documentElement) boot();
        else {
            const mo = new MutationObserver(() => {
                if (document.documentElement) { mo.disconnect(); boot(); }
            });
            mo.observe(document, { childList: true });
        }
    }
})();
