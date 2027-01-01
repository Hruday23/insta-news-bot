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
const DB_FILE = './posted-ipl.json';
const OUT_JPG = './latest_match_result.jpg';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Official Franchise Colors, Handles & Formal Squad Pages (WPL 2027 + IPL)
const TEAMS = {
  RCB: {
    name: 'ROYAL CHALLENGERS BENGALURU',
    short: 'RCB',
    color: '#C8102E',
    dark: '#4A0612',
    handle: 'royalchallengers.bengaluru',
    squadUrl: 'https://www.royalchallengers.com/rcb-squad-women',
  },
  MI: {
    name: 'MUMBAI INDIANS',
    short: 'MI',
    color: '#004BA0',
    dark: '#021B3A',
    handle: 'mumbaiindians',
    squadUrl: 'https://www.mumbaiindians.com/women/players',
  },
  DC: {
    name: 'DELHI CAPITALS',
    short: 'DC',
    color: '#004C93',
    dark: '#061D3B',
    handle: 'delhicapitals',
    squadUrl: 'https://www.delhicapitals.in/women/squad',
  },
  GG: {
    name: 'GUJARAT GIANTS',
    short: 'GG',
    color: '#F26522',
    dark: '#4F1E06',
    handle: 'gujaratgiants',
    squadUrl: 'https://www.gujaratgiants.com/wpl/squad',
  },
  UPW: {
    name: 'UP WARRIORZ',
    short: 'UPW',
    color: '#6A1B9A',
    dark: '#28073D',
    handle: 'upwarriorz',
    squadUrl: 'https://www.upwarriorz.com/squad',
  },
  SRH: {
    name: 'SUNRISERS HYDERABAD',
    short: 'SRH',
    color: '#FF822A',
    dark: '#4D1F00',
    handle: 'sunrisershyd',
    squadUrl: 'https://www.sunrisershyderabad.in/squad',
  },
  KKR: {
    name: 'KOLKATA KNIGHT RIDERS',
    short: 'KKR',
    color: '#3A225D',
    dark: '#190C2B',
    handle: 'kkriders',
    squadUrl: 'https://www.kkr.in/players',
  },
  CSK: {
    name: 'CHENNAI SUPER KINGS',
    short: 'CSK',
    color: '#F9CD05',
    dark: '#4D3F00',
    handle: 'chennaiipl',
    squadUrl: 'https://www.chennaisuperkings.com/matchcentre/team',
  },
  RR: {
    name: 'RAJASTHAN ROYALS',
    short: 'RR',
    color: '#EA1A85',
    dark: '#4A062A',
    handle: 'rajasthanroyals',
    squadUrl: 'https://www.rajasthanroyals.com/squad',
  },
  PBKS: {
    name: 'PUNJAB KINGS',
    short: 'PBKS',
    color: '#DD1F2D',
    dark: '#4A070C',
    handle: 'punjabkingsipl',
    squadUrl: 'https://www.punjabkingsipl.in/squad',
  },
  GT: {
    name: 'GUJARAT TITANS',
    short: 'GT',
    color: '#1B2133',
    dark: '#0A0D14',
    handle: 'gujarat_titans',
    squadUrl: 'https://www.gujarattitansipl.com/players',
  },
  LSG: {
    name: 'LUCKNOW SUPER GIANTS',
    short: 'LSG',
    color: '#00A8E8',
    dark: '#00364D',
    handle: 'lucknowsupergiants',
    squadUrl: 'https://www.lucknowsupergiants.in/squad',
  },
};

function getPostedIds() {
  if (!fs.existsSync(DB_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function savePostedId(matchId) {
  const ids = getPostedIds();
  if (!ids.includes(matchId)) {
    ids.push(matchId);
    fs.writeFileSync(DB_FILE, JSON.stringify(ids.slice(-200), null, 2));
  }
}

// 1. Estimate Top Performer using Impact / Fantasy Points
export function estimateTopPerformer(players = []) {
  if (!players.length) return { name: 'Player of the Match', points: 0, summary: '' };

  const scored = players.map((p) => {
    const runs = Number(p.runs || 0);
    const fours = Number(p.fours || 0);
    const sixes = Number(p.sixes || 0);
    const wickets = Number(p.wickets || 0);
    const maidens = Number(p.maidens || 0);
    const catches = Number(p.catches || 0);

    let pts = runs + fours * 1 + sixes * 2 + wickets * 25 + maidens * 8 + catches * 8;
    if (runs >= 100) pts += 16;
    else if (runs >= 50) pts += 8;
    else if (runs >= 30) pts += 4;
    if (wickets >= 5) pts += 16;
    else if (wickets >= 3) pts += 8;

    return { ...p, points: pts };
  });

  scored.sort((a, b) => b.points - a.points);
  const top = scored[0];
  const statParts = [];
  if (top.runs) statParts.push(`${top.runs}${top.balls ? ` (${top.balls})` : ''}`);
  if (top.wickets) statParts.push(`${top.wickets}/${top.runsConceded ?? '-'}`);
  return {
    name: top.name,
    team: top.team,
    points: top.points,
    statLine: statParts.join(' & ') || `${top.points} pts`,
  };
}

// 2. Fetch latest match image from WPL / Franchise page, else formal squad portrait of top performer
async function fetchHeroImage(browser, { winningTeam, topPerformerName, league = 'WPL' }) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });

  const downloadAsDataUri = async (url) => {
    try {
      const res = await page.request.get(url, { timeout: 9000 });
      if (!res.ok()) return '';
      const ct = res.headers()['content-type'] || '';
      if (!ct.startsWith('image/')) return '';
      const buf = await res.body();
      if (buf.length < 30000) return '';
      return `data:${ct.split(';')[0]};base64,${buf.toString('base64')}`;
    } catch {
      return '';
    }
  };

  try {
    // Priority A: Check official winning franchise squad page for formal portrait of the top performer
    const nameTokens = topPerformerName.toLowerCase().split(/\s+/).filter((t) => t.length >= 3);
    if (winningTeam?.squadUrl && nameTokens.length > 0) {
      console.log(`[Image] Checking formal squad portrait on ${winningTeam.squadUrl} for ${topPerformerName}...`);
      try {
        await page.goto(winningTeam.squadUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForTimeout(2000);
        const portraitUrl = await page.evaluate((tokens) => {
          const imgs = Array.from(document.querySelectorAll('img'));
          for (const img of imgs) {
            const alt = (img.alt || '').toLowerCase();
            const src = img.currentSrc || img.src || '';
            if (!src.startsWith('http')) continue;
            if (tokens.some((t) => alt.includes(t) || src.toLowerCase().includes(t))) {
              return src;
            }
          }
          return '';
        }, nameTokens);

        if (portraitUrl) {
          const dataUri = await downloadAsDataUri(portraitUrl);
          if (dataUri) {
            console.log(`[Image] Found formal franchise portrait for ${topPerformerName}!`);
            return dataUri;
          }
        }
      } catch (e) {
        console.warn(`[Image] Squad page skipped: ${e.message}`);
      }
    }

    // Priority B: Bing Image Search targeting live match photo or formal jersey photo
    const q = `${topPerformerName} ${winningTeam?.name || ''} ${league} 2027 match OR jersey photo`;
    console.log(`[Image] Searching fallback photo: "${q}"`);
    await page.goto(
      `https://www.bing.com/images/search?q=${encodeURIComponent(q)}&qft=+filterui:imagesize-large&form=IRFLTR`,
      { waitUntil: 'domcontentloaded', timeout: 15000 }
    );
    await page.waitForTimeout(1800);

    const urls = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('a.iusc'))
        .slice(0, 6)
        .map((a) => {
          try {
            return JSON.parse(a.getAttribute('m') || '{}').murl || '';
          } catch {
            return '';
          }
        })
        .filter((u) => u.startsWith('http'));
    });

    for (const u of urls) {
      const dataUri = await downloadAsDataUri(u);
      if (dataUri) {
        console.log('[Image] Attached high-res player/match image.');
        return dataUri;
      }
    }
  } finally {
    await page.close();
  }

  return '';
}

// 3. Render 1080x1350 Match Result Card with dynamic winning-team border color
async function renderMatchResultCard(browser, match, heroDataUri, topPerformer, outPath = OUT_JPG) {
  const teamA = TEAMS[match.teamA] || { name: match.teamA, short: match.teamA, color: '#E21B1B', dark: '#3D0000' };
  const teamB = TEAMS[match.teamB] || { name: match.teamB, short: match.teamB, color: '#3A225D', dark: '#190C2B' };
  const winner = TEAMS[match.winner] || teamA;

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
    background: #06080f;
    color: #fff;
    overflow: hidden;
    border: 14px solid ${winner.color};
  }
  .bg-glow {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(circle at 50% 18%, ${winner.color}55 0%, transparent 55%),
      linear-gradient(180deg, #0b1020 0%, #05070c 72%, #000000 100%);
    z-index: 1;
  }
  .header {
    position: absolute;
    top: 38px;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 20px;
    z-index: 5;
  }
  .league-badge {
    font-size: 30px;
    font-weight: 900;
    letter-spacing: 2px;
    padding-right: 20px;
    border-right: 2px solid rgba(255,255,255,0.45);
  }
  .status-txt {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 2px;
    text-transform: uppercase;
    color: #f4f4f5;
  }
  .title-wrap {
    position: absolute;
    top: 105px;
    left: 0;
    right: 0;
    text-align: center;
    z-index: 4;
  }
  .title-small {
    font-size: 56px;
    font-weight: 900;
    font-style: italic;
    letter-spacing: 4px;
    color: #f8fafc;
    text-shadow: 0 6px 20px rgba(0,0,0,0.8);
  }
  .title-big {
    font-size: 138px;
    font-weight: 900;
    letter-spacing: -2px;
    line-height: 0.88;
    color: transparent;
    -webkit-text-stroke: 4px #e5c158;
    background: linear-gradient(180deg, #27272a 0%, #09090b 100%);
    -webkit-background-clip: text;
    filter: drop-shadow(0 12px 24px rgba(0,0,0,0.9));
  }
  .hero-stage {
    position: absolute;
    top: 255px;
    left: 44px;
    right: 44px;
    height: 700px;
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
    filter: drop-shadow(0 20px 30px rgba(0,0,0,0.85));
  }
  .star-pill {
    position: absolute;
    bottom: 345px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(0,0,0,0.78);
    border: 1.5px solid ${winner.color};
    padding: 8px 22px;
    border-radius: 999px;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 1px;
    color: #fde047;
    white-space: nowrap;
    z-index: 6;
  }
  .scoreboard {
    position: absolute;
    bottom: 130px;
    left: 0;
    right: 0;
    height: 175px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    border-top: 4px solid #e5c158;
    border-bottom: 4px solid #e5c158;
    z-index: 5;
  }
  .team-box {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-direction: column;
    padding: 12px 24px;
  }
  .team-a {
    background: linear-gradient(135deg, ${teamA.color} 0%, ${teamA.dark} 100%);
    border-right: 4px solid #fef08a;
  }
  .team-b {
    background: linear-gradient(135deg, ${teamB.dark} 0%, ${teamB.color} 100%);
  }
  .team-short {
    font-size: 26px;
    font-weight: 900;
    letter-spacing: 2px;
    color: #fef08a;
    margin-bottom: 2px;
  }
  .score {
    font-size: 62px;
    font-weight: 900;
    line-height: 1;
  }
  .overs {
    font-size: 22px;
    font-weight: 700;
    opacity: 0.9;
    margin-top: 4px;
  }
  .winner-banner {
    position: absolute;
    bottom: 58px;
    left: 50%;
    transform: translateX(-50%);
    width: 82%;
    background: linear-gradient(180deg, #f5d87a 0%, #c89d3c 100%);
    color: #09090b;
    text-align: center;
    padding: 14px 24px;
    border-radius: 6px;
    box-shadow: 0 10px 25px rgba(0,0,0,0.7);
    z-index: 6;
  }
  .winner-name {
    font-size: 28px;
    font-weight: 900;
    letter-spacing: 1px;
  }
  .winner-margin {
    font-size: 22px;
    font-weight: 800;
  }
  .footer {
    position: absolute;
    bottom: 14px;
    left: 0;
    right: 0;
    text-align: center;
    font-size: 18px;
    font-weight: 600;
    color: #a1a1aa;
    z-index: 6;
  }
</style>
</head>
<body>
  <div class="bg-glow"></div>
  <div class="header">
    <div class="league-badge">TATA ${match.league || 'WPL'}</div>
    <div class="status-txt">MATCH COMPLETED</div>
  </div>
  <div class="title-wrap">
    <div class="title-small">MATCH</div>
    <div class="title-big">RESULT</div>
  </div>
  <div class="hero-stage">
    ${heroDataUri ? `<img class="hero-img" src="${heroDataUri}" />` : ''}
  </div>
  <div class="star-pill">TOP IMPACT: ${topPerformer.name.toUpperCase()} • ${topPerformer.statLine} (${topPerformer.points} PTS)</div>
  <div class="scoreboard">
    <div class="team-box team-a">
      <div class="team-short">${teamA.short}</div>
      <div class="score">${match.scoreA}</div>
      <div class="overs">${match.oversA} OVERS</div>
    </div>
    <div class="team-box team-b">
      <div class="team-short">${teamB.short}</div>
      <div class="score">${match.scoreB}</div>
      <div class="overs">${match.oversB} OVERS</div>
    </div>
  </div>
  <div class="winner-banner">
    <div class="winner-name">${winner.name}</div>
    <div class="winner-margin">${match.resultText.toUpperCase()}</div>
  </div>
  <div class="footer">eviwibe.com &nbsp;•&nbsp; exoticniche.com</div>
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

// 4. Generate Instagram caption with 20 hashtags ending in #eviwibe #exoticniche
function buildMatchCaption(match, topPerformer) {
  const winner = TEAMS[match.winner] || { name: match.winner, short: match.winner, handle: '' };
  const teamA = TEAMS[match.teamA] || { short: match.teamA, handle: '' };
  const teamB = TEAMS[match.teamB] || { short: match.teamB, handle: '' };
  const handles = [teamA.handle, teamB.handle].filter(Boolean).map((h) => `@${h}`).join(' ');
  const leagueTag = (match.league || 'WPL').toLowerCase();

  return (
    `${winner.name} ${match.resultText}! 🔥\n` +
    `${teamA.short}: ${match.scoreA} (${match.oversA}) vs ${teamB.short}: ${match.scoreB} (${match.oversB})\n` +
    `Top Impact Performer: ${topPerformer.name} — ${topPerformer.statLine} (${topPerformer.points} pts) ⭐\n\n` +
    `Who was your player of the match? Drop your thoughts below! ${handles}\n\n` +
    `#${leagueTag}2027 #${leagueTag} #tata${leagueTag} #${teamA.short.toLowerCase()} #${teamB.short.toLowerCase()} ` +
    `#${winner.short.toLowerCase()} #${teamA.short.toLowerCase()}vs${teamB.short.toLowerCase()} #matchresult ` +
    `#cricket #cricketindia #womenscricket #t20cricket #indiancricket #cricketupdates #cricketnews ` +
    `#cricketfans #cricketlover #breakingnews #eviwibe #exoticniche`
  );
}

async function publishToInstagram(imagePath, caption) {
  const igUserId = (process.env.IG_USER_ID || '').trim();
  const token = (process.env.IG_ACCESS_TOKEN || '').trim();
  const { secure_url, public_id } = await cloudinary.uploader.upload(imagePath, {
    folder: 'insta-news-bot-cricket',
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
  // Accept match payload from env (workflow_dispatch / repository_dispatch)
  const rawPayload = (process.env.MATCH_PAYLOAD_JSON || '').trim();
  if (!rawPayload) {
    console.log('No MATCH_PAYLOAD_JSON provided — ready for WPL 2027 (starts Jan 14, 2027).');
    return;
  }

  const match = JSON.parse(rawPayload);
  const postedIds = getPostedIds();
  if (postedIds.includes(match.matchId)) {
    console.log(`[Skip] Match ${match.matchId} already posted.`);
    return;
  }

  const topPerformer = estimateTopPerformer(match.players || []);
  console.log(`Estimated Top Impact Performer: ${topPerformer.name} (${topPerformer.points} pts)`);

  const browser = await chromium.launch();
  try {
    const winnerObj = TEAMS[match.winner] || TEAMS[match.teamA];
    const heroDataUri = await fetchHeroImage(browser, {
      winningTeam: winnerObj,
      topPerformerName: topPerformer.name,
      league: match.league || 'WPL',
    });

    await renderMatchResultCard(browser, match, heroDataUri, topPerformer, OUT_JPG);
    const caption = buildMatchCaption(match, topPerformer);
    const mediaId = await publishToInstagram(OUT_JPG, caption);
    savePostedId(match.matchId);
    console.log(`SUCCESS! Published ${match.league || 'WPL'} Match Result. Media ID: ${mediaId}`);
  } finally {
    if (fs.existsSync(OUT_JPG)) fs.unlinkSync(OUT_JPG);
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Match result pipeline failed:', err);
  process.exit(1);
});