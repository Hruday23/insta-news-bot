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

const ai = new GoogleGenAI({ apiKey: (process.env.GEMINI_API_KEY || '').trim() });
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash'];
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

// Only explicit organization/person names—never bare country names like "india"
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

async function generateGeminiContentWithFallback(params) {
  let lastErr;
  const availableModels = GEMINI_MODELS.filter((m) => !exhaustedDailyModels.has(m));
  if (availableModels.length === 0) {
    throw new DailyQuotaExhaustedError('All Gemini models have exhausted their daily free-tier quota.');
  }

  for (let i = 0; i < availableModels.length; i++) {
    const model = availableModels[i];
    try {
      return await ai.models.generateContent({ ...params, model });
    } catch (err) {
      lastErr = err;
      const msg = String(err.message || '');

      // Detect daily quota exhaustion immediately instead of sleeping in long retry loops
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

async function isValidDecodedImage(page, dataUri) {
  if (!dataUri || !dataUri.startsWith('data:image/')) return false;
  return await page.evaluate(async (src) => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth >= 800 && img.naturalHeight >= 600);
      img.onerror = () => resolve(false);
      img.src = src;
    });
  }, dataUri);
}

async function verifyImageMatchesHeadline(dataUri, headline, expectedSubject) {
  try {
    const match = dataUri.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!match) return false;
    const [, mimeType, base64Data] = match;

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

Does this image/video frame accurately match the headline and show the expected subject (not unrelated food/objects/cupcakes, not a different famous player/person, and not a split-screen multi-photo collage)?`,
      ],
      config: {
        systemInstruction:
          'You are a strict photo & video editor for a news page. Return match=false if the visual is unrelated to the news subject (e.g. food/cupcakes on a smartphone launch), blurry, pixelated, low-resolution, a YouTube thumbnail with large background text/banners, a split-screen collage, has watermarks, or shows the wrong person/product/team.',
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
    if (err instanceof DailyQuotaExhaustedError) throw err;
    console.error('Vision verification error:', err.message);
    return false;
  }
}

async function verifyVideoClipMatchesHeadline(videoPath, headline, expectedSubject) {
  const framePath = './tmp_video_check_frame.jpg';
  try {
    if (fs.existsSync(framePath)) fs.unlinkSync(framePath);
    execFileSync(
      'ffmpeg',
      ['-y', '-ss', '00:00:03', '-i', videoPath, '-frames:v', '1', '-q:v', '3', framePath],
      { stdio: 'ignore', timeout: 15000 }
    );
    if (!fs.existsSync(framePath)) return false;
    const dataUri = `data:image/jpeg;base64,${fs.readFileSync(framePath).toString('base64')}`;
    return await verifyImageMatchesHeadline(dataUri, headline, expectedSubject);
  } catch (err) {
    if (err instanceof DailyQuotaExhaustedError) throw err;
    return false;
  } finally {
    if (fs.existsSync(framePath)) fs.unlinkSync(framePath);
  }
}

async function searchImageViaPlaywright(browser, query, headline) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });

  try {
    const searchUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(
      query
    )}&qft=+filterui:imagesize-wallpaper&form=IRFLTR`;
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(2000);

    const candidateUrls = await page.evaluate(() => {
      const results = [];
      const anchors = document.querySelectorAll('a.iusc');
      for (const a of anchors) {
        try {
          const meta = JSON.parse(a.getAttribute('m') || '{}');
          if (meta.murl && meta.murl.startsWith('http')) {
            results.push(meta.murl);
          }
        } catch {}
        if (results.length >= 6) break;
      }
      return results;
    });

    let visionChecks = 0;
    for (const imgUrl of candidateUrls) {
      if (visionChecks >= 3) break;
      try {
        const response = await page.request.get(imgUrl, { timeout: 6000 });
        if (!response.ok()) continue;
        const contentType = response.headers()['content-type'] || '';
        if (!contentType.startsWith('image/')) continue;

        const buffer = await response.body();
        if (buffer.length < 60000) continue;

        const dataUri = `data:${contentType.split(';')[0]};base64,${buffer.toString('base64')}`;
        if (!(await isValidDecodedImage(page, dataUri))) continue;

        visionChecks++;
        if (await verifyImageMatchesHeadline(dataUri, headline, query)) {
          return dataUri;
        }
      } catch (err) {
        if (err instanceof DailyQuotaExhaustedError) throw err;
      }
    }
  } catch (err) {
    if (err instanceof DailyQuotaExhaustedError) throw err;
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

  const requiredKeywords = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['news', 'video', 'clip', 'launch', 'official', '2026', '2027'].includes(w));

  for (const candidate of videoCandidates) {
    if (requiredKeywords.length > 0 && candidate.title) {
      const lowerTitle = candidate.title.toLowerCase();
      const hasSubjectMatch = requiredKeywords.some((kw) => lowerTitle.includes(kw));
      if (!hasSubjectMatch) continue;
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
        const isVisualMatch = await verifyVideoClipMatchesHeadline(tempRawPath, headline, query);
        if (isVisualMatch) {
          console.log(`Vision-verified video clip attached (${query}).`);
          return tempRawPath;
        }
        fs.unlinkSync(tempRawPath);
      }
    } catch (err) {
      if (err instanceof DailyQuotaExhaustedError) throw err;
    }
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
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-loop', '1',
        '-i', tempImg,
        '-vf',
        "scale=1200:2134:force_original_aspect_ratio=increase,crop=1200:2134,zoompan=z='min(zoom+0.0008,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=420:s=1080x1920:fps=30",
        '-t', '14',
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        tempRawPath,
      ],
      { stdio: 'ignore', timeout: 45000 }
    );
    return fs.existsSync(tempRawPath) ? tempRawPath : '';
  } finally {
    if (fs.existsSync(tempImg)) fs.unlinkSync(tempImg);
  }
}

async function generateNewsCopy(title, snippet, niche) {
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
        '4) caption: engaging 2-sentence Instagram caption ending with a respectful, appropriate comment prompt, followed by 4 niche hashtags plus #eviwibe, ' +
        '5) storyMood: one of ["tragic_somber", "serious_investigative", "dramatic_tense", "tech_futuristic", "hype_celebratory"], ' +
        '6) isSensitiveOrTragic: true if the news involves death, mourning, injury, tragedy, war, or disaster; otherwise false, ' +
        '7) audioSearchQueries: 2 short trending Instagram Reels music search phrases matching storyMood, ' +
        '8) tagEntities: up to 4 exact real-world names of specific people, cricket boards/leagues (ONLY for cricket news), or companies/health agencies (e.g. "WHO", "ICMR", "Samsung India") directly featured in the story. Return [] if no specific organization or public figure should be tagged—never output bare country names like "India", and ' +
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
  data.caption = `${cleanedCaption} #eviwibe`;
  if (!VALID_MOODS.includes(data.storyMood)) {
    data.storyMood = data.isSensitiveOrTragic ? 'tragic_somber' : 'serious_investigative';
  }
  return data;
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

  if (unresolvedEntities.length > 0) {
    try {
      const searchPrompt = `News Headline: "${headline}"
News Summary: "${summary}"
Entities to tag: ${JSON.stringify(unresolvedEntities)}

Use Google Search to find the exact official Instagram username (@handle) for each entity above by checking site:instagram.com results.
Rules:
1. Only include accounts confirmed via Google Search results (instagram.com/<username>) to be the real, official account of that exact person, sports board/team, or organization.
2. NEVER tag unrelated sports teams (like indiancricketteam) on health, viral, or tech stories. If no official handle applies, return {"verified":[]}.
3. Reject fan pages, meme accounts, or unverified lookalikes.
4. Return ONLY a JSON object in this exact format:
{"verified":[{"entity":"Entity Name","username":"exact_handle","reason":"why this is confirmed official"}]}`;

      const response = await generateGeminiContentWithFallback({
        contents: searchPrompt,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      const rawText = (response.text || '').trim();
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        for (const item of parsed.verified || []) {
          const clean = String(item.username || '')
            .replace(/^@+/, '')
            .trim()
            .toLowerCase();
          if (CRICKET_ONLY_HANDLES.has(clean) && !isCricketStory) continue;
          if (
            clean &&
            /^[a-z0-9._]{1,30}$/.test(clean) &&
            !['p', 'reel', 'reels', 'explore', 'stories', 'instagram'].includes(clean) &&
            !verifiedHandles.includes(clean)
          ) {
            console.log(`Google-verified IG handle: @${clean} (${item.entity} — ${item.reason})`);
            verifiedHandles.push(clean);
          }
        }
      }
    } catch (err) {
      if (err instanceof DailyQuotaExhaustedError) throw err;
      console.warn('Google Search handle lookup fallback triggered:', err.message);
    }

    if (browser) {
      for (const entity of unresolvedEntities) {
        const alreadyFound = verifiedHandles.some((h) =>
          h.includes(entity.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6))
        );
        if (alreadyFound) continue;
        const slug = await searchInstagramHandleViaWeb(browser, entity, headline);
        if (slug && (!CRICKET_ONLY_HANDLES.has(slug) || isCricketStory) && !verifiedHandles.includes(slug)) {
          console.log(`Web-search verified IG handle: @${slug} (${entity})`);
          verifiedHandles.push(slug);
        }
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

async function discoverLiveTrendingAudioQuery(browser, { headline, storyMood, isSensitiveOrTragic }) {
  if (!browser) return '';
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });

  try {
    const trendSearch = isSensitiveOrTragic
      ? 'trending emotional sad instrumental reels audio india 2026'
      : 'trending instagram reels songs viral audio india 2026';

    await page.goto(`https://www.bing.com/search?q=${encodeURIComponent(trendSearch)}`, {
      waitUntil: 'domcontentloaded',
      timeout: 12000,
    });
    await page.waitForTimeout(1200);

    const snippets = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('li.b_algo'))
        .slice(0, 6)
        .map((li) => `${li.querySelector('h2')?.innerText || ''} - ${li.querySelector('p')?.innerText || ''}`)
        .join('\n');
    });

    const pickRes = await generateGeminiContentWithFallback({
      contents: `Headline: "${headline}"
Story Mood: ${storyMood}
Is Sensitive/Tragic: ${isSensitiveOrTragic}

Live Search Results for Trending Reels Audio:
${snippets}

Return a single clean YouTube audio search query for a currently trending Reels song/instrumental that matches the mood of this story.
CRITICAL: If isSensitiveOrTragic is true, pick an emotional/somber piano or violin instrumental—NEVER upbeat or party music.`,
      config: {
        systemInstruction:
          'Return JSON with youtubeSearchQuery (string, e.g. "interstellar piano theme trending reels audio" or "trending viral reels bgm instrumental").',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            youtubeSearchQuery: { type: Type.STRING },
          },
          required: ['youtubeSearchQuery'],
        },
      },
    });

    const parsed = JSON.parse(pickRes.text);
    return (parsed.youtubeSearchQuery || '').trim();
  } catch (err) {
    if (err instanceof DailyQuotaExhaustedError) throw err;
    return '';
  } finally {
    await page.close();
  }
}

async function fetchMoodMatchedInstagramAudio({
  headline,
  storyMood,
  isSensitiveOrTragic,
  audioSearchQueries = [],
  isFromStaticImage = false,
}) {
  const igUserId = (process.env.IG_USER_ID || '').trim();
  const token = (process.env.IG_ACCESS_TOKEN || '').trim();

  const candidateTracks = [];
  const queriesToRun = [null, ...audioSearchQueries.slice(0, 2)];

  for (const q of queriesToRun) {
    try {
      const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/ig_audio`);
      url.searchParams.set('access_token', token);
      url.searchParams.set('limit', '20');
      if (q) url.searchParams.set('search_query', q);

      const res = await fetch(url.toString());
      const json = await res.json();
      if (Array.isArray(json.data)) {
        for (const track of json.data) {
          if (track.audio_id && !candidateTracks.some((t) => t.audio_id === track.audio_id)) {
            candidateTracks.push({
              audio_id: track.audio_id,
              title: track.title || '',
              artist: track.artist_name || track.ig_username || '',
              audio_type: track.audio_type || 'music',
              is_trending_pool: q === null,
            });
          }
        }
      }
    } catch {}
  }

  if (candidateTracks.length === 0) {
    return null;
  }

  const staticImagePriorityNote = isFromStaticImage
    ? 'NOTE: This Reel is built from a static news photo (no original video speech), so STRONGLY prioritize tracks with is_trending_pool=true to maximize Reel discovery and views, provided they pass the mood/tragedy check.'
    : '';

  const selectionPrompt = `Headline: "${headline}"
Detected Mood: ${storyMood}
Is Sensitive / Death / Tragedy: ${isSensitiveOrTragic}
${staticImagePriorityNote}

Candidate Instagram Audio Tracks:
${JSON.stringify(candidateTracks, null, 2)}

Pick the single best audio_id that maximizes Reel reach while strictly matching the emotional tone.
CRITICAL RULE: If isSensitiveOrTragic is true (death, accident, mourning, disaster), REJECT all happy, party, dance, pop, meme, or hype tracks. Only select a somber, sad, emotional, or calm ambient instrumental track—or return selectedAudioId: "" if none are appropriate.`;

  try {
    const response = await generateGeminiContentWithFallback({
      contents: selectionPrompt,
      config: {
        systemInstruction:
          'You are a music supervisor for a news brand. Never pair upbeat, happy, or energetic music with tragic or death-related news. Return JSON with selectedAudioId (string, empty if none safe) and reason (string).',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            selectedAudioId: { type: Type.STRING },
            reason: { type: Type.STRING },
          },
          required: ['selectedAudioId', 'reason'],
        },
      },
    });

    const verdict = JSON.parse(response.text);
    if (!verdict.selectedAudioId) return null;

    const chosen = candidateTracks.find((t) => t.audio_id === verdict.selectedAudioId);
    if (!chosen) return null;

    console.log(
      `Selected IG Audio (trending=${chosen.is_trending_pool}): "${chosen.title}" by ${chosen.artist || 'Unknown'}`
    );
    return chosen;
  } catch (err) {
    if (err instanceof DailyQuotaExhaustedError) throw err;
    return null;
  }
}

function pickLocalMoodTrack(storyMood) {
  const dir = path.join(__dirname, 'assets', 'music', storyMood);
  if (!fs.existsSync(dir)) return '';
  const files = fs.readdirSync(dir).filter((f) => /\.(mp3|m4a|wav)$/i.test(f));
  if (files.length === 0) return '';
  const chosen = files[Math.floor(Math.random() * files.length)];
  return path.join(dir, chosen);
}

function downloadMoodMatchedMusicTrack(
  storyMood,
  audioSearchQueries = [],
  liveTrendingQuery = '',
  outAudioPath = './tmp_mood_music.m4a'
) {
  const moodDefaultQueries = {
    tragic_somber: 'sad emotional piano instrumental trending reels audio',
    serious_investigative: 'interstellar theme piano trending reels audio',
    dramatic_tense: 'cinematic suspense tension trending reels bgm',
    tech_futuristic: 'futuristic tech ambient beat trending reels audio',
    hype_celebratory: 'trending viral reels bgm instrumental 2026',
  };

  const searchCandidates = [
    liveTrendingQuery,
    ...(Array.isArray(audioSearchQueries) ? audioSearchQueries : []),
    moodDefaultQueries[storyMood] || moodDefaultQueries.serious_investigative,
  ].filter((q) => typeof q === 'string' && q.trim().length > 2);

  for (const query of searchCandidates) {
    try {
      if (fs.existsSync(outAudioPath)) fs.unlinkSync(outAudioPath);
      execFileSync(
        'yt-dlp',
        [
          '--no-playlist',
          '--max-filesize', '15M',
          '--extractor-args', 'youtube:player_client=android,web',
          '-f', 'bestaudio[ext=m4a]/bestaudio/best',
          '--extract-audio',
          '--audio-format', 'm4a',
          '--download-sections', '*00:00:05-00:00:22',
          '-o', outAudioPath,
          `ytsearch3:${query}`,
        ],
        { stdio: 'ignore', timeout: 35000 }
      );
      if (fs.existsSync(outAudioPath) && fs.statSync(outAudioPath).size > 20_000) {
        console.log(`Attached trending/mood music track (${storyMood}): "${query}"`);
        return outAudioPath;
      }
    } catch (err) {
      console.warn(`Music query "${query}" failed:`, err.message);
    }
  }

  return '';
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
    const logoAndFooterDataUrl = await page.evaluate(async (src) => {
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
              const isFooterPixels = y >= 1660 && y <= 1830 && r > 170 && g > 170 && b > 170;

              if (!isRedLogo && !isFooterPixels) {
                d[i + 3] = 0;
              }
            }
          }
          ctx.putImageData(frame, 0, 0);

          const outCanvas = document.createElement('canvas');
          outCanvas.width = 1080;
          outCanvas.height = 1920;
          const outCtx = outCanvas.getContext('2d');
          outCtx.drawImage(canvas, 0, 0, 360, 360, 0, 0, 360, 360);
          outCtx.drawImage(canvas, 0, 1660, 1080, 170, 0, 1445, 1080, 170);
          resolve(outCanvas.toDataURL('image/png'));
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
          bottom: 455px;
          left: 44px;
          right: 112px;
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
          max-width: 910px;
          text-shadow: 0 2px 10px rgba(0, 0, 0, 0.95);
        }
      </style>
    </head>
    <body>
      <div class="dynamic-gradient" id="grad"></div>
      <img class="template-elements" src="${logoAndFooterDataUrl}" />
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

        const fadeStart = Math.max(54, textTopPercent - 7).toFixed(1);
        const fadeMid = Math.max(58, textTopPercent - 2).toFixed(1);
        const solidBlack = Math.max(62, textTopPercent + 3).toFixed(1);

        grad.style.background = `linear-gradient(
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
          background: #000000;
          color: #ffffff;
          overflow: hidden;
        }
        .news-photo {
          position: absolute;
          inset: 0;
          width: 1080px;
          height: 1350px;
          object-fit: cover;
          object-position: center top;
          z-index: 1;
        }
        .dynamic-gradient {
          position: absolute;
          inset: 0;
          z-index: 2;
        }
        .template-elements {
          position: absolute;
          inset: 0;
          width: 1080px;
          height: 1350px;
          z-index: 3;
          pointer-events: none;
        }
        .content-box {
          position: absolute;
          bottom: 125px;
          left: 56px;
          right: 56px;
          text-align: center;
          z-index: 4;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        .headline {
          font-size: 54px;
          font-weight: 900;
          line-height: 1.14;
          color: #e21b1b;
          text-transform: uppercase;
          margin-bottom: 16px;
          text-shadow: 0 3px 18px rgba(0, 0, 0, 0.95);
        }
        .summary {
          font-size: 29px;
          font-weight: 600;
          line-height: 1.38;
          color: #ffffff;
          max-width: 960px;
          text-shadow: 0 2px 10px rgba(0, 0, 0, 0.9);
        }
      </style>
    </head>
    <body>
      <img class="news-photo" src="${articleImageBase64}" />
      <div class="dynamic-gradient" id="grad"></div>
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

        grad.style.background = `linear-gradient(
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
    storyMood = 'serious_investigative',
    isSensitiveOrTragic = false,
    audioSearchQueries = [],
    useNativeIgAudio = false,
    localMusicPath = '',
    forceBackgroundAudio = false,
  },
  outputPath
) {
  const overlayPng = await renderTransparentReelGraphicsPng(browser, {
    cardHeadline,
    cardSummary,
  });
  let downloadedAudioPath = '';

  try {
    const videoFilter = [
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1[bg]`,
      `[1:v]scale=1080:1920[tpl]`,
      `[bg][tpl]overlay=0:0[outv]`,
    ].join(';');

    let effectiveMusicPath = localMusicPath && fs.existsSync(localMusicPath) ? localMusicPath : '';
    if (!useNativeIgAudio && !effectiveMusicPath && forceBackgroundAudio) {
      const liveTrendQuery = await discoverLiveTrendingAudioQuery(browser, {
        headline: cardHeadline,
        storyMood,
        isSensitiveOrTragic,
      });
      downloadedAudioPath = downloadMoodMatchedMusicTrack(
        storyMood,
        audioSearchQueries,
        liveTrendQuery
      );
      effectiveMusicPath = downloadedAudioPath;
    }

    if (forceBackgroundAudio && !useNativeIgAudio && !effectiveMusicPath) {
      throw new Error('Could not attach trending or mood-matched audio to animated photo Reel; skipping silent upload.');
    }

    const ffmpegArgs = ['-y', '-i', rawVideoPath, '-i', overlayPng];

    if (!useNativeIgAudio && effectiveMusicPath) {
      ffmpegArgs.push('-stream_loop', '-1', '-i', effectiveMusicPath);
      const fullFilter = `${videoFilter};[2:a]volume=0.45,afade=t=in:st=0:d=0.6,afade=t=out:st=12.5:d=1.5[outa]`;
      ffmpegArgs.push('-filter_complex', fullFilter, '-map', '[outv]', '-map', '[outa]');
    } else {
      ffmpegArgs.push('-filter_complex', videoFilter, '-map', '[outv]');
      if (useNativeIgAudio) {
        ffmpegArgs.push('-an');
      } else {
        ffmpegArgs.push('-map', '0:a?');
      }
    }

    ffmpegArgs.push(
      '-t', '14',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '22',
      '-pix_fmt', 'yuv420p',
      ...(useNativeIgAudio ? [] : ['-c:a', 'aac', '-b:a', '128k']),
      '-movflags', '+faststart',
      outputPath
    );

    execFileSync('ffmpeg', ffmpegArgs, { stdio: 'inherit', timeout: 60000 });
  } finally {
    if (fs.existsSync(overlayPng)) fs.unlinkSync(overlayPng);
    if (downloadedAudioPath && fs.existsSync(downloadedAudioPath)) fs.unlinkSync(downloadedAudioPath);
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
    return { id: null, audioRejected: true, error: JSON.stringify(createData) };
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

  return { id: publishData.id, audioRejected: false };
}

async function checkAndPostNews() {
  const state = getState();
  const selectedPool = FEEDS_BY_NICHE[activeNiche] || NICHE_FEEDS;
  const orderedFeeds = Array.from({ length: selectedPool.length }, (_, i) =>
    selectedPool[(state.turn + i) % selectedPool.length]
  );

  const browser = await chromium.launch();
  let postedThisRun = false;

  try {
    for (let fIdx = 0; fIdx < orderedFeeds.length; fIdx++) {
      const feedSource = orderedFeeds[fIdx];
      if (fIdx > 0) await sleep(2000);

      console.log(`[${new Date().toLocaleTimeString()}] Checking ${feedSource.niche} feed (${postMode})...`);

      let feed;
      try {
        feed = await fetchFeedWithRetry(feedSource.url);
      } catch (feedErr) {
        console.warn(`Skipping ${feedSource.niche} feed due to fetch error: ${feedErr.message}`);
        continue;
      }
      if (!feed || !Array.isArray(feed.items)) continue;

      const latestItems = feed.items.slice(0, 12);

      for (const item of latestItems) {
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
            console.log('IPL story detected — tagging @iplt20, @bcci, and all 10 IPL franchises.');
          }

          const locationId = await resolveInstagramLocationId(copy.locationQuery);
          const finalCaption = appendMentionsToCaption(copy.caption, verifiedHandles);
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
              console.log(`No vision-verified video clip for "${copy.imageKeyword}" — falling back to animated photo.`);
              const fallbackImg = await searchImageViaPlaywright(browser, copy.imageKeyword, copy.cardHeadline);
              if (fallbackImg) {
                rawVideoPath = buildMotionClipFromImage(fallbackImg);
                isFromStaticImage = Boolean(rawVideoPath);
              }
            }
            if (!rawVideoPath) {
              console.log(`No usable video or verified photo for "${copy.imageKeyword}" — skipping.`);
              continue;
            }

            const selectedAudio = isFromStaticImage
              ? await fetchMoodMatchedInstagramAudio({
                  headline: copy.cardHeadline,
                  storyMood: copy.storyMood,
                  isSensitiveOrTragic: copy.isSensitiveOrTragic,
                  audioSearchQueries: copy.audioSearchQueries,
                  isFromStaticImage: true,
                })
              : null;

            const localMusicPath =
              isFromStaticImage && !selectedAudio ? pickLocalMoodTrack(copy.storyMood) : '';

            await renderNewsReel(
              browser,
              {
                rawVideoPath,
                cardHeadline: copy.cardHeadline,
                cardSummary: copy.cardSummary,
                storyMood: copy.storyMood,
                isSensitiveOrTragic: copy.isSensitiveOrTragic,
                audioSearchQueries: copy.audioSearchQueries,
                useNativeIgAudio: Boolean(selectedAudio),
                localMusicPath,
                forceBackgroundAudio: isFromStaticImage,
              },
              LOCAL_MP4
            );

            let { url, publicId } = await uploadVideoToPublicUrl(LOCAL_MP4);
            let publishResult = await publishReelToInstagram(
              url,
              finalCaption,
              selectedAudio,
              locationId,
              verifiedHandles
            );

            if (publishResult.audioRejected) {
              console.warn('IG rejected external audio_id; re-rendering Reel with mood-matched trending music:', publishResult.error);
              await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });

              await renderNewsReel(
                browser,
                {
                  rawVideoPath,
                  cardHeadline: copy.cardHeadline,
                  cardSummary: copy.cardSummary,
                  storyMood: copy.storyMood,
                  isSensitiveOrTragic: copy.isSensitiveOrTragic,
                  audioSearchQueries: copy.audioSearchQueries,
                  useNativeIgAudio: false,
                  localMusicPath: pickLocalMoodTrack(copy.storyMood),
                  forceBackgroundAudio: true,
                },
                LOCAL_MP4
              );

              ({ url, publicId } = await uploadVideoToPublicUrl(LOCAL_MP4));
              publishResult = await publishReelToInstagram(
                url,
                finalCaption,
                null,
                locationId,
                verifiedHandles
              );
            }

            mediaId = publishResult.id;

            if (fs.existsSync(rawVideoPath)) fs.unlinkSync(rawVideoPath);
            if (fs.existsSync(LOCAL_MP4)) fs.unlinkSync(LOCAL_MP4);
            await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
          } else {
            const articleImageBase64 = await searchImageViaPlaywright(
              browser,
              copy.imageKeyword,
              copy.cardHeadline
            );

            if (!articleImageBase64) {
              console.log(`No vision-verified photo for "${copy.imageKeyword}" — skipping.`);
              continue;
            }
            console.log(`Vision-verified photo attached (${copy.imageKeyword}).`);

            await renderNewsCard(browser, { ...copy, articleImageBase64 }, LOCAL_JPG);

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
          if (err instanceof DailyQuotaExhaustedError) {
            console.warn(`Stopping [${activeNiche}] (${postMode}) immediately: ${err.message}`);
            return;
          }
          console.error('Error processing item:', err.message);
        }
      }

      if (postedThisRun) break;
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