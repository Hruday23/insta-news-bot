import { GoogleGenAI, Type } from '@google/genai';

const rawInput = (process.env.INSTANT_URL || '').trim();
const urlMatch = rawInput.match(/https?:\/\/[^\s"'<>]+/i);
const targetUrl = urlMatch ? urlMatch[0] : '';
if (!targetUrl) {
  console.error('No valid URL found in INSTANT_URL:', rawInput);
  process.exit(1);
}

// 1. Scrape headline, summary, and og:image from the shared news link
async function scrapeArticle(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NewsBot/1.0)' },
    redirect: 'follow',
  });
  const html = await res.text();
  const pick = (re) => (html.match(re)?.[1] || '').replace(/\s+/g, ' ').trim();

  return {
    title:
      pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<title[^>]*>([^<]+)<\/title>/i),
    description:
      pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i) ||
      pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i),
    image: pick(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i),
  };
}

// 2. Gemini auto-decides the niche and writes the card copy + caption
async function analyzeAndWrite(article) {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: `Analyze this breaking news link for eviwibe.
1. Auto-classify niche as one of: cricket, tech, viral, entertainment, general.
2. Write a punchy cardHeadline (max 10 words), a crisp cardSummary (max 25 words), and an engaging Instagram caption.
3. End the caption with relevant niche hashtags plus #eviwibe #exoticniche (all lowercase).

Title: ${article.title}
Summary: ${article.description}
URL: ${targetUrl}`,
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

  return JSON.parse(response.text || '{}');
}

async function main() {
  console.log('Scraping shared link:', targetUrl);
  const article = await scrapeArticle(targetUrl);
  if (!article.title) {
    throw new Error('Could not extract article title from URL');
  }

  const post = await analyzeAndWrite(article);
  console.log(`Auto-detected niche: [${post.niche}]`);
  console.log('Headline:', post.cardHeadline);
  console.log('Summary:', post.cardSummary);
  console.log('Extracted image:', article.image || 'None');
  console.log('Caption preview:', post.caption);

  // Wire into your existing card renderer, Cloudinary upload, and IG publish functions from index.js:
  // const pngPath = await renderNewsCard({ headline: post.cardHeadline, summary: post.cardSummary, image: article.image, niche: post.niche });
  // const cdnUrl = await uploadToCloudinary(pngPath);
  // await publishToInstagram({ imageUrl: cdnUrl, caption: post.caption });
}

main().catch((err) => {
  console.error('Instant post failed:', err);
  process.exit(1);
});