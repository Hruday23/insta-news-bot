import { GoogleGenAI, Type } from '@google/genai';
import crypto from 'crypto';

const GRAPH_VERSION = 'v22.0';
const MODEL_NAME = 'gemini-3.5-flash-lite';

// 1. Extract the first valid URL from shared text (Android/Google News often prepend headlines)
const rawInput = (process.env.INSTANT_URL || '').trim();
const urlMatch = rawInput.match(/https?:\/\/[^\s"'<>]+/i);
const targetUrl = urlMatch ? urlMatch[0] : '';

if (!targetUrl) {
  console.error('No valid URL found in INSTANT_URL:', rawInput);
  process.exit(1);
}

// Generic retry helper with linear/exponential backoff
async function withRetry(label, fn, { retries = 3, delayMs = 2500 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      console.warn(`[${label}] Attempt ${attempt}/${retries} failed: ${err.message}`);
      if (attempt < retries) {
        const wait = delayMs * attempt;
        console.log(`[${label}] Retrying in ${wait}ms...`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastErr;
}

// 2. Scrape headline, summary, and og:image (follows redirects like share.google)
async function scrapeArticle(url) {
  return withRetry('Scrape', async () => {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      redirect: 'follow',
    });

    if (!res.ok) throw new Error(`HTTP ${res.status} while fetching ${url}`);
    const html = await res.text();
    const pick = (re) => (html.match(re)?.[1] || '').replace(/\s+/g, ' ').trim();

    const title =
      pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<title[^>]*>([^<]+)<\/title>/i);
    const description =
      pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
    const image =
      pick(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);

    if (!title) throw new Error('Could not extract article title from HTML');
    return { title, description, image, finalUrl: res.url || url };
  });
}

// 3. Gemini auto-decides niche and writes card copy + caption
async function analyzeAndWrite(article) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Missing GEMINI_API_KEY secret');

  const ai = new GoogleGenAI({ apiKey });

  return withRetry('Gemini', async () => {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Analyze this breaking news link for eviwibe.
1. Auto-classify niche as one of: cricket, tech, viral, entertainment, general.
2. Write a punchy cardHeadline (max 10 words), a crisp cardSummary (max 25 words), and an engaging Instagram caption.
3. End the caption with relevant niche hashtags plus #eviwibe #exoticniche (all lowercase).

Title: ${article.title}
Summary: ${article.description}
URL: ${article.finalUrl}`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            niche: {
              type: Type.STRING,
              enum: ['cricket', 'tech', 'viral', 'entertainment', 'general'],
            },
            cardHeadline: { type: Type.STRING },
            cardSummary: { type: Type.STRING },
            caption: { type: Type.STRING },
          },
          required: ['niche', 'cardHeadline', 'cardSummary', 'caption'],
        },
      },
    });

    const parsed = JSON.parse(response.text || '{}');
    if (!parsed.caption || !parsed.cardHeadline) {
      throw new Error('Gemini returned incomplete JSON');
    }
    return parsed;
  }, { retries: 3, delayMs: 3000 });
}

// 4. Upload source image to Cloudinary (gives Instagram a clean, permanent HTTPS JPEG URL)
async function uploadToCloudinary(imageUrl) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error('Missing Cloudinary secrets');
  }
  if (!imageUrl) {
    throw new Error('No og:image found on article to upload');
  }

  return withRetry('Cloudinary', async () => {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = crypto
      .createHash('sha1')
      .update(`timestamp=${timestamp}${apiSecret}`)
      .digest('hex');

    const form = new FormData();
    form.append('file', imageUrl);
    form.append('api_key', apiKey);
    form.append('timestamp', timestamp);
    form.append('signature', signature);

    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json();
    if (!res.ok || !data.secure_url) {
      throw new Error(data?.error?.message || `Cloudinary HTTP ${res.status}`);
    }
    return data.secure_url;
  });
}

// 5. Create IG media container, poll until FINISHED, and publish
async function publishToInstagram(imageUrl, caption) {
  const igUserId = process.env.IG_USER_ID;
  const accessToken = process.env.IG_ACCESS_TOKEN;

  if (!igUserId || !accessToken) {
    throw new Error('Missing IG_USER_ID or IG_ACCESS_TOKEN secrets');
  }

  // Step A: Create media container with retries
  const creationId = await withRetry('IG Container', async () => {
    const params = new URLSearchParams({
      image_url: imageUrl,
      caption,
      access_token: accessToken,
    });
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media`, {
      method: 'POST',
      body: params,
    });
    const data = await res.json();
    if (!res.ok || !data.id) {
      throw new Error(data?.error?.message || `IG container HTTP ${res.status}`);
    }
    return data.id;
  }, { retries: 3, delayMs: 3000 });

  console.log('Created IG container:', creationId);

  // Step B: Poll container status until FINISHED
  for (let i = 1; i <= 10; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const statusRes = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${creationId}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`
    );
    const statusData = await statusRes.json();
    const code = statusData?.status_code;
    console.log(`[IG Status] Poll ${i}/10: ${code || 'UNKNOWN'}`);
    if (code === 'FINISHED') break;
    if (code === 'ERROR') throw new Error('IG container processing failed with status ERROR');
  }

  // Step C: Publish the container with retries
  return withRetry('IG Publish', async () => {
    const params = new URLSearchParams({
      creation_id: creationId,
      access_token: accessToken,
    });
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${igUserId}/media_publish`, {
      method: 'POST',
      body: params,
    });
    const data = await res.json();
    if (!res.ok || !data.id) {
      throw new Error(data?.error?.message || `IG publish HTTP ${res.status}`);
    }
    return data.id;
  }, { retries: 3, delayMs: 3000 });
}

async function main() {
  console.log('Scraping shared link:', targetUrl);
  const article = await scrapeArticle(targetUrl);
  console.log('Article title:', article.title);

  const post = await analyzeAndWrite(article);
  console.log(`Auto-detected niche: [${post.niche}]`);
  console.log('Headline:', post.cardHeadline);
  console.log('Summary:', post.cardSummary);
  console.log('Caption preview:', post.caption);

  console.log('Uploading image to Cloudinary...');
  const cdnUrl = await uploadToCloudinary(article.image);
  console.log('Cloudinary URL:', cdnUrl);

  console.log('Publishing to Instagram...');
  const postId = await publishToInstagram(cdnUrl, post.caption);
  console.log('SUCCESS! Published Instagram Post ID:', postId);
}

main().catch((err) => {
  console.error('Instant post failed:', err);
  process.exit(1);
});