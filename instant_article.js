import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';

// Normalize URLs for reliable duplicate comparison
function normalizeUrl(u) {
  try {
    const parsed = new URL(u);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return String(u || '').trim().toLowerCase();
  }
}

// Check all posted-*.json and dedup-*.json files in the repo root
export function isAlreadyPosted(targetUrl, title = '') {
  const normUrl = normalizeUrl(targetUrl);
  const normTitle = String(title || '').trim().toLowerCase();

  const files = fs.readdirSync(process.cwd()).filter(
    (f) => /^(posted|dedup)-.+\.json$/i.test(f)
  );

  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      const lowerRaw = raw.toLowerCase();

      if (normUrl && lowerRaw.includes(normUrl)) {
        console.log(`[Dedup] Match found in ${file} for URL: ${normUrl}`);
        return true;
      }
      if (normTitle && normTitle.length >= 20 && lowerRaw.includes(normTitle)) {
        console.log(`[Dedup] Match found in ${file} for title: ${normTitle}`);
        return true;
      }
    } catch {}
  }
  return false;
}

function extractMetaFromHtml(html) {
  const pick = (re) => (html.match(re)?.[1] || '').replace(/\s+/g, ' ').trim();
  return {
    title:
      pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<title[^>]*>([^<]+)<\/title>/i),
    description:
      pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i),
    image:
      pick(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i),
  };
}

async function fetchViaPlaywright(url) {
  console.log('[Instant Mode] Falling back to Playwright Chromium to bypass HTTP block...');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(2000);
    const finalUrl = page.url();
    const html = await page.content();
    return { finalUrl, ...extractMetaFromHtml(html) };
  } finally {
    await browser.close();
  }
}

export async function getInstantArticle() {
  const rawInput = (process.env.INSTANT_URL || '').trim();
  if (!rawInput) return null;

  const urlMatch = rawInput.match(/https?:\/\/[^\s"'<>]+/i);
  if (!urlMatch) {
    throw new Error(`No valid URL found in INSTANT_URL: ${rawInput}`);
  }
  const targetUrl = urlMatch[0];

  console.log('[Instant Mode] Fetching shared article:', targetUrl);

  let finalUrl = targetUrl;
  let title = '';
  let description = '';
  let image = '';

  try {
    const res = await fetch(targetUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      redirect: 'follow',
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    finalUrl = res.url || targetUrl;
    const html = await res.text();
    ({ title, description, image } = extractMetaFromHtml(html));
  } catch (err) {
    console.warn(`[Instant Mode] Fast fetch failed (${err.message}) — trying Playwright fallback...`);
    ({ finalUrl, title, description, image } = await fetchViaPlaywright(targetUrl));
  }

  // Last resort: use the headline text that Android/Google News shared along with the URL
  if (!title) {
    const fallbackTitle = rawInput.replace(targetUrl, '').replace(/\s+-\s+.*$/, '').trim();
    if (fallbackTitle.length >= 10) {
      console.log(`[Instant Mode] Using shared headline text as fallback: "${fallbackTitle}"`);
      title = fallbackTitle;
    } else {
      throw new Error('Could not extract article title from HTML or shared text');
    }
  }

  if (isAlreadyPosted(finalUrl, title) || isAlreadyPosted(targetUrl, title)) {
    console.log(`[Instant Mode] SKIPPING — already posted: "${title}" (${finalUrl})`);
    return { skipped: true, title, link: finalUrl };
  }

  return {
    title,
    description: description || title,
    image,
    link: finalUrl,
    isInstant: true,
    skipped: false,
  };
}