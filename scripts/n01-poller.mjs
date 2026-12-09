// scripts/n01-poller.mjs
// Serwerowy poller n01 dla Akademickiej Ligi Darta.
// Zastępuje przeglądarkę admina: pobiera wynik z n01 (lbc match_view),
// zapisuje liveScore/data do Firebase i po zakończeniu meczu wpisuje
// protokół (reportData) do upcomingMatches — do zatwierdzenia przez admina.
//
// Uruchamiany przez GitHub Actions (.github/workflows/n01-poller.yml).
// Bez nowych zależności: Node 20, wbudowany fetch.
// Uwierzytelnianie TYLKO przez zmienne środowiskowe (sekrety GitHub):
//   FIREBASE_WEB_API_KEY, FIREBASE_BOT_EMAIL, FIREBASE_BOT_PASSWORD
// Nigdzie w tym pliku nie ma prawdziwego klucza ani hasła.
//
// Źródło prawdy dla protokołu to ZAWSZE endpoint lbc match_view dla
// konkretnego tmid (legData/statsData) — tak jak parseN01() na stronie.
// NIE ufamy tabeli HTML turnieju n01: w odczycie z 09.12.2026 lista
// Wyniki pokazywała 31 meczów, a tabela/statystyki 33 (m.in. mecz
// Kuba Smycz – Maciek Ryncarz 3-1 tylko w tabeli, Kacper – Tymek
// raz 2-2, raz 3-1), a do tego był testowy wpis „ALD TEST”
// (gracze „1” i „2”, 0-0). Sweep ignoruje takie wpisy i weryfikuje
// każdy mecz przez lbc.
//
// Tryby:
//   --mode auto   (domyślny) live, jeśli liveScore/current.active,
//                 potem jeden sweep; w przeciwnym razie sam sweep.
//   --mode live   tylko pętla live (maks. --max-minutes, domyślnie 50).
//   --mode sweep  jedno przejście po meczach bez protokołu.
//   --match-id ID ogranicza sweep do jednego meczu (test z workflow_dispatch).
//   --dry-run     nic nie zapisuje do Firebase (tylko logi).

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const N01_URL = 'https://lbc.n01darts.com/n01/online/n01_user.php?cmd=match_view';
export const DEFAULT_PREFIX = 't_30JY_2230'; // Akademicka Liga Darta Rzeszów 2026
export const DEFAULT_DB_URL = 'https://akademicka-liga-darta-default-rtdb.europe-west1.firebasedatabase.app';
export const POLL_INTERVAL_MS = 5000;
export const POLLER_SOURCE = 'github-actions';
export const SWEEP_MAX_MATCHES = 30;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

// --- liveCandidates(): 1:1 z index.html (linie ~5624) ---
// Bez prefiksu próbuje rund rr_0..rr_5 i obu kolejności graczy.
export function liveCandidates(base, c1, c2) {
    const pre = /_rr_\d+_$/.test(base) ? [base] : [0, 1, 2, 3, 4, 5].map((n) => `${base}_rr_${n}_`);
    const out = [];
    pre.forEach((x) => out.push(x + c1 + '_' + c2, x + c2 + '_' + c1));
    return out;
}

// --- parseN01(): 1:1 z index.html (linie ~5687), z jedną różnicą ---
// globalUsersData zastąpione parametrem `users` (mapa uid -> {firstName, lastName}).
// UWAGA: kolejność ma znaczenie i jest zachowana celowo — P[k] to
// playerData[k], a sd[k] to statsData[k]; k1/k2 to indeks w obu tablicach.
// Nie „naprawiać” sd[k] na sd[k1] — tak działa kod na stronie.
export function parseN01(j, cur, users = {}) {
    const sd = j.statsData || [], legs = j.legData || [];
    const idxOf = (code, uid, fb) => {
        let k = sd.findIndex((s) => s.tpid === code);
        if (k < 0) { const u = users[uid], nm = u ? `${u.firstName} ${u.lastName}`.toLowerCase() : ''; k = sd.findIndex((s) => (s.name || '').toLowerCase() === nm); }
        return k < 0 ? fb : k;
    };
    let k1 = idxOf(cur.c1, cur.p1Uid, 0), k2 = idxOf(cur.c2, cur.p2Uid, 1);
    if (k1 === k2) { k1 = 0; k2 = 1; }
    const P = [0, 1].map(() => ({ legs: 0, score: 0, rounds: 0, c80: 0, c100: 0, c140: 0, c180: 0, hf: 0, left: j.startScore || 301, last: null, lastFin: null, fins: [], bull: 0, darts: 0, legLeft: null, legScore: 0, legDarts: 0 }));
    const dartsOf = (r) => { const d = [r.darts, r.dart, r.dc, r.dn].map(Number).find((x) => Number.isFinite(x) && x >= 1 && x <= 3); return d || 3; };
    legs.forEach((leg, li) => {
        const isLast = li === legs.length - 1;
        [0, 1].forEach((k) => {
            if (isLast) { P[k].legLeft = null; P[k].legScore = 0; P[k].legDarts = 0; }
            const arr = (leg.playerData && leg.playerData[k]) || [];
            arr.slice(1).forEach((r, ri) => {
                if (ri + 1 > (j.maxRound || 12)) return; // rzut o bulla po limicie lotek nie liczy się do średniej ani do statystyk
                const pending = isLast && leg.endFlag !== 1 && k === leg.currentPlayer && ri + 1 === leg.currentRound && !(r.score > 0);
                if (pending) return;
                const s = r.score || 0;
                P[k].score += s; P[k].rounds++; P[k].darts += dartsOf(r); P[k].last = s; P[k].left = r.left; if (isLast) { P[k].legLeft = r.left; P[k].legScore += s; P[k].legDarts += dartsOf(r); }
                if (s >= 180) P[k].c180++; else if (s >= 140) P[k].c140++; else if (s >= 100) P[k].c100++; else if (s >= 80) P[k].c80++;
            });
            const lr = arr[arr.length - 1];
            if (arr.length > 1 && lr && lr.left === 0) {
                P[k].legs++;
                const pf = arr[arr.length - 2] && arr[arr.length - 2].left;
                if (Number.isFinite(pf) && pf > 0) { P[k].lastFin = pf; P[k].fins.push(pf); P[k].hf = Math.max(P[k].hf, pf); }
                else { P[k].lastFin = 'BULL'; P[k].bull++; } // brak normalnego dojścia do zera = rozstrzygnięcie na bulla
            }
        });
    });
    // Wygrany leg na bulla (okienko "kto wygrywa" w n01 po 36) nie ma normalnego finishu w rundach,
    // ale n01 zalicza go w statsData[].winLegs - różnicę doliczamy jako legi wygrane na bulla.
    [0, 1].forEach((k) => {
        const w = sd[k] && Number(sd[k].winLegs);
        if (Number.isFinite(w) && w > P[k].legs) { P[k].bull += w - P[k].legs; P[k].legs = w; P[k].lastFin = 'BULL'; }
    });
    const others = (k) => { const a = P[k].fins.slice(), i = a.indexOf(P[k].hf); if (i >= 0) a.splice(i, 1); return a; };
    const target = j.limitLeg || 3, maxLegs = target + 1;
    if (P[0].legs + P[1].legs === 0 && sd.some((s) => s.winLegs > 0)) { P[0].legs = sd[0].winLegs || 0; P[1].legs = sd[1].winLegs || 0; }
    const ended = j.endMatch === 1 || P[0].legs >= target || P[1].legs >= target || P[0].legs + P[1].legs >= maxLegs;
    const lastLeg = legs[legs.length - 1] || {};
    // Po wygranym legu (nowy leg jeszcze bez rzutów) wynik wraca do punktu startowego; w trakcie lega - wynik z ostatniego lega
    const sc0 = j.startScore || 301, lastLegDone = !ended && P[0].legs + P[1].legs >= legs.length;
    [0, 1].forEach((k) => { P[k].left = ended ? P[k].left : (lastLegDone || P[k].legLeft === null || P[k].legLeft === undefined ? sc0 : P[k].legLeft); });
    // Średnia: n01 liczy po faktycznie rzuconych lotkach (ostatnia runda lega bywa krótsza niż 3 lotki) - preferujemy wartość z n01
    const avgOf = (k) => {
        const s = sd[k] || {}, calc = P[k].darts ? P[k].score / P[k].darts * 3 : 0;
        // 1) średnia podana wprost przez n01 (jeśli takie pole istnieje)
        const direct = [s.ppr, s.avg, s.average, Number(s.ppd) * 3].map(Number).find((x) => Number.isFinite(x) && x > 0 && x <= 180);
        if (direct) return +direct.toFixed(2);
        // 2) liczniki n01 allScore/allDarts: zakończone legi z faktyczną liczbą lotek w finishu i bez rzutu o bulla.
        //    Trwający leg (jeszcze nie w licznikach) doliczamy z rund.
        const aS = Number(s.allScore), aD = Number(s.allDarts), inProg = !ended && !lastLegDone;
        if (Number.isFinite(aS) && Number.isFinite(aD) && aD > 0) {
            const S = aS + (inProg ? P[k].legScore : 0), D = aD + (inProg ? P[k].legDarts : 0);
            if (D > 0) return +(S / D * 3).toFixed(2);
        }
        return +calc.toFixed(2); // 3) awaryjnie: z rund (3 lotki na rundę)
    };
    const mk = (k, uid) => ({ uid, name: (sd[k] && sd[k].name) || '', legs: P[k].legs, left: P[k].left, avg: avgOf(k), last: P[k].last, lastFin: P[k].lastFin, thrower: lastLeg.currentPlayer === k });
    return {
        ended,
        data: { status: ended ? 'ended' : 'live', matchId: cur.matchId, title: j.title || '', target, startScore: j.startScore || 301, players: [mk(k1, cur.p1Uid), mk(k2, cur.p2Uid)], updatedAt: Date.now() },
        summary: { ended, at: Date.now(), dbg: [k1, k2].map((k) => ({ allScore: Number((sd[k] || {}).allScore) || 0, allDarts: Number((sd[k] || {}).allDarts) || 0, rowScore: P[k].score, rowDarts: P[k].darts })), byUid: { [cur.p1Uid]: { legs: P[k1].legs, avg: avgOf(k1), hf: P[k1].hf, others: others(k1), c80: P[k1].c80, c100: P[k1].c100, c140: P[k1].c140, c180: P[k1].c180 }, [cur.p2Uid]: { legs: P[k2].legs, avg: avgOf(k2), hf: P[k2].hf, others: others(k2), c80: P[k2].c80, c100: P[k2].c100, c140: P[k2].c140, c180: P[k2].c180 } } },
    };
}

// --- Mapowanie summary -> reportData: 1:1 z liveApplySummary() w index.html ---
export function summaryToReportData(s, m) {
    if (!s || !s.ended || !s.byUid || !m) return null;
    const rd = {};
    [[1, m.p1Uid], [2, m.p2Uid]].forEach(([q, uid]) => {
        const d = s.byUid[uid] || {};
        rd['s' + q] = d.legs || 0; rd['avg' + q] = d.avg || 0; rd['hf' + q] = d.hf || 0;
        rd['of' + q] = (d.others || []).join(',') || 0; rd['s80_' + q] = d.c80 || 0; rd['s100_' + q] = d.c100 || 0; rd['s140_' + q] = d.c140 || 0; rd['s180_' + q] = d.c180 || 0;
    });
    return rd;
}

// Idempotencja: protokół wolno wpisać tylko raz — gdy mecz istnieje,
// summary jest zakończone i mecz NIE ma jeszcze reportData.
export function canApplyReport(m, s) {
    return !!(m && s && s.ended && s.byUid && !m.reportData);
}

// Testowy wpis z turnieju n01 („ALD TEST”, gracze „1” i „2”, 0-0,
// 22.07.2026) oraz wszystko, co wygląda jak test — sweep to pomija.
export function isTestMatch(m) {
    if (!m) return true;
    const names = [m.p1Name, m.p2Name].map((n) => String(n || '').trim().toLowerCase());
    return names.some((n) => n === '1' || n === '2' || n.includes('test'));
}

export function isSweepableMatch(m, users = {}) {
    if (!m || m.reportData || isTestMatch(m)) return false;
    if (!m.p1Uid || !m.p2Uid || m.p1Uid === m.p2Uid) return false;
    const c1 = users[m.p1Uid] && users[m.p1Uid].n01Code;
    const c2 = users[m.p2Uid] && users[m.p2Uid].n01Code;
    return Boolean(c1 && c2);
}

// --- Firebase przez REST (Identity Toolkit + RTDB) ---
export class FirebaseClient {
    constructor({ apiKey, email, password, dbUrl }) {
        this.apiKey = apiKey; this.email = email; this.password = password;
        this.dbUrl = (dbUrl || DEFAULT_DB_URL).replace(/\/$/, '');
        this.idToken = null; this.signedInAt = 0;
    }
    async signIn() {
        const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(this.apiKey)}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Referer': 'https://jaksmy.github.io/akademickaligadarta/' },
            body: JSON.stringify({ email: this.email, password: this.password, returnSecureToken: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`Firebase signIn failed (${res.status}): ${(data && data.error && data.error.message) || 'unknown error'}`);
        this.idToken = data.idToken; this.signedInAt = Date.now();
        return data;
    }
    async ensureAuth() {
        // Token żyje ~1 h; odświeżamy po 45 min, żeby pętla live (50 min) nie padła w połowie.
        if (!this.idToken || Date.now() - this.signedInAt > 45 * 60 * 1000) await this.signIn();
    }
    async req(path, method = 'GET', body = undefined, retry = true) {
        await this.ensureAuth();
        const url = `${this.dbUrl}/${path}.json?auth=${encodeURIComponent(this.idToken)}`;
        const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        if (res.status === 401 && retry) { await this.signIn(); return this.req(path, method, body, false); }
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(`RTDB ${method} ${path} failed (${res.status}): ${data && typeof data === 'object' ? (data.error || JSON.stringify(data)) : data}`);
        return data;
    }
    get(p) { return this.req(p, 'GET'); }
    put(p, v) { return this.req(p, 'PUT', v); }
    patch(p, v) { return this.req(p, 'PATCH', v); }
    post(p, v) { return this.req(p, 'POST', v); } // zwraca {name: <pushId>}
}

// Powiadomienie dokładnie jak notifyUser() na stronie:
// notifications/{uid}/{pushId} = {type, title, body, matchId, createdAt, read:false}
async function notifyUser(fb, targetUid, type, title, body, matchId) {
    if (!targetUid) return;
    try {
        await fb.post(`notifications/${targetUid}`, { type, title, body, matchId: matchId || null, createdAt: Date.now(), read: false });
    } catch (e) { log(`[poller] ostrzeżenie: nie udało się wysłać powiadomienia do ${targetUid}: ${e.message}`); }
}

// Status pollera, który czyta panel admina (liveScore/poller).
// PATCH z lastError: null kasuje błąd po udanym odczycie (tak działa RTDB).
async function writePollerStatus(fb, { runId, matchId = null, lastError = null }) {
    try {
        await fb.patch('liveScore/poller', { updatedAt: Date.now(), source: POLLER_SOURCE, runId, matchId, lastError: lastError || null });
    } catch (e) { log(`[poller] ostrzeżenie: nie udało się zapisać liveScore/poller: ${e.message}`); }
}

async function fetchN01(tmid, opts = {}) {
    if (opts.mockFile) return JSON.parse(readFileSync(opts.mockFile, 'utf8'));
    const res = await fetch(N01_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tmid }) });
    if (!res.ok) throw new Error(`n01 HTTP ${res.status}`);
    return res.json();
}

// Próbuje tmids po kolei (najpierw zapamiętany dobry tmid).
// Zwraca {j, tmid} tylko, gdy odpowiedź ma legData — w przeciwnym razie null.
async function probeTmids(tmids, goodTmid, fetchFn) {
    const order = goodTmid ? [goodTmid, ...tmids.filter((t) => t !== goodTmid)] : tmids;
    for (const tm of order) {
        const j = await fetchFn(tm);
        if (j && j.legData) return { j, tmid: tm };
    }
    return null;
}

// Zapisuje summary + protokół. Zawsze najpierw odczytuje mecz na nowo,
// żeby nie nadpisać protokołu, który w międzyczasie wpisał admin.
async function applySummary(fb, matchId, summary, opts = {}) {
    const m = await fb.get(`upcomingMatches/${matchId}`);
    if (!m) { log(`[apply] mecz ${matchId} nie istnieje w upcomingMatches — pomijam.`); return { applied: false, reason: 'no-match' }; }
    if (!summary || !summary.ended) return { applied: false, reason: 'not-ended' };
    if (!opts.dryRun) await fb.put(`liveScore/summaries/${matchId}`, summary);
    if (m.reportData) { log(`[apply] mecz ${matchId} ma już reportData — nie nadpisuję.`); return { applied: false, reason: 'already-reported' }; }
    const rd = summaryToReportData(summary, m);
    if (opts.dryRun) { log(`[dry-run] protokół dla ${matchId}: ${JSON.stringify(rd)}`); return { applied: false, reason: 'dry-run', reportData: rd }; }
    await fb.patch(`upcomingMatches/${matchId}`, { reportData: rd, reported: true, reportAuto: true });
    await notifyUser(fb, m.p1Uid, 'report_filled', 'Protokół uzupełniony automatycznie', `Wynik meczu ${m.p1Name} vs ${m.p2Name} pobrano z n01 i wysłano do zatwierdzenia.`, matchId);
    await notifyUser(fb, m.p2Uid, 'report_filled', 'Protokół uzupełniony automatycznie', `Wynik meczu ${m.p2Name} vs ${m.p1Name} pobrano z n01 i wysłano do zatwierdzenia.`, matchId);
    log(`[apply] protokół zapisany dla ${matchId} (${m.p1Name} vs ${m.p2Name}): ${rd.s1}-${rd.s2}.`);
    return { applied: true, reportData: rd };
}

// --- Tryb LIVE: jak livePoll() na stronie, ale bez przeglądarki ---
async function runLive(fb, users, prefix, opts) {
    const current = await fb.get('liveScore/current');
    if (!current || !current.active) return { ran: false, reason: 'not-active' };
    const matchId = current.matchId;
    const cur = { matchId, p1Uid: current.p1Uid, p2Uid: current.p2Uid, c1: current.c1, c2: current.c2 };
    if (!cur.p1Uid || !cur.p2Uid || !cur.c1 || !cur.c2) {
        log('[live] liveScore/current niepełny (brak graczy/kodów) — przerywam.');
        return { ran: false, reason: 'bad-current' };
    }
    const tmids = Array.isArray(current.tmids) && current.tmids.length ? current.tmids : liveCandidates(prefix, cur.c1, cur.c2);
    const deadline = Date.now() + opts.maxMinutes * 60 * 1000;
    let goodTmid = null, miss = 0, lastKey = '', prevLegs = null, prevEnded = false, prevEvent = null;
    log(`[live] start: mecz ${matchId} (${cur.c1} vs ${cur.c2}), maks. ${opts.maxMinutes} min.`);
    while (Date.now() < deadline) {
        // Admin mógł w międzyczasie kliknąć „Zakończ” na stronie.
        const nowCur = await fb.get('liveScore/current');
        if (!nowCur || !nowCur.active || nowCur.matchId !== matchId) {
            log('[live] transmisja wyłączona (liveScore/current.active=false) — kończę pętlę.');
            return { ran: true, reason: 'stopped' };
        }
        // Jak w przeglądarce: gdy nie ma dobrego tmid, pełna próba tylko co 4. iterację.
        if (!goodTmid && miss > 0 && miss % 4 !== 0) { miss++; await sleep(opts.pollMs); continue; }
        let found = null;
        try { found = await probeTmids(tmids, goodTmid, (t) => fetchN01(t, opts)); }
        catch (e) {
            log(`[live] błąd pobierania z n01: ${e.message}`);
            await writePollerStatus(fb, { runId: opts.runId, matchId, lastError: String(e.message).slice(0, 200) });
            await sleep(opts.pollMs); continue;
        }
        if (!found) {
            goodTmid = null; miss++;
            log('[live] brak danych z n01 — sprawdź identyfikator turnieju i kody graczy.');
            await writePollerStatus(fb, { runId: opts.runId, matchId, lastError: 'Brak danych z n01' });
            await sleep(opts.pollMs); continue;
        }
        miss = 0; goodTmid = found.tmid;
        const j = found.j;
        const key = `${j.updateTime}_${j.rev_p}_${j.endMatch}`;
        if (key === lastKey) { await writePollerStatus(fb, { runId: opts.runId, matchId, lastError: null }); await sleep(opts.pollMs); continue; }
        lastKey = key;
        const out = parseN01(j, cur, users);
        // Event dla overlayu — ta sama logika co na stronie (finish / wygrana meczu).
        const legsNow = out.data.players.map((p) => p.legs);
        let ev = null;
        if (prevLegs) {
            const i = [0, 1].find((x) => legsNow[x] > prevLegs[x]);
            const fin = i !== undefined ? { uid: out.data.players[i].uid, value: out.data.players[i].lastFin } : null;
            const winNow = out.ended && !prevEnded;
            if (fin || winNow) ev = { id: String(Date.now()), at: Date.now(), fin, win: winNow ? (legsNow[0] === legsNow[1] ? 'draw' : { uid: out.data.players[legsNow[0] > legsNow[1] ? 0 : 1].uid }) : null };
        }
        prevLegs = legsNow; prevEnded = out.ended;
        out.data.event = ev || prevEvent || null;
        if (ev) prevEvent = ev;
        if (!opts.dryRun) await fb.put('liveScore/data', out.data);
        await writePollerStatus(fb, { runId: opts.runId, matchId, lastError: null });
        log(`[live] ${out.data.players.map((p) => `${p.name || p.uid}: ${p.legs}`).join(' — ')} (${out.ended ? 'KONIEC' : 'na żywo'}, tmid ${goodTmid}).`);
        if (out.ended) {
            // n01 aktualizuje liczniki lotek chwilę po ostatnim legu — pobieramy jeszcze raz (jak na stronie).
            await sleep(3000);
            try {
                const j2 = await fetchN01(goodTmid, opts);
                if (j2 && j2.legData) {
                    const o2 = parseN01(j2, cur, users);
                    if (o2.ended) { out.summary = o2.summary; if (!opts.dryRun) await fb.patch('liveScore/data', { players: o2.data.players }); }
                }
            } catch (e) { log(`[live] ostrzeżenie: ponowne pobranie po końcu meczu nie udało się: ${e.message}`); }
            const res = await applySummary(fb, matchId, out.summary, opts);
            if (!opts.dryRun) await fb.patch('liveScore/current', { active: false });
            await writePollerStatus(fb, { runId: opts.runId, matchId: null, lastError: null });
            log('[live] mecz zakończony, transmisja wyłączona.');
            return { ran: true, reason: 'ended', applied: res.applied };
        }
        await sleep(opts.pollMs);
    }
    log('[live] upłynął limit czasu pętli — kończę (następny bieg cron przejmie transmisję).');
    return { ran: true, reason: 'timeout' };
}

// --- Tryb SWEEP: mecze rozegrane bez włączonego live ---
// Dla każdego meczu bez reportData, którego obaj gracze mają kody n01,
// próbuje kandydatury tmid i weryfikuje mecz TYLKO przez lbc match_view.
// Mecz nieukończony w n01 = pomijany (nie zapisujemy nic).
async function runSweep(fb, users, prefix, opts) {
    const matches = (await fb.get('upcomingMatches')) || {};
    let ids = Object.keys(matches);
    if (opts.matchId) ids = ids.filter((id) => id === opts.matchId);
    if (opts.matchId && ids.length === 0) { log(`[sweep] mecz ${opts.matchId} nie istnieje w upcomingMatches.`); return { checked: 0, applied: 0, inProgress: 0, skipped: 0, missing: true }; }
    let checked = 0, applied = 0, inProgress = 0, skipped = 0;
    for (const id of ids.slice(0, SWEEP_MAX_MATCHES)) {
        const m = matches[id];
        if (!isSweepableMatch(m, users)) { skipped++; continue; }
        checked++;
        const cur = { matchId: id, p1Uid: m.p1Uid, p2Uid: m.p2Uid, c1: users[m.p1Uid].n01Code, c2: users[m.p2Uid].n01Code };
        let found = null;
        try { found = await probeTmids(liveCandidates(prefix, cur.c1, cur.c2), null, (t) => fetchN01(t, opts)); }
        catch (e) { log(`[sweep] ${id} (${m.p1Name} vs ${m.p2Name}): błąd n01: ${e.message}`); continue; }
        if (!found) { log(`[sweep] ${id} (${m.p1Name} vs ${m.p2Name}): nie znaleziono meczu w n01.`); continue; }
        const out = parseN01(found.j, cur, users);
        if (!out.ended) {
            inProgress++;
            log(`[sweep] ${id} (${m.p1Name} vs ${m.p2Name}): mecz w n01 nieukończony (${out.data.players.map((p) => p.legs).join('-')}) — pomijam, protokół dopiero po końcu.`);
            continue;
        }
        const res = await applySummary(fb, id, out.summary, opts);
        if (res.applied) applied++;
        await writePollerStatus(fb, { runId: opts.runId, matchId: id, lastError: null });
    }
    // Heartbeat na koniec sweepa — panel admina widzi, że poller żyje,
    // nawet gdy żaden protokół nie został dopisany.
    await writePollerStatus(fb, { runId: opts.runId, matchId: null, lastError: null });
    log(`[sweep] gotowe: sprawdzono ${checked}, dopisano protokołów ${applied}, w trakcie ${inProgress}, pominięto ${skipped}.`);
    return { checked, applied, inProgress, skipped };
}

function parseArgs(argv) {
    const o = { mode: 'auto', matchId: null, maxMinutes: 50, pollMs: POLL_INTERVAL_MS, dryRun: false, mockFile: process.env.N01_MOCK_FILE || null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--mode') o.mode = argv[++i];
        else if (a === '--match-id') o.matchId = argv[++i];
        else if (a === '--max-minutes') o.maxMinutes = Number(argv[++i]);
        else if (a === '--poll-ms') o.pollMs = Number(argv[++i]);
        else if (a === '--dry-run') o.dryRun = true;
        else if (a === '--mock-n01') o.mockFile = argv[++i];
        else if (a === '--help' || a === '-h') { console.log('Użycie: node scripts/n01-poller.mjs [--mode auto|live|sweep] [--match-id ID] [--max-minutes N] [--poll-ms N] [--dry-run] [--mock-n01 plik.json]'); process.exit(0); }
        else throw new Error(`Nieznany argument: ${a}`);
    }
    if (!['auto', 'live', 'sweep'].includes(o.mode)) throw new Error(`Nieznany tryb: ${o.mode}`);
    if (!Number.isFinite(o.maxMinutes) || o.maxMinutes <= 0) throw new Error('Nieprawidłowe --max-minutes');
    if (!Number.isFinite(o.pollMs) || o.pollMs < 1000) throw new Error('Nieprawidłowe --poll-ms (min. 1000)');
    return o;
}

export async function main(argv) {
    const opts = parseArgs(argv);
    opts.runId = process.env.GITHUB_RUN_ID || `local-${Date.now()}`;
    const missing = ['FIREBASE_WEB_API_KEY', 'FIREBASE_BOT_EMAIL', 'FIREBASE_BOT_PASSWORD'].filter((k) => !process.env[k]);
    if (missing.length) throw new Error(`Brak zmiennych środowiskowych: ${missing.join(', ')} (ustaw je jako sekrety GitHub — patrz docs/n01-poller-setup.md).`);
    const fb = new FirebaseClient({
        apiKey: process.env.FIREBASE_WEB_API_KEY,
        email: process.env.FIREBASE_BOT_EMAIL,
        password: process.env.FIREBASE_BOT_PASSWORD,
        dbUrl: process.env.FIREBASE_DATABASE_URL || DEFAULT_DB_URL,
    });
    const session = await fb.signIn();
    log(`[poller] zalogowano bota (uid ${session.localId}), tryb ${opts.mode}${opts.matchId ? `, mecz ${opts.matchId}` : ''}${opts.dryRun ? ' [DRY-RUN]' : ''}.`);
    const users = (await fb.get('users')) || {};
    const config = (await fb.get('liveScore/config')) || {};
    const prefix = String(config.prefix || '').trim() || DEFAULT_PREFIX;
    log(`[poller] prefiks turnieju n01: ${prefix}.`);
    if (opts.matchId) {
        const res = await runSweep(fb, users, prefix, opts);
        if (res.missing) process.exitCode = 1;
        return res;
    }
    if (opts.mode === 'live') return runLive(fb, users, prefix, opts);
    if (opts.mode === 'sweep') return runSweep(fb, users, prefix, opts);
    // auto: live, jeśli aktywny — a po nim sweep (łapie też mecze bez live).
    const current = await fb.get('liveScore/current');
    if (current && current.active) {
        const liveRes = await runLive(fb, users, prefix, opts);
        log(`[poller] live zakończony (${liveRes.reason}).`);
    } else {
        log('[poller] brak aktywnej transmisji — robię sweep.');
    }
    return runSweep(fb, users, prefix, opts);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    main(process.argv.slice(2)).catch((e) => { console.error(`[poller] BŁĄD: ${e.message}`); process.exit(1); });
}
