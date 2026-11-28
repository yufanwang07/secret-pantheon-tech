// ==UserScript==
// @name         secret pantheon tech (FCL)
// @namespace    prominence-chan/fcl
// @version      2026-11-27.2
// @description  Florent Code League enhancements: stats (win rate by map, turret builds, vs/with enemy turret, matchups), ladder head-to-head + one-click random & least-data unrated challenges, compact match history with unrated run folding, match detail rematch bar, and a single/double-elimination tournament predictor.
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
    const STATS_TTL_MS = 2 * 60 * 1000;
    const H2H_WINDOW = 7 * 864e5;
    const FIELD_H2H_SPAN = 7 * 864e5;
    const FIELD_H2H_TTL = 3 * 36e5;
    const FIELD_H2H_TEAMS = 40;
    const FIELD_H2H_PAGES = 3;
    const US_PRIOR_GAMES = 8;
    const H2H_PRIOR_MAPS = 20;
    const SUB_PRE = 3 * 36e5, PRE_W = 0.6, SUB_TAU = 4 * 36e5, NOSUB_TAU = 36 * 36e5, H2H_FILL = 20;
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
    const isDark = () => document.documentElement.classList.contains('dark');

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
        enabled: true,
        colorByRating: false,
        myTeamLeft: true,
        foldRuns: true,
        activeBotUnratedOnly: false,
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
        predZoom: 1,
        predLive: true,
        predVer: '',
    }, loadJSON(LS + 'settings', {}));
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
                const script = [...document.querySelectorAll('script[type="module"][src*="/assets/main-"]')]
                    .find(s => /\/assets\/main-[^/]+\.js/.test(s.getAttribute('src') || ''));
                const mainSrcUrl = script?.getAttribute('src');
                if (!mainSrcUrl) return out;
                const cacheKey = LS + 'hashes:' + mainSrcUrl;
                const cached = sessionStorage.getItem(cacheKey);
                if (cached) return Object.assign(out, JSON.parse(cached));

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
                try { sessionStorage.setItem(cacheKey, JSON.stringify(out)); } catch { }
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
                if (r.headers.get('x-tss-serialized')) return decodeSerovalResponse(json);
                if (!r.ok) throw new Error(json?.error || `HTTP ${r.status}`);
                return json;
            }
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return null;
        }
        throw new Error(`busy (${lastErr})`);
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

    const matchGamesMem = new Map();
    function getMatchGames(matchId) {
        if (matchGamesMem.has(matchId)) return matchGamesMem.get(matchId);
        const p = rpc('matchGames', { matchId })
            .then(g => Array.isArray(g) ? g : [])
            .catch(() => []);
        matchGamesMem.set(matchId, p);
        return p;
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
        const d = await rpc('matchesHistory', payload);
        return {
            matches: d?.matches || [],
            nextCursor: d?.nextCursor ?? null,
            userTeamId: d?.userTeamId ?? null,
        };
    }

    // ---------------------------------------------------------------- Rank & formatting helpers
    const RANKS = [
        { name: 'Ascendant', min: 3000, light: '#b45309', dark: '#f59e0b' },
        { name: 'Grandmaster', min: 2500, light: '#dc2626', dark: '#f87171' },
        { name: 'Master', min: 2300, light: '#7c3aed', dark: '#a78bfa' },
        { name: 'Diamond', min: 2100, light: '#0284c7', dark: '#38bdf8' },
        { name: 'Emerald', min: 1900, light: '#059669', dark: '#34d399' },
        { name: 'Platinum', min: 1700, light: '#0d9488', dark: '#2dd4bf' },
        { name: 'Gold', min: 1500, light: '#ca8a04', dark: '#facc15' },
        { name: 'Silver', min: 1300, light: '#64748b', dark: '#94a3b8' },
        { name: 'Bronze', min: -Infinity, light: '#9a3412', dark: '#fb923c' },
    ];
    function rankColor(rating, matchesPlayed) {
        if (rating == null || rating <= 0 || (matchesPlayed != null && matchesPlayed < 100)) {
            return isDark() ? '#9ca3af' : '#6b7280';
        }
        const r = RANKS.find(x => rating >= x.min) || RANKS[RANKS.length - 1];
        return isDark() ? r.dark : r.light;
    }

    function wrColor(wr) {
        const hue = Math.round(Math.max(0, Math.min(1, (wr - 0.30) / 0.50)) ** 1.25 * 125);
        return isDark() ? `hsl(${hue} 72% 62%)` : `hsl(${hue} 75% 34%)`;
    }
    const pct = x => Math.round(x * 100) + '%';
    const pctFit = x => Math.min(99, Math.round(x * 100)) + '%';
    const pctS = p => p < 0.0005 ? '0%' : p < 0.01 ? (p * 100).toFixed(1) + '%' : Math.round(p * 100) + '%';
    const parseTs = v => typeof v === 'number' ? v : (v ? Date.parse(v) : 0);

    function relTime(ts) {
        if (!ts) return '';
        const s = Math.max(0, Math.floor((Date.now() - parseTs(ts)) / 1000));
        if (s < 45) return 'just now';
        if (s < 3600) return `${Math.floor(s / 60)}m ago`;
        if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
        return `${Math.floor(s / 86400)}d ago`;
    }

    function h(tag, attrs, ...children) {
        const el = document.createElement(tag);
        if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
                if (v == null || v === false) continue;
                if (k === 'class') el.className = v;
                else if (k === 'style') el.style.cssText = v;
                else if (k === 'html') el.innerHTML = v;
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

    // ---------------------------------------------------------------- Toast notifications
    let toastBox = null;
    function toast(msg, { href = null, linkText = null, kind = 'ok', ms = 5500 } = {}) {
        if (!toastBox || !toastBox.isConnected) {
            toastBox = h('div', { class: 'fpt-toasts' });
            document.body?.append(toastBox);
        }
        const el = h('div', { class: `fpt-toast fpt-toast-${kind}` },
            h('span', {}, msg),
            href ? h('a', { href, onclick: e => spaNav(href, e) }, linkText || 'open') : null,
        );
        toastBox.append(el);
        setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, ms);
    }

    // ---------------------------------------------------------------- Icons (clean SVGs matching FCL stroke style)
    const SWORDS_PATH = '<path opacity=".65" d="M14.5 17.5 3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4M19 21l2-2M9.5 17.5 21 6V3h-3L6.5 14.5M11 19l-6-6M8 16l-4 4M5 21l-2-2"/>';
    const QUICK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + SWORDS_PATH
        + '<path d="M13.5 1.5 6 13h5l-1.5 9.5L18 10.5h-5.2z" fill="var(--fpt-bolt)" stroke="var(--fpt-edge)" stroke-width="1.1"/></svg>';
    const INFO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + SWORDS_PATH
        + '<circle cx="12" cy="12" r="6.4" fill="var(--fpt-blue)" stroke="var(--fpt-edge)" stroke-width="1.1"/>'
        + '<path d="M12 11.2v4" stroke="#fff" stroke-width="2"/><circle cx="12" cy="8.4" r="1.15" fill="#fff" stroke="none"/></svg>';
    const REMATCH_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
    const BRACKET_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" class="size-3.5" aria-hidden="true">'
        + '<path d="M3 5h5v5H3M3 14h5v5H3M8 7.5h4v9H8M12 12h9"/></svg>';

    // ---------------------------------------------------------------- Personal stats & game-level cache
    const stats = (() => {
        const cached = loadJSON(LS + 'stats-v1', null);
        return {
            teamId: cached?.teamId || null,
            recs: Array.isArray(cached?.recs) ? cached.recs : [],
            seenMatches: new Set(Array.isArray(cached?.seen) ? cached.seen : []),
            main: cached?.main ?? null,
            latest: cached?.latest ?? null,
            versions: Array.isArray(cached?.versions) ? cached.versions : [],
            at: cached?.at || 0,
            busy: null,
            done: 0,
            total: 0,
            listeners: new Set(),
        };
    })();

    function saveStats() {
        const cut = Date.now() - 14 * 864e5;
        stats.recs = stats.recs.filter(r => r.t >= cut);
        const keepMatchIds = new Set(stats.recs.map(r => r.mid));
        for (const id of [...stats.seenMatches]) {
            if (!keepMatchIds.has(id) && stats.seenMatches.size > 600) stats.seenMatches.delete(id);
        }
        saveJSON(LS + 'stats-v1', {
            teamId: stats.teamId,
            recs: stats.recs,
            seen: [...stats.seenMatches].slice(-600),
            main: stats.main,
            latest: stats.latest,
            versions: stats.versions,
            at: stats.at,
        });
    }

    function recomputeVersions(subs = []) {
        const vers = new Set();
        const ratedLatest = { v: null, t: 0 };
        for (const s of subs) {
            if (s?.version != null) vers.add(Number(s.version));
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
        stats.main = ratedLatest.v ?? stats.latest;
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
            myT: cleanTurrets(myTurrets),
            oppT: cleanTurrets(oppTurrets),
        };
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

    function ensureStats(force = false) {
        if (stats.busy) return stats.busy;
        if (!force && stats.at && Date.now() - stats.at < STATS_TTL_MS && stats.recs.length) {
            return Promise.resolve(stats);
        }
        stats.busy = (async () => {
            const mine = await getMe();
            if (!mine.teamId) return stats;
            if (stats.teamId && stats.teamId !== mine.teamId) {
                stats.recs = [];
                stats.seenMatches.clear();
            }
            stats.teamId = mine.teamId;
            const subs = await getSubmissions();

            // Fetch recent finished matches involving our team (up to 4 pages = 200 matches or 14 days)
            const cut = Date.now() - 14 * 864e5;
            const toFetch = [];
            let cursor = null;
            for (let page = 0; page < 4; page++) {
                const d = await fetchMatchesHistory({
                    cursor,
                    limit: 50,
                    teamIdsLeft: [mine.teamId],
                });
                const batch = d.matches || [];
                let hitOld = false;
                for (const m of batch) {
                    if (m.status !== 'complete') continue;
                    const ts = parseTs(m.completedAt || m.createdAt);
                    if (ts < cut) { hitOld = true; continue; }
                    if (!stats.seenMatches.has(m.id)) toFetch.push(m);
                }
                if (hitOld || !d.nextCursor || !batch.length) break;
                cursor = d.nextCursor;
            }

            stats.done = 0;
            stats.total = toFetch.length;
            const q = [...toFetch];
            const existingIds = new Set(stats.recs.map(r => r.id));
            await Promise.all([0, 1, 2, 3].map(async () => {
                for (let m; (m = q.shift());) {
                    const games = await getMatchGames(m.id);
                    if (games.length) {
                        for (const g of games) {
                            const rec = extractGameRec(m, g, mine.teamId);
                            if (rec && !existingIds.has(rec.id)) {
                                existingIds.add(rec.id);
                                stats.recs.push(rec);
                            }
                        }
                        stats.seenMatches.add(m.id);
                    }
                    stats.done++;
                    if (stats.done % 4 === 0) {
                        recomputeVersions(subs);
                        stats.listeners.forEach(fn => fn(false));
                    }
                }
            }));
            recomputeVersions(subs);
            stats.at = Date.now();
            saveStats();
            return stats;
        })().catch(() => stats).finally(() => {
            stats.busy = null;
            stats.listeners.forEach(fn => fn(true));
        });
        return stats.busy;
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

    function vsRecs(oppId, list) {
        const all = list || stats.recs;
        const now = Date.now();
        let rs = all.filter(r => r.opp === oppId && (stats.main == null || r.ver === stats.main) && now - r.t < H2H_WINDOW);
        const theirs = Math.max(-1, ...rs.map(r => r.oppVer ?? -1));
        if (theirs >= 0) rs = rs.filter(r => r.oppVer === theirs);
        return rs;
    }

    function statsScope(recs) {
        const sc = settings.statsScope || 'latest';
        let out = recs;
        if (settings.statsKind && settings.statsKind !== 'all') out = out.filter(r => r.kind === settings.statsKind);
        if (sc === 'latest' && stats.main != null) out = out.filter(r => r.ver === stats.main);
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
        return pool.every(m => have.has(m));
    }

    // ---------------------------------------------------------------- Quick Challenge actions
    async function sendQuickChallenge(oppId, oppName, { mode = 'random', mapNames = null, sourceMatchId = null, btn = null } = {}) {
        if (!oppId) return;
        if (btn) btn.disabled = true;
        try {
            let chosen = mapNames;
            if (!chosen && mode === 'least') {
                const pool = await getMapsPool();
                if (pool.length) chosen = leastDataMaps(oppId, pool, GAMES_PER_MATCH);
            }
            const payload = { opponentTeamId: oppId };
            if (sourceMatchId) payload.sourceMatchId = sourceMatchId;
            if (chosen?.length) payload.mapNames = chosen;
            const res = await rpc('createChallenge', payload, { method: 'POST' });
            if (res?.error) {
                toast(res.error, { kind: 'err' });
            } else if (res?.matchId) {
                const label = mode === 'least'
                    ? `Least-data (${chosen?.length || GAMES_PER_MATCH} maps) vs ${oppName || 'opponent'}`
                    : mode === 'rematch'
                        ? `Rematch (${chosen?.length || GAMES_PER_MATCH} same maps) vs ${oppName || 'opponent'}`
                        : `Quick unrated vs ${oppName || 'opponent'}`;
                toast(label, { href: `/match/${res.matchId}`, linkText: 'open match' });
            } else {
                toast('Challenge sent');
            }
        } catch (err) {
            toast('Challenge failed: ' + (err?.message || 'error'), { kind: 'err' });
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ---------------------------------------------------------------- Run folding & Match row rendering
    const isUnrated = m => m.rated === false || m.triggeredBy === 'unrated';
    const matchPairKey = m => [m.teamAId || '', m.teamBId || ''].sort().join('|');

    function foldRuns(matches) {
        const out = [];
        for (const m of matches) {
            const prev = out[out.length - 1];
            const prevLast = prev?.matches[prev.matches.length - 1];
            const canFold = prev
                && isUnrated(m) && isUnrated(prevLast)
                && m.status === 'complete' && prevLast.status === 'complete'
                && matchPairKey(m) === matchPairKey(prevLast)
                && Math.abs(parseTs(prevLast.completedAt || prevLast.createdAt) - parseTs(m.completedAt || m.createdAt)) < 2 * 36e5;
            if (canFold) prev.matches.push(m);
            else out.push({ matches: [m] });
        }
        return out;
    }

    function orientMatch(m, focusTeamId, myTeamId) {
        const leftTarget = focusTeamId || (settings.myTeamLeft ? myTeamId : null);
        const flip = leftTarget && m.teamBId === leftTarget && m.teamAId !== leftTarget;
        const sideA = {
            id: flip ? m.teamBId : m.teamAId,
            name: flip ? m.teamBName : m.teamAName,
            ver: flip ? m.teamBVersion : m.teamAVersion,
            score: flip ? (m.scoreB ?? 0) : (m.scoreA ?? 0),
            rating: flip ? (m.ratingBBefore ?? m.teamBRating) : (m.ratingABefore ?? m.teamARating),
            matchesPlayed: flip ? m.teamBMatchesPlayed : m.teamAMatchesPlayed,
            delta: flip ? m.eloDeltaB : m.eloDeltaA,
        };
        const sideB = {
            id: flip ? m.teamAId : m.teamBId,
            name: flip ? m.teamAName : m.teamBName,
            ver: flip ? m.teamAVersion : m.teamBVersion,
            score: flip ? (m.scoreA ?? 0) : (m.scoreB ?? 0),
            rating: flip ? (m.ratingABefore ?? m.teamARating) : (m.ratingBBefore ?? m.teamBRating),
            matchesPlayed: flip ? m.teamAMatchesPlayed : m.teamBMatchesPlayed,
            delta: flip ? m.eloDeltaA : m.eloDeltaB,
        };
        return [sideA, sideB];
    }

    function renderMatchRow(m, ctx, runInfo = null) {
        const [A, B] = orientMatch(m, ctx.focusTeamId, ctx.myTeamId);
        const unrated = isUnrated(m);
        const complete = m.status === 'complete';
        const aWon = complete && (m.winnerId ? m.winnerId === A.id : A.score > B.score);
        const bWon = complete && (m.winnerId ? m.winnerId === B.id : B.score > A.score);
        const refTeam = ctx.focusTeamId || ctx.myTeamId;
        const involvesRef = refTeam && (A.id === refTeam || B.id === refTeam);
        const refWon = involvesRef && ((A.id === refTeam && aWon) || (B.id === refTeam && bWon));
        const refLost = involvesRef && ((A.id === refTeam && bWon) || (B.id === refTeam && aWon));

        let tint = '';
        if (complete) {
            if (settings.colorByRating && !unrated && involvesRef) {
                const refDelta = A.id === refTeam ? A.delta : B.delta;
                if (refDelta != null) tint = refDelta >= 0 ? 'fpt-win' : 'fpt-loss';
            } else if (refWon) tint = 'fpt-win';
            else if (refLost) tint = 'fpt-loss';
        }

        const rA = A.rating ?? ctx.ladderMap?.get(A.id)?.rating ?? null;
        const rB = B.rating ?? ctx.ladderMap?.get(B.id)?.rating ?? null;
        const mpA = A.matchesPlayed ?? ctx.ladderMap?.get(A.id)?.matchesPlayed ?? null;
        const mpB = B.matchesPlayed ?? ctx.ladderMap?.get(B.id)?.matchesPlayed ?? null;

        const fmtDelta = (d, won, lost) => {
            if (unrated || !complete) return h('span', { class: 'fpt-d' });
            if (d != null) {
                const v = Math.round(d);
                return h('span', { class: `fpt-d ${v >= 0 ? 'pos' : 'neg'}` }, `${v >= 0 ? '+' : ''}${v}`);
            }
            return h('span', { class: `fpt-d ${won ? 'pos' : lost ? 'neg' : ''}` }, won ? '+?' : lost ? '-?' : '');
        };

        const teamLink = (s, won, alignRight) => {
            const isOwn = ctx.myTeamId && s.id === ctx.myTeamId;
            const verEl = s.ver != null ? h('span', { class: 'fpt-ver' }, `v${s.ver}`) : null;
            const ratEl = rA != null || rB != null
                ? h('span', {
                    class: 'fpt-rat',
                    style: `color:${rankColor(s === A ? rA : rB, s === A ? mpA : mpB)}`,
                }, (s === A ? rA : rB) > 0 ? Math.round(s === A ? rA : rB) : '—')
                : null;
            const nmEl = h('a', {
                class: `fpt-tnm${won ? ' w' : ''}${isOwn ? ' own' : ''}`,
                href: s.id ? `/team/${s.id}` : '#',
                onclick: e => { e.stopPropagation(); if (s.id) spaNav(`/team/${s.id}`, e); },
                title: s.name || '',
            }, s.name || 'Unknown');
            return h('div', { class: `fpt-side ${alignRight ? 'r' : 'l'}` },
                alignRight ? [verEl, nmEl, ratEl] : [ratEl, nmEl, verEl]);
        };

        const scoreText = m.status === 'error' ? 'ERR'
            : complete || m.status === 'running' ? `${A.score}-${B.score}`
                : m.status === 'queued' ? 'Q' : 'vs';

        const meta = h('div', { class: 'fpt-meta' },
            runInfo ? h('span', { class: 'fpt-tag fpt-tag-run' }, `${runInfo.count}× ${runInfo.open ? '▾' : '▸'}`) : null,
            !runInfo && unrated ? h('span', { class: 'fpt-tag' }, 'U') : null,
            !complete ? h('span', { class: 'fpt-tag fpt-tag-live' }, m.status) : null,
            h('span', { class: 'fpt-time' }, relTime(m.completedAt || m.createdAt)),
        );

        const row = h(runInfo ? 'div' : 'a', {
            class: `fpt-mrow ${tint}${runInfo ? ' is-run' : ''}`,
            href: runInfo ? null : `/match/${m.id}`,
            title: runInfo?.title || `${A.name} vs ${B.name} · ${unrated ? 'Unrated' : 'Rated'}`,
            onclick: e => {
                if (runInfo) runInfo.onToggle();
                else spaNav(`/match/${m.id}`, e);
            },
        },
            teamLink(A, aWon, true),
            fmtDelta(A.delta, aWon, bWon),
            h('span', { class: `fpt-sc${m.status === 'error' ? ' err' : ''}` }, scoreText),
            fmtDelta(B.delta, bWon, aWon),
            teamLink(B, bWon, false),
            meta,
        );
        return row;
    }

    function renderRun(runMatches, ctx, open, onToggle) {
        const newest = runMatches[0];
        const aId = newest.teamAId, bId = newest.teamBId;
        let mapsA = 0, mapsB = 0, winsA = 0, winsB = 0;
        for (const m of runMatches) {
            const flip = m.teamAId !== aId;
            const sa = flip ? (m.scoreB ?? 0) : (m.scoreA ?? 0);
            const sb = flip ? (m.scoreA ?? 0) : (m.scoreB ?? 0);
            mapsA += sa; mapsB += sb;
            if (m.winnerId === aId || (!m.winnerId && sa > sb)) winsA++;
            else if (m.winnerId === bId || (!m.winnerId && sb > sa)) winsB++;
        }
        const pseudo = {
            ...newest,
            scoreA: mapsA,
            scoreB: mapsB,
            winnerId: mapsA > mapsB ? aId : mapsB > mapsA ? bId : null,
            eloDeltaA: null,
            eloDeltaB: null,
        };
        const title = `${runMatches.length} unrated matches · ${newest.teamAName} ${mapsA}-${mapsB} ${newest.teamBName} · series ${winsA}-${winsB}`;
        const head = renderMatchRow(pseudo, ctx, { count: runMatches.length, open, onToggle, title });
        if (!open) return [head];
        return [head, h('div', { class: 'fpt-runkids' }, runMatches.map(m => renderMatchRow(m, ctx)))];
    }

    function syncSwitchLabels() {
        document.querySelectorAll('.fpt-switch').forEach(b => {
            b.textContent = settings.enabled ? 'original view' : 'enhanced view';
        });
    }

    function createCompactSwitch(extraClass = '') {
        return h('button', {
            type: 'button',
            class: `fpt-btn fpt-switch ${extraClass}`.trim(),
            title: 'Switch between secret pantheon tech view and stock Florent view',
            onclick: () => {
                settings.enabled = !settings.enabled;
                saveSettings();
                syncSwitchLabels();
                unmountAll();
                queueRoute();
            },
        }, settings.enabled ? 'original view' : 'enhanced view');
    }

    // ---------------------------------------------------------------- Ladder enhancement (/ladder)
    let ladderHook = null;
    function enhanceLadder() {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        const h1 = main && [...main.querySelectorAll('h1')].find(el => el.textContent.trim() === 'Ladder');
        if (!h1) return;

        // Place original/enhanced switch in ladder header
        const headWrap = h1.parentElement;
        if (headWrap && !headWrap.querySelector('.fpt-ladder-switch')) {
            headWrap.classList.add('fpt-head-flex');
            headWrap.append(createCompactSwitch('fpt-ladder-switch'));
        }
        syncSwitchLabels();
        if (!settings.enabled) {
            cleanupLadder();
            return;
        }

        const table = main.querySelector('table');
        if (!table) return;
        table.classList.add('fpt-ladder-tbl');

        const theadRow = table.querySelector('thead tr');
        if (theadRow && !theadRow.querySelector('.fpt-th-vs-hdr')) {
            const thH = h('th', { class: 'fpt-th-vs-hdr', title: 'Map-normalized win rate vs team (last 7d, active bot)' }, 'vs');
            const last = theadRow.lastElementChild;
            if (last && last.classList.contains('fpt-act-hdr')) {
                last.before(thH);
            } else {
                theadRow.append(thH);
            }
        }
        if (theadRow && !theadRow.querySelector('.fpt-act-hdr')) {
            const thA = h('th', { class: 'fpt-act-hdr' }, h('span', { class: 'fpt-act-t', title: 'Quick unrated / least-data vs team' }, '⚡'));
            theadRow.append(thA);
        }

        const nameToTeam = new Map();
        let myTeamId = null;
        let pool = [];

        const paintRows = () => {
            if (!settings.enabled || !table.isConnected) return;
            const tbody = table.querySelector('tbody');
            if (!tbody) return;
            const rows = [...tbody.querySelectorAll('tr')];
            const searchVal = main.querySelector('input[placeholder*="Search"]')?.value?.trim() || '';
            const hasActiveFilter = !!searchVal || rows.some((tr, i) => {
                const raw = [...tr.cells[0].childNodes].find(n => n.nodeType === 3)?.textContent?.trim();
                const num = Number(raw);
                return Number.isFinite(num) && num > 0 && num !== i + 1;
            });

            rows.forEach((tr, idx) => {
                const tds = tr.children;
                if (tds.length < 4) return;
                // Identify team from /team/<id> link inside the team column
                const teamLink = tr.querySelector('a[href^="/team/"]');
                const teamId = teamLink?.getAttribute('href')?.match(/^\/team\/([^/?#]+)/)?.[1] || null;
                if (!teamId) return;
                const teamName = teamLink.textContent?.trim() || nameToTeam.get(teamId)?.teamName || '';
                const isOwn = myTeamId && teamId === myTeamId;

                // 1) First cell: append category rank (only when filtered & overall rank differs) + vs pill without touching React's rank text node
                const td0 = tds[0];
                const rawRank = Number([...td0.childNodes].find(n => n.nodeType === 3)?.textContent?.trim());
                const showCatRank = hasActiveFilter && (!Number.isFinite(rawRank) || rawRank !== idx + 1);
                let catBadge = td0.querySelector('.fpt-cat-rank');
                if (showCatRank) {
                    if (!catBadge) {
                        catBadge = h('span', { class: 'fpt-cat-rank' });
                        td0.insertBefore(catBadge, td0.firstChild);
                    }
                    catBadge.textContent = `#${idx + 1}`;
                    td0.classList.add('fpt-is-filtered');
                } else if (catBadge) {
                    catBadge.remove();
                    td0.classList.remove('fpt-is-filtered');
                }

                // vs column: own cell right after the team column
                const vsCol = tds[1];
                let vsEl = vsCol?.querySelector('.fpt-vs-cell');
                if (!vsEl && vsCol) {
                    vsEl = h('span', { class: 'fpt-vs-cell' });
                    vsCol.prepend(vsEl);
                }
                const recs = isOwn ? [] : vsRecs(teamId);
                const mn = recs.length ? mapNormWR(recs) : null;
                if (mn) {
                    vsEl.textContent = pctFit(mn.wr);
                    vsEl.style.color = wrColor(mn.wr);
                    vsEl.title = `${pct(mn.wr)} map-norm (${mn.n}g across ${mn.maps} maps, 7d active bot)\n`
                        + mn.byMap.map(m => `${m.map}: ${pct(m.wr)} (${m.n})`).join('\n');
                } else {
                    vsEl.textContent = isOwn ? '' : '–';
                    vsEl.style.color = '';
                    vsEl.title = isOwn ? '' : 'No recent games on active bot (7d)';
                }

                // 2) Last cell: append quick random + least-data challenge buttons beside native menu
                const tdLast = tds[tds.length - 1];
                let qBox = tdLast.querySelector('.fpt-qchal');
                if (isOwn) {
                    if (qBox) qBox.remove();
                } else {
                    if (!qBox) {
                        const qBtn = h('button', {
                            type: 'button',
                            class: 'fpt-ibtn fpt-qbtn',
                            title: `Quick unrated (${GAMES_PER_MATCH} random maps) vs ${teamName}`,
                            html: QUICK_SVG,
                            onclick: e => {
                                e.stopPropagation();
                                sendQuickChallenge(teamId, teamName, { mode: 'random', btn: qBtn });
                            },
                        });
                        const iBtn = h('button', {
                            type: 'button',
                            class: 'fpt-ibtn fpt-ibtn-info',
                            title: `Least-data unrated (${GAMES_PER_MATCH} least-played maps, 7d) vs ${teamName}`,
                            html: INFO_SVG,
                            onclick: e => {
                                e.stopPropagation();
                                sendQuickChallenge(teamId, teamName, { mode: 'least', btn: iBtn });
                            },
                        });
                        qBox = h('span', { class: 'fpt-qchal' }, qBtn, iBtn);
                        tdLast.classList.add('fpt-act-td');
                        tdLast.insertBefore(qBox, tdLast.firstChild);
                    }
                    const iBtn = qBox.querySelector('.fpt-ibtn-info');
                    if (iBtn) {
                        const covered = hasFullMapCoverage(teamId, pool);
                        iBtn.classList.toggle('is-dim', covered);
                        iBtn.title = covered
                            ? `All ${pool.length} pool maps already played in 7d — click to replay least-played ${GAMES_PER_MATCH}`
                            : `Least-data unrated (${GAMES_PER_MATCH} least-played maps, 7d) vs ${teamName}`;
                    }
                }
            });
        };

        if (ladderHook && ladderHook.table === table) {
            ladderHook.paint();
            return;
        }
        cleanupLadder();

        const onStats = () => paintRows();
        stats.listeners.add(onStats);
        const mo = new MutationObserver(() => paintRows());
        const tbody = table.querySelector('tbody');
        if (tbody) mo.observe(tbody, { childList: true });
        ladderHook = { table, mo, onStats, paint: paintRows };

        Promise.all([getMe(), getLadder(), getMapsPool()]).then(([m, rows, mp]) => {
            myTeamId = m.teamId;
            pool = mp;
            for (const r of rows) nameToTeam.set(r.teamId, r);
            paintRows();
            ensureStats().then(() => paintRows());
        });
    }

    function cleanupLadder() {
        if (ladderHook) {
            ladderHook.mo.disconnect();
            stats.listeners.delete(ladderHook.onStats);
            ladderHook = null;
        }
        document.querySelectorAll('.fpt-ladder-tbl').forEach(t => t.classList.remove('fpt-ladder-tbl'));
        document.querySelectorAll('.fpt-th-vs, .fpt-vs-cell, .fpt-cat-rank, .fpt-qchal').forEach(el => el.remove());
        document.querySelectorAll('.fpt-is-filtered').forEach(el => el.classList.remove('fpt-is-filtered'));
        document.querySelectorAll('.fpt-act-td').forEach(el => el.classList.remove('fpt-act-td'));
    }

    // ---------------------------------------------------------------- Team page enhancement (/team, /team/$teamId)
    let teamHook = null;

    async function fetchTeamGameRecs(teamId, maxMatches = 60) {
        const key = LS + 'teamrecs:' + teamId;
        const cached = loadJSON(key, null);
        if (cached && Date.now() - cached.at < 3 * 60 * 1000 && Array.isArray(cached.recs)) {
            return cached;
        }
        const matches = [];
        let cursor = null;
        for (let p = 0; p < 2 && matches.length < maxMatches; p++) {
            const d = await fetchMatchesHistory({ cursor, limit: 50, teamIdsLeft: [teamId] });
            matches.push(...(d.matches || []));
            if (!d.nextCursor || !(d.matches || []).length) break;
            cursor = d.nextCursor;
        }
        const complete = matches.filter(m => m.status === 'complete').slice(0, maxMatches);
        const recs = [];
        const q = [...complete];
        await Promise.all([0, 1, 2, 3].map(async () => {
            for (let m; (m = q.shift());) {
                const games = await getMatchGames(m.id);
                for (const g of games) {
                    const rec = extractGameRec(m, g, teamId);
                    if (rec) recs.push(rec);
                }
            }
        }));
        recs.sort((a, b) => b.t - a.t);
        const result = { at: Date.now(), recs, matches };
        saveJSON(key, { at: result.at, recs: recs.slice(0, 500) });
        return result;
    }

    function compute7dDelta(history) {
        if (!Array.isArray(history) || history.length < 2) return null;
        const sorted = [...history].sort((a, b) => parseTs(a.createdAt) - parseTs(b.createdAt));
        const latest = sorted[sorted.length - 1];
        const cut = parseTs(latest.createdAt) - 7 * 864e5;
        let base = sorted[0];
        for (const pt of sorted) {
            if (parseTs(pt.createdAt) <= cut) base = pt;
            else break;
        }
        if (base.rating == null || latest.rating == null) return null;
        return Math.round(latest.rating - base.rating);
    }

    function renderTurretCard(teamId, recsState) {
        const body = h('div', { class: 'fpt-card-body' }, h('div', { class: 'fpt-empty' }, 'Loading turret stats…'));
        const winSel = h('select', {
            class: 'fpt-sel',
            onchange: e => { settings.turretWindow = Number(e.target.value); saveSettings(); paint(); },
        }, [5, 50, 500].map(n => {
            const o = h('option', { value: n }, `last ${n} games`);
            if (settings.turretWindow === n) o.selected = true;
            return o;
        }));
        const kindSel = h('select', {
            class: 'fpt-sel',
            onchange: e => { settings.turretKind = e.target.value; saveSettings(); paint(); },
        }, [['all', 'all kinds'], ['rated', 'rated'], ['unrated', 'unrated']].map(([v, l]) => {
            const o = h('option', { value: v }, l);
            if (settings.turretKind === v) o.selected = true;
            return o;
        }));
        const meta = h('span', { class: 'fpt-cnt' });
        const card = h('div', { class: 'fpt-card' },
            h('div', { class: 'fpt-card-head' }, h('h3', {}, 'Turret builds'), meta, h('span', { class: 'fpt-sp' }), winSel, kindSel),
            body,
        );
        function paint() {
            let list = recsState.recs || [];
            if (settings.turretKind !== 'all') list = list.filter(r => r.kind === settings.turretKind);
            list = list.slice(0, settings.turretWindow || 50);
            meta.textContent = list.length ? `${list.length}g` : '';
            if (!list.length) {
                body.replaceChildren(h('div', { class: 'fpt-empty' }, recsState.loading ? 'Loading turret stats…' : 'No turret data in scope.'));
                return;
            }
            const rows = aggregateTurrets(list, 'myT');
            body.replaceChildren(...rows.map(r => h('div', {
                class: 'fpt-turret-row',
                title: `${r.label}: ${Math.round(r.share * 100)}% of turrets (${r.count} total), built in ${Math.round(r.gameRate * 100)}% of games (${r.builtGames}/${r.totalGames}), avg ${r.avgPerGame.toFixed(1)}/game`,
            },
                h('img', { src: `/images/units/${r.type}-orange.png`, alt: r.label, class: 'fpt-ticon' }),
                h('span', { class: 'fpt-tname' }, r.label),
                h('span', { class: 'fpt-bar-track' }, h('i', { style: `width:${Math.round(r.share * 100)}%;background:var(--florent-orange, #f97316)` })),
                h('span', { class: 'fpt-tshare' }, `${Math.round(r.share * 100)}%`),
                h('span', { class: 'fpt-tavg' }, `${r.avgPerGame.toFixed(1)}/g`),
                h('span', { class: 'fpt-twr', style: r.wr != null ? `color:${wrColor(r.wr)}` : '' }, r.wr != null ? pct(r.wr) : '–'),
            )));
        }
        return { el: card, paint };
    }

    function renderTeamMapCard(teamId, teamName, isOwn, recsState) {
        const body = h('div', { class: 'fpt-card-body' }, h('div', { class: 'fpt-empty' }, 'Loading…'));
        const meta = h('span', { class: 'fpt-cnt' });
        const titleEl = h('h3', {}, isOwn ? 'Win rate by map' : `Us vs ${teamName} by map · 7d`);
        const card = h('div', { class: 'fpt-card' },
            h('div', { class: 'fpt-card-head' }, titleEl, meta),
            body,
        );
        function paint() {
            if (isOwn) {
                const list = statsScope(stats.recs);
                const byMap = groupBy(list, r => [r.map]);
                const rows = [...byMap].map(([map, rs]) => ({ map, s: normWR(rs) })).filter(x => x.s).sort((a, b) => a.s.wr - b.s.wr || b.s.n - a.s.n);
                meta.textContent = list.length ? `${rows.length} maps · ${list.length}g` : '';
                if (!rows.length) {
                    body.replaceChildren(h('div', { class: 'fpt-empty' }, stats.busy ? 'Loading…' : 'No map data yet.'));
                    return;
                }
                body.replaceChildren(...rows.map(({ map, s }) => renderStatBar(map, s)));
            } else {
                const rs = vsRecs(teamId);
                const mn = mapNormWR(rs);
                const verTag = stats.main != null ? ` v${stats.main}` : '';
                titleEl.textContent = `Us${verTag} vs ${teamName} · 7d`;
                meta.textContent = mn ? `${pct(mn.wr)} norm · ${mn.n}g` : '';
                if (!mn) {
                    // Fallback to team's overall map WR from recsState
                    const byMap = groupBy(recsState.recs || [], r => [r.map]);
                    const rows = [...byMap].map(([map, list]) => ({ map, s: normWR(list) })).filter(x => x.s).sort((a, b) => a.s.wr - b.s.wr);
                    if (rows.length) {
                        titleEl.textContent = `${teamName} win rate by map`;
                        meta.textContent = `${rows.length} maps`;
                        body.replaceChildren(...rows.map(({ map, s }) => renderStatBar(map, s)));
                        return;
                    }
                    body.replaceChildren(h('div', { class: 'fpt-empty' }, recsState.loading ? 'Loading…' : 'No recent head-to-head games.'));
                    return;
                }
                body.replaceChildren(...mn.byMap.map(m => renderStatBar(m.map, { wr: m.wr, n: m.n })));
            }
        }
        return { el: card, paint };
    }

    function renderMatchupsCard(teamId, teamName, matchesRef, ladderMapRef) {
        const body = h('div', { class: 'fpt-card-body' }, h('div', { class: 'fpt-empty' }, 'Loading…'));
        const spanSel = h('select', {
            class: 'fpt-sel',
            onchange: e => { settings.matchupSpan = e.target.value; saveSettings(); paint(); },
        }, Object.keys(WINDOWS).map(k => {
            const o = h('option', { value: k }, k);
            if (settings.matchupSpan === k) o.selected = true;
            return o;
        }));
        const sortSel = h('select', {
            class: 'fpt-sel',
            onchange: e => { settings.matchupSort = e.target.value; saveSettings(); paint(); },
        }, [['rank', 'by rank'], ['wr', 'by wr'], ['games', 'by games']].map(([v, l]) => {
            const o = h('option', { value: v }, l);
            if (settings.matchupSort === v) o.selected = true;
            return o;
        }));
        const card = h('div', { class: 'fpt-card' },
            h('div', { class: 'fpt-card-head' }, h('h3', {}, `${teamName} matchups`), h('span', { class: 'fpt-sp' }), spanSel, sortSel),
            body,
        );
        function paint() {
            const spanMs = WINDOWS[settings.matchupSpan] || WINDOWS['24h'];
            const cut = Date.now() - spanMs;
            const byOpp = new Map();
            for (const m of matchesRef.list || []) {
                if (m.status !== 'complete') continue;
                const ts = parseTs(m.completedAt || m.createdAt);
                if (ts < cut) continue;
                const isA = m.teamAId === teamId;
                const oppId = isA ? m.teamBId : m.teamAId;
                const oppName = isA ? m.teamBName : m.teamAName;
                if (!oppId) continue;
                const myS = isA ? (m.scoreA ?? 0) : (m.scoreB ?? 0);
                const opS = isA ? (m.scoreB ?? 0) : (m.scoreA ?? 0);
                const cur = byOpp.get(oppId) || { id: oppId, name: oppName, w: 0, l: 0, mw: 0, ml: 0 };
                cur.w += myS; cur.l += opS;
                if (m.winnerId === teamId || (!m.winnerId && myS > opS)) cur.mw++;
                else if (m.winnerId === oppId || (!m.winnerId && opS > myS)) cur.ml++;
                byOpp.set(oppId, cur);
            }
            const lmap = ladderMapRef.map || new Map();
            const rows = [...byOpp.values()].map(x => ({
                ...x,
                n: x.w + x.l,
                wr: (x.w + x.l) ? x.w / (x.w + x.l) : 0,
                rank: lmap.get(x.id)?.rank ?? 9999,
                rating: lmap.get(x.id)?.rating ?? null,
            })).filter(x => x.n > 0);
            if (settings.matchupSort === 'wr') rows.sort((a, b) => a.wr - b.wr || b.n - a.n);
            else if (settings.matchupSort === 'games') rows.sort((a, b) => b.n - a.n || a.rank - b.rank);
            else rows.sort((a, b) => a.rank - b.rank || b.n - a.n);

            if (!rows.length) {
                body.replaceChildren(h('div', { class: 'fpt-empty' }, `No matches in last ${settings.matchupSpan}.`));
                return;
            }
            body.replaceChildren(...rows.slice(0, 14).map(r => h('a', {
                class: 'fpt-mu-row',
                href: `/team/${r.id}`,
                onclick: e => spaNav(`/team/${r.id}`, e),
                title: `${r.name}: ${r.w}-${r.l} games (${r.mw}-${r.ml} matches)`,
            },
                h('span', { class: 'fpt-mu-rk' }, r.rank < 9999 ? `#${r.rank}` : '–'),
                h('span', { class: 'fpt-mu-nm' }, r.name),
                h('span', { class: 'fpt-bar-track' }, h('i', { style: `width:${Math.round(r.wr * 100)}%;background:${wrColor(r.wr)}` })),
                h('span', { class: 'fpt-mu-wr', style: `color:${wrColor(r.wr)}` }, pct(r.wr)),
                h('span', { class: 'fpt-mu-sc' }, `${r.w}-${r.l}`),
            )));
        }
        return { el: card, paint };
    }

    function renderStatBar(label, s, { extra = null, href = null, icon = null } = {}) {
        const tag = href ? 'a' : 'div';
        return h(tag, {
            class: `fpt-sbar${href ? ' is-link' : ''}`,
            href,
            onclick: href ? e => spaNav(href, e) : null,
            title: `${label}: ${pct(s.wr)} (${s.n}g${s.opps ? `, ${s.opps} opps` : ''}${s.raw != null ? `, raw ${pct(s.raw)}` : ''})`,
        },
            icon ? h('img', { src: icon, alt: '', class: 'fpt-sicon' }) : null,
            h('span', { class: 'lb' }, label),
            h('span', { class: 'tr' }, h('i', { style: `width:${Math.round(s.wr * 100)}%;background:${wrColor(s.wr)}` })),
            h('b', { style: `color:${wrColor(s.wr)}` }, pct(s.wr)),
            h('small', {}, extra ?? `${s.n}g`),
        );
    }

    function createEnhancedMatchList({ title, focusTeamId, myTeamId, loader, ladderMapRef, emptyText = 'No matches yet.', showToolbar = true, size = 'tall', filterFn = null }) {
        const state = { matches: [], nextCursor: null, loading: false, dead: false, openRuns: new Set() };
        const countEl = h('span', { class: 'fpt-cnt' });
        const listEl = h('div', { class: `fpt-mlist ${size}` }, h('div', { class: 'fpt-empty' }, 'Loading…'));
        const moreBtn = h('button', {
            type: 'button',
            class: 'fpt-btn fpt-more',
            style: 'display:none',
            onclick: () => load(true),
        }, 'Load more');

        const controls = showToolbar ? h('div', { class: 'fpt-mctl' },
            h('button', {
                type: 'button',
                class: `fpt-pill${settings.foldRuns ? ' on' : ''}`,
                title: 'Fold consecutive unrated matches against the same opponent',
                onclick: e => {
                    settings.foldRuns = !settings.foldRuns; saveSettings();
                    e.currentTarget.classList.toggle('on', settings.foldRuns);
                    paint();
                },
            }, 'fold runs'),
            h('button', {
                type: 'button',
                class: `fpt-pill${settings.colorByRating ? ' on' : ''}`,
                title: 'Tint rows by Elo gain/loss instead of match win/loss',
                onclick: e => {
                    settings.colorByRating = !settings.colorByRating; saveSettings();
                    e.currentTarget.classList.toggle('on', settings.colorByRating);
                    e.currentTarget.textContent = settings.colorByRating ? 'color: elo' : 'color: result';
                    paint();
                },
            }, settings.colorByRating ? 'color: elo' : 'color: result'),
            !focusTeamId ? h('button', {
                type: 'button',
                class: `fpt-pill${settings.myTeamLeft ? ' on' : ''}`,
                title: 'Keep your team on the left side of match rows',
                onclick: e => {
                    settings.myTeamLeft = !settings.myTeamLeft; saveSettings();
                    e.currentTarget.classList.toggle('on', settings.myTeamLeft);
                    paint();
                },
            }, 'my team left') : null,
        ) : null;

        const block = h('div', { class: 'fpt-mblock' },
            title || controls
                ? h('div', { class: 'fpt-listhead' }, title ? h('h2', {}, title) : null, title ? countEl : null, h('span', { class: 'fpt-sp' }), controls)
                : null,
            listEl,
            moreBtn,
        );

        function paint() {
            const ctx = { focusTeamId, myTeamId, ladderMap: ladderMapRef?.map || null };
            const rows = filterFn ? state.matches.filter(filterFn) : state.matches;
            const els = settings.foldRuns
                ? foldRuns(rows).flatMap(r => {
                    if (r.matches.length < 2) return [renderMatchRow(r.matches[0], ctx)];
                    const rk = r.matches[r.matches.length - 1].id;
                    return renderRun(r.matches, ctx, state.openRuns.has(rk), () => {
                        state.openRuns.has(rk) ? state.openRuns.delete(rk) : state.openRuns.add(rk);
                        paint();
                    });
                })
                : rows.map(m => renderMatchRow(m, ctx));
            listEl.replaceChildren(...(els.length ? els : [h('div', { class: 'fpt-empty' }, state.loading ? 'Loading…' : emptyText)]));
            countEl.textContent = rows.length ? `${rows.length}${state.nextCursor ? '+' : ''}` : '';
            moreBtn.style.display = state.nextCursor ? '' : 'none';
            moreBtn.disabled = state.loading;
            moreBtn.textContent = state.loading ? 'Loading…' : 'Load more';
        }

        async function load(append = false) {
            if (state.loading || state.dead) return;
            state.loading = true;
            paint();
            try {
                const res = await loader(append ? state.nextCursor : null);
                if (state.dead) return;
                const fresh = res.matches || [];
                if (append) {
                    const seen = new Set(state.matches.map(x => x.id));
                    state.matches.push(...fresh.filter(x => !seen.has(x.id)));
                } else {
                    state.matches = fresh;
                }
                state.nextCursor = res.nextCursor ?? null;
            } catch (err) {
                if (!state.matches.length) {
                    listEl.replaceChildren(h('div', { class: 'fpt-empty' }, 'Could not load matches (' + (err?.message || 'error') + ')'));
                }
            } finally {
                state.loading = false;
            }
            paint();
        }

        return { el: block, state, load, paint, destroy() { state.dead = true; } };
    }

    function enhanceTeam(teamIdFromUrl) {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        if (!main) return;
        const h1 = main.querySelector('h1');
        if (!h1 || h1.textContent.trim() === 'Team not found') return;

        // Place original/enhanced switch next to Share button in header
        const headerRow = h1.parentElement;
        if (headerRow && !headerRow.querySelector('.fpt-team-switch')) {
            headerRow.classList.add('fpt-team-headrow');
            const shareBtn = headerRow.querySelector('button');
            const sw = createCompactSwitch('fpt-team-switch');
            if (shareBtn) {
                shareBtn.parentElement.insertBefore(sw, shareBtn);
                sw.style.marginLeft = 'auto';
                sw.style.marginRight = '6px';
            } else {
                headerRow.append(sw);
            }
        }
        syncSwitchLabels();

        if (!settings.enabled) {
            cleanupTeam();
            return;
        }

        // Find Overview grid (`lg:grid-cols-[1fr_1fr]`). If user clicked Settings tab, this grid doesn't exist -> do nothing!
        const overviewGrid = [...main.querySelectorAll('div')].find(d =>
            d.className && typeof d.className === 'string' && d.className.includes('lg:grid-cols-[1fr_1fr]'));
        if (!overviewGrid || overviewGrid.children.length < 2) return;

        const leftCol = overviewGrid.children[0];
        const rightCol = overviewGrid.children[1];

        const key = teamIdFromUrl || 'my-team';
        if (teamHook && teamHook.key === key && teamHook.grid === overviewGrid) return;
        cleanupTeam();

        // Hide native "Most used turret" card (3rd child of leftCol if its heading is "Most used turret")
        const hiddenNative = [];
        for (const ch of [...leftCol.children]) {
            if (/Most used turret/i.test(ch.textContent || '')) {
                ch.classList.add('fpt-hide-native');
                hiddenNative.push(ch);
            }
        }
        // Hide native Match History children in rightCol
        for (const ch of [...rightCol.children]) {
            if (!ch.classList.contains('fpt-team-right')) {
                ch.classList.add('fpt-hide-native');
                hiddenNative.push(ch);
            }
        }

        const leftExtra = h('div', { class: 'fpt-team-left' });
        const rightExtra = h('div', { class: 'fpt-team-right' });
        leftCol.append(leftExtra);
        rightCol.append(rightExtra);

        let dead = false;
        const destroyFns = [];
        const ladderMapRef = { map: null };
        const recsState = { recs: [], loading: true };
        const matchesRef = { list: [] };

        teamHook = {
            key,
            grid: overviewGrid,
            destroy() {
                dead = true;
                destroyFns.forEach(fn => { try { fn(); } catch { } });
                leftExtra.remove();
                rightExtra.remove();
                hiddenNative.forEach(el => el.classList.remove('fpt-hide-native'));
                document.querySelectorAll('.fpt-delta7, .fpt-team-qchal').forEach(el => el.remove());
            },
        };

        (async () => {
            const [mine, lmap, pool] = await Promise.all([getMe(), getLadderMap(), getMapsPool()]);
            if (dead) return;
            ladderMapRef.map = lmap;
            const teamId = teamIdFromUrl || mine.teamId;
            if (!teamId) return;
            const isOwn = mine.teamId && teamId === mine.teamId;

            const profile = await rpc('teamProfile', { teamId }).catch(() => null);
            if (dead) return;
            const teamName = profile?.team?.name || lmap.get(teamId)?.teamName || h1.childNodes[0]?.textContent?.trim() || 'Team';

            // 1) 7d rating delta badge in header
            const d7 = compute7dDelta(profile?.ratingHistory);
            if (d7 != null && !h1.querySelector('.fpt-delta7')) {
                h1.append(h('span', {
                    class: `fpt-delta7 ${d7 >= 0 ? 'pos' : 'neg'}`,
                    title: '7-day Elo change',
                }, `${d7 >= 0 ? '+' : ''}${d7} 7d`));
            }

            // 2) Quick unrated + Least-data buttons next to native Unrated Challenge button on opponent pages
            if (!isOwn && mine.teamId) {
                const chalLink = main.querySelector('a[href^="/challenge"]');
                const chalWrap = chalLink?.parentElement;
                if (chalWrap && !chalWrap.querySelector('.fpt-team-qchal')) {
                    const qBtn = h('button', {
                        type: 'button',
                        class: 'fpt-btn fpt-btn-ic',
                        title: `Quick unrated (${GAMES_PER_MATCH} random maps) vs ${teamName}`,
                        onclick: () => sendQuickChallenge(teamId, teamName, { mode: 'random', btn: qBtn }),
                    }, h('span', { class: 'fpt-ic', html: QUICK_SVG }), 'Quick 7');
                    const iBtn = h('button', {
                        type: 'button',
                        class: `fpt-btn fpt-btn-ic${hasFullMapCoverage(teamId, pool) ? ' is-dim' : ''}`,
                        title: `Least-data unrated (${GAMES_PER_MATCH} least-played maps, 7d) vs ${teamName}`,
                        onclick: () => sendQuickChallenge(teamId, teamName, { mode: 'least', btn: iBtn }),
                    }, h('span', { class: 'fpt-ic', html: INFO_SVG }), 'Least-data 7');
                    const strip = h('span', { class: 'fpt-team-qchal' }, qBtn, iBtn);
                    chalWrap.classList.add('fpt-chal-row');
                    chalWrap.append(strip);
                }
            }

            // 3) Left column cards: Turret builds, Win rate by map, Team matchups
            const turretCard = renderTurretCard(teamId, recsState);
            const mapCard = renderTeamMapCard(teamId, teamName, isOwn, recsState);
            const muCard = renderMatchupsCard(teamId, teamName, matchesRef, ladderMapRef);
            leftExtra.append(turretCard.el, mapCard.el, muCard.el);

            const onStats = () => mapCard.paint();
            stats.listeners.add(onStats);
            destroyFns.push(() => stats.listeners.delete(onStats));

            // 4) Right column: Matches of interest (on opponent pages), Live matches, Enhanced Match History
            if (!isOwn && mine.teamId) {
                const h2hList = createEnhancedMatchList({
                    title: 'Matches of interest',
                    focusTeamId: mine.teamId,
                    myTeamId: mine.teamId,
                    ladderMapRef,
                    size: 'short',
                    showToolbar: false,
                    emptyText: `No matches between your team and ${teamName} yet.`,
                    loader: cursor => fetchMatchesHistory({
                        cursor,
                        limit: 25,
                        teamIdsLeft: [mine.teamId],
                        teamIdsRight: [teamId],
                    }),
                });
                rightExtra.append(h2hList.el);
                destroyFns.push(() => h2hList.destroy());
                h2hList.load(false);
            }

            // Active / live matches involving this team
            const liveWrap = h('div', { class: 'fpt-live-wrap' });
            rightExtra.append(liveWrap);
            rpc('matchesActive').then(active => {
                if (dead || !Array.isArray(active)) return;
                const mineActive = active.filter(m => m.teamAId === teamId || m.teamBId === teamId);
                if (!mineActive.length) return;
                const ctx = { focusTeamId: teamId, myTeamId: mine.teamId, ladderMap: ladderMapRef.map };
                liveWrap.append(h('div', { class: 'fpt-mblock' },
                    h('div', { class: 'fpt-listhead' }, h('h2', {}, 'Live'), h('span', { class: 'fpt-cnt' }, `${mineActive.length}`)),
                    h('div', { class: 'fpt-mlist short' }, mineActive.map(m => renderMatchRow(m, ctx))),
                ));
            }).catch(() => { });

            // Main enhanced match history
            const histList = createEnhancedMatchList({
                title: 'Match History',
                focusTeamId: teamId,
                myTeamId: mine.teamId,
                ladderMapRef,
                size: 'tall',
                loader: async cursor => {
                    const res = await fetchMatchesHistory({ cursor, limit: 50, teamIdsLeft: [teamId] });
                    if (!cursor) {
                        matchesRef.list = res.matches || [];
                        muCard.paint();
                    } else {
                        matchesRef.list = [...matchesRef.list, ...(res.matches || [])];
                        muCard.paint();
                    }
                    return res;
                },
            });
            rightExtra.append(histList.el);
            destroyFns.push(() => histList.destroy());
            histList.load(false);

            // Background load per-game turret/map data
            ensureStats().then(() => { if (!dead) mapCard.paint(); });
            fetchTeamGameRecs(teamId, 60).then(res => {
                if (dead) return;
                recsState.recs = res.recs || [];
                recsState.loading = false;
                if (res.matches?.length && !matchesRef.list.length) {
                    matchesRef.list = res.matches;
                    muCard.paint();
                }
                turretCard.paint();
                mapCard.paint();
            }).catch(() => {
                if (!dead) { recsState.loading = false; turretCard.paint(); mapCard.paint(); }
            });
        })();
    }

    function cleanupTeam() {
        if (teamHook) {
            teamHook.destroy();
            teamHook = null;
        }
    }

    // ---------------------------------------------------------------- Matches page enhancement (/matches)
    let matchesHook = null;

    function parseMatchesSearch() {
        const sp = new URLSearchParams(location.search);
        const csv = k => (sp.get(k) || '').split(',').map(s => s.trim()).filter(Boolean);
        return {
            teamIdsLeft: csv('teamIdsLeft'),
            teamIdsRight: csv('teamIdsRight'),
            myTeamLeft: sp.get('myTeamLeft') === 'true',
            botVersion: sp.get('botVersion') ? Number(sp.get('botVersion')) : null,
            winSide: sp.get('winSide') || null,
            maps: csv('maps'),
            dateFrom: sp.get('dateFrom') ? new Date(sp.get('dateFrom')).toISOString() : null,
            dateTo: sp.get('dateTo') ? new Date(sp.get('dateTo')).toISOString() : null,
            matchType: sp.get('matchType') || 'all',
        };
    }

    function renderStatsPanel(myTeamId, ladderMapRef) {
        const titleEl = h('h2', {}, 'Statistics of interest');
        const statusEl = h('span', { class: 'fpt-cnt' });
        const body = h('div', { class: 'fpt-statbody' }, h('div', { class: 'fpt-empty' }, 'Loading…'));
        const sel = (key, opts, def) => h('select', {
            class: 'fpt-sel',
            onchange: e => { settings[key] = e.target.value; saveSettings(); paint(); },
        }, opts.map(([v, l]) => {
            const o = h('option', { value: v }, l);
            if ((settings[key] || def) === v) o.selected = true;
            return o;
        }));
        const ctl = h('div', { class: 'fpt-statctl' },
            sel('statsScope', [
                ['latest', 'active bot'],
                ['newest', 'newest upload'],
                ['1h', 'last hour'],
                ['3h', 'last 3h'],
                ['12h', 'last 12h'],
                ['24h', 'last 24h'],
                ['7d', 'last 7 days'],
                ['all', 'all loaded'],
            ], 'latest'),
            sel('statsKind', [
                ['all', 'all kinds'],
                ['rated', 'rated'],
                ['unrated', 'unrated'],
            ], 'all'),
        );
        const aside = h('aside', { class: 'fpt-stats-aside' },
            h('div', { class: 'fpt-card' },
                h('div', { class: 'fpt-card-head' }, titleEl, statusEl),
                ctl,
                body,
            ),
        );

        let pairFocus = null; // { teamId, teamName, oppId, oppName, recs }

        function setPairFocus(pf) {
            pairFocus = pf;
            paint();
        }

        function section(heading, rows) {
            return rows.length ? [h('div', { class: 'fpt-ssec' }, heading), ...rows] : [];
        }

        function paint() {
            const isPair = !!pairFocus;
            ctl.style.display = isPair ? 'none' : '';
            titleEl.textContent = isPair ? `${pairFocus.teamName} vs ${pairFocus.oppName}` : 'Statistics of interest';
            const recs = isPair ? (pairFocus.recs || []) : statsScope(stats.recs);
            statusEl.textContent = !isPair && stats.busy
                ? `syncing ${stats.done}/${stats.total || '?'}`
                : recs.length ? `${recs.length}g` : '';

            if (!recs.length) {
                body.replaceChildren(h('div', { class: 'fpt-empty' },
                    !isPair && stats.busy ? 'Loading match games…' : 'No games match this scope.'));
                return;
            }

            const overall = isPair ? mapNormWR(recs) : normWR(recs);
            const parts = [];

            // Hero summary
            parts.push(h('div', { class: 'fpt-shero' },
                h('div', { class: 'fpt-shero-val', style: `color:${wrColor(overall.wr)}` }, pct(overall.wr)),
                h('div', { class: 'fpt-shero-meta' },
                    h('div', { class: 'fpt-shero-lbl' }, isPair ? 'map-normalized WR' : 'normalized WR'),
                    h('div', { class: 'fpt-shero-sub' },
                        `raw ${pct(overall.raw)} · ${overall.n}g`
                        + (!isPair && overall.opps ? ` · ${overall.opps} opps` : '')
                        + (!isPair && stats.main != null && (settings.statsScope === 'latest' || !settings.statsScope) ? ` · v${stats.main}` : '')),
                ),
            ));

            // By map
            const byMap = groupBy(recs, r => [r.map]);
            const mapRows = [...byMap].map(([map, rs]) => {
                const s = isPair ? { wr: rs.reduce((a, r) => a + r.res, 0) / rs.length, n: rs.length } : normWR(rs);
                return { map, s };
            }).filter(x => x.s).sort((a, b) => a.s.wr - b.s.wr || b.s.n - a.s.n);
            parts.push(...section('By map', mapRows.map(({ map, s }) => renderStatBar(map, s))));

            // Vs enemy turret
            const vsT = aggregateTurrets(recs, 'oppT').filter(t => t.builtGames > 0).sort((a, b) => a.wr - b.wr);
            parts.push(...section('Vs enemy turret', vsT.map(t => renderStatBar(t.label, { wr: t.wr, n: t.builtGames }, {
                icon: `/images/units/${t.type}-orange.png`,
                extra: `${t.builtGames}g`,
            }))));

            // With our turret
            const withT = aggregateTurrets(recs, 'myT').filter(t => t.builtGames > 0).sort((a, b) => b.wr - a.wr);
            parts.push(...section(isPair ? `${pairFocus.teamName} turrets` : 'With our turret', withT.map(t => renderStatBar(t.label, { wr: t.wr, n: t.builtGames }, {
                icon: `/images/units/${t.type}-orange.png`,
                extra: `${t.avgPerGame.toFixed(1)}/g`,
            }))));

            // Toughest opponents (only in non-pair mode)
            if (!isPair) {
                const byOpp = groupBy(recs, r => [r.opp]);
                const oppRows = [...byOpp]
                    .map(([oppId, rs]) => ({ oppId, name: rs[0]?.oppName || ladderMapRef.map?.get(oppId)?.teamName || oppId.slice(0, 8), s: mapNormWR(rs) }))
                    .filter(x => x.s && x.s.n >= 3)
                    .sort((a, b) => a.s.wr - b.s.wr || b.s.n - a.s.n)
                    .slice(0, 8);
                parts.push(...section('Toughest opponents', oppRows.map(o => renderStatBar(o.name, o.s, { href: `/team/${o.oppId}` }))));
            }

            // Games summary (avg turns & win/loss end conditions)
            const wonGames = recs.filter(r => r.res === 1);
            const lostGames = recs.filter(r => r.res === 0);
            const avgTurns = arr => {
                const ts = arr.map(r => r.turns).filter(x => x != null && x > 0);
                return ts.length ? Math.round(ts.reduce((a, b) => a + b, 0) / ts.length) : null;
            };
            const topConds = arr => {
                const m = new Map();
                for (const r of arr) if (r.cond) m.set(r.cond, (m.get(r.cond) || 0) + 1);
                return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
                    .map(([c, n]) => `${WIN_COND_LABELS[c] || c} ${Math.round((n / arr.length) * 100)}%`).join(' · ');
            };
            const wt = avgTurns(wonGames), lt = avgTurns(lostGames);
            const gameFacts = [];
            if (wt != null || lt != null) {
                gameFacts.push(h('div', { class: 'fpt-fact' }, h('span', {}, 'Avg turns'), h('b', {}, `${wt ?? '–'}W / ${lt ?? '–'}L`)));
            }
            if (wonGames.length) {
                const wc = topConds(wonGames);
                if (wc) gameFacts.push(h('div', { class: 'fpt-fact' }, h('span', {}, 'Wins by'), h('b', {}, wc)));
            }
            if (lostGames.length) {
                const lc = topConds(lostGames);
                if (lc) gameFacts.push(h('div', { class: 'fpt-fact' }, h('span', {}, 'Losses by'), h('b', {}, lc)));
            }
            parts.push(...section('Games', gameFacts));

            body.replaceChildren(...parts);
        }

        return { el: aside, paint, setPairFocus };
    }

    function enhanceMatches() {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        const h1 = main && [...main.querySelectorAll('h1')].find(el => el.textContent.trim() === 'Matches');
        if (!h1) return;
        const pageContainer = h1.closest('div.max-w-7xl') || h1.parentElement?.parentElement;
        if (!pageContainer) return;

        // Place original/enhanced switch in matches header
        const headWrap = h1.parentElement;
        if (headWrap && !headWrap.querySelector('.fpt-matches-switch')) {
            headWrap.classList.add('fpt-head-flex');
            headWrap.append(createCompactSwitch('fpt-matches-switch'));
        }
        syncSwitchLabels();
        if (!settings.enabled) {
            cleanupMatches();
            return;
        }

        const searchKey = location.search;
        if (matchesHook && matchesHook.container === pageContainer) {
            if (matchesHook.searchKey !== searchKey) {
                matchesHook.searchKey = searchKey;
                matchesHook.onSearchChange();
            }
            matchesHook.hideNativeList();
            return;
        }
        cleanupMatches();

        pageContainer.classList.add('fpt-matches-grid');
        let dead = false;
        const ladderMapRef = { map: null };
        let myTeamId = null;

        // Find History section container (has <h2>History</h2>)
        const historyH2 = [...pageContainer.querySelectorAll('h2')].find(el => el.textContent.trim() === 'History');
        const historySection = historyH2?.parentElement?.parentElement || pageContainer;

        const hiddenEls = new Set();
        const hideNativeList = () => {
            if (!settings.enabled || !historySection.isConnected) return;
            for (const ch of [...historySection.children]) {
                if (ch.classList.contains('fpt-matches-list-wrap')) continue;
                const isNativeList = (ch.className && typeof ch.className === 'string' && ch.className.includes('max-h-[60vh]'))
                    || (ch.tagName === 'BUTTON' && /load more/i.test(ch.textContent || ''))
                    || (ch.tagName === 'P' && /no matches/i.test(ch.textContent || ''));
                if (isNativeList && !ch.classList.contains('fpt-hide-native')) {
                    ch.classList.add('fpt-hide-native');
                    hiddenEls.add(ch);
                }
            }
        };

        const statsPanel = renderStatsPanel(null, ladderMapRef);
        pageContainer.append(statsPanel.el);

        const listWrap = h('div', { class: 'fpt-matches-list-wrap' });
        historySection.append(listWrap);

        let matchListCtrl = null;

        async function syncPairFocus(q) {
            const leftIds = q.myTeamLeft && myTeamId ? [myTeamId] : q.teamIdsLeft;
            const rightIds = q.teamIdsRight;
            if (leftIds.length === 1 && rightIds.length === 1 && leftIds[0] !== rightIds[0]) {
                const aId = leftIds[0], bId = rightIds[0];
                const aName = ladderMapRef.map?.get(aId)?.teamName || 'Team A';
                const bName = ladderMapRef.map?.get(bId)?.teamName || 'Team B';
                // Pull games for this exact pair from cached matches
                const res = await fetchMatchesHistory({
                    limit: 30,
                    teamIdsLeft: [aId],
                    teamIdsRight: [bId],
                    matchTypes: q.matchType === 'all' ? null : [q.matchType],
                    dateFrom: q.dateFrom,
                    dateTo: q.dateTo,
                    maps: q.maps,
                    botVersion: q.botVersion,
                }).catch(() => ({ matches: [] }));
                if (dead) return;
                const recs = [];
                const complete = (res.matches || []).filter(m => m.status === 'complete').slice(0, 20);
                await Promise.all(complete.map(async m => {
                    const games = await getMatchGames(m.id);
                    for (const g of games) {
                        const rec = extractGameRec(m, g, aId);
                        if (rec) recs.push(rec);
                    }
                }));
                if (dead) return;
                statsPanel.setPairFocus({ teamId: aId, teamName: aName, oppId: bId, oppName: bName, recs });
            } else {
                statsPanel.setPairFocus(null);
            }
        }

        function rebuildList() {
            if (matchListCtrl) matchListCtrl.destroy();
            const q = parseMatchesSearch();
            const leftIds = q.myTeamLeft && myTeamId ? [myTeamId] : q.teamIdsLeft;
            const matchTypes = settings.activeBotUnratedOnly
                ? ['unrated']
                : (q.matchType === 'all' ? null : [q.matchType]);
            const botVer = settings.activeBotUnratedOnly && stats.main != null ? stats.main : q.botVersion;

            matchListCtrl = createEnhancedMatchList({
                title: '',
                focusTeamId: leftIds.length === 1 ? leftIds[0] : null,
                myTeamId,
                ladderMapRef,
                size: 'tall',
                emptyText: 'No matches match these filters.',
                loader: cursor => fetchMatchesHistory({
                    cursor,
                    limit: 50,
                    teamIdsLeft: leftIds.length ? leftIds : (settings.activeBotUnratedOnly && myTeamId ? [myTeamId] : null),
                    teamIdsRight: q.teamIdsRight.length ? q.teamIdsRight : null,
                    botVersion: botVer,
                    winSide: q.winSide,
                    maps: q.maps.length ? q.maps : null,
                    dateFrom: q.dateFrom,
                    dateTo: q.dateTo,
                    matchTypes,
                }),
            });

            // Insert "active bot unrated only" pill into toolbar
            const ctlBar = matchListCtrl.el.querySelector('.fpt-mctl');
            if (ctlBar) {
                const auBtn = h('button', {
                    type: 'button',
                    class: `fpt-pill${settings.activeBotUnratedOnly ? ' on' : ''}`,
                    title: 'Filter to unrated scrimmages on your active bot version',
                    onclick: () => {
                        settings.activeBotUnratedOnly = !settings.activeBotUnratedOnly;
                        saveSettings();
                        rebuildList();
                    },
                }, 'active bot unrated');
                ctlBar.prepend(auBtn);
            }

            listWrap.replaceChildren(matchListCtrl.el);
            matchListCtrl.load(false);
            syncPairFocus(q);
        }

        const onStats = () => statsPanel.paint();
        stats.listeners.add(onStats);
        const mo = new MutationObserver(() => hideNativeList());
        mo.observe(historySection, { childList: true });
        hideNativeList();

        matchesHook = {
            container: pageContainer,
            searchKey,
            hideNativeList,
            onSearchChange: () => rebuildList(),
            destroy() {
                dead = true;
                mo.disconnect();
                stats.listeners.delete(onStats);
                if (matchListCtrl) matchListCtrl.destroy();
                statsPanel.el.remove();
                listWrap.remove();
                pageContainer.classList.remove('fpt-matches-grid');
                hiddenEls.forEach(el => el.classList.remove('fpt-hide-native'));
            },
        };

        Promise.all([getMe(), getLadderMap()]).then(([m, lmap]) => {
            if (dead) return;
            myTeamId = m.teamId;
            ladderMapRef.map = lmap;
            rebuildList();
            ensureStats().then(() => { if (!dead) statsPanel.paint(); });
        });
    }

    function cleanupMatches() {
        if (matchesHook) {
            matchesHook.destroy();
            matchesHook = null;
        }
    }

    // ---------------------------------------------------------------- Match detail enhancement (/match/$matchId)
    let matchDetailHook = null;
    function enhanceMatchDetail(matchId) {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        if (!main) return;
        const container = main.querySelector('div.max-w-4xl') || main.firstElementChild;
        if (!container) return;

        if (!settings.enabled) {
            cleanupMatchDetail();
            return;
        }
        if (matchDetailHook && matchDetailHook.matchId === matchId && matchDetailHook.strip.isConnected) return;
        cleanupMatchDetail();

        const strip = h('div', { class: 'fpt-match-strip' });
        // Place strip cleanly after the 4-stat grid or near top of match page
        const gamesHeading = [...container.querySelectorAll('h2')].find(el => el.textContent.trim() === 'Games');
        if (gamesHeading?.parentElement) {
            container.insertBefore(strip, gamesHeading.parentElement);
        } else {
            container.append(strip);
        }

        let dead = false;
        matchDetailHook = { matchId, strip, destroy() { dead = true; strip.remove(); } };

        Promise.all([getMe(), rpc('matchDetail', { matchId }).catch(() => null), getMatchGames(matchId), getMapsPool()])
            .then(([mine, match, games, pool]) => {
                if (dead || !match) return;
                const oppId = mine.teamId === match.teamAId ? match.teamBId
                    : mine.teamId === match.teamBId ? match.teamAId
                        : (match.teamBId || match.teamAId);
                const oppName = oppId === match.teamAId ? match.teamAName : match.teamBName;
                const matchMaps = [...new Set(
                    (games.length ? games.map(g => g.mapName) : (match.mapConfig || []).map(c => c?.mapName)).filter(Boolean)
                )];

                // Quick challenge buttons
                const actions = oppId && mine.teamId && oppId !== mine.teamId ? h('div', { class: 'fpt-ms-actions' },
                    h('span', { class: 'fpt-ms-lbl' }, `Quick vs ${oppName}:`),
                    (() => {
                        const b = h('button', {
                            type: 'button', class: 'fpt-btn fpt-btn-ic',
                            onclick: () => sendQuickChallenge(oppId, oppName, { mode: 'random', btn: b }),
                        }, h('span', { class: 'fpt-ic', html: QUICK_SVG }), 'Random 7');
                        return b;
                    })(),
                    (() => {
                        const b = h('button', {
                            type: 'button',
                            class: `fpt-btn fpt-btn-ic${hasFullMapCoverage(oppId, pool) ? ' is-dim' : ''}`,
                            onclick: () => sendQuickChallenge(oppId, oppName, { mode: 'least', btn: b }),
                        }, h('span', { class: 'fpt-ic', html: INFO_SVG }), 'Least-data 7');
                        return b;
                    })(),
                    matchMaps.length ? (() => {
                        const b = h('button', {
                            type: 'button', class: 'fpt-btn fpt-btn-ic',
                            title: `Rematch on exact maps: ${matchMaps.join(', ')}`,
                            onclick: () => sendQuickChallenge(oppId, oppName, { mode: 'rematch', mapNames: matchMaps, btn: b }),
                        }, h('span', { class: 'fpt-ic', html: REMATCH_SVG }), `Rematch (${matchMaps.length})`);
                        return b;
                    })() : null,
                ) : null;

                // Series turret totals comparison
                const totA = { gunner: 0, sentinel: 0, launcher: 0, spike: 0 };
                const totB = { gunner: 0, sentinel: 0, launcher: 0, spike: 0 };
                let hasTurrets = false;
                for (const g of games) {
                    for (const k of TURRET_TYPES) {
                        const ca = Number(g.turretsA?.[k] || 0), cb = Number(g.turretsB?.[k] || 0);
                        totA[k] += ca; totB[k] += cb;
                        if (ca || cb) hasTurrets = true;
                    }
                }
                const turretBar = hasTurrets ? h('div', { class: 'fpt-ms-turrets' },
                    h('span', { class: 'fpt-ms-lbl' }, 'Series turrets:'),
                    ...TURRET_TYPES.map(k => h('span', { class: 'fpt-ms-tchip', title: `${TURRET_LABELS[k]} — ${match.teamAName}: ${totA[k]}, ${match.teamBName}: ${totB[k]}` },
                        h('img', { src: `/images/units/${k}-orange.png`, alt: TURRET_LABELS[k], class: 'fpt-ticon-sm' }),
                        h('span', {}, `${totA[k]}`),
                        h('span', { class: 'fpt-mut' }, ':'),
                        h('span', {}, `${totB[k]}`),
                    )),
                ) : null;

                if (!actions && !turretBar) { strip.remove(); return; }
                strip.replaceChildren(...[actions, turretBar].filter(Boolean));
            });
    }

    function cleanupMatchDetail() {
        if (matchDetailHook) {
            matchDetailHook.destroy();
            matchDetailHook = null;
        }
    }

    // ---------------------------------------------------------------- Tournament Predictor (/predictor)
    const fieldH2H = (() => {
        const groups = {};
        const c = loadJSON(LS + 'fieldH2H-v1', null);
        if (c?.v === 1 && Array.isArray(c.g)) {
            for (const row of c.g) {
                const [dt, ai, bi, wa, wb] = row;
                const t = c.t0 + dt * 1000;
                const a = c.ids[ai], b = c.ids[bi];
                if (a && b) groups[h2hKey(t, a, b)] = [t, a, b, wa, wb];
            }
        }
        return { groups, teams: c?.v === 1 ? (c.teams || {}) : {}, busy: null, done: 0, total: 0, pairs: null, listeners: new Set() };
    })();

    function h2hKey(t, a, b) { return Math.round(t / 1000) + a.slice(0, 8) + b.slice(0, 8); }

    function saveFieldH2H() {
        const cut = Date.now() - FIELD_H2H_SPAN;
        const ids = [], ix = new Map(), g = [];
        const at = id => ix.has(id) ? ix.get(id) : (ix.set(id, ids.length), ids.push(id), ids.length - 1);
        for (const [k, r] of Object.entries(fieldH2H.groups)) if (r[0] < cut) delete fieldH2H.groups[k];
        const rows = Object.values(fieldH2H.groups);
        const t0 = rows.length ? Math.min(Date.now(), ...rows.map(r => r[0])) : Date.now();
        for (const [t, a, b, wa, wb] of rows) g.push([Math.round((t - t0) / 1000), at(a), at(b), wa, wb]);
        saveJSON(LS + 'fieldH2H-v1', { v: 1, t0, ids, g, teams: fieldH2H.teams });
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
                    fieldH2H.groups[h2hKey(t, m.teamAId, m.teamBId)] = [t, m.teamAId, m.teamBId, m.scoreA || 0, m.scoreB || 0];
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
        for (const [t, a, b, wa, wb] of Object.values(fieldH2H.groups)) {
            if (t < cut || wa + wb === 0) continue;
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

    const predVersion = () => {
        const v = settings.predVer;
        return v !== '' && v != null && stats.recs.some(r => r.ver === Number(v)) ? Number(v) : stats.main ?? stats.latest;
    };

    function buildPairPredictor(field, games, mineId) {
        const ver = predVersion();
        const h2h = mineId
            ? groupBy(stats.recs.filter(r => (ver == null || r.ver === ver) && Date.now() - r.t < H2H_WINDOW), r => [r.opp])
            : new Map();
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

    // Sidebar injection for Predictor
    function ensurePredictorSidebar() {
        const tournLi = document.querySelector('li[data-tour="nav-tournaments"]');
        if (!tournLi) return;
        const onPred = /^\/predictor\/?$/.test(location.pathname);
        let li = document.querySelector('li[data-tour="nav-predictor"]');
        if (!li) {
            const sampleA = tournLi.querySelector('a');
            const aClass = sampleA ? sampleA.className : 'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm';
            const link = h('a', {
                href: '/predictor',
                class: aClass,
                'data-sidebar': 'menu-button',
                'data-slot': 'sidebar-menu-button',
                'data-size': 'default',
                onclick: e => spaNav('/predictor', e),
            },
                h('span', { class: 'fpt-nav-ic', html: BRACKET_SVG }),
                h('span', {}, 'Predictor'),
            );
            li = h('li', {
                class: tournLi.className,
                'data-slot': 'sidebar-menu-item',
                'data-sidebar': 'menu-item',
                'data-tour': 'nav-predictor',
            }, link);
            tournLi.after(li);
        }
        const a = li.querySelector('a');
        if (a) {
            a.setAttribute('data-active', onPred ? 'true' : 'false');
            a.classList.toggle('fpt-nav-active', onPred);
        }
    }

    let predictorHook = null;

    function mountPredictor() {
        const main = document.querySelector('main#main-content') || document.querySelector('main');
        if (!main) return;
        if (predictorHook && predictorHook.root.isConnected) return;
        cleanupPredictor();

        const root = h('div', { class: 'fpt-root fpt-pred' });
        main.classList.add('fpt-pred-main');
        main.append(root);

        let dead = false;
        let runId = 0;
        let bracketAbort = null;
        let ladderRows = [];
        let mine = { teamId: null, teamName: null };
        let fclTournaments = [];
        const parsedTournaments = new Map();

        const headerTitle = h('h1', { class: 'fpt-pred-h1' }, 'Tournament Predictor');
        const statusBadge = h('span', { class: 'fpt-pred-status' }, 'Loading ladder…');
        const tabsBar = h('div', { class: 'fpt-tabs' });
        const ctlBar = h('div', { class: 'fpt-pred-ctl' });
        const content = h('div', { class: 'fpt-pred-body' }, h('div', { class: 'fpt-empty' }, 'Loading…'));
        root.append(
            h('div', { class: 'fpt-pred-top' },
                h('div', {}, headerTitle, h('p', { class: 'fpt-pred-sub' }, 'Elo blended with recent head-to-head results · exact single elim & 20,000-sim double elim')),
                statusBadge,
            ),
            tabsBar,
            ctlBar,
            content,
        );

        const onFieldH2H = done => {
            if (dead) return;
            if (!done) statusBadge.textContent = `Syncing field H2H ${fieldH2H.done}/${fieldH2H.total}…`;
            else renderSim();
        };
        const onStats = () => { if (!dead) renderSim(); };
        fieldH2H.listeners.add(onFieldH2H);
        stats.listeners.add(onStats);

        predictorHook = {
            root,
            destroy() {
                dead = true;
                runId++;
                bracketAbort?.abort();
                fieldH2H.listeners.delete(onFieldH2H);
                stats.listeners.delete(onStats);
                root.remove();
                main.classList.remove('fpt-pred-main');
            },
        };

        const BASE_TABS = [
            { id: 'all', label: 'All Ladder' },
            { id: 'nordic', label: 'Nordic' },
            { id: 'non-nordic', label: 'Non-Nordic' },
            { id: 'student', label: 'Student' },
            { id: 'non-student', label: 'Non-Student' },
        ];

        function buildTabs() {
            const allTabs = [
                ...BASE_TABS,
                ...fclTournaments.map(t => ({ id: 't:' + t.id, label: t.name, badge: t.type })),
            ];
            if (!allTabs.some(t => t.id === settings.predTab)) settings.predTab = 'all';
            tabsBar.replaceChildren(...allTabs.map(t => h('button', {
                type: 'button',
                class: `fpt-tab${settings.predTab === t.id ? ' on' : ''}`,
                onclick: () => {
                    settings.predTab = t.id;
                    saveSettings();
                    buildTabs();
                    buildControls();
                    renderSim();
                },
            }, t.label, t.badge ? h('span', { class: 'fpt-tab-tag' }, t.badge) : null)));
        }

        function buildControls() {
            const isTourn = settings.predTab.startsWith('t:');
            const fmtSel = h('select', {
                class: 'fpt-sel',
                onchange: e => { settings.predFormat = e.target.value; saveSettings(); renderSim(); },
            }, [['double', 'Double Elim'], ['single', 'Single Elim']].map(([v, l]) => {
                const o = h('option', { value: v }, l);
                if (settings.predFormat === v) o.selected = true;
                return o;
            }));
            const boSel = h('select', {
                class: 'fpt-sel',
                onchange: e => { settings.predGames = Number(e.target.value); saveSettings(); renderSim(); },
            }, [5, 7, 9, 15, 21].map(n => {
                const o = h('option', { value: n }, `Bo${n}`);
                if (settings.predGames === n) o.selected = true;
                return o;
            }));
            const topSel = !isTourn ? h('select', {
                class: 'fpt-sel',
                onchange: e => { settings.predTopN = Number(e.target.value); saveSettings(); renderSim(); },
            }, [[0, 'Full field'], [64, 'Top 64'], [32, 'Top 32'], [16, 'Top 16'], [8, 'Top 8']].map(([v, l]) => {
                const o = h('option', { value: v }, l);
                if (settings.predTopN === v) o.selected = true;
                return o;
            })) : null;

            const verOpts = [['', stats.main != null ? `Active bot (v${stats.main})` : 'Active bot'], ...stats.versions.map(v => [String(v), `v${v}`])];
            const verSel = h('select', {
                class: 'fpt-sel',
                title: 'Bot version used for your team H2H weighting',
                onchange: e => { settings.predVer = e.target.value; saveSettings(); renderSim(); },
            }, verOpts.map(([v, l]) => {
                const o = h('option', { value: v }, l);
                if (String(settings.predVer ?? '') === v) o.selected = true;
                return o;
            }));

            const liveBtn = isTourn ? h('button', {
                type: 'button',
                class: `fpt-pill${settings.predLive ? ' on' : ''}`,
                title: 'Lock in completed tournament matches (live) vs simulate from scratch (pure)',
                onclick: () => { settings.predLive = !settings.predLive; saveSettings(); buildControls(); renderSim(); },
            }, settings.predLive ? 'live bracket' : 'pure odds') : null;

            ctlBar.replaceChildren(...[
                h('label', { class: 'fpt-ctl-g' }, h('span', {}, 'Format'), fmtSel),
                h('label', { class: 'fpt-ctl-g' }, h('span', {}, 'Series'), boSel),
                topSel ? h('label', { class: 'fpt-ctl-g' }, h('span', {}, 'Field'), topSel) : null,
                h('label', { class: 'fpt-ctl-g' }, h('span', {}, 'Our H2H'), verSel),
                liveBtn,
            ].filter(Boolean));
        }

        function getFieldForTab() {
            if (settings.predTab.startsWith('t:')) {
                const tid = settings.predTab.slice(2);
                const parsed = parsedTournaments.get(tid);
                if (!parsed) return null;
                return {
                    field: parsed.field,
                    slots: parsed.slots,
                    known: settings.predLive ? parsed.known : null,
                    defaultFormat: parsed.format,
                    defaultGames: parsed.games,
                };
            }
            let list = ladderRows.filter(r => r.rating > 0 && !r.ladderBanned);
            if (settings.predTab === 'nordic') list = list.filter(r => r.region === 'nordic');
            else if (settings.predTab === 'non-nordic') list = list.filter(r => r.region === 'non-nordic');
            else if (settings.predTab === 'student') list = list.filter(r => r.studentStatus === 'student');
            else if (settings.predTab === 'non-student') list = list.filter(r => r.studentStatus === 'non-student');
            list.sort((a, b) => b.rating - a.rating);
            if (settings.predTopN > 0) list = list.slice(0, settings.predTopN);
            const field = list.map((r, i) => ({ id: r.teamId, name: r.teamName, rating: r.rating, seed: i + 1 }));
            return { field, slots: seedSlots(field), known: null };
        }

        function renderYourRunSE(R, field) {
            const idx = mine.teamId ? field.findIndex(f => f.id === mine.teamId) : -1;
            if (idx < 0) return null;
            const meF = field[idx];
            const rounds = R.rounds;
            const winP = R.reach[idx][rounds - 1];
            const finP = rounds >= 2 ? R.reach[idx][rounds - 2] : 1;
            const sfP = rounds >= 3 ? R.reach[idx][rounds - 3] : 1;
            const qfP = rounds >= 4 ? R.reach[idx][rounds - 4] : 1;

            const roundRows = [];
            for (let r = 0; r < rounds; r++) {
                const topOpp = [...R.lossTo[idx][r].entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
                roundRows.push(h('div', { class: 'fpt-yr-row' },
                    h('span', { class: 'fpt-yr-r' }, roundName(R.size, r)),
                    h('span', { class: 'fpt-bar-track' }, h('i', { style: `width:${Math.round(R.reach[idx][r] * 100)}%;background:var(--florent-orange, #f97316)` })),
                    h('b', {}, pctS(R.reach[idx][r])),
                    h('span', { class: 'fpt-yr-opps' }, topOpp.length ? 'lost to: ' + topOpp.map(([o, p]) => `${field[o].name} ${pctS(p)}`).join(', ') : 'bye'),
                ));
            }
            return h('div', { class: 'fpt-card fpt-your-run' },
                h('div', { class: 'fpt-card-head' },
                    h('h3', {}, `Your run · #${meF.seed} ${meF.name}`),
                    h('span', { class: 'fpt-cnt' }, `${Math.round(meF.rating)} Elo`),
                ),
                h('div', { class: 'fpt-kpi-row' },
                    kpi('Win', pctS(winP)),
                    kpi('Final', pctS(finP)),
                    kpi('Top 4', pctS(sfP)),
                    kpi('Top 8', pctS(qfP)),
                ),
                h('div', { class: 'fpt-yr-list' }, roundRows),
            );
        }

        function renderYourRunDE(R, field) {
            const idx = mine.teamId ? field.findIndex(f => f.id === mine.teamId) : -1;
            if (idx < 0 || !R.done) return null;
            const meF = field[idx];
            const pl = R.place[idx];
            const topElim = [...R.elimBy[idx].entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
            return h('div', { class: 'fpt-card fpt-your-run' },
                h('div', { class: 'fpt-card-head' },
                    h('h3', {}, `Your run · #${meF.seed} ${meF.name}`),
                    h('span', { class: 'fpt-cnt' }, `avg #${(pl[5] / R.done).toFixed(1)} · ${Math.round(meF.rating)} Elo`),
                ),
                h('div', { class: 'fpt-kpi-row' },
                    kpi('Win', pctS(pl[0] / R.done)),
                    kpi('Final', pctS(pl[1] / R.done)),
                    kpi('Top 4', pctS(pl[2] / R.done)),
                    kpi('Top 8', pctS(pl[3] / R.done)),
                ),
                topElim.length ? h('div', { class: 'fpt-yr-elims' },
                    h('span', { class: 'fpt-mut' }, 'Most likely eliminators: '),
                    topElim.map(([o, c], i) => h('span', {},
                        i ? ' · ' : '',
                        h('a', { href: `/team/${field[o].id}`, onclick: e => spaNav(`/team/${field[o].id}`, e) }, field[o].name),
                        ` ${pctS(c / R.done)}`,
                    )),
                ) : null,
            );
        }

        const kpi = (label, val) => h('div', { class: 'fpt-kpi' }, h('span', {}, label), h('b', {}, val));

        function renderOddsTable(rows, field) {
            const sorted = [...rows].sort((a, b) => b.win - a.win || b.fin - a.fin || b.t4 - a.t4 || a.seed - b.seed);
            return h('div', { class: 'fpt-card' },
                h('div', { class: 'fpt-card-head' }, h('h3', {}, 'Title odds'), h('span', { class: 'fpt-cnt' }, `${field.length} teams`)),
                h('div', { class: 'fpt-odds-wrap' },
                    h('table', { class: 'fpt-odds-tbl' },
                        h('thead', {}, h('tr', {},
                            h('th', { class: 'num' }, '#'),
                            h('th', {}, 'Team'),
                            h('th', { class: 'num' }, 'Elo'),
                            h('th', { class: 'num' }, 'Win'),
                            h('th', { class: 'num' }, 'Final'),
                            h('th', { class: 'num' }, 'Top 4'),
                            h('th', { class: 'num' }, 'Top 8'),
                            rows[0]?.avg != null ? h('th', { class: 'num' }, 'Avg') : null,
                        )),
                        h('tbody', {}, sorted.slice(0, 64).map(r => h('tr', { class: r.id === mine.teamId ? 'me' : '' },
                            h('td', { class: 'num mut' }, `#${r.seed}`),
                            h('td', {}, h('a', { href: `/team/${r.id}`, onclick: e => spaNav(`/team/${r.id}`, e) }, r.name)),
                            h('td', { class: 'num mut' }, Math.round(r.rating)),
                            h('td', { class: 'num win' }, pctS(r.win)),
                            h('td', { class: 'num' }, pctS(r.fin)),
                            h('td', { class: 'num' }, pctS(r.t4)),
                            h('td', { class: 'num' }, pctS(r.t8)),
                            r.avg != null ? h('td', { class: 'num mut' }, r.avg.toFixed(1)) : null,
                        ))),
                    ),
                ),
            );
        }

        function renderSEBracket(R, field, games) {
            const fromChoices = [64, 32, 16, 8, 4].filter(k => k <= R.size);
            let from = settings.predFrom || 16;
            if (!fromChoices.includes(from)) from = fromChoices[0] || R.size;
            const sel = h('select', {
                class: 'fpt-sel',
                onchange: e => { settings.predFrom = Number(e.target.value); saveSettings(); renderSim(); },
            }, fromChoices.map(k => {
                const o = h('option', { value: k }, `from ${roundName(R.size, Math.round(Math.log2(R.size)) - Math.round(Math.log2(k)))}`);
                if (k === from) o.selected = true;
                return o;
            }));

            const colSizes = [];
            for (let k = from; k >= 1; k >>= 1) if (R.cols[k]) colSizes.push(k);
            const tree = h('div', { class: 'fpt-se-tree' });
            for (const k of colSizes) {
                const slots = R.cols[k];
                const col = h('div', { class: 'fpt-se-col' },
                    h('div', { class: 'fpt-se-rh' }, k === 1 ? 'Champion' : k === 2 ? 'Final' : k === 4 ? 'Semis' : `Top ${k}`),
                    h('div', { class: 'fpt-se-slots' }, slots.map(mp => {
                        const top = [...mp.entries()].sort((a, b) => b[1] - a[1]);
                        if (!top.length) return h('div', { class: 'fpt-se-slot mut' }, '–');
                        const [i, pr] = top[0];
                        return h('div', {
                            class: `fpt-se-slot${field[i].id === mine.teamId ? ' me' : ''}`,
                            title: top.slice(0, 6).map(([ti, p]) => `#${field[ti].seed} ${field[ti].name} ${pctS(p)}`).join('\n'),
                        },
                            h('span', { class: 'sd' }, `#${field[i].seed}`),
                            h('span', { class: 'nm' }, field[i].name),
                            h('b', {}, pctS(pr)),
                        );
                    })),
                );
                tree.append(col);
            }
            return h('div', { class: 'fpt-card' },
                h('div', { class: 'fpt-card-head' },
                    h('h3', {}, `Bracket projection · single elim Bo${games}`),
                    h('span', { class: 'fpt-sp' }),
                    sel,
                ),
                tree,
            );
        }

        function renderDEBracket(R, field, games, knownMap) {
            const fromChoices = [64, 32, 16, 8, 4].filter(k => k <= R.size);
            let from = settings.predFrom || 16;
            if (!fromChoices.includes(from)) from = fromChoices[0] || R.size;
            const startU = Math.max(0, Math.round(Math.log2(R.size)) - Math.round(Math.log2(from)));
            const ubRounds = [];
            for (let u = startU; u < R.rounds; u++) if (R.ubM[u]?.length) ubRounds.push({ u, pairs: R.ubM[u] });
            const lbRounds = [];
            const maxLbMatches = from >> 1;
            for (let r = 0; r < R.lbM.length; r++) {
                if (R.lbM[r]?.pairs?.length && R.lbM[r].pairs.length <= maxLbMatches) lbRounds.push({ r, ...R.lbM[r] });
            }

            const mc = mostCommonBracket(R, field, R.pBeat, knownMap);
            const W = 186, MH = 42, GX = 28, GY = 12, PAD = 16, TOP = 28;
            const pos = new Map();
            const cv = h('div', { class: 'fpt-de-cv' });

            // Layout upper bracket
            let ubMaxY = TOP;
            ubRounds.forEach(({ u, pairs }, colIdx) => {
                const x = PAD + colIdx * (W + GX);
                cv.append(h('div', { class: 'fpt-de-rh', style: `left:${x}px;top:6px;width:${W}px` }, `UB ${roundName(R.size, u)}`));
                pairs.forEach((_, i) => {
                    const y = colIdx === 0
                        ? TOP + i * (MH + GY)
                        : (pos.get(`u${ubRounds[colIdx - 1].u}:${i * 2}`).y + pos.get(`u${ubRounds[colIdx - 1].u}:${i * 2 + 1}`).y) / 2;
                    pos.set(`u${u}:${i}`, { x, y });
                    ubMaxY = Math.max(ubMaxY, y + MH);
                });
            });

            // Layout lower bracket beneath upper bracket
            const lbTop = ubMaxY + 42;
            let maxY = lbTop + MH;
            lbRounds.forEach(({ r, pairs, drop }, colIdx) => {
                const x = PAD + colIdx * (W + GX);
                cv.append(h('div', { class: 'fpt-de-rh', style: `left:${x}px;top:${lbTop - 22}px;width:${W}px` },
                    pairs.length === 1 && colIdx === lbRounds.length - 1 ? 'LB Final' : `LB R${colIdx + 1}${drop ? ' · drop' : ''}`));
                pairs.forEach((_, i) => {
                    let y;
                    if (colIdx === 0) {
                        y = lbTop + i * (MH + GY);
                    } else {
                        const prev = lbRounds[colIdx - 1];
                        if (prev.pairs.length === pairs.length) {
                            y = pos.get(`l${prev.r}:${i}`).y;
                        } else {
                            y = (pos.get(`l${prev.r}:${i * 2}`).y + pos.get(`l${prev.r}:${i * 2 + 1}`).y) / 2;
                        }
                    }
                    pos.set(`l${r}:${i}`, { x, y });
                    maxY = Math.max(maxY, y + MH);
                });
            });

            const colsCount = Math.max(ubRounds.length, lbRounds.length);
            const gfX = PAD + colsCount * (W + GX);
            const uf = ubRounds.length ? pos.get(`u${ubRounds[ubRounds.length - 1].u}:0`) : null;
            const lf = lbRounds.length ? pos.get(`l${lbRounds[lbRounds.length - 1].r}:0`) : null;
            const gfY = uf && lf ? (uf.y + lf.y) / 2 : TOP;
            cv.append(h('div', { class: 'fpt-de-rh', style: `left:${gfX}px;top:${Math.max(6, gfY - 22)}px;width:${W}px` }, 'Grand Final'));

            const makeBox = (key, p, isGF) => {
                const m = mc?.get(key);
                if (!m) return null;
                const kn = m.a >= 0 && m.b >= 0 ? getKnown(knownMap, isGF ? 'f' : key[0], m.a, m.b) : null;
                const up = !kn && m.a >= 0 && m.b >= 0 && field[m.w].seed > field[m.w === m.a ? m.b : m.a].seed;
                const row = (i, win) => {
                    if (i < 0) return h('div', { class: 't mut' }, h('span', { class: 'sd' }, ''), h('span', { class: 'nm' }, 'bye'), h('b', {}, ''));
                    const val = kn
                        ? (kn.ws != null && kn.ls != null ? String(i === kn.w ? kn.ws : kn.ls) : (win ? 'W' : 'L'))
                        : (m.a >= 0 && m.b >= 0 ? pctS(R.pBeat(i, i === m.a ? m.b : m.a)) : '');
                    return h('div', { class: `t${win ? ' win' : ''}${field[i].id === mine.teamId ? ' me' : ''}` },
                        h('span', { class: 'sd' }, `#${field[i].seed}`),
                        h('span', { class: 'nm' }, field[i].name),
                        h('b', {}, val),
                    );
                };
                return h('div', {
                    class: `fpt-de-m${isGF ? ' gf' : ''}${kn ? ' locked' : ''}${up ? ' upset' : ''}`,
                    style: `left:${p.x}px;top:${p.y}px;width:${W}px;height:${MH}px`,
                    title: kn
                        ? `Played: ${field[kn.w].name} won`
                        : (m.a >= 0 && m.b >= 0 ? `${up ? 'Predicted upset · ' : ''}Bo${games}: ${field[m.a].name} ${pctS(R.pBeat(m.a, m.b))} vs ${field[m.b].name}` : ''),
                }, row(m.a, m.w === m.a), row(m.b, m.w === m.b));
            };

            const lines = [];
            const link = (p, q) => {
                if (!p || !q) return;
                const x1 = p.x + W, y1 = p.y + MH / 2, x2 = q.x, y2 = q.y + MH / 2, mx = (x1 + x2) / 2;
                lines.push(`M${x1},${y1}H${mx}V${y2}H${x2}`);
            };
            ubRounds.forEach(({ u, pairs }, k) => pairs.forEach((_, i) => {
                const p = pos.get(`u${u}:${i}`);
                const b = makeBox(`u${u}:${i}`, p, false);
                if (b) cv.append(b);
                if (k + 1 < ubRounds.length) link(p, pos.get(`u${ubRounds[k + 1].u}:${i >> 1}`));
            }));
            lbRounds.forEach(({ r, pairs }, k) => pairs.forEach((_, i) => {
                const p = pos.get(`l${r}:${i}`);
                const b = makeBox(`l${r}:${i}`, p, false);
                if (b) cv.append(b);
                const nx = lbRounds[k + 1];
                if (nx) link(p, pos.get(`l${nx.r}:${nx.pairs.length === pairs.length ? i : i >> 1}`));
            }));
            const gfp = { x: gfX, y: gfY };
            const gfBox = makeBox('gf', gfp, true);
            if (gfBox) cv.append(gfBox);
            link(uf, gfp);
            link(lf, gfp);

            const totalW = gfX + W + 24;
            const totalH = Math.max(maxY, gfY + MH) + 24;
            cv.style.width = totalW + 'px';
            cv.style.height = totalH + 'px';

            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('width', totalW);
            svg.setAttribute('height', totalH);
            for (const d of lines) {
                const pth = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                pth.setAttribute('d', d);
                svg.append(pth);
            }
            cv.prepend(svg);

            // Zoom + drag-to-pan wrapper
            const wrap = h('div', { class: 'fpt-de-wrap' });
            const holder = h('div', {}, cv);
            let z = settings.predZoom || 1;
            const applyZ = () => {
                cv.style.transform = `scale(${z})`;
                holder.style.width = `${totalW * z}px`;
                holder.style.height = `${totalH * z}px`;
            };
            const setZ = v => { z = Math.min(1.5, Math.max(0.35, v)); settings.predZoom = z; saveSettings(); applyZ(); };
            const zm = h('div', { class: 'fpt-de-zm' },
                h('button', { type: 'button', title: 'Zoom in', onclick: () => setZ(z * 1.18) }, '+'),
                h('button', { type: 'button', title: 'Zoom out', onclick: () => setZ(z / 1.18) }, '−'),
                h('button', { type: 'button', title: 'Fit to view', onclick: () => setZ(Math.min((wrap.clientWidth - 28) / totalW, (wrap.clientHeight - 20) / totalH, 1)) }, '⤢'),
            );
            wrap.append(zm, holder);
            wrap.addEventListener('wheel', e => {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                setZ(z * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
            }, { passive: false });
            let drag = null;
            wrap.addEventListener('mousedown', e => {
                if (e.target.closest('button,a')) return;
                drag = { x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop };
                wrap.classList.add('drag');
            });
            bracketAbort?.abort();
            bracketAbort = new AbortController();
            const sig = bracketAbort.signal;
            const onMove = e => { if (!drag) return; wrap.scrollLeft = drag.l - (e.clientX - drag.x); wrap.scrollTop = drag.t - (e.clientY - drag.y); };
            const onUp = () => { drag = null; wrap.classList.remove('drag'); };
            window.addEventListener('mousemove', onMove, { signal: sig });
            window.addEventListener('mouseup', onUp, { signal: sig });
            applyZ();

            const sel = h('select', {
                class: 'fpt-sel',
                onchange: e => { settings.predFrom = Number(e.target.value); saveSettings(); renderSim(); },
            }, fromChoices.map(k => {
                const o = h('option', { value: k }, `from ${roundName(R.size, Math.round(Math.log2(R.size)) - Math.round(Math.log2(k)))}`);
                if (k === from) o.selected = true;
                return o;
            }));

            return h('div', { class: 'fpt-card' },
                h('div', { class: 'fpt-card-head' },
                    h('h3', {}, `Projected bracket · double elim Bo${games}`),
                    h('span', { class: 'fpt-cnt' }, `favourite advances · drag to pan, ctrl+wheel zoom`),
                    h('span', { class: 'fpt-sp' }),
                    sel,
                ),
                wrap,
            );
        }

        async function renderSim() {
            const myRun = ++runId;
            if (settings.predTab.startsWith('t:')) {
                const tid = settings.predTab.slice(2);
                if (!parsedTournaments.has(tid)) {
                    statusBadge.textContent = 'Loading tournament bracket…';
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
                statusBadge.textContent = 'No field available';
                content.replaceChildren(h('div', { class: 'fpt-empty' }, 'Not enough teams to simulate this bracket.'));
                return;
            }
            const { field, slots, known } = cfg;
            const games = settings.predGames || GAMES_PER_MATCH;

            // Start background H2H sync for this field
            const knownSet = new Set(field.map(f => f.id));
            ensureFieldH2H(field.map(f => f.id), knownSet);

            if (settings.predFormat === 'single') {
                const R = solveSingleElim(field, games, mine.teamId, known, slots);
                statusBadge.textContent = `${field.length} teams · exact single elim Bo${games}`;
                const rds = R.rounds;
                const rows = field.map((f, i) => ({
                    ...f,
                    win: R.reach[i][rds - 1],
                    fin: rds >= 2 ? R.reach[i][rds - 2] : 1,
                    t4: rds >= 3 ? R.reach[i][rds - 3] : 1,
                    t8: rds >= 4 ? R.reach[i][rds - 4] : 1,
                    avg: null,
                }));
                content.replaceChildren(...[
                    renderYourRunSE(R, field),
                    renderOddsTable(rows, field),
                    renderSEBracket(R, field, games),
                ].filter(Boolean));
            } else {
                const SIMS = 20000;
                statusBadge.textContent = `Simulating ${field.length} teams…`;
                let lastPaint = 0;
                solveDoubleElim(field, games, mine.teamId, SIMS, known, R => {
                    if (dead || myRun !== runId) return;
                    const now = performance.now();
                    if (R.done < SIMS && now - lastPaint < 160) return;
                    lastPaint = now;
                    statusBadge.textContent = R.done < SIMS
                        ? `Simulating ${R.done.toLocaleString()}/${SIMS.toLocaleString()}…`
                        : `${field.length} teams · ${SIMS.toLocaleString()} sims · double elim Bo${games}`;
                    const rows = field.map((f, i) => ({
                        ...f,
                        win: R.place[i][0] / R.done,
                        fin: R.place[i][1] / R.done,
                        t4: R.place[i][2] / R.done,
                        t8: R.place[i][3] / R.done,
                        avg: R.place[i][5] / R.done,
                    }));
                    content.replaceChildren(...[
                        renderYourRunDE(R, field),
                        renderOddsTable(rows, field),
                        renderDEBracket(R, field, games, known),
                    ].filter(Boolean));
                }, () => dead || myRun !== runId);
            }
        }

        Promise.all([getMe(), getLadder(), getTournaments()]).then(([m, rows, ts]) => {
            if (dead) return;
            mine = m;
            ladderRows = rows;
            fclTournaments = ts.filter(t => t && t.id && t.name);
            buildTabs();
            buildControls();
            ensureStats().then(() => { if (!dead) { buildControls(); renderSim(); } });
            renderSim();
        });
    }

    function cleanupPredictor() {
        if (predictorHook) {
            predictorHook.destroy();
            predictorHook = null;
        }
    }

    // ---------------------------------------------------------------- Styles (theme-native to code.florent.vc light & .dark)
    function injectStyle() {
        if (document.getElementById('fpt-style')) return;
        const css = `
:root {
  --fpt-bolt: #f59e0b;
  --fpt-blue: #2563eb;
  --fpt-edge: #ffffff;
  --fpt-win-bg: rgba(16, 185, 129, 0.085);
  --fpt-loss-bg: rgba(239, 68, 68, 0.085);
  --fpt-win-fg: #059669;
  --fpt-loss-fg: #dc2626;
  --fpt-me-bg: rgba(249, 115, 22, 0.11);
  --fpt-upset-bd: rgba(245, 158, 11, 0.65);
}
.dark {
  --fpt-bolt: #fbbf24;
  --fpt-blue: #3b82f6;
  --fpt-edge: #0b0b0b;
  --fpt-win-bg: rgba(16, 185, 129, 0.12);
  --fpt-loss-bg: rgba(239, 68, 68, 0.12);
  --fpt-win-fg: #34d399;
  --fpt-loss-fg: #f87171;
  --fpt-me-bg: rgba(249, 115, 22, 0.16);
  --fpt-upset-bd: rgba(251, 191, 36, 0.65);
}
.fpt-hide-native { display: none !important; }
.fpt-pred-main > :not(.fpt-root) { display: none !important; }
.fpt-head-flex { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; }
.fpt-head-flex > .fpt-switch { order: 1; margin-left: auto; }
.fpt-head-flex > p { order: 2; flex-basis: 100%; margin-top: 0; }
.fpt-sp { flex: 1 1 auto; }
.fpt-mut { color: var(--muted-foreground, #71717a); }

/* Buttons & pills */
.fpt-btn {
  display: inline-flex; align-items: center; gap: 5px;
  height: 26px; padding: 0 9px; border-radius: 6px;
  border: 1px solid var(--border, rgba(128,128,128,.28));
  background: var(--card, var(--background)); color: var(--muted-foreground);
  font-size: 11px; font-weight: 500; cursor: pointer; white-space: nowrap;
  transition: background .12s, color .12s, border-color .12s, opacity .12s;
}
.fpt-btn:hover { background: var(--accent, rgba(128,128,128,.12)); color: var(--foreground); }
.fpt-btn:disabled { opacity: .45; cursor: default; }
.fpt-btn.is-dim { opacity: .48; }
.fpt-btn.is-dim:hover { opacity: .95; }
.fpt-btn-ic .fpt-ic { display: inline-flex; width: 14px; height: 14px; }
.fpt-btn-ic .fpt-ic svg { width: 14px; height: 14px; }
.fpt-pill {
  display: inline-flex; align-items: center; height: 22px; padding: 0 8px;
  border-radius: 999px; border: 1px solid var(--border, rgba(128,128,128,.28));
  background: transparent; color: var(--muted-foreground);
  font-size: 10.5px; font-weight: 500; cursor: pointer; white-space: nowrap;
  transition: background .12s, color .12s, border-color .12s;
}
.fpt-pill:hover { color: var(--foreground); border-color: var(--muted-foreground); }
.fpt-pill.on {
  background: var(--fpt-me-bg); color: var(--florent-orange, #f97316);
  border-color: color-mix(in srgb, var(--florent-orange, #f97316) 50%, transparent);
}
.fpt-sel {
  height: 24px; padding: 0 6px; border-radius: 5px;
  border: 1px solid var(--border, rgba(128,128,128,.28));
  background: var(--background); color: var(--foreground);
  font-size: 11px; cursor: pointer;
}

/* Ladder enhancements */
.fpt-ladder-tbl thead th:first-child,
.fpt-ladder-tbl tbody td:first-child {
  width: auto !important; min-width: 78px; white-space: nowrap; text-align: left !important; padding-left: 10px !important;
}
.fpt-ladder-tbl tbody td { padding-top: 5px !important; padding-bottom: 5px !important; }
.fpt-th-vs { margin-left: 10px; font-weight: 500; color: var(--muted-foreground); opacity: .8; font-size: 10.5px; }
.fpt-th-vs-hdr { text-align: right; font-size: 10.5px; font-weight: 600; color: var(--muted-foreground); width: 44px; padding-right: 8px; }
.fpt-vs-cell {
  display: inline-block; min-width: 44px; margin-left: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; font-weight: 600;
  font-variant-numeric: tabular-nums; text-align: right; color: var(--muted-foreground);
}
.fpt-cat-rank { font-weight: 700; color: var(--foreground); margin-right: 4px; }
.fpt-is-filtered { font-size: 11px; }
.fpt-act-hdr { text-align: center; width: 40px; font-size: 10.5px; color: var(--muted-foreground); padding-right: 6px; white-space: nowrap; }
.fpt-act-hdr .fpt-act-t { cursor: default; }
.fpt-act-td { width: auto !important; min-width: 64px; white-space: nowrap; padding-right: 6px !important; }
.fpt-qchal { display: inline-flex; align-items: center; gap: 3px; margin-right: 4px; vertical-align: middle; }
.fpt-ibtn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; padding: 0; border-radius: 5px;
  border: 1px solid transparent; background: transparent; color: var(--muted-foreground);
  cursor: pointer; transition: background .12s, color .12s, opacity .12s;
}
.fpt-ibtn svg { width: 14px; height: 14px; }
.fpt-ibtn:hover { background: var(--accent, rgba(128,128,128,.16)); color: var(--foreground); }
.fpt-ibtn:disabled { opacity: .4; cursor: default; }
.fpt-ibtn.is-dim { opacity: .38; }
.fpt-ibtn.is-dim:hover { opacity: 1; }

/* Cards & shared blocks */
.fpt-card {
  border: 1px solid var(--border, rgba(128,128,128,.22));
  border-radius: 8px; background: var(--card, var(--background));
  color: var(--card-foreground, var(--foreground));
  overflow: hidden;
}
.fpt-card-head {
  display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding: 9px 12px; border-bottom: 1px solid var(--border, rgba(128,128,128,.18));
}
.fpt-card-head h2, .fpt-card-head h3 { font-size: 12.5px; font-weight: 600; margin: 0; letter-spacing: -0.01em; }
.fpt-card-body { padding: 8px 12px; display: flex; flex-direction: column; gap: 5px; }
.fpt-cnt { font-size: 11px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
.fpt-empty { padding: 14px 10px; text-align: center; font-size: 12px; color: var(--muted-foreground); }

/* Team page */
.fpt-delta7 {
  display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px;
  font-size: 11px; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}
.fpt-delta7.pos { background: var(--fpt-win-bg); color: var(--fpt-win-fg); }
.fpt-delta7.neg { background: var(--fpt-loss-bg); color: var(--fpt-loss-fg); }
.fpt-chal-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.fpt-team-qchal { display: inline-flex; align-items: center; gap: 6px; }
.fpt-team-qchal .fpt-btn { height: 28px; }
.fpt-team-headrow { flex-wrap: wrap; }
.fpt-team-headrow > h1 { flex-wrap: wrap; min-width: 0; }
.fpt-team-left, .fpt-team-right { display: flex; flex-direction: column; gap: 14px; min-width: 0; }

/* Turret & stat bars */
.fpt-turret-row {
  display: grid; grid-template-columns: 20px 68px 1fr 34px 38px 36px;
  align-items: center; gap: 7px; font-size: 11.5px; font-variant-numeric: tabular-nums;
}
.fpt-ticon { width: 18px; height: 18px; object-fit: contain; }
.fpt-ticon-sm { width: 14px; height: 14px; object-fit: contain; }
.fpt-tname { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fpt-bar-track, .fpt-sbar .tr {
  display: block; height: 6px; border-radius: 999px;
  background: var(--muted, rgba(128,128,128,.16)); overflow: hidden;
}
.fpt-bar-track i, .fpt-sbar .tr i { display: block; height: 100%; border-radius: 999px; }
.fpt-tshare { text-align: right; font-weight: 600; }
.fpt-tavg { text-align: right; color: var(--muted-foreground); font-size: 10.5px; }
.fpt-twr { text-align: right; font-weight: 600; }

.fpt-sbar {
  display: grid; grid-template-columns: minmax(76px, 118px) 1fr 34px 32px;
  align-items: center; gap: 7px; font-size: 11.5px; font-variant-numeric: tabular-nums;
  text-decoration: none; color: inherit; padding: 1px 0;
}
.fpt-sbar:has(.fpt-sicon) { grid-template-columns: 16px minmax(64px, 100px) 1fr 34px 34px; }
.fpt-sbar.is-link:hover .lb { text-decoration: underline; }
.fpt-sicon { width: 15px; height: 15px; object-fit: contain; }
.fpt-sbar .lb { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fpt-sbar b { text-align: right; font-weight: 600; }
.fpt-sbar small { text-align: right; color: var(--muted-foreground); font-size: 10.5px; }

.fpt-mu-row {
  display: grid; grid-template-columns: 34px minmax(72px, 1fr) 68px 34px 38px;
  align-items: center; gap: 6px; font-size: 11.5px; font-variant-numeric: tabular-nums;
  text-decoration: none; color: inherit; padding: 2px 3px; border-radius: 4px;
}
.fpt-mu-row:hover { background: var(--muted, rgba(128,128,128,.12)); }
.fpt-mu-rk { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; color: var(--muted-foreground); }
.fpt-mu-nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.fpt-mu-wr { text-align: right; font-weight: 600; }
.fpt-mu-sc { text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; color: var(--muted-foreground); }

/* Compact Match History */
.fpt-mblock { display: flex; flex-direction: column; gap: 6px; }
.fpt-listhead { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fpt-listhead h2 { font-size: 13px; font-weight: 600; margin: 0; }
.fpt-mctl { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.fpt-mlist {
  border: 1px solid var(--border, rgba(128,128,128,.22));
  border-radius: 8px; background: var(--card, var(--background));
  overflow-y: auto; overflow-x: hidden;
}
.fpt-mlist.tall { max-height: 68vh; }
.fpt-mlist.short { max-height: 240px; }
.fpt-mrow {
  display: grid; grid-template-columns: minmax(0, 1fr) 30px 38px 30px minmax(0, 1fr) 86px;
  align-items: center; gap: 2px; padding: 5px 8px; font-size: 11.5px;
  border-bottom: 1px solid var(--border, rgba(128,128,128,.14));
  text-decoration: none; color: inherit; cursor: pointer;
  transition: background .1s;
}
.fpt-mrow:last-child { border-bottom: 0; }
.fpt-mrow:hover { background: var(--muted, rgba(128,128,128,.12)); }
.fpt-mrow.fpt-win { background: var(--fpt-win-bg); }
.fpt-mrow.fpt-loss { background: var(--fpt-loss-bg); }
.fpt-mrow.is-run { font-weight: 500; }
.fpt-runkids { border-left: 2px solid var(--florent-orange, #f97316); margin-left: 8px; background: color-mix(in srgb, var(--muted) 35%, transparent); }
.fpt-side { display: flex; align-items: center; gap: 5px; min-width: 0; }
.fpt-side.r { justify-content: flex-end; }
.fpt-side.l { justify-content: flex-start; }
.fpt-tnm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: inherit; text-decoration: none; }
.fpt-tnm:hover { text-decoration: underline; }
.fpt-tnm.w { font-weight: 650; }
.fpt-tnm.own { color: var(--florent-orange, #f97316); }
.fpt-rat { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; font-variant-numeric: tabular-nums; flex-shrink: 0; }
.fpt-ver {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9.5px;
  padding: 0 4px; border-radius: 4px; background: var(--muted, rgba(128,128,128,.16));
  color: var(--muted-foreground); flex-shrink: 0;
}
.fpt-d { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; font-variant-numeric: tabular-nums; text-align: center; }
.fpt-d.pos { color: var(--fpt-win-fg); }
.fpt-d.neg { color: var(--fpt-loss-fg); }
.fpt-sc { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700; font-size: 11.5px; font-variant-numeric: tabular-nums; text-align: center; }
.fpt-sc.err { color: var(--fpt-loss-fg); }
.fpt-meta { display: flex; align-items: center; justify-content: flex-end; gap: 4px; min-width: 0; }
.fpt-tag {
  font-size: 9.5px; font-weight: 600; padding: 0 4px; border-radius: 4px;
  background: var(--muted, rgba(128,128,128,.16)); color: var(--muted-foreground);
  text-transform: uppercase; flex-shrink: 0;
}
.fpt-tag-run { background: var(--fpt-me-bg); color: var(--florent-orange, #f97316); }
.fpt-tag-live { background: rgba(239, 68, 68, .14); color: var(--fpt-loss-fg); }
.fpt-time { font-size: 10.5px; color: var(--muted-foreground); white-space: nowrap; }
.fpt-more { align-self: center; margin-top: 2px; }

/* Matches page 2-column grid (zero reparenting of React nodes!) */
.fpt-matches-grid {
  display: grid !important;
  grid-template-columns: minmax(0, 1fr) 336px;
  column-gap: 20px;
  row-gap: 18px;
  align-items: start;
}
.fpt-matches-grid > :first-child { grid-column: 1 / -1; }
.fpt-matches-grid > :not(:first-child):not(.fpt-stats-aside) { grid-column: 1; min-width: 0; }
.fpt-stats-aside { grid-column: 2; grid-row: 2 / span 4; position: sticky; top: 16px; min-width: 0; }
.fpt-statctl { display: flex; gap: 6px; padding: 8px 12px; border-bottom: 1px solid var(--border, rgba(128,128,128,.16)); }
.fpt-statctl .fpt-sel { flex: 1; min-width: 0; }
.fpt-statbody { padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; max-height: calc(100vh - 140px); overflow-y: auto; }
.fpt-shero { display: flex; align-items: center; gap: 10px; padding: 4px 0 6px; border-bottom: 1px solid var(--border, rgba(128,128,128,.14)); }
.fpt-shero-val { font-size: 24px; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
.fpt-shero-lbl { font-size: 11.5px; font-weight: 600; }
.fpt-shero-sub { font-size: 10.5px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
.fpt-ssec { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--muted-foreground); margin-top: 6px; }
.fpt-fact { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; }
.fpt-fact span { color: var(--muted-foreground); flex-shrink: 0; }
.fpt-fact b { font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }

/* Match detail strip */
.fpt-match-strip {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 12px; border-radius: 8px;
  border: 1px solid var(--border, rgba(128,128,128,.22));
  background: var(--card, var(--background));
}
.fpt-ms-actions, .fpt-ms-turrets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.fpt-ms-lbl { font-size: 11px; font-weight: 600; color: var(--muted-foreground); margin-right: 2px; }
.fpt-ms-tchip {
  display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 6px;
  background: var(--muted, rgba(128,128,128,.14)); font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums;
}

/* Predictor */
.fpt-nav-ic { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.fpt-nav-active { background: var(--sidebar-accent, var(--accent)); color: var(--sidebar-accent-foreground, var(--foreground)); font-weight: 600; }
.fpt-pred { max-width: 1280px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
.fpt-pred-top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
.fpt-pred-h1 { font-size: 17px; font-weight: 700; letter-spacing: -0.02em; margin: 0; }
.fpt-pred-sub { font-size: 12.5px; color: var(--muted-foreground); margin: 2px 0 0; }
.fpt-pred-status {
  font-size: 11.5px; color: var(--muted-foreground); padding: 4px 10px;
  border-radius: 999px; border: 1px solid var(--border, rgba(128,128,128,.22));
  font-variant-numeric: tabular-nums;
}
.fpt-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.fpt-tab {
  display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 11px;
  border-radius: 6px; border: 1px solid var(--border, rgba(128,128,128,.24));
  background: var(--card, var(--background)); color: var(--muted-foreground);
  font-size: 12px; font-weight: 500; cursor: pointer;
}
.fpt-tab:hover { color: var(--foreground); background: var(--accent, rgba(128,128,128,.1)); }
.fpt-tab.on {
  background: var(--florent-orange, #f97316); color: #fff; border-color: var(--florent-orange, #f97316);
}
.fpt-tab-tag { font-size: 9px; text-transform: uppercase; opacity: .8; padding: 0 4px; border-radius: 3px; background: rgba(0,0,0,.15); }
.fpt-pred-ctl { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.fpt-ctl-g { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--muted-foreground); }
.fpt-pred-body { display: flex; flex-direction: column; gap: 14px; }
.fpt-kpi-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-bottom: 1px solid var(--border, rgba(128,128,128,.16)); }
.fpt-kpi { padding: 10px 12px; display: flex; flex-direction: column; gap: 2px; border-right: 1px solid var(--border, rgba(128,128,128,.14)); }
.fpt-kpi:last-child { border-right: 0; }
.fpt-kpi span { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted-foreground); }
.fpt-kpi b { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; }
.fpt-yr-list { padding: 8px 12px; display: flex; flex-direction: column; gap: 5px; }
.fpt-yr-row { display: grid; grid-template-columns: 58px 110px 40px 1fr; align-items: center; gap: 8px; font-size: 11.5px; font-variant-numeric: tabular-nums; }
.fpt-yr-r { font-weight: 600; color: var(--muted-foreground); }
.fpt-yr-opps { font-size: 11px; color: var(--muted-foreground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fpt-yr-elims { padding: 8px 12px; font-size: 11.5px; line-height: 1.5; }
.fpt-yr-elims a { color: var(--foreground); font-weight: 500; text-decoration: none; }
.fpt-yr-elims a:hover { text-decoration: underline; }

.fpt-odds-wrap { max-height: 360px; overflow: auto; }
.fpt-odds-tbl { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
.fpt-odds-tbl th {
  position: sticky; top: 0; z-index: 2; background: var(--card, var(--background));
  padding: 7px 10px; text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: .04em;
  color: var(--muted-foreground); border-bottom: 1px solid var(--border, rgba(128,128,128,.2));
}
.fpt-odds-tbl td { padding: 5px 10px; border-bottom: 1px solid var(--border, rgba(128,128,128,.12)); }
.fpt-odds-tbl tr.me { background: var(--fpt-me-bg); }
.fpt-odds-tbl tr:hover { background: var(--muted, rgba(128,128,128,.1)); }
.fpt-odds-tbl a { color: inherit; text-decoration: none; font-weight: 500; }
.fpt-odds-tbl a:hover { text-decoration: underline; }
.fpt-odds-tbl .num { text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.fpt-odds-tbl .win { font-weight: 700; color: var(--florent-orange, #f97316); }
.fpt-odds-tbl .mut { color: var(--muted-foreground); }

/* Single-elim bracket tree */
.fpt-se-tree { display: flex; gap: 14px; overflow-x: auto; padding: 12px; }
.fpt-se-col { display: flex; flex-direction: column; min-width: 170px; flex: 1 0 170px; }
.fpt-se-rh { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--muted-foreground); margin-bottom: 8px; }
.fpt-se-slots { flex: 1; display: flex; flex-direction: column; justify-content: space-around; gap: 6px; }
.fpt-se-slot {
  display: flex; align-items: center; gap: 5px; padding: 5px 8px; border-radius: 6px;
  border: 1px solid var(--border, rgba(128,128,128,.22)); background: var(--background);
  font-size: 11.5px; font-variant-numeric: tabular-nums;
}
.fpt-se-slot.me { background: var(--fpt-me-bg); border-color: var(--florent-orange, #f97316); }
.fpt-se-slot .sd { font-size: 10px; color: var(--muted-foreground); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.fpt-se-slot .nm { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.fpt-se-slot b { font-size: 10.5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

/* Double-elim canvas */
.fpt-de-wrap { position: relative; overflow: auto; max-height: 540px; cursor: grab; user-select: none; }
.fpt-de-wrap.drag { cursor: grabbing; }
.fpt-de-zm {
  position: sticky; top: 8px; left: 8px; z-index: 10; display: inline-flex; gap: 4px;
  margin: 8px 0 0 8px;
}
.fpt-de-zm button {
  width: 24px; height: 24px; border-radius: 5px;
  border: 1px solid var(--border, rgba(128,128,128,.28));
  background: var(--card, var(--background)); color: var(--foreground);
  font-size: 13px; line-height: 1; cursor: pointer;
}
.fpt-de-zm button:hover { background: var(--accent, rgba(128,128,128,.16)); }
.fpt-de-cv { position: relative; transform-origin: 0 0; }
.fpt-de-cv svg { position: absolute; inset: 0; pointer-events: none; }
.fpt-de-cv svg path { fill: none; stroke: var(--border, rgba(128,128,128,.45)); stroke-width: 1.4; }
.fpt-de-rh {
  position: absolute; font-size: 10px; font-weight: 700; text-transform: uppercase;
  letter-spacing: .05em; color: var(--muted-foreground);
}
.fpt-de-m {
  position: absolute; border-radius: 6px;
  border: 1px solid var(--border, rgba(128,128,128,.28));
  background: var(--background); overflow: hidden; display: flex; flex-direction: column;
}
.fpt-de-m.gf { border-color: var(--florent-orange, #f97316); }
.fpt-de-m.upset { border-color: var(--fpt-upset-bd); }
.fpt-de-m.locked { box-shadow: inset 2px 0 0 var(--fpt-win-fg); }
.fpt-de-m .t {
  display: flex; align-items: center; gap: 4px; padding: 0 6px; height: 21px;
  font-size: 10.5px; font-variant-numeric: tabular-nums;
}
.fpt-de-m .t:first-child { border-bottom: 1px solid var(--border, rgba(128,128,128,.16)); }
.fpt-de-m .t.win { background: var(--fpt-win-bg); font-weight: 650; }
.fpt-de-m .t.me { background: var(--fpt-me-bg); }
.fpt-de-m .sd { font-size: 9.5px; color: var(--muted-foreground); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; width: 20px; flex-shrink: 0; }
.fpt-de-m .nm { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fpt-de-m b { font-size: 9.5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted-foreground); }

/* Toasts */
.fpt-toasts {
  position: fixed; right: 16px; bottom: 16px; z-index: 9999;
  display: flex; flex-direction: column; gap: 6px; max-width: 340px;
}
.fpt-toast {
  display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 8px;
  border: 1px solid var(--border, rgba(128,128,128,.28));
  background: var(--card, var(--background)); color: var(--foreground);
  box-shadow: 0 8px 24px rgba(0,0,0,.18); font-size: 12px;
  transition: opacity .2s, transform .2s;
}
.fpt-toast.out { opacity: 0; transform: translateY(6px); }
.fpt-toast-err { border-color: var(--fpt-loss-fg); color: var(--fpt-loss-fg); }
.fpt-toast a { color: var(--florent-orange, #f97316); font-weight: 600; text-decoration: none; margin-left: auto; white-space: nowrap; }
.fpt-toast a:hover { text-decoration: underline; }

/* Responsive */
@media (max-width: 1180px) {
  .fpt-matches-grid { grid-template-columns: minmax(0, 1fr) !important; }
  .fpt-stats-aside { grid-column: 1; grid-row: auto; position: static; }
  .fpt-statbody { max-height: none; }
}
@media (max-width: 640px) {
  .fpt-mrow { grid-template-columns: minmax(0, 1fr) 24px 34px 24px minmax(0, 1fr) 54px; font-size: 11px; padding: 5px 5px; }
  .fpt-ver, .fpt-rat { display: none; }
  .fpt-kpi-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .fpt-kpi:nth-child(2) { border-right: 0; }
  .fpt-kpi:nth-child(-n+2) { border-bottom: 1px solid var(--border, rgba(128,128,128,.14)); }
  .fpt-yr-row { grid-template-columns: 52px 76px 38px 1fr; }
}
`;
        const style = document.createElement('style');
        style.id = 'fpt-style';
        style.textContent = css;
        (document.head || document.documentElement).append(style);
    }

    // ---------------------------------------------------------------- Router & lifecycle
    function unmountAll() {
        cleanupLadder();
        cleanupTeam();
        cleanupMatches();
        cleanupMatchDetail();
        cleanupPredictor();
    }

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
            const matchM = p.match(/^\/match\/([^/?#]+)\/?$/);
            const isPred = /^\/predictor\/?$/.test(p);

            if (!isLadder) cleanupLadder();
            if (!teamM) cleanupTeam();
            if (!isMatches) cleanupMatches();
            if (!matchM) cleanupMatchDetail();
            if (!isPred) cleanupPredictor();

            if (isLadder) enhanceLadder();
            else if (teamM) enhanceTeam(teamM[1] || null);
            else if (isMatches) enhanceMatches();
            else if (matchM) enhanceMatchDetail(matchM[1]);
            else if (isPred) mountPredictor();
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
            mostCommonBracket,
            parseFCLTournament,
            compute7dDelta,
            DEFAULT_HASHES,
            stats,
        };
    }

    function boot() {
        if (typeof document === 'undefined') return;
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
        queueRoute();
    }

    if (typeof document !== 'undefined') {
        if (document.documentElement) boot();
        else {
            const mo = new MutationObserver(() => {
                if (document.documentElement) { mo.disconnect(); boot(); }
            });
            mo.observe(document, { childList: true });
        }
    }
})();
