import 'dotenv/config';
import fs from 'fs';
import { chromium } from 'playwright';
import { v2 as cloudinary } from 'cloudinary';
import { GoogleGenAI, Type } from '@google/genai';

cloudinary.config({
  cloud_name: (process.env.CLOUDINARY_CLOUD_NAME || '').trim(),
  api_key: (process.env.CLOUDINARY_API_KEY || '').trim(),
  api_secret: (process.env.CLOUDINARY_API_SECRET || '').trim(),
});

const GRAPH_VERSION = 'v22.0';
const DB_FILE = './posted-international.json';
const OUT_JPG = './latest_intl_result.jpg';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INTL_TEAMS = {
  IND: { name: 'INDIA', short: 'IND', code: 'in', color: '#0B5ED7', dark: '#041E42', handle: 'indiancricketteam' },
  AUS: { name: 'AUSTRALIA', short: 'AUS', code: 'au', color: '#1B5E20', dark: '#0A290C', handle: 'cricketcomau' },
  ENG: { name: 'ENGLAND', short: 'ENG', code: 'gb-eng', color: '#1338BE', dark: '#071447', handle: 'englandcricket' },
  SA:  { name: 'SOUTH AFRICA', short: 'SA', code: 'za', color: '#006847', dark: '#00261A', handle: 'proteasmen' },
  NZ:  { name: 'NEW ZEALAND', short: 'NZ', code: 'nz', color: '#1F2937', dark: '#030712', handle: 'blackcapsnz' },
  PAK: { name: 'PAKISTAN', short: 'PAK', code: 'pk', color: '#01411C', dark: '#001A0B', handle: 'therealpcb' },
  SL:  { name: 'SRI LANKA', short: 'SL', code: 'lk', color: '#0F2B6B', dark: '#05102B', handle: 'officialslc' },
  WI:  { name: 'WEST INDIES', short: 'WI', code: 'jm', color: '#7B001C', dark: '#2E000A', handle: 'windiescricket' },
  BAN: { name: 'BANGLADESH', short: 'BAN', code: 'bd', color: '#006A4E', dark: '#00291E', handle: 'bcbtigercricket' },
  AFG: { name: 'AFGHANISTAN', short: 'AFG', code: 'af', color: '#0057B8', dark: '#00204A', handle: 'afghanistancricketboard' },
  ZIM: { name: 'ZIMBABWE', short: 'ZIM', code: 'zw', color: '#D40000', dark: '#4A0000', handle: 'zimbabwecricket' },
};

function getPostedIds() {
  if (!fs.existsSync(DB_FILE)) return [];
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { return []; }
}

function savePostedId(matchId) {
  const ids = getPostedIds();
  if (!ids.includes(matchId)) {
    ids.push(matchId);
    fs.writeFileSync(DB_FILE, JSON.stringify(ids.slice(-200), null, 2));
  }
}

function calcCrr(scoreStr = '', oversStr = '') {
  const runs = parseInt(String(scoreStr).split('/')[0], 10);
  if (Number.isNaN(runs) || !oversStr) return '';
  const [whole, ballsPart] = String(oversStr).split('.');
  const totalBalls = parseInt(whole || '0', 10) * 6 + parseInt(ballsPart || '0', 10);
  if (!totalBalls) return '';
  return ((runs / totalBalls) * 6).toFixed(2);
}

function estimateTopPerformer(players = []) {
  if (!players.length) return { name: 'Star Performer', points: 0, statLine: '' };
  const scored = players.map((p) => {
    const runs = Number(p.runs || 0);
    const fours = Number(p.fours || 0);
    const sixes = Number(p.sixes || 0);
    const wickets = Number(p.wickets || 0);
    const maidens = Number(p.maidens || 0);
    const catches = Number(p.catches || 0);
    let pts = runs + fours + sixes * 2 + wickets * 25 + maidens * 8 + catches * 8;
    if (runs >= 100) pts += 16;
    else if (runs >= 50) pts += 8;
    else if (runs >= 30) pts += 4;
    if (wickets >= 5) pts += 16;
    else if (wickets >= 3) pts += 8;
    return { ...p, points: pts };
  });
  scored.sort((a, b) => b.points - a.points);
  const top = scored[0];
  const parts = [];
  if (top.runs) parts.push(`${top.runs}${top.balls ? ` (${top.balls})` : ''}`);
  if (top.wickets) parts.push(`${top.wickets}/${top.runsConceded ?? '-'}`);
  return { name: top.name, team: top.team, points: top.points, statLine: parts.join(' & ') || `${top.points} pts` };
}

function formatSeriesStatus(match) {
  if (match.seriesStatusText) return match.seriesStatusText.toUpperCase();
  const teamA = INTL_TEAMS[match.teamA]?.name || match.teamA;
  const teamB = INTL_TEAMS[match.teamB]?.name || match.teamB;
  const wA = Number(match.seriesWinsA ?? 0);
  const wB = Number(match.seriesWinsB ?? 0);
  const total = Number(match.seriesLength || 0);
  const prefix = total ? `${total}-MATCH SERIES ` : 'SERIES ';
  if (wA === wB) return `${prefix}LEVEL ${wA}-${wB}`;
  if (wA > wB) return `${teamA} LEADS ${prefix}${wA}-${wB}`;
  return `${teamB} LEADS ${prefix}${wB}-${wA}`;
}

async function verifyPlayerImage(dataUri, playerName, teamName) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return true;
  try {
    const m = dataUri.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!m) return false;
    const ai = new GoogleGenAI({ apiKey });
    const res = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: [
        { inlineData: { mimeType: m[1], data: m[2] } },
        `Does this image clearly show cricketer ${playerName} or a ${teamName} cricket match/celebration? Return match=false for cartoons, cakes, birthday parties, unrelated people, or images with large watermarks like Getty.`,
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: { match: { type: Type.BOOLEAN }, reason: { type: Type.STRING } },
          required: ['match', 'reason'],
        },
      },
    });
    const verdict = JSON.parse(res.text || '{}');
    if (!verdict.match) console.log(`[Vision] Rejected: ${verdict.reason}`);
    return Boolean(verdict.match);
  } catch (err) {
    console.warn(`[Vision] Skipped: ${err.message}`);
    return true;
  }
}

async function fetchHeroImage(browser, { winningTeam, topPerformerName, format = 'T20I' }) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });
  try {
    const q = `${topPerformerName} ${winningTeam?.name || ''} cricket ${format} match photo`;
    await page.goto(
      `https://www.bing.com/images/search?q=${encodeURIComponent(q)}&qft=+filterui:imagesize-large&form=IRFLTR`,
      { waitUntil: 'domcontentloaded', timeout: 15000 }
    );
    await page.waitForTimeout(1800);

    const tokens = topPerformerName.toLowerCase().split(/\s+/).filter((t) => t.length >= 3);
    const candidates = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a.iusc'))
        .slice(0, 12)
        .map((a) => {
          try {
            const meta = JSON.parse(a.getAttribute('m') || '{}');
            return { url: meta.murl || '', title: a.getAttribute('aria-label') || meta.t || '' };
          } catch { return { url: '', title: '' }; }
        })
        .filter((c) => c.url.startsWith('http'))
    );

    const filtered = candidates
      .filter((c) => !/getty|shutterstock|alamy|cake|birthday|party|cartoon|wallpaper|meme/i.test(`${c.title} ${c.url}`))
      .sort((a, b) => {
        const s = (x) =>
          tokens.filter((t) => x.title.toLowerCase().includes(t)).length * 2 +
          (/cricket|jersey|match|stadium|century/i.test(x.title) ? 1 : 0);
        return s(b) - s(a);
      });

    for (const item of filtered.slice(0, 4)) {
      try {
        const res = await page.request.get(item.url, { timeout: 9000 });
        if (!res.ok()) continue;
        const ct = res.headers()['content-type'] || '';
        if (!ct.startsWith('image/')) continue;
        const buf = await res.body();
        if (buf.length < 35000) continue;
        const dataUri = `data:${ct.split(';')[0]};base64,${buf.toString('base64')}`;
        if (await verifyPlayerImage(dataUri, topPerformerName, winningTeam?.name || 'cricket')) {
          return dataUri;
        }
      } catch {}
    }
  } finally {
    await page.close();
  }
  return '';
}

async function renderIntlCard(browser, match, heroDataUri, topPerformer, outPath = OUT_JPG) {
  if (!fs.existsSync('./IntlTemplate.png')) {
    throw new Error('Missing IntlTemplate.png in repo root! Save your template image as IntlTemplate.png and push to main.');
  }

  const teamA = INTL_TEAMS[match.teamA] || { name: match.teamA, short: match.teamA, code: 'in', color: '#0B5ED7', dark: '#041E42' };
  const teamB = INTL_TEAMS[match.teamB] || { name: match.teamB, short: match.teamB, code: 'nz', color: '#1F2937', dark: '#030712' };
  const winner = INTL_TEAMS[match.winner] || teamA;
  const crrA = match.crrA || calcCrr(match.scoreA, match.oversA);
  const crrB = match.crrB || calcCrr(match.scoreB, match.oversB);
  const seriesLine = formatSeriesStatus(match);

  const templateBase64 = `data:image/png;base64,${fs.readFileSync('./IntlTemplate.png').toString('base64')}`;
  const flagUrlA = `https://flagcdn.com/w320/${teamA.code}.png`;
  const flagUrlB = `https://flagcdn.com/w320/${teamB.code}.png`;

  const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
  try {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', Arial, sans-serif; }
  body {
    width: 1080px;
    height: 1350px;
    position: relative;
    overflow: hidden;
    background: #000;
  }
  /* 1. Exact IntlTemplate.png base */
  .bg-template {
    position: absolute;
    inset: 0;
    width: 1080px;
    height: 1350px;
    object-fit: cover;
    z-index: 1;
  }
  /* 2. Soft country flags blended over the left/right stadium crowd */
  .stadium-flag {
    position: absolute;
    top: 470px;
    width: 240px;
    height: 145px;
    object-fit: cover;
    opacity: 0.40;
    border-radius: 6px;
    z-index: 2;
    mask-image: radial-gradient(ellipse at center, black 45%, transparent 100%);
    -webkit-mask-image: radial-gradient(ellipse at center, black 45%, transparent 100%);
  }
  .flag-left { left: 26px; transform: rotate(-5deg); }
  .flag-right { right: 26px; transform: rotate(5deg); }

  /* 3. Subtle winner-color glow behind the MATCH RESULT area */
  .winner-tint {
    position: absolute;
    top: 135px;
    left: 160px;
    right: 160px;
    height: 310px;
    background: radial-gradient(ellipse at center, ${winner.color}55 0%, transparent 70%);
    z-index: 2;
    pointer-events: none;
  }

  /* 4. Hero photo tucked cleanly in the stadium center (never covers MATCH RESULT) */
  .hero-stage {
    position: absolute;
    top: 465px;
    left: 240px;
    right: 240px;
    height: 455px;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    overflow: hidden;
    z-index: 3;
    mask-image: radial-gradient(ellipse 85% 95% at 50% 60%, black 60%, transparent 100%);
    -webkit-mask-image: radial-gradient(ellipse 85% 95% at 50% 60%, black 60%, transparent 100%);
  }
  .hero-img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: center bottom;
  }

  /* 5. Split country color overlay strictly inside the template's bottom scoreboard box */
  .score-box {
    position: absolute;
    bottom: 106px;
    left: 86px;
    right: 86px;
    height: 238px;
    border-radius: 14px;
    overflow: hidden;
    display: grid;
    grid-template-columns: 1fr 1fr;
    border: 2px solid #d4af37;
    z-index: 4;
  }
  .team-panel {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 8px 20px;
  }
  .team-left { background: linear-gradient(135deg, ${teamA.color}e6 0%, ${teamA.dark}f2 100%); }
  .team-right { background: linear-gradient(225deg, ${teamB.color}e6 0%, ${teamB.dark}f2 100%); }
  .team-head { display: flex; align-items: center; gap: 10px; }
  .flag-icon { width: 34px; height: 22px; object-fit: cover; border-radius: 3px; border: 1px solid rgba(255,255,255,0.4); }
  .team-code { font-size: 28px; font-weight: 900; color: #fff; letter-spacing: 1px; }
  .score { font-size: 62px; font-weight: 900; color: #fff; line-height: 1.05; margin-top: 4px; }
  .score-slash { color: #e5c158; }
  .overs-crr { font-size: 17px; font-weight: 700; color: #e2e8f0; margin-top: 4px; }

  .vs-badge {
    position: absolute;
    bottom: 198px;
    left: 50%;
    transform: translateX(-50%);
    width: 52px;
    height: 52px;
    border-radius: 50%;
    background: #111827;
    border: 2px solid #d4af37;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 19px;
    font-weight: 900;
    color: #f8e3a1;
    z-index: 6;
  }

  .winner-text {
    position: absolute;
    bottom: 92px;
    left: 50%;
    transform: translateX(-50%);
    width: 66%;
    text-align: center;
    font-size: 26px;
    font-weight: 900;
    color: #09090b;
    letter-spacing: 1px;
    z-index: 6;
  }

  .perf-pill {
    position: absolute;
    bottom: 356px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(5, 13, 30, 0.9);
    border: 1.5px solid #e5c158;
    padding: 6px 20px;
    border-radius: 999px;
    font-size: 17px;
    font-weight: 800;
    color: #fde047;
    white-space: nowrap;
    z-index: 6;
  }

  .series-strip {
    position: absolute;
    bottom: 42px;
    left: 50%;
    transform: translateX(-50%);
    font-size: 18px;
    font-weight: 800;
    letter-spacing: 1.5px;
    color: #f8fafc;
    text-shadow: 0 2px 6px rgba(0,0,0,0.9);
    white-space: nowrap;
    z-index: 6;
  }

  .footer {
    position: absolute;
    bottom: 12px;
    left: 0;
    right: 0;
    text-align: center;
    font-size: 16px;
    font-weight: 600;
    color: #cbd5e1;
    z-index: 6;
  }
</style>
</head>
<body>
  <img class="bg-template" src="${templateBase64}" />
  <div class="winner-tint"></div>
  <img class="stadium-flag flag-left" src="${flagUrlA}" />
  <img class="stadium-flag flag-right" src="${flagUrlB}" />
  <div class="hero-stage">
    ${heroDataUri ? `<img class="hero-img" src="${heroDataUri}" />` : ''}
  </div>
  <div class="perf-pill">BEST PERFORMER: ${topPerformer.name.toUpperCase()} - ${topPerformer.statLine} (${topPerformer.points} PTS)</div>
  <div class="score-box">
    <div class="team-panel team-left">
      <div class="team-head"><img class="flag-icon" src="${flagUrlA}" /><span class="team-code">${teamA.short}</span></div>
      <div class="score">${String(match.scoreA).replace('/', '<span class="score-slash">/</span>')}</div>
      <div class="overs-crr">${match.oversA} OVERS${crrA ? ` | CRR ${crrA}` : ''}</div>
    </div>
    <div class="team-panel team-right">
      <div class="team-head"><img class="flag-icon" src="${flagUrlB}" /><span class="team-code">${teamB.short}</span></div>
      <div class="score">${String(match.scoreB).replace('/', '<span class="score-slash">/</span>')}</div>
      <div class="overs-crr">${match.oversB} OVERS${crrB ? ` | CRR ${crrB}` : ''}</div>
    </div>
  </div>
  <div class="vs-badge">VS</div>
  <div class="winner-text">${winner.name} ${match.resultText}</div>
  <div class="series-strip">${seriesLine}</div>
  <div class="footer">eviwibe.com | exoticniche.com</div>
</body>
</html>`;

    await page.setContent(html, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(400);
    await page.screenshot({ path: outPath, type: 'jpeg', quality: 92 });
    return outPath;
  } finally {
    await page.close();
  }
}

function buildCaption(match, topPerformer) {
  const winner = INTL_TEAMS[match.winner] || { name: match.winner, short: match.winner };
  const teamA = INTL_TEAMS[match.teamA] || { short: match.teamA, handle: '' };
  const teamB = INTL_TEAMS[match.teamB] || { short: match.teamB, handle: '' };
  const seriesLine = formatSeriesStatus(match);
  const handles = [teamA.handle, teamB.handle].filter(Boolean).map((h) => `@${h}`).join(' ');
  const fmtTag = (match.format || 't20i').toLowerCase();

  return (
    `${winner.name} ${match.resultText}!\n` +
    `${teamA.short}: ${match.scoreA} (${match.oversA}) vs ${teamB.short}: ${match.scoreB} (${match.oversB})\n` +
    `${seriesLine}\n` +
    `Best Performer: ${topPerformer.name} - ${topPerformer.statLine} (${topPerformer.points} pts)\n\n` +
    `Drop your thoughts on the match below! ${handles}\n\n` +
    `#${teamA.short.toLowerCase()}vs${teamB.short.toLowerCase()} #${fmtTag} #${teamA.short.toLowerCase()} #${teamB.short.toLowerCase()} ` +
    `#teamindia #indiancricket #cricket #cricketnews #matchresult #internationalcricket ` +
    `#cricketupdates #cricketfans #cricketlover #cricketindia #icc #bcci #sportsnews #breakingnews #eviwibe #exoticniche`
  );
}

async function publishToInstagram(imagePath, caption) {
  const igUserId = (process.env.IG_USER_ID || '').trim();
  const token = (process.env.IG_ACCESS_TOKEN || '').trim();
  const { secure_url, public_id } = await cloudinary.uploader.upload(imagePath, {
    folder: 'insta-news-bot-intl',
    format: 'jpg',
  });

  try {
    const createRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_url: secure_url, caption, access_token: token }),
    });
    const createData = await createRes.json();
    if (!createData.id) throw new Error(`IG container failed: ${JSON.stringify(createData)}`);
    await sleep(4000);

    const pubRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creation_id: createData.id, access_token: token }),
    });
    const pubData = await pubRes.json();
    if (!pubData.id) throw new Error(`IG publish failed: ${JSON.stringify(pubData)}`);
    return pubData.id;
  } finally {
    await cloudinary.uploader.destroy(public_id).catch(() => {});
  }
}

async function autoFetchLatestUnpostedMatch() {
  const postedIds = getPostedIds();
  const baseUrl = 'https://cricbuzz-live.vercel.app';

  console.log('[Auto-Fetch] Checking recent international matches...');
  const res = await fetch(`${baseUrl}/v1/matches/recent?type=international`);
  if (!res.ok) throw new Error(`Recent matches API returned HTTP ${res.status}`);
  const json = await res.json();
  const matches = json?.data?.matches || [];

  for (const m of matches) {
    const matchId = `intl-${m.id}`;
    if (!m.id || postedIds.includes(matchId)) continue;

    const overview = String(m.overview || '').trim();
    if (!/won by/i.test(overview)) continue; // only completed matches with a result

    const teams = Array.isArray(m.teams) ? m.teams : [];
    if (teams.length < 2) continue;

    // Parse team codes and scores
    const parseCode = (name = '') => {
      const upper = name.toUpperCase();
      for (const [code, info] of Object.entries(INTL_TEAMS)) {
        if (upper.includes(info.name) || upper.startsWith(code)) return code;
      }
      return upper.replace(/[^A-Z]/g, '').slice(0, 3) || 'IND';
    };

    const parseScore = (raw = '') => {
      const scoreMatch = String(raw).match(/(\d+(?:\/\d+)?)/);
      const ovMatch = String(raw).match(/\(([\d.]+)\s*ov/i);
      return {
        score: scoreMatch ? scoreMatch[1] : '0/0',
        overs: ovMatch ? ovMatch[1] : '20.0',
      };
    };

    const teamA = parseCode(teams[0]?.team || '');
    const teamB = parseCode(teams[1]?.team || '');
    const sA = parseScore(teams[0]?.run || '');
    const sB = parseScore(teams[1]?.run || '');

    const winnerName = overview.split(/won by/i)[0].trim();
    const winner = parseCode(winnerName);
    const marginMatch = overview.match(/(won by .*)/i);
    const resultText = marginMatch ? marginMatch[1].toUpperCase() : overview.toUpperCase();

    // Fetch live/detail scorecard for player stats if available
    let players = [];
    try {
      const detailRes = await fetch(`${baseUrl}/v1/score/${m.id}`);
      if (detailRes.ok) {
        const detailJson = await detailRes.json();
        const d = detailJson?.data || {};
        if (d.batsmanOne && d.batsmanOneRun) {
          players.push({
            name: d.batsmanOne,
            team: winner,
            runs: Number(d.batsmanOneRun) || 0,
            balls: String(d.batsmanOneBall || '').replace(/[^\d]/g, ''),
          });
        }
      }
    } catch {}

    return {
      matchId,
      seriesTitle: m.title || `${INTL_TEAMS[teamA]?.name || teamA} VS ${INTL_TEAMS[teamB]?.name || teamB}`,
      matchLabel: 'INTERNATIONAL',
      format: /test/i.test(m.title || '') ? 'TEST' : /odi/i.test(m.title || '') ? 'ODI' : 'T20I',
      venue: String(m.timeAndPlace?.place || '').replace(/^at\s+/i, '').toUpperCase(),
      teamA,
      teamB,
      scoreA: sA.score,
      oversA: sA.overs,
      scoreB: sB.score,
      oversB: sB.overs,
      winner,
      resultText,
      seriesStatusText: overview.toUpperCase(),
      players,
    };
  }

  return null;
}

// Gemini Vision QA check on the final rendered scorecard image
async function verifyRenderedScorecard(imagePath, match, topPerformer) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    console.warn('[QA] GEMINI_API_KEY missing — skipping scorecard QA.');
    return { approved: true, reason: 'No API key' };
  }

  try {
    const base64Data = fs.readFileSync(imagePath).toString('base64');
    const ai = new GoogleGenAI({ apiKey });

    const prompt = `Inspect this rendered International Cricket Match Result card before posting to Instagram.
Expected fetched match data:
- Team A: ${match.teamA} | Score: ${match.scoreA} | Overs: ${match.oversA}
- Team B: ${match.teamB} | Score: ${match.scoreB} | Overs: ${match.oversB}
- Winner / Result: ${match.winner} ${match.resultText}
- Series Status: ${formatSeriesStatus(match)}
- Best Performer: ${topPerformer.name} (${topPerformer.statLine})

Check strictly:
1) Are the scores, overs, winner text, and series standing accurately displayed and clearly readable?
2) Is there any garbled/corrupted text, overlapping elements, or clipped words?
3) Is the MATCH RESULT header clean and uncovered?`;

    const res = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: [
        { inlineData: { mimeType: 'image/jpeg', data: base64Data } },
        prompt,
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            approved: { type: Type.BOOLEAN },
            reason: { type: Type.STRING },
            dropHero: { type: Type.BOOLEAN },
          },
          required: ['approved', 'reason', 'dropHero'],
        },
      },
    });

    const verdict = JSON.parse(res.text || '{}');
    console.log(`[QA] Gemini Verdict: approved=${verdict.approved} | ${verdict.reason}`);
    return {
      approved: Boolean(verdict.approved),
      reason: verdict.reason || '',
      dropHero: Boolean(verdict.dropHero),
    };
  } catch (err) {
    console.warn(`[QA] Gemini check skipped due to error: ${err.message}`);
    return { approved: true, reason: err.message, dropHero: false };
  }
}

// Gemini Vision QA check on the final rendered scorecard image


async function main() {
  console.log('[Auto-Fetch] Checking for new unposted completed international matches...');
  const match = await autoFetchLatestUnpostedMatch();
  if (!match) {
    console.log('[Auto-Fetch] No new unposted completed international matches right now.');
    return;
  }

  console.log(`[Auto-Fetch] Found unposted match: ${match.matchId} (${match.teamA} vs ${match.teamB})`);
  if (getPostedIds().includes(match.matchId)) {
    console.log(`[Skip] Match ${match.matchId} already posted.`);
    return;
  }

  const topPerformer = estimateTopPerformer(match.players || []);
  const browser = await chromium.launch();
  try {
    const winnerObj = INTL_TEAMS[match.winner] || INTL_TEAMS[match.teamA];
    let heroDataUri = await fetchHeroImage(browser, {
      winningTeam: winnerObj,
      topPerformerName: topPerformer.name,
      format: match.format || 'T20I',
    });

    // Attempt 1: Render card and run Gemini Vision QA
    await renderIntlCard(browser, match, heroDataUri, topPerformer, OUT_JPG);
    let qa = await verifyRenderedScorecard(OUT_JPG, match, topPerformer);

    // If Gemini rejects the card, automatically redesign/re-render once and re-check
    if (!qa.approved) {
      console.warn(`[QA] Redesigning card automatically because: ${qa.reason}`);
      if (qa.dropHero) {
        console.log('[QA] Dropping hero overlay for cleaner stadium + scorecard layout.');
        heroDataUri = '';
      }
      await renderIntlCard(browser, match, heroDataUri, topPerformer, OUT_JPG);
      qa = await verifyRenderedScorecard(OUT_JPG, match, topPerformer);
      if (!qa.approved) {
        console.warn(`[QA] Second check still flagged an issue (${qa.reason}) — uploading clean no-hero fallback.`);
        await renderIntlCard(browser, match, '', topPerformer, OUT_JPG);
      }
    }

    const caption = buildCaption(match, topPerformer);
    const mediaId = await publishToInstagram(OUT_JPG, caption);
    savePostedId(match.matchId);
    console.log(`SUCCESS! Published International Match Result. Media ID: ${mediaId}`);
  } finally {
    if (fs.existsSync(OUT_JPG)) fs.unlinkSync(OUT_JPG);
    await browser.close();
  }
}

main().catch((err) => {
  console.error('International match result failed:', err);
  process.exit(1);
});