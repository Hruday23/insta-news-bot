import { GoogleGenAI, Type } from '@google/genai';
import 'dotenv/config';
import fs from 'fs';
import { chromium } from 'playwright';
import { v2 as cloudinary } from 'cloudinary';

cloudinary.config({
  cloud_name: (process.env.CLOUDINARY_CLOUD_NAME || '').trim(),
  api_key: (process.env.CLOUDINARY_API_KEY || '').trim(),
  api_secret: (process.env.CLOUDINARY_API_SECRET || '').trim(),
});

const GRAPH_VERSION = 'v22.0';
const DB_FILE = './posted-international.json';
const OUT_JPG = './latest_intl_result.jpg';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Official International Team Colors, Flags & Handles
const INTL_TEAMS = {
  IND: { name: 'INDIA', short: 'IND', flag: 'ðŸ‡®ðŸ‡³', color: '#0B5ED7', dark: '#041E42', handle: 'indiancricketteam' },
  AUS: { name: 'AUSTRALIA', short: 'AUS', flag: 'ðŸ‡¦ðŸ‡º', color: '#1B5E20', dark: '#0A290C', handle: 'cricketcomau' },
  ENG: { name: 'ENGLAND', short: 'ENG', flag: 'ðŸ´ó §ó ¢ó ¥ó ®ó §ó ¿', color: '#1338BE', dark: '#071447', handle: 'englandcricket' },
  SA:  { name: 'SOUTH AFRICA', short: 'SA', flag: 'ðŸ‡¿ðŸ‡¦', color: '#006847', dark: '#00261A', handle: 'proteasmen' },
  NZ:  { name: 'NEW ZEALAND', short: 'NZ', flag: 'ðŸ‡³ðŸ‡¿', color: '#1F2937', dark: '#030712', handle: 'blackcapsnz' },
  PAK: { name: 'PAKISTAN', short: 'PAK', flag: 'ðŸ‡µðŸ‡°', color: '#01411C', dark: '#001A0B', handle: 'therealpcb' },
  SL:  { name: 'SRI LANKA', short: 'SL', flag: 'ðŸ‡±ðŸ‡°', color: '#0F2B6B', dark: '#05102B', handle: 'officialslc' },
  WI:  { name: 'WEST INDIES', short: 'WI', flag: 'ðŸï¸', color: '#7B001C', dark: '#2E000A', handle: 'windiescricket' },
  BAN: { name: 'BANGLADESH', short: 'BAN', flag: 'ðŸ‡§ðŸ‡©', color: '#006A4E', dark: '#00291E', handle: 'bcbtigercricket' },
  AFG: { name: 'AFGHANISTAN', short: 'AFG', flag: 'ðŸ‡¦ðŸ‡«', color: '#0057B8', dark: '#00204A', handle: 'afghanistancricketboard' },
  ZIM: { name: 'ZIMBABWE', short: 'ZIM', flag: 'ðŸ‡¿ðŸ‡¼', color: '#D40000', dark: '#4A0000', handle: 'zimbabwecricket' },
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

// Compute CRR automatically from score string ("212/4") and overs ("20.0" or "18.4")
function calcCrr(scoreStr = '', oversStr = '') {
  const runs = parseInt(String(scoreStr).split('/')[0], 10);
  if (Number.isNaN(runs) || !oversStr) return '';
  const [whole, ballsPart] = String(oversStr).split('.');
  const totalBalls = parseInt(whole || '0', 10) * 6 + parseInt(ballsPart || '0', 10);
  if (!totalBalls) return '';
  return ((runs / totalBalls) * 6).toFixed(2);
}

// Estimate Top Performer by impact/fantasy points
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
  return {
    name: top.name,
    team: top.team,
    points: top.points,
    statLine: parts.join(' & ') || `${top.points} pts`,
  };
}

// Build exact series status banner string
function formatSeriesStatus(match) {
  if (match.seriesStatusText) return match.seriesStatusText.toUpperCase();
  const teamA = INTL_TEAMS[match.teamA]?.name || match.teamA;
  const teamB = INTL_TEAMS[match.teamB]?.name || match.teamB;
  const wA = Number(match.seriesWinsA ?? 0);
  const wB = Number(match.seriesWinsB ?? 0);
  const total = Number(match.seriesLength || 0);
  const prefix = total ? `${total}-MATCH SERIES ` : 'SERIES ';
  if (wA === wB) return `${prefix}LEVEL ${wA}â€“${wB}`;
  if (wA > wB) return `${teamA} LEADS ${prefix}${wA}â€“${wB}`;
  return `${teamB} LEADS ${prefix}${wB}â€“${wA}`;
}

// Fetch celebration/match photo or player jersey portrait
async function verifyPlayerImage(dataUri, playerName, teamName) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return true; // skip only if key missing
  try {
    const m = dataUri.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!m) return false;
    const ai = new GoogleGenAI({ apiKey });
    const res = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: [
        { inlineData: { mimeType: m[1], data: m[2] } },
        `Does this image clearly show cricketer ${playerName} or a ${teamName} cricket match/celebration? Return match=false for cartoons, cakes, birthday parties, unrelated people, or random graphics.`,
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
    if (!verdict.match) console.log(`[Vision] Rejected candidate: ${verdict.reason}`);
    return Boolean(verdict.match);
  } catch (err) {
    console.warn(`[Vision] Check skipped: ${err.message}`);
    return true;
  }
}

async function fetchHeroImage(browser, { winningTeam, topPerformerName, format = 'T20I' }) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });
  try {
    const q = `${topPerformerName} ${winningTeam?.name || ''} cricket ${format} match photo`;
    console.log(`[Image] Searching: "${q}"`);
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

    // Filter out party/cartoon junk and rank tiles that mention the player or cricket
    const filtered = candidates
      .filter((c) => !/cake|birthday|party|shimmer|cartoon|decor|wallpaper|meme|drawing/i.test(`${c.title} ${c.url}`))
      .sort((a, b) => {
        const score = (x) =>
          tokens.filter((t) => x.title.toLowerCase().includes(t)).length * 2 +
          (/cricket|jersey|match|stadium|century/i.test(x.title) ? 1 : 0);
        return score(b) - score(a);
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
          console.log(`[Image] Verified photo: "${item.title}"`);
          return dataUri;
        }
      } catch {}
    }
  } finally {
    await page.close();
  }
  return '';
}
// Render 1080x1350 International Match Result Card (Blue & Gold glassmorphic scoreboard)
async function renderIntlCard(browser, match, heroDataUri, topPerformer, outPath = OUT_JPG) {
  const teamA = INTL_TEAMS[match.teamA] || { name: match.teamA, short: match.teamA, flag: '', color: '#0B5ED7', dark: '#041E42' };
  const teamB = INTL_TEAMS[match.teamB] || { name: match.teamB, short: match.teamB, flag: '', color: '#1B5E20', dark: '#0A290C' };
  const winner = INTL_TEAMS[match.winner] || teamA;

  const crrA = match.crrA || calcCrr(match.scoreA, match.oversA);
  const crrB = match.crrB || calcCrr(match.scoreB, match.oversB);
  const seriesLine = formatSeriesStatus(match);

  const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
  try {
    const html = `<!DOCTYPE html>
<html>
<head>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', Arial, sans-serif; }
  body {
    width: 1080px;
    height: 1350px;
    position: relative;
    background: #030918;
    color: #ffffff;
    overflow: hidden;
    border: 10px solid ${winner.color};
  }
  .bg-stadium {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(circle at 18% 22%, rgba(255,255,255,0.16) 0%, transparent 28%),
      radial-gradient(circle at 82% 22%, rgba(255,255,255,0.16) 0%, transparent 28%),
      radial-gradient(circle at 50% 42%, ${winner.color}44 0%, transparent 62%),
      linear-gradient(180deg, #06132d 0%, #030a18 68%, #02050c 100%);
    z-index: 1;
  }
  .top-header {
    position: absolute;
    top: 34px;
    left: 0;
    right: 0;
    text-align: center;
    z-index: 6;
  }
  .series-title {
    font-size: 28px;
    font-weight: 900;
    letter-spacing: 2px;
    text-transform: uppercase;
    margin-bottom: 8px;
    text-shadow: 0 3px 10px rgba(0,0,0,0.7);
  }
  .completed-pill {
    display: inline-block;
    padding: 6px 26px;
    border-radius: 999px;
    border: 2px solid #d4af37;
    background: rgba(11, 20, 40, 0.72);
    color: #f8e3a1;
    font-size: 18px;
    font-weight: 800;
    letter-spacing: 2px;
  }
  .title-wrap {
    position: absolute;
    top: 120px;
    left: 0;
    right: 0;
    text-align: center;
    z-index: 4;
  }
  .title-match, .title-result {
    font-weight: 900;
    line-height: 0.9;
    background: linear-gradient(180deg, #2b6cb0 0%, #0a2540 55%, #051329 100%);
    -webkit-background-clip: text;
    color: transparent;
    -webkit-text-stroke: 4px #e5c158;
    filter: drop-shadow(0 12px 24px rgba(0,0,0,0.85));
  }
  .title-match { font-size: 112px; letter-spacing: 2px; }
  .title-result { font-size: 132px; letter-spacing: -1px; margin-top: 2px; }
  .hero-stage {
    position: absolute;
    top: 268px;
    left: 36px;
    right: 36px;
    height: 685px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: 18px;
    z-index: 3;
  }
  .hero-img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: center bottom;
    filter: drop-shadow(0 18px 34px rgba(0,0,0,0.9));
  }
  .perf-pill {
    position: absolute;
    top: 905px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(5, 13, 30, 0.88);
    border: 1.5px solid #e5c158;
    padding: 7px 22px;
    border-radius: 999px;
    font-size: 18px;
    font-weight: 800;
    letter-spacing: 1px;
    color: #fde047;
    white-space: nowrap;
    z-index: 7;
  }
  .meta-bar {
    position: absolute;
    bottom: 358px;
    left: 50%;
    transform: translateX(-50%);
    width: 90%;
    text-align: center;
    font-size: 20px;
    font-weight: 800;
    letter-spacing: 1.5px;
    color: #e2e8f0;
    text-transform: uppercase;
    z-index: 6;
    text-shadow: 0 2px 10px rgba(0,0,0,0.9);
  }
  .meta-dot { color: #22c55e; margin: 0 8px; }
  .scoreboard-card {
    position: absolute;
    bottom: 120px;
    left: 50%;
    transform: translateX(-50%);
    width: 90%;
    height: 225px;
    border-radius: 18px;
    border: 2.5px solid #d4af37;
    background: linear-gradient(90deg, ${teamA.dark}ee 0%, #071426f2 50%, ${teamB.dark}ee 100%);
    box-shadow: 0 18px 40px rgba(0,0,0,0.85), inset 0 0 40px rgba(212,175,55,0.12);
    display: grid;
    grid-template-columns: 1fr 70px 1fr;
    align-items: center;
    padding: 0 28px;
    z-index: 6;
  }
  .team-col { text-align: center; }
  .team-head {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    margin-bottom: 4px;
  }
  .flag { font-size: 32px; }
  .team-code { font-size: 28px; font-weight: 900; letter-spacing: 1px; color: #f8fafc; }
  .team-sub { font-size: 14px; font-weight: 700; letter-spacing: 1.5px; color: #cbd5e1; margin-top: -2px; }
  .score {
    font-size: 64px;
    font-weight: 900;
    line-height: 1;
    margin-top: 6px;
  }
  .score-slash { color: #e5c158; }
  .overs-crr {
    font-size: 18px;
    font-weight: 700;
    color: #cbd5e1;
    margin-top: 6px;
    letter-spacing: 0.5px;
  }
  .vs-circle {
    width: 54px;
    height: 54px;
    margin: 0 auto;
    border-radius: 50%;
    background: #1e293b;
    border: 2px solid #d4af37;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 20px;
    font-weight: 900;
    color: #f8e3a1;
  }
  .winner-ribbon {
    position: absolute;
    bottom: 84px;
    left: 50%;
    transform: translateX(-50%);
    width: 78%;
    background: linear-gradient(180deg, #f5d87a 0%, #c89d3c 100%);
    color: #09090b;
    text-align: center;
    padding: 12px 24px;
    border-radius: 8px;
    font-size: 28px;
    font-weight: 900;
    letter-spacing: 1px;
    text-transform: uppercase;
    box-shadow: 0 10px 25px rgba(0,0,0,0.75);
    z-index: 7;
  }
  .series-strip {
    position: absolute;
    bottom: 42px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(10, 20, 40, 0.92);
    border: 1px solid rgba(212,175,55,0.45);
    padding: 6px 26px;
    border-radius: 6px;
    font-size: 19px;
    font-weight: 800;
    letter-spacing: 1.5px;
    color: #f1f5f9;
    white-space: nowrap;
    z-index: 7;
  }
  .footer {
    position: absolute;
    bottom: 10px;
    left: 0;
    right: 0;
    text-align: center;
    font-size: 17px;
    font-weight: 600;
    color: #94a3b8;
    z-index: 7;
  }
</style>
</head>
<body>
  <div class="bg-stadium"></div>
  <div class="top-header">
    <div class="series-title">${match.seriesTitle || `${teamA.name} VS ${teamB.name} â€¢ ${match.format || 'T20I'} SERIES`}</div>
    <div class="completed-pill">MATCH COMPLETED</div>
  </div>
  <div class="title-wrap">
    <div class="title-match">MATCH</div>
    <div class="title-result">RESULT</div>
  </div>
  <div class="hero-stage">
    ${heroDataUri ? `<img class="hero-img" src="${heroDataUri}" />` : ''}
  </div>
  <div class="perf-pill">BEST PERFORMER: ${topPerformer.name.toUpperCase()} â€¢ ${topPerformer.statLine} (${topPerformer.points} PTS)</div>
  <div class="meta-bar">
    ${match.matchLabel || match.format || 'T20I'} &nbsp;â€¢&nbsp; ${match.venue || ''} <span class="meta-dot">â—</span> MATCH COMPLETED
  </div>
  <div class="scoreboard-card">
    <div class="team-col">
      <div class="team-head"><span class="flag">${teamA.flag}</span><span class="team-code">${teamA.short}</span></div>
      <div class="team-sub">${teamA.name}</div>
      <div class="score">${String(match.scoreA).replace('/', '<span class="score-slash">/</span>')}</div>
      <div class="overs-crr">${match.oversA} OVERS${crrA ? ` â€¢ CRR ${crrA}` : ''}</div>
    </div>
    <div class="vs-circle">VS</div>
    <div class="team-col">
      <div class="team-head"><span class="flag">${teamB.flag}</span><span class="team-code">${teamB.short}</span></div>
      <div class="team-sub">${teamB.name}</div>
      <div class="score">${String(match.scoreB).replace('/', '<span class="score-slash">/</span>')}</div>
      <div class="overs-crr">${match.oversB} OVERS${crrB ? ` â€¢ CRR ${crrB}` : ''}</div>
    </div>
  </div>
  <div class="winner-ribbon">${winner.name} ${match.resultText}</div>
  <div class="series-strip">${seriesLine}</div>
  <div class="footer">eviwibe.com &nbsp;â€¢&nbsp; exoticniche.com</div>
</body>
</html>`;

    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15000 });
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
    `${winner.name} ${match.resultText}! ðŸ”¥\n` +
    `${teamA.short}: ${match.scoreA} (${match.oversA}) vs ${teamB.short}: ${match.scoreB} (${match.oversB})\n` +
    `${seriesLine}\n` +
    `Best Performer: ${topPerformer.name} â€” ${topPerformer.statLine} (${topPerformer.points} pts) â­\n\n` +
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

async function main() {
  const rawPayload = (process.env.INTL_MATCH_JSON || '').trim();
  if (!rawPayload) {
    console.log('No INTL_MATCH_JSON provided â€” ready for international match results.');
    return;
  }

  const match = JSON.parse(rawPayload);
  if (getPostedIds().includes(match.matchId)) {
    console.log(`[Skip] Match ${match.matchId} already posted.`);
    return;
  }

  const topPerformer = estimateTopPerformer(match.players || []);
  const browser = await chromium.launch();
  try {
    const winnerObj = INTL_TEAMS[match.winner] || INTL_TEAMS[match.teamA];
    const heroDataUri = await fetchHeroImage(browser, {
      winningTeam: winnerObj,
      topPerformerName: topPerformer.name,
      format: match.format || 'T20I',
    });

    await renderIntlCard(browser, match, heroDataUri, topPerformer, OUT_JPG);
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