// scripts/n01-poller.test.mjs
// Testy pollera TYLKO na danych mock (bez Firebase i bez prawdziwego n01).
// Uruchomienie: node --test scripts/n01-poller.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseN01, liveCandidates, summaryToReportData, canApplyReport, isTestMatch, isSweepableMatch } from './n01-poller.mjs';

const USERS = {
    'uid-p1': { firstName: 'Kuba', lastName: 'Smycz', n01Code: 'AAAA' },
    'uid-p2': { firstName: 'Kacper', lastName: 'Michalewski', n01Code: 'BBBB' },
};
const CUR = { matchId: 'match-1', p1Uid: 'uid-p1', p2Uid: 'uid-p2', c1: 'AAAA', c2: 'BBBB' };
const MATCH = { p1Uid: 'uid-p1', p2Uid: 'uid-p2', p1Name: 'Kuba Smycz', p2Name: 'Kacper Michalewski' };

// Pomocnik: leg. arr[0] to wiersz „o bulla” (parseN01 robi slice(1)).
// Runda: {score, left, darts}. Zwycięzca lega kończy rundą z left: 0,
// a left z rundy przedostatniej to wartość finishu.
function leg(p1Rounds, p2Rounds, currentPlayer = 0) {
    const mk = (rounds) => [{ score: 0, left: 301 }, ...rounds.map(([score, left]) => ({ score, left, darts: 3 }))];
    return { endFlag: 1, currentPlayer, currentRound: 1, playerData: [mk(p1Rounds), mk(p2Rounds)] };
}

// Mecz 3-1 dla Kuby (Best of 4, limitLeg 3, start 301):
// leg 1: Kuba 140,100,61 (finish 61); Kacper 100,80.
// leg 2: Kacper 140,60,101 (finish 101); Kuba 100,100.
// leg 3: Kuba 180,121 (finish 121); Kacper 100.
// leg 4: Kuba 100,100,101 (finish 101); Kacper 60,60,60.
function mockN01(statsOverride = {}) {
    return {
        title: 'Kuba Smycz vs Kacper Michalewski',
        startScore: 301,
        limitLeg: 3,
        maxRound: 12,
        endMatch: 1,
        updateTime: 1765300000000,
        rev_p: 1,
        statsData: [
            { tpid: 'AAAA', name: 'Kuba Smycz', winLegs: 3, ppr: 62.5, allScore: 1206, allDarts: 58, ...statsOverride.p1 },
            { tpid: 'BBBB', name: 'Kacper Michalewski', winLegs: 1, ppr: 55.25, allScore: 905, allDarts: 49, ...statsOverride.p2 },
        ],
        legData: [
            leg([[140, 161], [100, 61], [61, 0]], [[100, 201], [80, 121]]),
            leg([[100, 201], [100, 101]], [[140, 161], [60, 101], [101, 0]], 1),
            leg([[180, 121], [121, 0]], [[100, 201]]),
            leg([[100, 201], [100, 101], [101, 0]], [[60, 241], [60, 181], [60, 121]]),
        ],
    };
}

test('liveCandidates: bez prefiksu rr_0..rr_5 w obu kolejnościach, z prefiksem tylko 2', () => {
    const c = liveCandidates('t_30JY_2230', 'AAAA', 'BBBB');
    assert.equal(c.length, 12);
    assert.equal(c[0], 't_30JY_2230_rr_0_AAAA_BBBB');
    assert.equal(c[1], 't_30JY_2230_rr_0_BBBB_AAAA');
    assert.equal(c[10], 't_30JY_2230_rr_5_AAAA_BBBB');
    assert.deepEqual(liveCandidates('t_30JY_2230_rr_2_', 'AAAA', 'BBBB'),
        ['t_30JY_2230_rr_2_AAAA_BBBB', 't_30JY_2230_rr_2_BBBB_AAAA']);
});

test('parseN01: legi, statystyki i średnie z mocka (średnia wprost z n01: ppr)', () => {
    const out = parseN01(mockN01(), CUR, USERS);
    assert.equal(out.ended, true);
    assert.equal(out.data.status, 'ended');
    assert.equal(out.data.target, 3);
    const [p1, p2] = out.data.players;
    assert.equal(p1.legs, 3);
    assert.equal(p2.legs, 1);
    assert.equal(p1.avg, 62.5); // ppr z statsData
    assert.equal(p2.avg, 55.25);
    const s1 = out.summary.byUid['uid-p1'];
    const s2 = out.summary.byUid['uid-p2'];
    // Kuba: 301+200+301+301 = 1103 pkt; 180 x1, 140 x1, 100 x7, 80 x0; finishy 61,121,101 -> hf 121, others [61,101]
    assert.deepEqual(s1, { legs: 3, avg: 62.5, hf: 121, others: [61, 101], c80: 0, c100: 7, c140: 1, c180: 1 });
    // Kacper: 180+301+100+180 = 761 pkt; 180 x0, 140 x1, 100 x3, 80 x1; finish 101 -> hf 101, others []
    assert.deepEqual(s2, { legs: 1, avg: 55.25, hf: 101, others: [], c80: 1, c100: 3, c140: 1, c180: 0 });
});

test('parseN01: średnia z allScore/allDarts, gdy n01 nie podaje ppr', () => {
    const j = mockN01({ p1: { ppr: undefined, allScore: 900, allDarts: 50 }, p2: { ppr: undefined, allScore: 800, allDarts: 50 } });
    // ppr: undefined -> JSON-owo brak; avgOf przechodzi do gałęzi allScore/allDarts (mecz zakończony, więc bez doliczania).
    delete j.statsData[0].ppr;
    delete j.statsData[1].ppr;
    const out = parseN01(j, CUR, USERS);
    assert.equal(out.summary.byUid['uid-p1'].avg, 54); // 900/50*3
    assert.equal(out.summary.byUid['uid-p2'].avg, 48); // 800/50*3
});

test('parseN01: dopasowanie po nazwisku, gdy kod tpid nie pasuje', () => {
    const j = mockN01();
    j.statsData[0].tpid = 'XXXX';
    j.statsData[1].tpid = 'YYYY';
    const out = parseN01(j, { ...CUR, c1: 'ZZZZ', c2: 'WWWW' }, USERS);
    assert.equal(out.data.players[0].legs, 3);
    assert.equal(out.data.players[1].legs, 1);
});

test('summaryToReportData: mapowanie identyczne jak liveApplySummary', () => {
    const out = parseN01(mockN01(), CUR, USERS);
    assert.deepEqual(summaryToReportData(out.summary, MATCH), {
        s1: 3, s2: 1, avg1: 62.5, avg2: 55.25, hf1: 121, hf2: 101,
        of1: '61,101', of2: 0,
        s80_1: 0, s100_1: 7, s140_1: 1, s180_1: 1,
        s80_2: 1, s100_2: 3, s140_2: 1, s180_2: 0,
    });
    assert.equal(summaryToReportData({ ended: false, byUid: {} }, MATCH), null);
});

test('canApplyReport: tylko zakończony mecz bez reportData', () => {
    const out = parseN01(mockN01(), CUR, USERS);
    assert.equal(canApplyReport(MATCH, out.summary), true);
    assert.equal(canApplyReport({ ...MATCH, reportData: { s1: 3, s2: 1 } }, out.summary), false);
    assert.equal(canApplyReport(MATCH, { ended: false, byUid: {} }), false);
    assert.equal(canApplyReport(null, out.summary), false);
});

test('isTestMatch / isSweepableMatch: wpis testowy ALD TEST i gracze „1”/„2” odpadają', () => {
    assert.equal(isTestMatch({ p1Name: 'ALD TEST', p2Name: 'Kuba Smycz' }), true);
    assert.equal(isTestMatch({ p1Name: '1', p2Name: '2' }), true);
    assert.equal(isTestMatch(MATCH), false);
    assert.equal(isSweepableMatch(MATCH, USERS), true);
    assert.equal(isSweepableMatch({ ...MATCH, p1Name: 'ALD TEST' }, USERS), false);
    assert.equal(isSweepableMatch(MATCH, { 'uid-p1': USERS['uid-p1'] }), false); // brak kodu p2
    assert.equal(isSweepableMatch({ ...MATCH, reportData: { s1: 1 } }, USERS), false);
});
