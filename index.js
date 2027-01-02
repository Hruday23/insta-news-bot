import { getInstantArticle } from './instant_article.js';
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Parser from 'rss-parser';
import { GoogleGenAI, Type } from '@google/genai';
import { chromium } from 'playwright';
import { v2 as cloudinary } from 'cloudinary';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const parser = new Parser({
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  },
  timeout: 15000,
});

const defaultKey = (process.env.GEMINI_API_KEY || '').trim();
const reelsKey = (process.env.GEMINI_REELS_API_KEY || '').trim();
const isReelRun = process.argv.some((a) => a.toLowerCase() === '--mode=reel');

const primaryApiKey = isReelRun && reelsKey ? reelsKey : defaultKey;
const backupApiKey = isReelRun && reelsKey && defaultKey && reelsKey !== defaultKey ? defaultKey : '';
let activeApiKey = primaryApiKey;
let ai = new GoogleGenAI({ apiKey: activeApiKey });

const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash'];
const exhaustedDailyModels = new Set();

cloudinary.config({
  cloud_name: (process.env.CLOUDINARY_CLOUD_NAME || '').trim(),
  api_key: (process.env.CLOUDINARY_API_KEY || '').trim(),
  api_secret: (process.env.CLOUDINARY_API_SECRET || '').trim(),
});

const GRAPH_VERSION = 'v22.0';

const args = process.argv.slice(2);
const rawNicheArg = (args.find((a) => a.startsWith('--niche=')) || '').split('=')[1]?.toLowerCase();
const activeNiche = rawNicheArg === 'ipl' ? 'cricket' : (rawNicheArg || 'general');

const modeArg = (args.find((a) => a.startsWith('--mode=')) || '').split('=')[1]?.toLowerCase();
const postMode = modeArg === 'reel' ? 'reel' : 'post';

const DB_FILE = `./posted-${activeNiche}.json`;
const LOCAL_JPG = `./latest_news-${activeNiche}.jpg`;
const LOCAL_MP4 = `./latest_reel-${activeNiche}.mp4`;

const VALID_MOODS = [
  'tragic_somber',
  'serious_investigative',
  'dramatic_tense',
  'tech_futuristic',
  'hype_celebratory',
];

const ALL_IPL_TEAM_HANDLES = [
  'iplt20',
  'bcci',
  'chennaiipl',
  'mumbaiindians',
  'royalchallengers.bengaluru',
  'kkriders',
  'sunrisershyd',
  'delhicapitals',
  'rajasthanroyals',
  'punjabkingsipl',
  'gujarat_titans',
  'lucknowsupergiants',
];

const CRICKET_ONLY_HANDLES = new Set([
  ...ALL_IPL_TEAM_HANDLES,
  'icc',
  'indiancricketteam',
  'zimbabwecricket',
  'englandcricket',
  'cricketcomau',
  'blackcapsnz',
  'proteasmen',
  'therealpcb',
  'officialslc',
  'bcbtigercricket',
  'windiescricket',
  'afghanistancricketboard',
]);

const ENTITY_TO_VERIFIED_HANDLE = {
  icc: 'icc',
  'international cricket council': 'icc',
  bcci: 'bcci',
  ipl: 'iplt20',
  'tata ipl': 'iplt20',
  'team india': 'indiancricketteam',
  'indian cricket team': 'indiancricketteam',
  'zimbabwe cricket': 'zimbabwecricket',
  'england cricket': 'englandcricket',
  'cricket australia': 'cricketcomau',
  'new zealand cricket': 'blackcapsnz',
  blackcaps: 'blackcapsnz',
  'south africa cricket': 'proteasmen',
  proteas: 'proteasmen',
  'pakistan cricket': 'therealpcb',
  'sri lanka cricket': 'officialslc',
  'bangladesh cricket': 'bcbtigercricket',
  'west indies cricket': 'windiescricket',
  'afghanistan cricket': 'afghanistancricketboard',
  apple: 'apple',
  samsung: 'samsung',
  'samsung india': 'samsungindia',
  xiaomi: 'xiaomiindia',
  'xiaomi india': 'xiaomiindia',
  google: 'google',
  'google india': 'googleindia',
  fitbit: 'fitbit',
  oneplus: 'oneplus',
  'oneplus india': 'oneplus_india',
  realme: 'realmeindia',
  vivo: 'vivo_india',
  oppo: 'oppoindia',
  nothing: 'nothing',
  openai: 'openai',
  nvidia: 'nvidia',
  microsoft: 'microsoft',
  meta: 'meta',
  isro: 'isro',
  who: 'who',
  'world health organization': 'who',
  icmr: 'icmrdelhi',
  'ministry of health': 'mohfwindia',
  'narendra modi': 'narendramodi',
  'pm modi': 'narendramodi',
  pmo: 'pmoindia',
  'virat kohli': 'virat.kohli',
  'rohit sharma': 'rohitsharma45',
  'suryakumar yadav': 'surya_14kumar',
  'jasprit bumrah': 'jaspritb1',
  'hardik pandya': 'hardikpandya93',
  'kl rahul': 'klrahul',
  'shubman gill': 'shubmangill',
  'rishabh pant': 'rishabpant',
  'ms dhoni': 'mahi7781',
};

function isIplStory(title = '', summary = '', feedNiche = '') {
  const combined = `${title} ${summary} ${feedNiche}`;
  return /\b(ipl|tata\s*ipl|ipl\s*20\d{2}|mini[- ]auction|mega[- ]auction|csk|chennai\s*super\s*kings|mumbai\s*indians|rcb|royal\s*challengers|kkr|kolkata\s*knight\s*riders|srh|sunrisers|delhi\s*capitals|rajasthan\s*royals|pbks|punjab\s*kings|gujarat\s*titans|lsg|lucknow\s*super\s*giants)\b/i.test(
    combined
  );
}

const NICHE_FEEDS = [
  {
    key: 'tech',
    niche: 'Tech & AI',
    url: 'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    key: 'cricket',
    niche: 'Cricbuzz Live & India Matches',
    url: 'https://news.google.com/rss/search?q=site:cricbuzz.com+(India+OR+IND+OR+century+OR+hundred+OR+ODI+OR+T20+OR+Test+OR+win+OR+beat)+when:1d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    key: 'cricket',
    niche: 'India Match Results & Centuries',
    url: 'https://news.google.com/rss/search?q=(India+OR+%22IND+vs%22+OR+%22Kohli%22+OR+%22Rohit+Sharma%22+OR+%22Shubman+Gill%22+OR+%22Bumrah%22)+(cricket+OR+ODI+OR+T20+OR+Test+OR+century+OR+win+OR+beats)+when:1d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    key: 'cricket',
    niche: 'Upcoming IPL & Cricket',
    url: 'https://news.google.com/rss/search?q=%22IPL+2027%22+OR+%22TATA+IPL+2027%22+OR+%22IPL+auction%22+when:2d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    key: 'cricket',
    niche: 'International Cricket',
    url: 'https://news.google.com/rss/search?q=%22Indian+cricket+team%22+OR+%22Team+India%22+OR+%22ICC%22+cricket+when:1d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    key: 'tech',
    niche: 'Tech & AI',
    url: 'https://news.google.com/rss/search?q=AI+smartphones+gadgets+tech+launch+India+when:2d&hl=en-IN&gl=IN&ceid=IN:en',
  },
  {
    key: 'viral',
    niche: 'Top Viral India',
    url: 'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en',
  },
];

const FEEDS_BY_NICHE = {
  tech: NICHE_FEEDS.filter((f) => f.key === 'tech'),
  cricket: NICHE_FEEDS.filter((f) => f.key === 'cricket'),
  viral: NICHE_FEEDS.filter((f) => f.key === 'viral'),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class DailyQuotaExhaustedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DailyQuotaExhaustedError';
  }
}

class InstagramAudioApiFatalError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InstagramAudioApiFatalError';
  }
}

async function generateGeminiContentWithFallback(params) {
  let lastErr;
  const availableModels = GEMINI_MODELS.filter((m) => !exhaustedDailyModels.has(m));
  if (availableModels.length === 0) {
    if (backupApiKey && activeApiKey !== backupApiKey) {
      console.warn('Primary Gemini key daily quota exhausted ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â switching to backup API key.');
      activeApiKey = backupApiKey;
      ai = new GoogleGenAI({ apiKey: activeApiKey });
      exhaustedDailyModels.clear();
      return await generateGeminiContentWithFallback(params);
    }
    throw new DailyQuotaExhaustedError('All Gemini models have exhausted their daily free-tier quota.');
  }

  for (let i = 0; i < availableModels.length; i++) {
    const model = availableModels[i];
    try {
      return await ai.models.generateContent({ ...params, model });
    } catch (err) {
      lastErr = err;
      const msg = String(err.message || '');

      if (msg.includes('GenerateRequestsPerDay') || msg.includes('free_tier_requests')) {
        exhaustedDailyModels.add(model);
        console.warn(`Gemini (${model}) daily free-tier quota reached; switching model immediately.`);
        continue;
      }

      if (msg.includes('503') || msg.includes('429') || msg.includes('UNAVAILABLE')) {
        console.warn(`Gemini (${model}) rate-limited (503/429); trying next model in 2s...`);
        await sleep(2000);
        continue;
      }

      if (msg.includes('404') || msg.includes('NOT_FOUND')) {
        exhaustedDailyModels.add(model);
        console.warn(`Model ${model} unavailable (404); skipping.`);
        continue;
      }

      throw err;
    }
  }

  if (exhaustedDailyModels.size >= GEMINI_MODELS.length) {
    if (backupApiKey && activeApiKey !== backupApiKey) {
      console.warn('Primary Gemini key daily quota exhausted ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â switching to backup API key.');
      activeApiKey = backupApiKey;
      ai = new GoogleGenAI({ apiKey: activeApiKey });
      exhaustedDailyModels.clear();
      return await generateGeminiContentWithFallback(params);
    }
    throw new DailyQuotaExhaustedError('All Gemini models have exhausted their daily free-tier quota.');
  }
  throw lastErr;
}

async function fetchFeedWithRetry(url, maxRetries = 2) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await parser.parseURL(url);
    } catch (err) {
      const isRateLimit = String(err.message || '').includes('429');
      if (attempt < maxRetries && isRateLimit) {
        const waitMs = 4000 + Math.floor(Math.random() * 1500);
        console.warn(`RSS 429 rate-limited; waiting ${Math.round(waitMs / 1000)}s...`);
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
  return null;
}

function getPythonCommand() {
  for (const cmd of ['python3', 'python']) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'ignore' });
      return cmd;
    } catch {}
  }
  return 'python';
}

const PYTHON_CMD = getPythonCommand();

function isDuplicateStory({ title, url = '', summary = '', niche = 'general' }) {
  const historyPath = path.join(__dirname, `dedup-${niche}.json`);
  const pyCode = [
    'import json, sys',
    'from pathlib import Path',
    'from dedup_news import is_duplicate_news',
    'd = json.loads(sys.stdin.read())',
    'dup, reason = is_duplicate_news(',
    "  title=d.get('title', ''),",
    "  url=d.get('url') or None,",
    "  summary=d.get('summary', ''),",
    "  history_file=Path(d['historyPath']),",
    '  retention_days=21,',
    '  jaccard_threshold=0.62,',
    '  seq_threshold=0.78,',
    '  same_topic_cooldown_hours=72,',
    ')',
    "print(json.dumps({'dup': dup, 'reason': reason}))",
  ].join('\n');

  const out = execFileSync(PYTHON_CMD, ['-c', pyCode], {
    cwd: __dirname,
    input: JSON.stringify({ title, url, summary, historyPath }),
    encoding: 'utf-8',
  });
  return JSON.parse(out.trim());
}

function recordPublishedStory({ title, url = '', summary = '', niche = 'general' }) {
  const historyPath = path.join(__dirname, `dedup-${niche}.json`);
  const pyCode = [
    'import json, sys',
    'from pathlib import Path',
    'from dedup_news import record_posted_news',
    'd = json.loads(sys.stdin.read())',
    'record_posted_news(',
    "  title=d.get('title', ''),",
    "  url=d.get('url') or None,",
    "  summary=d.get('summary', ''),",
    "  history_file=Path(d['historyPath']),",
    '  retention_days=21,',
    ')',
  ].join('\n');

  execFileSync(PYTHON_CMD, ['-c', pyCode], {
    cwd: __dirname,
    input: JSON.stringify({ title, url, summary, historyPath }),
    encoding: 'utf-8',
  });
}

function isFreshRelevantArticle(item, feedKey) {
  const title = (item.title || '').toLowerCase();

  if (feedKey === 'cricket') {
    if (/\bipl\s*(2020|2021|2022|2023|2024|2025|2026)\b/i.test(title)) return false;
  }

  if (!item.pubDate) return false;
  const publishedMs = new Date(item.pubDate).getTime();
  if (Number.isNaN(publishedMs)) return false;

  const ageHours = (Date.now() - publishedMs) / (1000 * 60 * 60);
  return ageHours >= -1 && ageHours <= 36;
}

function getState() {
  if (!fs.existsSync(DB_FILE)) return { links: [], turn: 0 };
  const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  if (Array.isArray(raw)) return { links: raw, turn: 0 };
  return { links: raw.links || [], turn: raw.turn || 0 };
}

function saveState(state) {
  fs.writeFileSync(
    DB_FILE,
    JSON.stringify({ links: state.links.slice(-500), turn: state.turn }, null, 2)
  );
}

function findTemplateFile() {
  for (const name of ['Template.png', 'template.png', 'Template.jpg', 'template.jpg']) {
    if (fs.existsSync(`./${name}`)) return `./${name}`;
  }
  throw new Error('Missing Template.png or Template.jpg in project root');
}

function findReelTemplateFile() {
  for (const name of ['ReelTemplate.png', 'reel_template.png', 'reel-template.png', 'Template.png']) {
    if (fs.existsSync(`./${name}`)) return `./${name}`;
  }
  throw new Error('Missing ReelTemplate.png in project root');
}

function videoHasAudioStream(videoPath) {
  try {
    const out = execFileSync(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', 'a',
        '-show_entries', 'stream=codec_type',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        videoPath,
      ],
      { encoding: 'utf-8', timeout: 10000 }
    );
    return out.trim().includes('audio');
  } catch {
    return false;
  }
}

function getImageDimensions(filePath) {
  try {
    const out = execFileSync(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height',
        '-of', 'csv=s=x:p=0',
        filePath,
      ],
      { encoding: 'utf-8', timeout: 8000 }
    ).trim();
    const [w, h] = out.split('x').map(Number);
    return w && h ? { width: w, height: h } : { width: 1280, height: 720 };
  } catch {
    return { width: 1280, height: 720 };
  }
}

async function isValidDecodedImage(page, dataUri) {
  if (!dataUri || !dataUri.startsWith('data:image/')) return false;
  return await page.evaluate(async (src) => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth >= 600 && img.naturalHeight >= 400);
      img.onerror = () => resolve(false);
      img.src = src;
    });
  }, dataUri);
}

async function verifyImageMatchesHeadline(dataUri, headline, expectedSubject, { allowWatermark = false } = {}) {
  try {
    const match = dataUri.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!match) return false;
    const [, mimeType, base64Data] = match;

    const watermarkRule = allowWatermark
      ? 'IGNORE publisher logos or watermarks (e.g., BBC, Reuters, ANI, AP, Getty) Ã¢â‚¬â€ only reject if the image is clearly unrelated, severely blurry, or shows the wrong subject.'
      : 'Return match=false if the visual has watermarks.';

    const response = await generateGeminiContentWithFallback({
      contents: [
        {
          inlineData: {
            mimeType,
            data: base64Data,
          },
        },
        `Headline: "${headline}"
Expected main subject: "${expectedSubject}"

Does this image accurately match the headline and show the expected subject (not unrelated food/objects, not a different famous player/person, and not a split-screen multi-photo collage)?`,
      ],
      config: {
        systemInstruction:
          `You are a strict photo editor for a news page. Return match=false if the visual is unrelated to the news subject, blurry, pixelated, low-resolution, a YouTube thumbnail with large background text/banners, a split-screen collage, or shows the wrong person/product/team. ${watermarkRule}`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            match: { type: Type.BOOLEAN },
            reason: { type: Type.STRING },
          },
          required: ['match', 'reason'],
        },
      },
    });

    const verdict = JSON.parse(response.text);
    if (!verdict.match) {
      console.log(`Rejected candidate visual (${verdict.reason})`);
    }
    return Boolean(verdict.match);
  } catch (err) {
    console.warn('Vision check skipped due to API quota; accepting candidate:', err.message);
    return true;
  }
}

function verifyVideoTitleMatchesSubject(videoTitle = '', headline = '', expectedSubject = '') {
  const titleLower = videoTitle.toLowerCase();
  if (!titleLower) return false;

  const junkTerms = ['cupcake', 'recipe', 'baking', 'cooking', 'mukbang', 'asmr', 'minecraft', 'gta', 'template', 'green screen'];
  if (junkTerms.some((bad) => titleLower.includes(bad))) {
    console.log(`Rejected video by title filter ("${videoTitle}")`);
    return false;
  }

  const subjectTokens = `${expectedSubject} ${headline}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'from', 'news', 'video', 'clip', 'launch', 'official', '2026', '2027'].includes(w));

  const uniqueTokens = [...new Set(subjectTokens)];
  const matchCount = uniqueTokens.filter((tok) => titleLower.includes(tok)).length;
  return matchCount >= Math.min(2, uniqueTokens.length);
}

// Step 1: Extract the real editorial og:image directly from the news article URL (zero random Bing wallpapers!)
async function fetchEditorialImageFromArticle(browser, articleUrl, headline, expectedSubject, options = {}) {
  if (!articleUrl) return '';
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });

  try {
    await page.goto(articleUrl, { waitUntil: 'domcontentloaded', timeout: 14000 });
    await page.waitForTimeout(1800);

    const ogImageUrl = await page.evaluate(() => {
      const selectors = [
        'meta[property="og:image"]',
        'meta[name="twitter:image"]',
        'meta[property="og:image:secure_url"]',
        'article img',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const src = el.tagName === 'META' ? el.getAttribute('content') : el.getAttribute('src');
        if (src && src.startsWith('http') && !/google|gstatic|logo|favicon|avatar|icon|placeholder/i.test(src)) {
          return src;
        }
      }
      return '';
    });

    if (!ogImageUrl) return '';

    const response = await page.request.get(ogImageUrl, { timeout: 8000 });
    if (!response.ok()) return '';
    const contentType = response.headers()['content-type'] || '';
    if (!contentType.startsWith('image/')) return '';

    const buffer = await response.body();
    if (buffer.length < 35000) return '';

    const dataUri = `data:${contentType.split(';')[0]};base64,${buffer.toString('base64')}`;
    if (!(await isValidDecodedImage(page, dataUri))) return '';

    if (await verifyImageMatchesHeadline(dataUri, headline, expectedSubject, options)) {
      console.log(`Extracted verified editorial article image directly from publisher!`);
      return dataUri;
    }
  } catch {
    // Publisher blocked headless fetch or timed out ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â fall through to Bing editorial search
  } finally {
    await page.close();
  }

  return '';
}

// Step 2: Smart Bing Image Search (no broken wallpaper filter, pre-filters tile titles before calling Gemini Vision)
async function searchImageViaPlaywright(browser, query, headline, options = {}) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });

  try {
    const searchUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(
      `${query} photo`
    )}&qft=+filterui:imagesize-large&form=IRFLTR`;
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(2000);

    const queryTokens = query
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !['photo', 'news', 'image'].includes(w));

    const candidates = await page.evaluate(() => {
      const results = [];
      const anchors = document.querySelectorAll('a.iusc');
      for (const a of anchors) {
        try {
          const meta = JSON.parse(a.getAttribute('m') || '{}');
          const title = a.getAttribute('aria-label') || meta.t || '';
          if (meta.murl && meta.murl.startsWith('http')) {
            results.push({ url: meta.murl, title });
          }
        } catch {}
        if (results.length >= 10) break;
      }
      return results;
    });

    // Prioritize tiles whose caption actually contains keywords from our query so we don't send random anime/maps to Gemini
    const rankedCandidates = candidates
      .filter((c) => !/naruto|anime|wallpaper|map of|infographic|form 337|ncaa/i.test(c.title))
      .sort((a, b) => {
        const aHits = queryTokens.filter((t) => a.title.toLowerCase().includes(t)).length;
        const bHits = queryTokens.filter((t) => b.title.toLowerCase().includes(t)).length;
        return bHits - aHits;
      });

    let visionChecks = 0;
    for (const item of rankedCandidates) {
      if (visionChecks >= 2) break;
      try {
        const response = await page.request.get(item.url, { timeout: 6000 });
        if (!response.ok()) continue;
        const contentType = response.headers()['content-type'] || '';
        if (!contentType.startsWith('image/')) continue;

        const buffer = await response.body();
        if (buffer.length < 40000) continue;

        const dataUri = `data:${contentType.split(';')[0]};base64,${buffer.toString('base64')}`;
        if (!(await isValidDecodedImage(page, dataUri))) continue;

        visionChecks++;
        if (await verifyImageMatchesHeadline(dataUri, headline, query, options)) {
          return dataUri;
        }
      } catch {}
    }
  } catch (err) {
    console.error('Image search error:', err.message);
  } finally {
    await page.close();
  }

  return '';
}

async function searchAndDownloadVideo(browser, query, headline, tempRawPath = './raw_clip.mp4') {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });

  let videoCandidates = [];
  try {
    const searchUrl = `https://www.bing.com/videos/search?q=${encodeURIComponent(
      query
    )}&qft=+filterui:duration-short&form=VRFLTR`;
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(2000);

    videoCandidates = await page.evaluate(() => {
      const items = [];
      const cards = document.querySelectorAll('a.mc_vtvc_link, div.dg_u a');
      for (const a of cards) {
        const title = a.getAttribute('aria-label') || a.innerText || '';
        const href = a.getAttribute('href') || '';
        if (href.startsWith('http')) {
          items.push({ url: href, title });
        }
        const vrhm = a.closest('[vrhm]')?.getAttribute('vrhm');
        if (vrhm) {
          try {
            const meta = JSON.parse(vrhm);
            if (meta.murl && meta.murl.startsWith('http')) {
              items.push({ url: meta.murl, title: meta.vt || title });
            }
          } catch {}
        }
        if (items.length >= 5) break;
      }
      return items;
    });
  } catch (err) {
    console.error('Video search error:', err.message);
  } finally {
    await page.close();
  }

  for (const candidate of videoCandidates) {
    if (!verifyVideoTitleMatchesSubject(candidate.title, headline, query)) {
      continue;
    }

    try {
      if (fs.existsSync(tempRawPath)) fs.unlinkSync(tempRawPath);

      execFileSync(
        'yt-dlp',
        [
          '--no-playlist',
          '--max-filesize', '35M',
          '-f', 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4]/best',
          '--merge-output-format', 'mp4',
          '--download-sections', '*00:00:02-00:00:16',
          '-o', tempRawPath,
          candidate.url,
        ],
        { stdio: 'ignore', timeout: 35000 }
      );

      if (fs.existsSync(tempRawPath) && fs.statSync(tempRawPath).size > 150_000) {
        console.log(`Title-verified video clip attached: "${candidate.title}"`);
        return tempRawPath;
      }
    } catch {}
  }

  return '';
}

function buildMotionClipFromImage(dataUri, tempRawPath = './raw_clip.mp4') {
  const match = dataUri.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) return '';
  const ext = match[1].includes('png') ? 'png' : 'jpg';
  const tempImg = `./tmp_reel_src.${ext}`;
  fs.writeFileSync(tempImg, Buffer.from(match[2], 'base64'));

  try {
    if (fs.existsSync(tempRawPath)) fs.unlinkSync(tempRawPath);
    const { width, height } = getImageDimensions(tempImg);
    const isWideLandscape = width > height * 1.15;

    if (isWideLandscape) {
      const filterComplex = [
        '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=28:12,eq=brightness=-0.22[bg]',
        '[0:v]scale=1040:980:force_original_aspect_ratio=decrease[fg]',
        '[bg][fg]overlay=(W-w)/2:210,setsar=1[outv]',
      ].join(';');

      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-loop', '1',
          '-i', tempImg,
          '-filter_complex', filterComplex,
          '-map', '[outv]',
          '-t', '14',
          '-r', '30',
          '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p',
          tempRawPath,
        ],
        { stdio: 'ignore', timeout: 45000 }
      );
    } else {
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-loop', '1',
          '-i', tempImg,
          '-vf',
          "scale=1140:2026:force_original_aspect_ratio=increase,crop=1140:2026:x=(iw-1140)/2:y=(ih-2026)*0.22,zoompan=z='min(zoom+0.00035,1.05)':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*0.22':d=420:s=1080x1920:fps=30",
          '-t', '14',
          '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p',
          tempRawPath,
        ],
        { stdio: 'ignore', timeout: 45000 }
      );
    }
    return fs.existsSync(tempRawPath) ? tempRawPath : '';
  } finally {
    if (fs.existsSync(tempImg)) fs.unlinkSync(tempImg);
  }
}

async function verifyFinalRenderedAssetBeforeUpload(mediaPath, { isReel = false, headline = '', expectedSubject = '' } = {}) {
  const qaImagePath = isReel ? './tmp_reel_qa.jpg' : mediaPath;

  try {
    if (isReel) {
      if (fs.existsSync(qaImagePath)) fs.unlinkSync(qaImagePath);
      execFileSync(
        'ffmpeg',
        ['-y', '-ss', '00:00:05', '-i', mediaPath, '-vframes', '1', '-q:v', '2', qaImagePath],
        { stdio: 'ignore', timeout: 15000 }
      );
      if (!fs.existsSync(qaImagePath)) return true;
    }

    const base64Data = fs.readFileSync(qaImagePath).toString('base64');
    const response = await generateGeminiContentWithFallback({
      contents: [
        {
          inlineData: {
            mimeType: 'image/jpeg',
            data: base64Data,
          },
        },
        `Inspect this final rendered Instagram ${isReel ? 'Reel frame' : 'Post card'} before publishing.
Headline: "${headline}"
Expected Subject: "${expectedSubject}"

Check strictly:
1) Are the main people, faces, or products clearly visible inside the frame (NOT sliced in half at the left/right/top edges and NOT covered by the bottom black text overlay)?
2) Is the background clean and natural (NOT zoomed-in giant cut-off letters/banners filling the screen)?
3) Are the red headline and white summary text cleanly readable without overlapping?`,
      ],
      config: {
        systemInstruction:
          'You are the final quality-control editor for an Instagram news brand. Return approved=false if any face/subject is cut off awkwardly at the frame borders, obscured by text, overly zoomed into giant background letters/graphics, blurry, or visually broken. Return approved=true if the layout looks clean and publication-ready.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            approved: { type: Type.BOOLEAN },
            reason: { type: Type.STRING },
          },
          required: ['approved', 'reason'],
        },
      },
    });

    const verdict = JSON.parse(response.text);
    if (!verdict.approved) {
      console.warn(`Gemini Post-Render Layout Check REJECTED ${isReel ? 'Reel' : 'Post'}: ${verdict.reason}`);
      return false;
    }

    console.log(`Gemini Post-Render Layout Check APPROVED ${isReel ? 'Reel' : 'Post'} (${verdict.reason})`);
    return true;
  } catch (err) {
    console.warn(`Post-render Gemini QA check skipped due to API limit (${err.message}); allowing upload.`);
    return true;
  } finally {
    if (isReel && fs.existsSync(qaImagePath)) {
      fs.unlinkSync(qaImagePath);
    }
  }
}

function isSadOrTragicNews({ title = '', summary = '', isSensitiveOrTragic = false, storyMood = '' }) {
  if (isSensitiveOrTragic || storyMood === 'tragic_somber') return true;
  const text = `${title} ${summary}`;
  return /\b(death|deaths|dead|died|dies|kill|killed|killing|war|warfare|airstrike|airstrikes|missile|missiles|bomb|bombing|blast|attack|terror|martyr|martyred|mourning|mourn|funeral|tragedy|tragic|fatal|fatality|casualties|crash|disaster|earthquake|floods|rip)\b/i.test(
    text
  );
}

function buildFallbackNewsCopy(title, snippet, niche) {
  const cleanTitle = (title || 'Breaking News Update').replace(/\s+-\s+[^-]+$/, '').trim();
  const words = cleanTitle.split(/\s+/);
  const cardHeadline = words.slice(0, 9).join(' ');

  const cleanSnippet = (snippet || cleanTitle).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const summaryWords = cleanSnippet.split(/\s+/).slice(0, 28).join(' ');
  const cardSummary = summaryWords.endsWith('.') ? summaryWords : `${summaryWords}.`;

  const imageKeyword = words
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'from', 'after', 'over', 'into'].includes(w.toLowerCase()))
    .slice(0, 3)
    .join(' ') || cleanTitle;

  const isTragic = isSadOrTragicNews({ title: cleanTitle, summary: cleanSnippet });

  const nicheTags =
    niche.toLowerCase().includes('cricket') || niche.toLowerCase().includes('ipl')
      ? '#cricket #ipl2027 #indiancricket #cricketnews'
      : niche.toLowerCase().includes('tech')
      ? '#technews #ai #smartphones #gadgets'
      : '#india #breakingnews #trending #viralnews';

  return {
    cardHeadline,
    cardSummary,
    imageKeyword,
    caption: `${cleanTitle}. What are your thoughts on this update? ${nicheTags} #eviwibe`,
    storyMood: isTragic ? 'tragic_somber' : 'serious_investigative',
    isSensitiveOrTragic: isTragic,
    audioSearchQueries: isTragic
      ? ['Sad Emotional Piano', 'Interstellar Main Theme', 'Emotional Violin Instrumental', 'Soft Sad Ambient']
      : ['Interstellar Main Theme', 'Believer Imagine Dragons', 'Unstoppable Sia', 'Trending Instrumental Beat'],
    tagEntities: [],
    locationQuery: 'India',
  };
}

async function generateNewsCopy(title, snippet, niche) {
  try {
    const response = await generateGeminiContentWithFallback({
      contents: `Turn this ${niche} news into a high-engagement Instagram post.
Article Title: ${title}
Details: ${snippet}`,
      config: {
        systemInstruction:
          'You run a viral Indian Tech, Upcoming IPL 2027 & International Cricket, and Trending India Instagram page. Never frame old 2026 IPL match results as breaking news. Carefully evaluate the emotional tone of the story (especially deaths, accidents, illness, grief, crime, or disasters). Return strict JSON with: ' +
          '1) cardHeadline: bold punchy headline (max 9 words, no emojis), ' +
          '2) cardSummary: informative 2-3 sentence news summary (24 to 30 words) for the graphic card, ' +
          '3) imageKeyword: exact primary person/product/event name + 1 context word (never vague team-only queries), ' +
          '4) caption: engaging 2-sentence Instagram caption ending with a respectful, appropriate comment prompt, followed by 18 highly relevant lowercase hashtags plus #eviwibe #exoticniche (20 hashtags total, all lowercase), ' +
          '5) storyMood: one of ["tragic_somber", "serious_investigative", "dramatic_tense", "tech_futuristic", "hype_celebratory"], ' +
          '6) isSensitiveOrTragic: true if the news involves death, mourning, injury, tragedy, war, or disaster; otherwise false, ' +
          '7) audioSearchQueries: an ordered list of 4 specific, real-world popular songs or instrumental track titles (e.g. "Interstellar Hans Zimmer", "Unstoppable Sia", or "Sad Emotional Piano" for tragic/war/death news) tailored to the exact mood of the story and Indian/global audienceÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Ânever include party/happy songs if isSensitiveOrTragic is true, ' +
          '8) tagEntities: up to 4 exact real-world names of specific people, cricket boards/leagues (ONLY for cricket news), or companies/health agencies (e.g. "WHO", "ICMR", "Samsung India") directly featured in the story. Return [] if no specific organization or public figure should be taggedÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Ânever output bare country names like "India", and ' +
          '9) locationQuery: primary country, city, or stadium name related to the story for Instagram location tagging (e.g. "India", "Cape Town", "Mumbai", "Bengaluru"), or "" if none applies.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            cardHeadline: { type: Type.STRING },
            cardSummary: { type: Type.STRING },
            imageKeyword: { type: Type.STRING },
            caption: { type: Type.STRING },
            storyMood: {
              type: Type.STRING,
              enum: VALID_MOODS,
            },
            isSensitiveOrTragic: { type: Type.BOOLEAN },
            audioSearchQueries: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            tagEntities: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            locationQuery: { type: Type.STRING },
          },
          required: [
            'cardHeadline',
            'cardSummary',
            'imageKeyword',
            'caption',
            'storyMood',
            'isSensitiveOrTragic',
            'audioSearchQueries',
            'tagEntities',
            'locationQuery',
          ],
        },
      },
    });

    const data = JSON.parse(response.text);
    const cleanedCaption = data.caption.replace(/#eviwibe/gi, '').trim();
    const noBrandTags = cleanedCaption.replace(/#exoticniche/gi, "").trim();
    data.caption = `${noBrandTags} #eviwibe #exoticniche`;
    if (!VALID_MOODS.includes(data.storyMood)) {
      data.storyMood = data.isSensitiveOrTragic ? 'tragic_somber' : 'serious_investigative';
    }
    return data;
  } catch (err) {
    if (err instanceof DailyQuotaExhaustedError) {
      console.warn('Gemini daily quota exhausted ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â using fallback copy generator so Reel/Post still publishes.');
      return buildFallbackNewsCopy(title, snippet, niche);
    }
    throw err;
  }
}

async function searchInstagramHandleViaWeb(browser, entityName, contextHint = '') {
  if (!browser || !entityName) return '';
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });
  try {
    const cleanHint = contextHint.replace(/[^\w\s]/g, ' ').split(/\s+/).slice(0, 4).join(' ');
    const q = `site:instagram.com "${entityName}" ${cleanHint}`.trim();
    await page.goto(`https://www.bing.com/search?q=${encodeURIComponent(q)}`, {
      waitUntil: 'domcontentloaded',
      timeout: 12000,
    });
    await page.waitForTimeout(1200);

    const results = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('li.b_algo'))
        .slice(0, 5)
        .map((li) => ({
          url: li.querySelector('a')?.href || '',
          title: li.querySelector('h2')?.innerText || '',
          snippet: li.querySelector('.b_caption p, p')?.innerText || '',
        }));
    });

    const entityTokens = entityName
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 3);

    for (const r of results) {
      const m = r.url.match(/instagram\.com\/([a-zA-Z0-9._]{1,30})\/?(?:$|\?)/i);
      if (!m) continue;
      const slug = m[1].toLowerCase();
      if (['p', 'reel', 'reels', 'explore', 'stories', 'tv', 'accounts'].includes(slug)) continue;

      const combinedMeta = `${r.title} ${r.snippet}`.toLowerCase();
      if (entityTokens.length > 0 && !entityTokens.some((tok) => combinedMeta.includes(tok))) {
        continue;
      }
      return slug;
    }
    return '';
  } catch {
    return '';
  } finally {
    await page.close();
  }
}

async function resolveVerifiedHandlesViaGoogleSearch(
  tagEntities = [],
  { headline = '', summary = '', browser = null, nicheKey = '' } = {}
) {
  const entities = (tagEntities || [])
    .map((e) => String(e || '').trim())
    .filter((e) => e && e.toLowerCase() !== 'india')
    .slice(0, 4);

  const isCricketStory =
    nicheKey === 'cricket' ||
    /\b(cricket|icc|bcci|ipl|test match|odi|t20|wtc|wicket|batsman|bowler)\b/i.test(`${headline} ${summary}`);

  console.log(`Resolving official IG handles for: ${JSON.stringify(entities)}`);

  const verifiedHandles = [];
  const unresolvedEntities = [];

  for (const entity of entities) {
    const key = entity.toLowerCase();
    if (ENTITY_TO_VERIFIED_HANDLE[key]) {
      const handle = ENTITY_TO_VERIFIED_HANDLE[key];
      if (CRICKET_ONLY_HANDLES.has(handle) && !isCricketStory) {
        console.log(`Skipping cricket handle @${handle} on non-cricket story.`);
        continue;
      }
      if (!verifiedHandles.includes(handle)) {
        console.log(`Directory-verified IG handle: @${handle} (${entity})`);
        verifiedHandles.push(handle);
      }
    } else {
      unresolvedEntities.push(entity);
    }
  }

  if (unresolvedEntities.length > 0 && browser) {
    for (const entity of unresolvedEntities) {
      const slug = await searchInstagramHandleViaWeb(browser, entity, headline);
      if (slug && (!CRICKET_ONLY_HANDLES.has(slug) || isCricketStory) && !verifiedHandles.includes(slug)) {
        console.log(`Web-search verified IG handle: @${slug} (${entity})`);
        verifiedHandles.push(slug);
      }
    }
  }

  return verifiedHandles.slice(0, 6);
}

async function resolveInstagramLocationId(locationQuery) {
  const query = (locationQuery || '').trim();
  if (!query) return null;

  const token = (process.env.IG_ACCESS_TOKEN || '').trim();
  try {
    const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/pages/search`);
    url.searchParams.set('type', 'place');
    url.searchParams.set('q', query);
    url.searchParams.set('fields', 'id,name');
    url.searchParams.set('limit', '3');
    url.searchParams.set('access_token', token);

    const res = await fetch(url.toString());
    const json = await res.json();
    if (Array.isArray(json.data) && json.data.length > 0 && json.data[0].id) {
      console.log(`Resolved IG location tag: "${json.data[0].name}" (${json.data[0].id})`);
      return String(json.data[0].id);
    }
  } catch {}
  return null;
}

function appendMentionsToCaption(caption, handles = []) {
  if (!handles.length) return caption;
  const missingMentions = handles
    .filter((h) => !new RegExp(`@${h.replace(/\./g, '\\.')}\\b`, 'i').test(caption))
    .map((h) => `@${h}`);
  if (!missingMentions.length) return caption;

  const withoutEviwibe = caption.replace(/#eviwibe\s*$/i, '').trim();
  return `${withoutEviwibe}\n${missingMentions.join(' ')} #eviwibe`;
}

async function fetchInstagramAudioForStory({ isSadNews = false, audioSearchQueries = [] } = {}) {
  const igUserId = (process.env.IG_USER_ID || '').trim();
  const token = (process.env.IG_ACCESS_TOKEN || '').trim();
  let lastApiError = '';

  const fallbackSadTracks = [
    'Sad Emotional Piano',
    'Interstellar Main Theme',
    'Sad Violin Instrumental',
    'Emotional Ambient Piano',
  ];
  const fallbackStandardTracks = [
    'Interstellar Main Theme',
    'Unstoppable Sia',
    'Believer Imagine Dragons',
    'Dreamers Jung Kook',
  ];

  const candidateTracks = (
    Array.isArray(audioSearchQueries) && audioSearchQueries.length > 0
      ? audioSearchQueries
      : isSadNews
      ? fallbackSadTracks
      : fallbackStandardTracks
  )
    .map((q) => String(q || '').trim())
    .filter(Boolean)
    .slice(0, 4);

  const blockedUpbeatPattern = /\b(party|dance|happy|celebrat|funk|upbeat|club|dj|remix|hype|bhangra|meme|funny)\b/i;

  console.log(`Checking Gemini's ${candidateTracks.length} selected audio tracks one-by-one on Instagram: ${JSON.stringify(candidateTracks)}`);

  for (let i = 0; i < candidateTracks.length; i++) {
    const trackQuery = candidateTracks[i];
    for (const audioType of ['music', 'original_sound']) {
      try {
        const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/ig_audio`);
        url.searchParams.set('audio_type', audioType);
        url.searchParams.set('user_id', igUserId);
        url.searchParams.set('search_query', trackQuery);
        url.searchParams.set('access_token', token);

        const res = await fetch(url.toString());
        const json = await res.json();

        if (json.error) {
          lastApiError = json.error.message;
          console.warn(`ig_audio lookup (${audioType}, "${trackQuery}") notice: ${json.error.message}`);
          if (/permission|not supported|Invalid OAuth|Unknown path/i.test(lastApiError)) {
            throw new InstagramAudioApiFatalError(lastApiError);
          }
          continue;
        }

        const tracks = Array.isArray(json.audio) ? json.audio : Array.isArray(json.data) ? json.data : [];
        if (tracks.length > 0) {
          const matchedTrack = isSadNews
            ? tracks.find((t) => t.audio_id && !blockedUpbeatPattern.test(String(t.title || '')))
            : tracks.find((t) => t.audio_id);

          if (matchedTrack) {
            console.log(
              `Found Gemini pick #${i + 1} ("${trackQuery}") on Instagram (${audioType}): "${matchedTrack.title || trackQuery}" by ${matchedTrack.display_artist || matchedTrack.ig_username || 'Instagram'} (audio_id=${matchedTrack.audio_id})`
            );
            return {
              audio_id: matchedTrack.audio_id,
              title: matchedTrack.title || trackQuery,
              artist: matchedTrack.display_artist || matchedTrack.ig_username || '',
              audio_type: audioType,
            };
          }
        }
      } catch (err) {
        if (err instanceof InstagramAudioApiFatalError) throw err;
        console.warn(`ig_audio search error for "${trackQuery}": ${err.message}`);
      }
    }
    console.log(`Track #${i + 1} ("${trackQuery}") not available in IG Audio API ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â checking next...`);
  }

  // Fallback: fetch default trending Instagram audio (no search_query)
  for (const audioType of ['music', 'original_sound']) {
    try {
      const trendUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/ig_audio`);
      trendUrl.searchParams.set('audio_type', audioType);
      trendUrl.searchParams.set('user_id', igUserId);
      trendUrl.searchParams.set('access_token', token);
      const trendRes = await fetch(trendUrl.toString());
      const trendJson = await trendRes.json();
      const trendTracks = Array.isArray(trendJson.audio) ? trendJson.audio : Array.isArray(trendJson.data) ? trendJson.data : [];
      if (trendTracks.length > 0) {
        const picked = isSadNews
          ? trendTracks.find((t) => t.audio_id && !blockedUpbeatPattern.test(String(t.title || '')))
          : trendTracks.find((t) => t.audio_id);
        if (picked) {
          console.log(`Found trending fallback Instagram audio (${audioType}): "${picked.title || 'Trending'}" (audio_id=${picked.audio_id})`);
          return {
            audio_id: picked.audio_id,
            title: picked.title || 'Trending Audio',
            artist: picked.display_artist || picked.ig_username || '',
            audio_type: audioType,
          };
        }
      }
    } catch (err) {
      console.warn(`Trending ig_audio fallback error (${audioType}): ${err.message}`);
    }
  }

  // Fallback: omit search_query so Meta returns trending Instagram audio by default
  for (const audioType of ['music', 'original_sound']) {
    try {
      const trendUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/ig_audio`);
      trendUrl.searchParams.set('audio_type', audioType);
      trendUrl.searchParams.set('user_id', igUserId);
      trendUrl.searchParams.set('access_token', token);

      const trendRes = await fetch(trendUrl.toString());
      const trendJson = await trendRes.json();
      const trendTracks = Array.isArray(trendJson.audio)
        ? trendJson.audio
        : Array.isArray(trendJson.data)
        ? trendJson.data
        : [];

      if (trendTracks.length > 0) {
        const picked = isSadNews
          ? trendTracks.find((t) => t.audio_id && !blockedUpbeatPattern.test(String(t.title || '')))
          : trendTracks.find((t) => t.audio_id);
        if (picked) {
          console.log(`Using trending fallback audio (${audioType}): "${picked.title || 'Trending'}" (audio_id=${picked.audio_id})`);
          return {
            audio_id: picked.audio_id,
            title: picked.title || 'Trending Audio',
            artist: picked.display_artist || picked.ig_username || '',
            audio_type: audioType,
          };
        }
      }
    } catch (err) {
      console.warn(`Trending ig_audio fallback error (${audioType}): ${err.message}`);
    }
  }

  if (lastApiError && /permission|not supported|Invalid OAuth|Unknown path/i.test(lastApiError)) {
    throw new InstagramAudioApiFatalError(`Instagram Audio API unavailable for this token (${lastApiError})`);
  }
  return null;
}

async function renderTransparentReelGraphicsPng(
  browser,
  { cardHeadline, cardSummary },
  outPngPath = './tmp_reel_overlay.png'
) {
  const templatePath = findReelTemplateFile();
  const mime = templatePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  const rawTemplateBase64 = `data:${mime};base64,${fs.readFileSync(templatePath).toString('base64')}`;

  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
  try {
    const logoOnlyDataUrl = await page.evaluate(async (src) => {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = 1080;
          canvas.height = 1920;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, 1080, 1920);
          const frame = ctx.getImageData(0, 0, 1080, 1920);
          const d = frame.data;

          for (let y = 0; y < 1920; y++) {
            for (let x = 0; x < 1080; x++) {
              const i = (y * 1080 + x) * 4;
              const r = d[i], g = d[i + 1], b = d[i + 2];
              const isRedLogo = y < 340 && x < 340 && r > 130 && g < 100 && b < 100;

              if (!isRedLogo) {
                d[i + 3] = 0;
              }
            }
          }
          ctx.putImageData(frame, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        };
        img.src = src;
      });
    }, rawTemplateBase64);

    const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', Arial, sans-serif; }
        html, body {
          width: 1080px;
          height: 1920px;
          position: relative;
          background: transparent;
          color: #ffffff;
          overflow: hidden;
        }
        .dynamic-gradient {
          position: absolute;
          inset: 0;
          z-index: 1;
        }
        .template-elements {
          position: absolute;
          inset: 0;
          width: 1080px;
          height: 1920px;
          z-index: 2;
          pointer-events: none;
        }
        .content-box {
          position: absolute;
          bottom: 335px;
          left: 48px;
          right: 128px;
          text-align: center;
          z-index: 3;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        .headline {
          font-size: 46px;
          font-weight: 900;
          line-height: 1.13;
          color: #e21b1b;
          text-transform: uppercase;
          margin-bottom: 12px;
          text-shadow: 0 3px 16px rgba(0, 0, 0, 0.98);
        }
        .summary {
          font-size: 26px;
          font-weight: 600;
          line-height: 1.35;
          color: #ffffff;
          max-width: 890px;
          text-shadow: 0 2px 10px rgba(0, 0, 0, 0.95);
        }
      </style>
    </head>
    <body>
      <div class="dynamic-gradient" id="grad"></div>
      <img class="template-elements" src="${logoOnlyDataUrl}" />
      <div class="content-box" id="contentBox">
        <div class="headline" id="headlineText"></div>
        <div class="summary" id="summaryText"></div>
      </div>
    </body>
    </html>`;

    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15000 });

    await page.evaluate(
      ({ headline, summary }) => {
        document.getElementById('headlineText').textContent = headline;
        document.getElementById('summaryText').textContent = summary;

        const box = document.getElementById('contentBox');
        const grad = document.getElementById('grad');
        const rect = box.getBoundingClientRect();
        const textTopPercent = (rect.top / 1920) * 100;

        const fadeStart = Math.max(60, textTopPercent - 6).toFixed(1);
        const fadeMid = Math.max(64, textTopPercent - 2).toFixed(1);
        const solidBlack = Math.max(68, textTopPercent + 3).toFixed(1);

        if (grad) grad.style.background = `linear-gradient(
          180deg,
          rgba(0, 0, 0, 0) 0%,
          rgba(0, 0, 0, 0) ${fadeStart}%,
          rgba(0, 0, 0, 0.72) ${fadeMid}%,
          rgba(0, 0, 0, 0.95) ${solidBlack}%,
          rgba(0, 0, 0, 1) 100%
        )`;
      },
      { headline: cardHeadline, summary: cardSummary }
    );

    await page.waitForTimeout(300);
    await page.screenshot({ path: outPngPath, type: 'png', omitBackground: true });
    return outPngPath;
  } finally {
    await page.close();
  }
}

async function renderNewsCard(browser, { cardHeadline, cardSummary, articleImageBase64 }, outputPath) {
  const templatePath = findTemplateFile();
  const mime = templatePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  const rawTemplateBase64 = `data:${mime};base64,${fs.readFileSync(templatePath).toString('base64')}`;

  const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
  try {
    const logoAndFooterOverlay = await page.evaluate(async (src) => {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = 1080;
          canvas.height = 1350;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, 1080, 1350);
          const frame = ctx.getImageData(0, 0, 1080, 1350);
          const d = frame.data;

          for (let y = 0; y < 1350; y++) {
            for (let x = 0; x < 1080; x++) {
              const i = (y * 1080 + x) * 4;
              const r = d[i], g = d[i + 1], b = d[i + 2];
              const isRedLogo = y < 280 && x < 280 && r > 140 && g < 90 && b < 90;
              const isBottomLinks = y > 1215;

              if (!isRedLogo && !isBottomLinks) {
                d[i + 3] = 0;
              }
            }
          }
          ctx.putImageData(frame, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        };
        img.src = src;
      });
    }, rawTemplateBase64);

    const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', Arial, sans-serif; }
        body {
          width: 1080px;
          height: 1350px;
          position: relative;
          background: #09090b;
          color: #ffffff;
          overflow: hidden;
        }
        /* Blurred ambient background so odd aspect ratios never leave harsh black bars */
        .photo-ambient {
          position: absolute;
          top: 0;
          left: 0;
          width: 1080px;
          height: 760px;
          object-fit: cover;
          filter: blur(28px) brightness(0.45);
          transform: scale(1.12);
          z-index: 1;
        }
        /* Crisp, un-cropped foreground photo zone (100% of details preserved) */
        .photo-stage {
          position: absolute;
          top: 28px;
          left: 28px;
          width: 1024px;
          height: 700px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 22px;
          overflow: hidden;
          background: #000000;
          box-shadow: 0 18px 40px rgba(0, 0, 0, 0.65);
          border: 1px solid rgba(255, 255, 255, 0.08);
          z-index: 2;
        }
        .news-photo {
          width: 100%;
          height: 100%;
          object-fit: contain;
          background: transparent;
        }
        /* Smooth fade into dark editorial card below */
        .card-panel {
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          height: 600px;
          background: linear-gradient(180deg, rgba(9, 9, 11, 0) 0%, #09090b 14%, #09090b 100%);
          z-index: 3;
        }
        .accent-bar {
          position: absolute;
          top: 758px;
          left: 50%;
          transform: translateX(-50%);
          width: 84px;
          height: 5px;
          border-radius: 99px;
          background: #e21b1b;
          z-index: 4;
        }
        .template-elements {
          position: absolute;
          inset: 0;
          width: 1080px;
          height: 1350px;
          z-index: 5;
          pointer-events: none;
          filter: drop-shadow(0 4px 12px rgba(0, 0, 0, 0.85));
        }
        .content-box {
          position: absolute;
          bottom: 130px;
          left: 60px;
          right: 60px;
          text-align: center;
          z-index: 4;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        .headline {
          font-size: 50px;
          font-weight: 900;
          line-height: 1.16;
          letter-spacing: -0.5px;
          color: #ff2b2b;
          text-transform: uppercase;
          margin-bottom: 18px;
        }
        .summary {
          font-size: 28px;
          font-weight: 500;
          line-height: 1.42;
          color: #e4e4e7;
          max-width: 940px;
        }
      </style>
    </head>
    <body>
      <img class="photo-ambient" src="${articleImageBase64}" />
      <div class="photo-stage">
        <img class="news-photo" src="${articleImageBase64}" />
      </div>
      <div class="card-panel"></div>
      <div class="accent-bar"></div>
      <img class="template-elements" src="${logoAndFooterOverlay}" />
      <div class="content-box" id="contentBox">
        <div class="headline" id="headlineText"></div>
        <div class="summary" id="summaryText"></div>
      </div>
    </body>
    </html>`;

    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15000 });

    await page.evaluate(
      ({ headline, summary }) => {
        document.getElementById('headlineText').textContent = headline;
        document.getElementById('summaryText').textContent = summary;

        const box = document.getElementById('contentBox');
        const grad = document.getElementById('grad');
        const rect = box.getBoundingClientRect();
        const textTopPercent = (rect.top / 1350) * 100;

        const fadeStart = Math.max(38, textTopPercent - 16).toFixed(1);
        const fadeMid = Math.max(46, textTopPercent - 6).toFixed(1);
        const solidBlack = Math.max(52, textTopPercent + 1).toFixed(1);

        if (grad) grad.style.background = `linear-gradient(
          180deg,
          rgba(0, 0, 0, 0.12) 0%,
          rgba(0, 0, 0, 0) 25%,
          rgba(0, 0, 0, 0) ${fadeStart}%,
          rgba(0, 0, 0, 0.72) ${fadeMid}%,
          rgba(0, 0, 0, 1) ${solidBlack}%,
          rgba(0, 0, 0, 1) 100%
        )`;
      },
      { headline: cardHeadline, summary: cardSummary }
    );

    await page.waitForTimeout(400);
    await page.screenshot({ path: outputPath, type: 'jpeg', quality: 92 });
  } finally {
    await page.close();
  }
}

async function renderNewsReel(
  browser,
  {
    rawVideoPath,
    cardHeadline,
    cardSummary,
    useNativeIgAudio = false,
  },
  outputPath
) {
  const overlayPng = await renderTransparentReelGraphicsPng(browser, {
    cardHeadline,
    cardSummary,
  });

  try {
    const videoFilter = [
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1[bg]`,
      `[1:v]scale=1080:1920[tpl]`,
      `[bg][tpl]overlay=0:0[outv]`,
    ].join(';');

    const ffmpegArgs = [
      '-y',
      '-i', rawVideoPath,
      '-i', overlayPng,
      '-filter_complex', videoFilter,
      '-map', '[outv]',
    ];

    if (useNativeIgAudio) {
      ffmpegArgs.push('-an');
    } else {
      ffmpegArgs.push('-map', '0:a', '-c:a', 'aac', '-b:a', '128k');
    }

    ffmpegArgs.push(
      '-t', '14',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '22',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outputPath
    );

    execFileSync('ffmpeg', ffmpegArgs, { stdio: 'inherit', timeout: 60000 });
  } finally {
    if (fs.existsSync(overlayPng)) fs.unlinkSync(overlayPng);
  }
}

async function uploadToPublicUrl(filePath) {
  const result = await cloudinary.uploader.upload(filePath, {
    folder: 'insta-news-bot',
    format: 'jpg',
  });
  return { url: result.secure_url, publicId: result.public_id };
}

async function uploadVideoToPublicUrl(filePath) {
  const result = await cloudinary.uploader.upload(filePath, {
    folder: 'insta-news-bot-reels',
    resource_type: 'video',
    format: 'mp4',
  });
  return { url: result.secure_url, publicId: result.public_id };
}

async function waitForMediaContainerReady(creationId, token, maxAttempts = 20) {
  for (let i = 0; i < maxAttempts; i++) {
    await sleep(5000);
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${creationId}?fields=status_code,status&access_token=${encodeURIComponent(token)}`
    );
    const data = await res.json();
    if (data.status_code === 'FINISHED') return;
    if (data.status_code === 'ERROR' || data.status_code === 'EXPIRED') {
      throw new Error(`Reel processing failed: ${JSON.stringify(data)}`);
    }
  }
  throw new Error('Timed out waiting for Instagram Reel container to finish processing');
}

async function createContainerWithSmartUserTags(igUserId, token, basePayload, candidateTags = []) {
  let activeTags = [...candidateTags];

  while (true) {
    const payload = { ...basePayload, access_token: token };
    if (activeTags.length > 0) {
      payload.user_tags = activeTags;
    }

    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();

    if (data.id) {
      if (activeTags.length > 0) {
        console.log(`Attached native Tag People (user_tags): ${activeTags.map((t) => '@' + t.username).join(', ')}`);
      }
      return data;
    }

    if (activeTags.length === 0) {
      return data;
    }

    const errMsg = JSON.stringify(data);
    console.warn(`user_tags rejected (${errMsg})`);

    const blockedMatch = activeTags.find((t) =>
      new RegExp(`\\b${t.username.replace(/\./g, '\\.')}\\b`, 'i').test(errMsg)
    );
    if (blockedMatch) {
      console.log(`Removing @${blockedMatch.username} from Tag People (account restricts tags) and retrying remaining tags...`);
      activeTags = activeTags.filter((t) => t.username !== blockedMatch.username);
      continue;
    }

    if (activeTags.length > 1) {
      console.log('Testing each handle individually for Tag People eligibility...');
      const allowedTags = [];
      for (const singleTag of activeTags) {
        const probeRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...basePayload, user_tags: [singleTag], access_token: token }),
        });
        const probeData = await probeRes.json();
        if (probeData.id) {
          allowedTags.push(singleTag);
        } else {
          console.log(`Skipping Tag People for @${singleTag.username} (privacy restricted)`);
        }
      }
      activeTags = allowedTags;
      continue;
    }

    activeTags = [];
  }
}

async function publishToInstagram(imageUrl, caption, { verifiedHandles = [], locationId = null } = {}) {
  const igUserId = (process.env.IG_USER_ID || '').trim();
  const token = (process.env.IG_ACCESS_TOKEN || '').trim();

  const tagCoordinates = [
    { x: 0.35, y: 0.36 },
    { x: 0.65, y: 0.36 },
    { x: 0.35, y: 0.48 },
    { x: 0.65, y: 0.48 },
  ];
  const userTags = verifiedHandles.slice(0, 15).map((username, idx) => ({
    username,
    x: tagCoordinates[idx % tagCoordinates.length].x,
    y: tagCoordinates[idx % tagCoordinates.length].y,
  }));

  const basePayload = {
    image_url: imageUrl,
    caption,
  };
  if (locationId) basePayload.location_id = locationId;

  const createData = await createContainerWithSmartUserTags(igUserId, token, basePayload, userTags);
  if (!createData.id) {
    throw new Error(`Container creation failed: ${JSON.stringify(createData)}`);
  }

  await sleep(4000);

  const publishRes = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media_publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creation_id: createData.id,
        access_token: token,
      }),
    }
  );
  const publishData = await publishRes.json();
  if (!publishData.id) {
    throw new Error(`Publish failed: ${JSON.stringify(publishData)}`);
  }

  return publishData.id;
}

async function publishReelToInstagram(
  videoUrl,
  caption,
  selectedAudio = null,
  locationId = null,
  verifiedHandles = []
) {
  const igUserId = (process.env.IG_USER_ID || '').trim();
  const token = (process.env.IG_ACCESS_TOKEN || '').trim();

  const reelUserTags = verifiedHandles.slice(0, 15).map((username) => ({ username }));

  const basePayload = {
    media_type: 'REELS',
    video_url: videoUrl,
    caption,
    share_to_feed: true,
  };
  if (selectedAudio?.audio_id) {
    basePayload.audio_configuration = {
      audio_id: selectedAudio.audio_id,
    };
  }
  if (locationId) {
    basePayload.location_id = locationId;
  }

  const createData = await createContainerWithSmartUserTags(igUserId, token, basePayload, reelUserTags);

  if (!createData.id && basePayload.audio_configuration) {
    throw new Error(`Instagram rejected audio_configuration (strict no-fallback rule): ${JSON.stringify(createData)}`);
  }

  if (!createData.id) {
    throw new Error(`Reel container creation failed: ${JSON.stringify(createData)}`);
  }

  await waitForMediaContainerReady(createData.id, token);

  const publishRes = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media_publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creation_id: createData.id,
        access_token: token,
      }),
    }
  );
  const publishData = await publishRes.json();
  if (!publishData.id) {
    throw new Error(`Reel publish failed: ${JSON.stringify(publishData)}`);
  }

  return publishData.id;
}

async function checkAndPostNews() {
  const state = getState();
  const instantArticle = await getInstantArticle();

  if (instantArticle?.skipped) {
    console.log(`[Instant Mode] Already posted ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â skipping: ${instantArticle.title}`);
    return;
  }

  let orderedFeeds;
  if (instantArticle && !instantArticle.skipped) {
    orderedFeeds = [
      {
        key: activeNiche === 'general' ? 'viral' : activeNiche,
        niche: 'Instant Shared News',
        url: null,
        instantItems: [
          {
            title: instantArticle.title,
            link: instantArticle.link,
            contentSnippet: instantArticle.description || instantArticle.title,
            pubDate: new Date().toISOString(),
            isoDate: new Date().toISOString(),
          },
        ],
      },
    ];
  } else {
    const selectedPool = FEEDS_BY_NICHE[activeNiche] || NICHE_FEEDS;
    orderedFeeds = Array.from({ length: selectedPool.length }, (_, i) =>
      selectedPool[(state.turn + i) % selectedPool.length]
    );
  }

  const browser = await chromium.launch();
  let postedThisRun = false;
  let storiesEvaluated = 0;
  const MAX_STORIES_PER_RUN = 5;

  try {
    for (let fIdx = 0; fIdx < orderedFeeds.length; fIdx++) {
      const feedSource = orderedFeeds[fIdx];
      if (fIdx > 0) await sleep(2000);

      console.log(`[${new Date().toLocaleTimeString()}] Checking ${feedSource.niche} feed (${postMode})...`);

      let feed;
      if (feedSource.instantItems) {
        feed = { items: feedSource.instantItems };
      } else {
        try {
          feed = await fetchFeedWithRetry(feedSource.url);
        } catch (feedErr) {
          console.warn(`Skipping ${feedSource.niche} feed due to fetch error: ${feedErr.message}`);
          continue;
        }
      }
      if (!feed || !Array.isArray(feed.items)) continue;

      const isIndiaWomen = (text) =>
        /\b(india women|ind-w|ind w|women in blue|harmanpreet|smriti mandhana|mandhana|richa ghosh|jemimah|shafali|deepti sharma|renuka singh|bcci women|wpl|women's premier league|u19 women|under-19 women)\b/i.test(text);
      const isIndiaMen = (text) =>
        !isIndiaWomen(text) &&
        /\b(india|team india|men in blue|ind vs|vs ind|bcci|virat kohli|kohli|rohit sharma|shubman gill|jasprit bumrah|bumrah|rishabh pant|kl rahul|hardik pandya|shreyas iyer|ishan kishan|suryakumar|ravindra jadeja|kuldeep|siraj|arshdeep|washington sundar|nitish kumar reddy|vaibhav sooryavanshi|tilak varma|abhishek sharma|ipl|ranji|vijay hazare|border-gavaskar)\b/i.test(text);
      const getCricketPriority = (item) => {
        const text = (item.title || '') + ' ' + (item.contentSnippet || item.content || '');
        if (isIndiaMen(text)) return 3;
        if (isIndiaWomen(text)) return 2;
        return 1;
      };
      const sortedItems = [...feed.items].sort((a, b) => {
        const prioDiff = getCricketPriority(b) - getCricketPriority(a);
        if (prioDiff !== 0) return prioDiff;
        const dateA = new Date(a.isoDate || a.pubDate || 0).getTime() || 0;
        const dateB = new Date(b.isoDate || b.pubDate || 0).getTime() || 0;
        return dateB - dateA;
      });
      const latestItems = sortedItems.slice(0, 10);

      for (const item of latestItems) {
        if (storiesEvaluated >= MAX_STORIES_PER_RUN) {
          console.log(`Reached ${MAX_STORIES_PER_RUN} candidate checks for [${activeNiche}] ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â stopping early to conserve Gemini quota.`);
          break;
        }
        if (!item.link || state.links.includes(item.link)) continue;
        if (!isFreshRelevantArticle(item, feedSource.key)) continue;

        const dedupCheck = isDuplicateStory({
          title: item.title || '',
          url: item.link || '',
          summary: item.contentSnippet || '',
          niche: feedSource.key || activeNiche,
        });
        if (dedupCheck.dup) {
          console.log(`Skipping duplicate [${feedSource.niche}] (${dedupCheck.reason}): ${item.title}`);
          continue;
        }

        storiesEvaluated++;

        try {
          console.log(`New [${feedSource.niche}] story (${postMode}): ${item.title}`);
          const copy = await generateNewsCopy(item.title, item.contentSnippet || '', feedSource.niche);

          let verifiedHandles = await resolveVerifiedHandlesViaGoogleSearch(copy.tagEntities, {
            headline: item.title || copy.cardHeadline,
            summary: item.contentSnippet || copy.cardSummary,
            browser,
            nicheKey: feedSource.key,
          });
          if (isIplStory(item.title, item.contentSnippet, feedSource.niche)) {
            verifiedHandles = [...new Set([...ALL_IPL_TEAM_HANDLES, ...verifiedHandles])];
            console.log('IPL story detected ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â tagging @iplt20, @bcci, and all 10 IPL franchises.');
          }

          const locationId = await resolveInstagramLocationId(copy.locationQuery);
          let baseCaption = copy.caption;
          if (feedSource.instantItems && item.link) {
            try {
              const sourceDomain = new URL(item.link).hostname.replace(/^www\./i, '');
              baseCaption = `${baseCaption}\n\nCredit / Source: ${sourceDomain}`;
            } catch {}
          }
          const finalCaption = appendMentionsToCaption(baseCaption, verifiedHandles);
          if (verifiedHandles.length > 0) {
            console.log(`Verified IG tags/mentions: ${verifiedHandles.map((h) => '@' + h).join(', ')}`);
          } else {
            console.log('No specific IG handles required for this story.');
          }

          let mediaId = '';
          if (postMode === 'reel') {
            let isFromStaticImage = false;
            let rawVideoPath = await searchAndDownloadVideo(browser, copy.imageKeyword, copy.cardHeadline);
            if (!rawVideoPath) {
              console.log(`No title-verified video clip for "${copy.imageKeyword}" ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â falling back to animated photo.`);
              const fallbackImg =
                (await fetchEditorialImageFromArticle(browser, item.link, copy.cardHeadline, copy.imageKeyword, { allowWatermark: Boolean(feedSource.instantItems) })) ||
                (await searchImageViaPlaywright(browser, copy.imageKeyword, copy.cardHeadline, { allowWatermark: Boolean(feedSource.instantItems) }));
              if (fallbackImg) {
                rawVideoPath = buildMotionClipFromImage(fallbackImg);
                isFromStaticImage = Boolean(rawVideoPath);
              }
            }
            if (!rawVideoPath) {
              console.log(`No usable video or verified photo for "${copy.imageKeyword}" ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â skipping.`);
              continue;
            }

            const hasAudioTrack = !isFromStaticImage && videoHasAudioStream(rawVideoPath);
            const needsInstagramLibraryAudio = isFromStaticImage || !hasAudioTrack;

            const isSadNews = isSadOrTragicNews({
              title: item.title || copy.cardHeadline,
              summary: item.contentSnippet || copy.cardSummary,
              isSensitiveOrTragic: copy.isSensitiveOrTragic,
              storyMood: copy.storyMood,
            });

            let selectedAudio = null;
            if (needsInstagramLibraryAudio) {
              selectedAudio = await fetchInstagramAudioForStory({
                isSadNews,
                audioSearchQueries: copy.audioSearchQueries,
              });
              if (!selectedAudio) {
                console.warn('No matching or trending audio returned from ig_audio API ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â publishing Reel cleanly without audio.');
              }
            }

            await renderNewsReel(
              browser,
              {
                rawVideoPath,
                cardHeadline: copy.cardHeadline,
                cardSummary: copy.cardSummary,
                useNativeIgAudio: needsInstagramLibraryAudio,
              },
              LOCAL_MP4
            );

            const reelLayoutOk = await verifyFinalRenderedAssetBeforeUpload(LOCAL_MP4, {
              isReel: true,
              headline: copy.cardHeadline,
              expectedSubject: copy.imageKeyword,
            });
            if (!reelLayoutOk) {
              if (fs.existsSync(rawVideoPath)) fs.unlinkSync(rawVideoPath);
              if (fs.existsSync(LOCAL_MP4)) fs.unlinkSync(LOCAL_MP4);
              continue;
            }

            const { url, publicId } = await uploadVideoToPublicUrl(LOCAL_MP4);
            try {
              mediaId = await publishReelToInstagram(
                url,
                finalCaption,
                selectedAudio,
                locationId,
                verifiedHandles
              );
            } finally {
              if (fs.existsSync(rawVideoPath)) fs.unlinkSync(rawVideoPath);
              if (fs.existsSync(LOCAL_MP4)) fs.unlinkSync(LOCAL_MP4);
              await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
            }
          } else {
            const articleImageBase64 =
              (await fetchEditorialImageFromArticle(browser, item.link, copy.cardHeadline, copy.imageKeyword, { allowWatermark: Boolean(feedSource.instantItems) })) ||
              (await searchImageViaPlaywright(browser, copy.imageKeyword, copy.cardHeadline, { allowWatermark: Boolean(feedSource.instantItems) }));

            if (!articleImageBase64) {
              console.log(`No vision-verified photo for "${copy.imageKeyword}" ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â skipping.`);
              continue;
            }
            console.log(`Vision-verified photo attached (${copy.imageKeyword}).`);

            await renderNewsCard(browser, { ...copy, articleImageBase64 }, LOCAL_JPG);

            const postLayoutOk = await verifyFinalRenderedAssetBeforeUpload(LOCAL_JPG, {
              isReel: false,
              headline: copy.cardHeadline,
              expectedSubject: copy.imageKeyword,
            });
            if (!postLayoutOk) {
              if (fs.existsSync(LOCAL_JPG)) fs.unlinkSync(LOCAL_JPG);
              continue;
            }

            const { url, publicId } = await uploadToPublicUrl(LOCAL_JPG);
            mediaId = await publishToInstagram(url, finalCaption, { verifiedHandles, locationId });

            if (fs.existsSync(LOCAL_JPG)) fs.unlinkSync(LOCAL_JPG);
            await cloudinary.uploader.destroy(publicId);
          }

          console.log(`Published [${feedSource.niche}] ${postMode} to Instagram! Media ID: ${mediaId}`);
          state.links.push(item.link);
          state.turn = (state.turn + 1) % selectedPool.length;
          saveState(state);

          recordPublishedStory({
            title: item.title || '',
            url: item.link || '',
            summary: item.contentSnippet || '',
            niche: feedSource.key || activeNiche,
          });

          postedThisRun = true;
          break;
        } catch (err) {
          if (err instanceof InstagramAudioApiFatalError) {
            console.warn(`Stopping [${activeNiche}] (reel) immediately: Instagram Audio API unavailable (${err.message})`);
            return;
          }
          console.error('Error processing item:', err.message);
        }
      }

      if (postedThisRun || storiesEvaluated >= MAX_STORIES_PER_RUN) break;
    }
  } finally {
    if (!postedThisRun) {
      console.log(`No new unposted articles in [${activeNiche}] (${postMode}) right now.`);
    }
    await browser.close();
  }
}

await checkAndPostNews();
if (args.includes('--loop')) {
  console.log('Waiting 1 hour for next post...');
  setInterval(checkAndPostNews, 60 * 60 * 1000);
} else {
  process.exit(0);
}